'use strict';

const assert = require('node:assert/strict');
const { chmod, mkdtemp, readFile, rm, writeFile } = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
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
