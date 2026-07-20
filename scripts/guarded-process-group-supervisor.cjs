#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomBytes } = require('node:crypto');
const { execFileSync, spawn } = require('node:child_process');

const TERM_GRACE_MS = 5_000;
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

function readOwner(ownerPath) {
    privateFile(ownerPath);
    const value = JSON.parse(fs.readFileSync(ownerPath, 'utf8'));
    if (value.schemaVersion !== 1 || !Number.isInteger(value.groupId) || value.groupId < 2) {
        throw new Error('Process-group owner record has an invalid group ID.');
    }
    if (!Number.isInteger(value.runnerPid) || value.runnerPid !== value.groupId) {
        throw new Error('Process-group owner record has an invalid runner PID.');
    }
    if (!/^[a-f0-9]{64}$/.test(value.token ?? '')) {
        throw new Error('Process-group owner record has an invalid token.');
    }
    return value;
}

function listGroupMembers(groupId) {
    const output = execFileSync('ps', ['-axo', 'pid=,pgid='], { encoding: 'utf8' });
    return output.split('\n').map((line) => line.trim().split(/\s+/).map(Number))
        .filter(([pid, pgid]) => Number.isInteger(pid) && pgid === groupId)
        .map(([pid]) => pid);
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
    const environment = execFileSync('ps', ['eww', '-p', String(pid), '-o', 'command='], { encoding: 'utf8', maxBuffer: 4 * 1024 * 1024 });
    if (!environment.includes(`NERYTH_RELEASE_GROUP_TOKEN=${owner.token}`)) {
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
        const members = listGroupMembers(owner.groupId);
        if (members.length === 0) return true;
        await delay(POLL_MS);
    }
    return listGroupMembers(owner.groupId).length === 0;
}

async function cleanupOwnedGroup(ownerPath) {
    if (!fs.existsSync(ownerPath)) return;
    const owner = readOwner(ownerPath);
    let members = listGroupMembers(owner.groupId).map((pid) => attestMember(pid, owner)).filter(Boolean);
    for (const member of members) signalAttested(member, owner, 'SIGTERM');
    if (!(await waitForEmpty(owner, Date.now() + TERM_GRACE_MS))) {
        members = listGroupMembers(owner.groupId).map((pid) => attestMember(pid, owner)).filter(Boolean);
        for (const member of members) signalAttested(member, owner, 'SIGKILL');
        if (!(await waitForEmpty(owner, Date.now() + TERM_GRACE_MS))) {
            throw new Error('Owned process group did not reach zero after bounded shutdown.');
        }
    }
    if (listGroupMembers(owner.groupId).length !== 0) {
        throw new Error('Owned process group is not empty.');
    }
    fs.unlinkSync(ownerPath);
}

function exitFor(code, signal) {
    if (Number.isInteger(code)) return code;
    const number = os.constants.signals[signal] ?? 0;
    return number > 0 ? 128 + number : 70;
}

async function run(ownerPath, command, args) {
    privateFile(ownerPath);
    if (fs.readFileSync(ownerPath, 'utf8').length !== 0) throw new Error('Process-group owner record must start empty.');
    const token = randomBytes(32).toString('hex');
    const child = spawn(command, args, {
        detached: true,
        env: { ...process.env, NERYTH_RELEASE_GROUP_TOKEN: token },
        stdio: 'inherit',
    });
    const owner = { schemaVersion: 1, groupId: child.pid, runnerPid: child.pid, token };
    fs.writeFileSync(ownerPath, `${JSON.stringify(owner)}\n`, { mode: 0o600 });
    fs.chmodSync(ownerPath, 0o600);

    let finalizing = false;
    const finalize = async (originalExit) => {
        if (finalizing) return;
        finalizing = true;
        try {
            await cleanupOwnedGroup(ownerPath);
            process.stderr.write(`GUARDED_PROCESS_GROUP_CLEAN original_exit=${originalExit} members=0\n`);
            process.exit(originalExit);
        } catch (error) {
            process.stderr.write(`GUARDED_PROCESS_GROUP_CLEANUP_FAILED original_exit=${originalExit} cleanup_exit=91 message=${error.message}\n`);
            process.exit(91);
        }
    };
    child.once('error', (error) => {
        process.stderr.write(`Guarded runner failed to start: ${error.message}\n`);
        void finalize(70);
    });
    child.once('exit', (code, signal) => { void finalize(exitFor(code, signal)); });
    process.once('SIGTERM', () => { void finalize(130); });
    process.once('SIGINT', () => { void finalize(130); });
}

async function main() {
    const operation = process.argv[2];
    const ownerPath = process.argv[3];
    if (!ownerPath || !['run', 'cleanup'].includes(operation)) {
        throw new Error('Usage: guarded-process-group-supervisor.cjs <run|cleanup> <owner-record> [-- command ...]');
    }
    if (operation === 'cleanup') {
        await cleanupOwnedGroup(ownerPath);
        return;
    }
    const separator = process.argv.indexOf('--', 4);
    if (separator < 0 || !process.argv[separator + 1]) throw new Error('Guarded process-group run requires a command after --.');
    await run(ownerPath, process.argv[separator + 1], process.argv.slice(separator + 2));
}

module.exports = { cleanupOwnedGroup, readOwner };
if (require.main === module) main().catch((error) => { process.stderr.write(`${error.message}\n`); process.exit(1); });
