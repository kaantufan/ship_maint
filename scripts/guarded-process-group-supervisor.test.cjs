'use strict';

const assert = require('node:assert/strict');
const { chmod, mkdtemp, readFile, rm, writeFile } = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawn } = require('node:child_process');
const test = require('node:test');

const supervisor = path.join(__dirname, 'guarded-process-group-supervisor.cjs');

async function waitForFile(file, timeoutMs = 5_000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        try {
            return await readFile(file, 'utf8');
        } catch (error) {
            if (error?.code !== 'ENOENT') throw error;
        }
        await new Promise((resolve) => setTimeout(resolve, 25));
    }
    assert.fail(`Timed out waiting for ${path.basename(file)}`);
}

async function waitForJson(file, expectedCheckpoint, timeoutMs = 5_000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        try {
            const value = JSON.parse(await readFile(file, 'utf8'));
            if (!expectedCheckpoint || value.checkpoint === expectedCheckpoint) return value;
        } catch (error) {
            if (error?.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error;
        }
        await new Promise((resolve) => setTimeout(resolve, 25));
    }
    assert.fail(`Timed out waiting for checkpoint ${expectedCheckpoint}`);
}

function groupMembers(groupId) {
    return execFileSync('ps', ['-axo', 'pid=,pgid='], { encoding: 'utf8' })
        .split('\n')
        .map((line) => line.trim().split(/\s+/).map(Number))
        .filter(([pid, pgid]) => Number.isInteger(pid) && pgid === groupId)
        .map(([pid]) => pid);
}

async function assertGroupGone(groupId) {
    const deadline = Date.now() + 5_000;
    while (Date.now() < deadline) {
        if (groupMembers(groupId).length === 0) return;
        await new Promise((resolve) => setTimeout(resolve, 25));
    }
    assert.deepEqual(groupMembers(groupId), [], `Owned group ${groupId} survived fallback cleanup`);
}

function capture(child) {
    let output = '';
    child.stdout.on('data', (chunk) => { output += chunk.toString(); });
    child.stderr.on('data', (chunk) => { output += chunk.toString(); });
    return {
        output: () => output,
        exit: () => new Promise((resolve) => child.once('exit', (code, signal) => resolve({ code, signal }))),
    };
}

function spawnFaultSupervisor(owner, checkpoint, failure, command, pauseAt) {
    return spawn(process.execPath, [supervisor, 'run', owner, '--', process.execPath, '-e', command], {
        env: {
            PATH: process.env.PATH,
            HOME: os.homedir(),
            TMPDIR: os.tmpdir(),
            NODE_ENV: 'test',
            ...(checkpoint ? { NERYTH_RELEASE_SUPERVISOR_TEST_CHECKPOINT_FILE: checkpoint } : {}),
            ...(failure ? { NERYTH_RELEASE_SUPERVISOR_TEST_FAIL: failure } : {}),
            ...(pauseAt ? { NERYTH_RELEASE_SUPERVISOR_TEST_PAUSE_AT: pauseAt } : {}),
        },
        stdio: ['ignore', 'pipe', 'pipe'],
    });
}

async function fallbackCleanup(owner) {
    const child = spawn(process.execPath, [supervisor, 'cleanup', owner], {
        env: { PATH: process.env.PATH, HOME: os.homedir(), TMPDIR: os.tmpdir() },
        stdio: ['ignore', 'pipe', 'pipe'],
    });
    const result = capture(child);
    const exit = await result.exit();
    assert.deepEqual(exit, { code: 0, signal: null }, result.output());
}

async function assertPidGone(pid) {
    const deadline = Date.now() + 5_000;
    while (Date.now() < deadline) {
        try {
            process.kill(pid, 0);
        } catch (error) {
            if (error?.code === 'ESRCH') return;
            throw error;
        }
        await new Promise((resolve) => setTimeout(resolve, 25));
    }
    assert.fail(`Owned child PID ${pid} survived supervisor cleanup`);
}

async function runHostileRunner(t, mode) {
    const root = await mkdtemp(path.join(os.tmpdir(), 'neryth-process-group-'));
    await chmod(root, 0o700);
    t.after(() => rm(root, { recursive: true, force: true }));
    const owner = path.join(root, 'owner.json');
    const state = path.join(root, 'runner-state.json');
    await writeFile(owner, '', { mode: 0o600, flag: 'wx' });
    const runnerSource = `
const fs = require('node:fs');
const { spawn } = require('node:child_process');
const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
fs.writeFileSync(process.argv[1], JSON.stringify({ rootPid: process.pid, childPid: child.pid }), { mode: 0o600 });
${mode === 'exit' ? 'setTimeout(() => process.exit(9), 100);' : 'setInterval(() => {}, 1000);'}
`;
    const child = spawn(process.execPath, [supervisor, 'run', owner, '--', process.execPath, '-e', runnerSource, state], {
        env: { PATH: process.env.PATH, HOME: os.homedir(), TMPDIR: os.tmpdir() },
        stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '';
    child.stdout.on('data', (chunk) => { output += chunk.toString(); });
    child.stderr.on('data', (chunk) => { output += chunk.toString(); });
    const runner = JSON.parse(await waitForFile(state));
    if (mode === 'sigkill') process.kill(runner.rootPid, 'SIGKILL');
    const result = await new Promise((resolve) => child.once('exit', (code, signal) => resolve({ code, signal })));
    assert.deepEqual(result, { code: mode === 'exit' ? 9 : 137, signal: null }, output);
    assert.match(output, new RegExp(`GUARDED_PROCESS_GROUP_CLEAN original_exit=${mode === 'exit' ? 9 : 137} members=0`));
    await assertPidGone(runner.childPid);
    await assert.rejects(readFile(owner), { code: 'ENOENT' });
}

test('retains group ownership after a runner exits non-zero with an orphanable child', { timeout: 15_000 }, async (t) => {
    await runHostileRunner(t, 'exit');
});

test('retains group ownership after a runner is SIGKILLed with an orphanable child', { timeout: 15_000 }, async (t) => {
    await runHostileRunner(t, 'sigkill');
});

test('preserves success while removing a runner child before reporting zero', { timeout: 15_000 }, async (t) => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'neryth-process-group-success-'));
    await chmod(root, 0o700);
    t.after(() => rm(root, { recursive: true, force: true }));
    const owner = path.join(root, 'owner.json');
    const childPidFile = path.join(root, 'child.pid');
    await writeFile(owner, '', { mode: 0o600, flag: 'wx' });
    const source = `const fs=require('node:fs');const {spawn}=require('node:child_process');const c=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'});fs.writeFileSync(process.argv[1],String(c.pid),{mode:0o600});setTimeout(()=>process.exit(0),100);`;
    const child = spawn(process.execPath, [supervisor, 'run', owner, '--', process.execPath, '-e', source, childPidFile], {
        env: { PATH: process.env.PATH, HOME: os.homedir(), TMPDIR: os.tmpdir() },
        stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '';
    child.stdout.on('data', (chunk) => { output += chunk.toString(); });
    child.stderr.on('data', (chunk) => { output += chunk.toString(); });
    const ownedChildPid = Number((await waitForFile(childPidFile)).trim());
    const result = await new Promise((resolve) => child.once('exit', (code, signal) => resolve({ code, signal })));
    assert.deepEqual(result, { code: 0, signal: null }, output);
    assert.match(output, /GUARDED_PROCESS_GROUP_CLEAN original_exit=0 members=0/);
    await assertPidGone(ownedChildPid);
});

test('fails before spawn when durable intent publication fails and leaves no owner or runner', { timeout: 15_000 }, async (t) => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'neryth-process-group-intent-failure-'));
    await chmod(root, 0o700);
    t.after(() => rm(root, { recursive: true, force: true }));
    const owner = path.join(root, 'owner.json');
    const forbiddenState = path.join(root, 'runner-started');
    await writeFile(owner, '', { mode: 0o600, flag: 'wx' });
    const child = spawnFaultSupervisor(owner, null, 'intent-write', `require('node:fs').writeFileSync(${JSON.stringify(forbiddenState)}, 'unsafe');`);
    const result = capture(child);
    assert.deepEqual(await result.exit(), { code: 91, signal: null }, result.output());
    await assert.rejects(readFile(owner), { code: 'ENOENT' });
    await assert.rejects(readFile(forbiddenState), { code: 'ENOENT' });
    assert.match(result.output(), /GUARDED_PROCESS_GROUP_CLEAN original_exit=91 members=0/);
});

test('cleans the gated group when ready-record publication fails after detached spawn', { timeout: 15_000 }, async (t) => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'neryth-process-group-ready-failure-'));
    await chmod(root, 0o700);
    t.after(() => rm(root, { recursive: true, force: true }));
    const owner = path.join(root, 'owner.json');
    const checkpoint = path.join(root, 'checkpoint.json');
    const forbiddenState = path.join(root, 'runner-started');
    await writeFile(owner, '', { mode: 0o600, flag: 'wx' });
    const child = spawnFaultSupervisor(owner, checkpoint, 'ready-write', `require('node:fs').writeFileSync(${JSON.stringify(forbiddenState)}, 'unsafe');setInterval(()=>{},1000);`);
    const result = capture(child);
    assert.deepEqual(await result.exit(), { code: 91, signal: null }, result.output());
    const state = await waitForJson(checkpoint, 'gate-ready');
    await assertGroupGone(state.groupId);
    await assert.rejects(readFile(owner), { code: 'ENOENT' });
    await assert.rejects(readFile(forbiddenState), { code: 'ENOENT' });
    assert.match(result.output(), /GUARDED_PROCESS_GROUP_CLEAN original_exit=91 members=0/);
});

test('launcher fallback recovers intent-only group after supervisor SIGKILL before ready publication', { timeout: 15_000 }, async (t) => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'neryth-process-group-intent-recovery-'));
    await chmod(root, 0o700);
    t.after(() => rm(root, { recursive: true, force: true }));
    const owner = path.join(root, 'owner.json');
    const checkpoint = path.join(root, 'checkpoint.json');
    const forbiddenState = path.join(root, 'runner-started');
    await writeFile(owner, '', { mode: 0o600, flag: 'wx' });
    const child = spawnFaultSupervisor(owner, checkpoint, null, `require('node:fs').writeFileSync(${JSON.stringify(forbiddenState)}, 'unsafe');setInterval(()=>{},1000);`, 'gate-ready');
    const result = capture(child);
    const state = await waitForJson(checkpoint, 'gate-ready');
    const intent = JSON.parse(await readFile(owner, 'utf8'));
    assert.equal(intent.state, 'intent');
    assert.equal(intent.groupId, undefined);
    process.kill(child.pid, 'SIGKILL');
    assert.deepEqual(await result.exit(), { code: null, signal: 'SIGKILL' }, result.output());
    assert.doesNotMatch(result.output(), /members=0/);
    await fallbackCleanup(owner);
    await assertGroupGone(state.groupId);
    await assert.rejects(readFile(owner), { code: 'ENOENT' });
    await assert.rejects(readFile(forbiddenState), { code: 'ENOENT' });
});

test('launcher fallback removes released runner descendants after supervisor SIGKILL', { timeout: 15_000 }, async (t) => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'neryth-process-group-release-recovery-'));
    await chmod(root, 0o700);
    t.after(() => rm(root, { recursive: true, force: true }));
    const owner = path.join(root, 'owner.json');
    const checkpoint = path.join(root, 'checkpoint.json');
    const runnerState = path.join(root, 'runner-state.json');
    await writeFile(owner, '', { mode: 0o600, flag: 'wx' });
    const source = `const fs=require('node:fs');const {spawn}=require('node:child_process');const child=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'});fs.writeFileSync(${JSON.stringify(runnerState)},JSON.stringify({rootPid:process.pid,childPid:child.pid}),{mode:0o600});setInterval(()=>{},1000);`;
    const child = spawnFaultSupervisor(owner, checkpoint, null, source, 'runner-started');
    const result = capture(child);
    const state = await waitForJson(checkpoint, 'runner-started');
    const runner = JSON.parse(await waitForFile(runnerState));
    const ready = JSON.parse(await readFile(owner, 'utf8'));
    assert.equal(ready.state, 'ready');
    assert.equal(ready.groupId, state.groupId);
    process.kill(child.pid, 'SIGKILL');
    assert.deepEqual(await result.exit(), { code: null, signal: 'SIGKILL' }, result.output());
    assert.doesNotMatch(result.output(), /members=0/);
    await fallbackCleanup(owner);
    await assertGroupGone(state.groupId);
    await assertPidGone(runner.rootPid);
    await assertPidGone(runner.childPid);
    await assert.rejects(readFile(owner), { code: 'ENOENT' });
});
