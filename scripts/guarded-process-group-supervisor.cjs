#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomBytes } = require('node:crypto');
const { execFileSync, spawn } = require('node:child_process');

const TERM_GRACE_MS = 5_000;
const INTENT_DISCOVERY_MS = 1_000;
const GATE_DISCONNECT_GRACE_MS = 10_000;
const POLL_MS = 50;

function normalize(value) {
    return value.trim().replace(/\s+/g, ' ');
}

function privateFile(pathname) {
    const stat = fs.lstatSync(pathname);
    if (!stat.isFile() || stat.isSymbolicLink() || (stat.mode & 0o777) !== 0o600) {
        throw new Error('Process-group owner record must be a regular mode-0600 file.');
    }
    if (typeof process.getuid === 'function' && stat.uid !== process.getuid()) {
        throw new Error('Process-group owner record must be owned by the current user.');
    }
    const parent = fs.statSync(path.dirname(pathname));
    if ((parent.mode & 0o077) !== 0 || (typeof process.getuid === 'function' && parent.uid !== process.getuid())) {
        throw new Error('Process-group owner record parent must be private and owner-controlled.');
    }
}

function unlinkTemporary(pathname) {
    try {
        fs.unlinkSync(pathname);
    } catch (error) {
        if (error?.code !== 'ENOENT') throw error;
    }
}

function atomicWriteOwner(ownerPath, value, stage) {
    privateFile(ownerPath);
    if (process.env.NODE_ENV === 'test' && process.env.NERYTH_RELEASE_SUPERVISOR_TEST_FAIL === `${stage}-write`) {
        throw new Error(`Injected ${stage} owner-record publication failure.`);
    }
    const temporary = `${ownerPath}.tmp-${process.pid}-${randomBytes(8).toString('hex')}`;
    let descriptor;
    try {
        descriptor = fs.openSync(temporary, 'wx', 0o600);
        fs.writeFileSync(descriptor, `${JSON.stringify(value)}\n`);
        fs.fsyncSync(descriptor);
        fs.closeSync(descriptor);
        descriptor = undefined;
        fs.renameSync(temporary, ownerPath);
        const directory = fs.openSync(path.dirname(ownerPath), 'r');
        try {
            fs.fsyncSync(directory);
        } finally {
            fs.closeSync(directory);
        }
    } finally {
        if (descriptor !== undefined) fs.closeSync(descriptor);
        unlinkTemporary(temporary);
    }
}

function readOwner(ownerPath) {
    privateFile(ownerPath);
    const value = JSON.parse(fs.readFileSync(ownerPath, 'utf8'));
    if (value.schemaVersion !== 2 || !['intent', 'ready'].includes(value.state)) {
        throw new Error('Process-group owner record has an invalid state.');
    }
    if (!/^[a-f0-9]{64}$/.test(value.token ?? '')) {
        throw new Error('Process-group owner record has an invalid token.');
    }
    if (!Number.isInteger(value.supervisorPid) || value.supervisorPid < 2) {
        throw new Error('Process-group owner record has an invalid supervisor PID.');
    }
    if (value.state === 'ready') {
        if (!Number.isInteger(value.groupId) || value.groupId < 2 || value.groupLeaderPid !== value.groupId) {
            throw new Error('Process-group owner record has an invalid group identity.');
        }
    } else if (value.groupId !== undefined || value.groupLeaderPid !== undefined) {
        throw new Error('Process-group intent must not claim an unpublished group identity.');
    }
    return value;
}

function processRows() {
    const psArguments = process.platform === 'darwin'
        ? ['eww', '-axo', 'uid=,pid=,pgid=,command=']
        : ['-axo', 'uid=,pid=,pgid=,command='];
    const output = execFileSync('ps', psArguments, {
        encoding: 'utf8',
        maxBuffer: 16 * 1024 * 1024,
    });
    return output.split('\n').map((line) => {
        const match = line.match(/^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.*)$/);
        return match
            ? { uid: Number(match[1]), pid: Number(match[2]), pgid: Number(match[3]), command: match[4] }
            : null;
    }).filter(Boolean);
}

function listGroupMembers(groupId) {
    return processRows().filter((row) => row.pgid === groupId).map((row) => row.pid);
}

function processHasToken(pid, token) {
    const assignment = `NERYTH_RELEASE_GROUP_TOKEN=${token}`;
    if (process.platform === 'linux') {
        try {
            return fs.readFileSync(`/proc/${pid}/environ`)
                .toString('utf8')
                .split('\0')
                .includes(assignment);
        } catch (error) {
            if (error?.code === 'ENOENT') return false;
            throw error;
        }
    }
    const environment = execFileSync('ps', ['eww', '-p', String(pid), '-o', 'command='], {
        encoding: 'utf8',
        maxBuffer: 4 * 1024 * 1024,
    });
    return environment.includes(assignment);
}

function listTokenMembers(token) {
    const currentUid = typeof process.getuid === 'function' ? process.getuid() : null;
    return processRows().filter((row) => (currentUid === null || row.uid === currentUid)
        && processHasToken(row.pid, token));
}

function processAlive(pid) {
    try {
        process.kill(pid, 0);
        const state = normalize(execFileSync('ps', ['-p', String(pid), '-o', 'stat='], { encoding: 'utf8' }));
        return state.length > 0 && !state.startsWith('Z');
    } catch {
        return false;
    }
}

function marker(pid) {
    return normalize(execFileSync('ps', ['-p', String(pid), '-o', 'lstart=', '-o', 'command='], { encoding: 'utf8' }));
}

function attestMember(pid, owner) {
    if (!processAlive(pid)) return null;
    const pgid = Number(normalize(execFileSync('ps', ['-p', String(pid), '-o', 'pgid='], { encoding: 'utf8' })));
    if (pgid !== owner.groupId) throw new Error('Owned process changed process group before cleanup.');
    if (!processHasToken(pid, owner.token)) {
        throw new Error('Refusing to signal an unattested process-group member.');
    }
    return { pid, marker: marker(pid) };
}

function signalAttested(member, owner, signal) {
    if (!processAlive(member.pid)) return;
    const current = attestMember(member.pid, owner);
    if (!current || current.marker !== member.marker) {
        throw new Error('Refusing to signal a process-group PID whose identity changed.');
    }
    try {
        process.kill(member.pid, signal);
    } catch (error) {
        if (error?.code !== 'ESRCH') throw error;
    }
}

function delay(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForEmpty(owner, deadline) {
    while (Date.now() < deadline) {
        if (listGroupMembers(owner.groupId).length === 0) return true;
        await delay(POLL_MS);
    }
    return listGroupMembers(owner.groupId).length === 0;
}

async function discoverIntentOwner(intent) {
    const deadline = Date.now() + INTENT_DISCOVERY_MS;
    let rows;
    do {
        rows = listTokenMembers(intent.token);
        if (rows.length > 0) break;
        await delay(POLL_MS);
    } while (Date.now() < deadline);
    if (rows.length === 0) return null;
    const groups = [...new Set(rows.map((row) => row.pgid))];
    if (groups.length !== 1 || groups[0] < 2) {
        throw new Error('Process-group intent token resolved to an ambiguous group identity.');
    }
    return { ...intent, state: 'discovered', groupId: groups[0], groupLeaderPid: groups[0] };
}

async function cleanupOwnedGroup(ownerPath) {
    if (!fs.existsSync(ownerPath)) return;
    const recorded = readOwner(ownerPath);
    const owner = recorded.state === 'intent' ? await discoverIntentOwner(recorded) : recorded;
    if (!owner) {
        fs.unlinkSync(ownerPath);
        return;
    }
    let members = listGroupMembers(owner.groupId).map((pid) => attestMember(pid, owner)).filter(Boolean);
    for (const member of members) signalAttested(member, owner, 'SIGTERM');
    if (!(await waitForEmpty(owner, Date.now() + TERM_GRACE_MS))) {
        members = listGroupMembers(owner.groupId).map((pid) => attestMember(pid, owner)).filter(Boolean);
        for (const member of members) signalAttested(member, owner, 'SIGKILL');
        if (!(await waitForEmpty(owner, Date.now() + TERM_GRACE_MS))) {
            throw new Error('Owned process group did not reach zero after bounded shutdown.');
        }
    }
    if (listGroupMembers(owner.groupId).length !== 0) throw new Error('Owned process group is not empty.');
    fs.unlinkSync(ownerPath);
}

function exitFor(code, signal) {
    if (Number.isInteger(code)) return code;
    const number = os.constants.signals[signal] ?? 0;
    return number > 0 ? 128 + number : 70;
}

async function testCheckpoint(name, value) {
    if (process.env.NODE_ENV !== 'test') return;
    const checkpointPath = process.env.NERYTH_RELEASE_SUPERVISOR_TEST_CHECKPOINT_FILE;
    if (checkpointPath) fs.writeFileSync(checkpointPath, `${JSON.stringify({ checkpoint: name, ...value })}\n`, { mode: 0o600 });
    if (process.env.NERYTH_RELEASE_SUPERVISOR_TEST_PAUSE_AT === name) await new Promise(() => {});
}

async function finish(ownerPath, originalExit, message) {
    try {
        if (fs.existsSync(ownerPath)) {
            const contents = fs.readFileSync(ownerPath, 'utf8');
            if (contents.length === 0) fs.unlinkSync(ownerPath);
            else await cleanupOwnedGroup(ownerPath);
        }
        if (message) process.stderr.write(`${message}\n`);
        process.stderr.write(`GUARDED_PROCESS_GROUP_CLEAN original_exit=${originalExit} members=0\n`);
        process.exit(originalExit);
    } catch (error) {
        process.stderr.write(`GUARDED_PROCESS_GROUP_CLEANUP_FAILED original_exit=${originalExit} cleanup_exit=91 message=${error.message}\n`);
        process.exit(91);
    }
}

async function run(ownerPath, command, args) {
    privateFile(ownerPath);
    if (fs.readFileSync(ownerPath, 'utf8').length !== 0) throw new Error('Process-group owner record must start empty.');
    const token = randomBytes(32).toString('hex');
    const intent = { schemaVersion: 2, state: 'intent', supervisorPid: process.pid, token };
    try {
        atomicWriteOwner(ownerPath, intent, 'intent');
    } catch (error) {
        await finish(ownerPath, 91, error.message);
        return;
    }

    let child;
    let finalizing = false;
    const finalize = async (originalExit, message) => {
        if (finalizing) return;
        finalizing = true;
        await finish(ownerPath, originalExit, message);
    };
    process.once('SIGTERM', () => { void finalize(130); });
    process.once('SIGINT', () => { void finalize(130); });

    try {
        child = spawn(process.execPath, [__filename, 'gate', ownerPath, '--', command, ...args], {
            detached: true,
            env: { ...process.env, NERYTH_RELEASE_GROUP_TOKEN: token },
            stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
        });
    } catch (error) {
        await finalize(70, `Guarded gate failed to start: ${error.message}`);
        return;
    }

    child.once('error', (error) => { void finalize(70, `Guarded gate failed to start: ${error.message}`); });
    child.once('exit', (code, signal) => { void finalize(exitFor(code, signal)); });
    child.on('message', (message) => {
        if (finalizing || !message || typeof message !== 'object') return;
        if (message.type === 'gate-ready') {
            void (async () => {
                try {
                    if (message.pid !== child.pid || message.pgid !== child.pid) throw new Error('Guarded gate reported an invalid group identity.');
                    const owner = { ...intent, state: 'ready', groupId: child.pid, groupLeaderPid: child.pid };
                    const member = attestMember(child.pid, owner);
                    if (!member) throw new Error('Guarded gate exited before ownership publication.');
                    await testCheckpoint('gate-ready', { groupId: child.pid });
                    atomicWriteOwner(ownerPath, owner, 'ready');
                    await testCheckpoint('ready-published', { groupId: child.pid });
                    child.send({ type: 'release' }, (error) => {
                        if (error) void finalize(91, `Guarded gate release failed: ${error.message}`);
                    });
                } catch (error) {
                    void finalize(91, error.message);
                }
            })();
        } else if (message.type === 'runner-started') {
            void testCheckpoint('runner-started', { groupId: child.pid, runnerPid: message.pid });
        }
    });
}

async function gate(ownerPath, command, args) {
    const token = process.env.NERYTH_RELEASE_GROUP_TOKEN;
    const intent = readOwner(ownerPath);
    if (intent.state !== 'intent' || intent.token !== token) throw new Error('Guarded gate could not attest its durable intent.');
    const pgid = Number(normalize(execFileSync('ps', ['-p', String(process.pid), '-o', 'pgid='], { encoding: 'utf8' })));
    if (pgid !== process.pid) throw new Error('Guarded gate is not its detached process-group leader.');

    let released = false;
    let runner;
    const disconnected = () => {
        if (!released) setTimeout(() => process.exit(125), GATE_DISCONNECT_GRACE_MS).unref();
    };
    process.once('disconnect', disconnected);
    if (!process.connected) disconnected();
    process.on('message', (message) => {
        if (released || message?.type !== 'release') return;
        const owner = readOwner(ownerPath);
        if (owner.state !== 'ready' || owner.token !== token || owner.groupId !== process.pid) {
            throw new Error('Guarded gate release lacked exact durable ownership.');
        }
        released = true;
        runner = spawn(command, args, { env: process.env, stdio: 'inherit' });
        runner.once('error', (error) => { process.stderr.write(`Guarded runner failed to start: ${error.message}\n`); process.exit(70); });
        runner.once('exit', (code, signal) => process.exit(exitFor(code, signal)));
        if (process.connected) process.send({ type: 'runner-started', pid: runner.pid });
    });
    if (process.connected) process.send({ type: 'gate-ready', pid: process.pid, pgid });
}

async function main() {
    const operation = process.argv[2];
    const ownerPath = process.argv[3];
    if (!ownerPath || !['run', 'cleanup', 'gate'].includes(operation)) {
        throw new Error('Usage: guarded-process-group-supervisor.cjs <run|cleanup> <owner-record> [-- command ...]');
    }
    if (operation === 'cleanup') {
        await cleanupOwnedGroup(ownerPath);
        return;
    }
    const separator = process.argv.indexOf('--', 4);
    if (separator < 0 || !process.argv[separator + 1]) throw new Error('Guarded process-group operation requires a command after --.');
    if (operation === 'gate') await gate(ownerPath, process.argv[separator + 1], process.argv.slice(separator + 2));
    else await run(ownerPath, process.argv[separator + 1], process.argv.slice(separator + 2));
}

module.exports = { cleanupOwnedGroup, readOwner };
if (require.main === module) main().catch((error) => { process.stderr.write(`${error.message}\n`); process.exit(1); });
