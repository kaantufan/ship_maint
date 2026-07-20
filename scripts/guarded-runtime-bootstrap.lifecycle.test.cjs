'use strict';

const assert = require('node:assert/strict');
const { existsSync } = require('node:fs');
const { execFile, spawn } = require('node:child_process');
const { chmod, mkdtemp, readFile, rm, writeFile } = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { promisify } = require('node:util');

const execFileAsync = promisify(execFile);
const SCRIPT = path.join(__dirname, 'guarded-runtime-bootstrap.cjs');

async function waitForJson(file) {
    for (let attempt = 0; attempt < 600; attempt += 1) {
        try { return JSON.parse(await readFile(file, 'utf8')); } catch { /* creation is asynchronous */ }
        await new Promise((resolve) => setTimeout(resolve, 50));
    }
    throw new Error(`Timed out waiting for checkpoint ${file}`);
}

async function inspectMaybe(type, name) {
    try {
        const args = type === 'container' ? ['inspect', name] : ['volume', 'inspect', name];
        return JSON.parse((await execFileAsync('docker', args)).stdout)[0];
    } catch (error) {
        const absent = type === 'container' ? /No such (object|container)/i : /No such volume/i;
        if (absent.test(error.stderr ?? '')) return null;
        throw error;
    }
}

async function removeOwnedNames(checkpoint) {
    if (!checkpoint) return;
    const token = checkpoint.name.match(/(?:pgdata|pg)-([a-f0-9]{24})$/)?.[1];
    if (!token) return;
    for (const name of [`neryth-audit-redis-${token}`, `neryth-audit-pg-${token}`]) {
        const inspect = await inspectMaybe('container', name);
        if (inspect?.Config?.Labels?.['com.neryth.guard'] === checkpoint.label) {
            await execFileAsync('docker', ['rm', '-fv', inspect.Id]);
        }
    }
    for (const name of [`neryth-audit-redisdata-${token}`, `neryth-audit-pgdata-${token}`]) {
        const inspect = await inspectMaybe('volume', name);
        if (inspect?.Labels?.['com.neryth.guard'] === checkpoint.label) {
            await execFileAsync('docker', ['volume', 'rm', name]);
        }
    }
}

async function runInterruptedCreate(t, checkpointName, signal, options = {}) {
    await execFileAsync('docker', ['context', 'inspect']);
    const root = await mkdtemp(path.join(os.tmpdir(), 'neryth-bootstrap-lifecycle-'));
    await chmod(root, 0o700);
    const record = path.join(root, 'runtime-bootstrap.json');
    const checkpointFile = path.join(root, 'checkpoint.json');
    await writeFile(record, '', { mode: 0o600 });
    let checkpoint;
    t.after(async () => {
        await removeOwnedNames(checkpoint);
        await rm(root, { recursive: true, force: true });
    });

    const child = spawn(process.execPath, [SCRIPT, 'create', record], {
        env: {
            PATH: process.env.PATH,
            HOME: process.env.HOME,
            NODE_ENV: 'test',
            NERYTH_BOOTSTRAP_TEST_PAUSE_AT: checkpointName,
            NERYTH_BOOTSTRAP_TEST_CHECKPOINT_FILE: checkpointFile,
            ...options.env,
        },
        stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stderr = '';
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    checkpoint = await waitForJson(checkpointFile);
    child.kill(signal);
    const exitCode = await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`Bootstrap did not exit after ${signal}: ${stderr}`)), 30_000);
        child.once('exit', (code) => { clearTimeout(timer); resolve(code); });
        child.once('error', reject);
    });
    assert.equal(exitCode, options.expectedExitCode ?? 130, stderr);
    return { checkpoint, record, root, stderr };
}

test('SIGTERM during volume create reconciles the exact created volume before exit', async (t) => {
    const { checkpoint, record } = await runInterruptedCreate(t, 'volume-create-postgres', 'SIGTERM');
    assert.equal(await inspectMaybe('volume', checkpoint.name), null);
    assert.equal(existsSync(record), false);
});

test('SIGINT during container create reconciles the exact created container before exit', async (t) => {
    const { checkpoint, record } = await runInterruptedCreate(t, 'container-create-postgres', 'SIGINT');
    assert.equal(await inspectMaybe('container', checkpoint.name), null);
    assert.equal(existsSync(record), false);
});

test('transient exact volume removal failure is retried from the journal before signal exit', async (t) => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'neryth-bootstrap-failure-marker-'));
    await chmod(root, 0o700);
    t.after(() => rm(root, { recursive: true, force: true }));
    const marker = path.join(root, 'remove-failed-once');
    const { checkpoint, record } = await runInterruptedCreate(t, 'volume-create-postgres', 'SIGTERM', {
        env: { NERYTH_BOOTSTRAP_TEST_VOLUME_RM_FAILURE_FILE: marker },
    });
    assert.equal(existsSync(marker), true);
    assert.equal(await inspectMaybe('volume', checkpoint.name), null);
    assert.equal(existsSync(record), false);
});

test('persistent exact volume removal failure exits nonzero and retains the journal for exact retry', async (t) => {
    const { checkpoint, record } = await runInterruptedCreate(t, 'volume-create-postgres', 'SIGTERM', {
        expectedExitCode: 91,
        env: { NERYTH_BOOTSTRAP_TEST_VOLUME_RM_ALWAYS_FAIL: '1' },
    });
    assert.notEqual(await inspectMaybe('volume', checkpoint.name), null);
    assert.equal(existsSync(record), true);
    const cleanup = await execFileAsync(process.execPath, [SCRIPT, 'cleanup', record], {
        env: { PATH: process.env.PATH, HOME: process.env.HOME },
    });
    assert.equal(cleanup.stderr, '');
    assert.equal(await inspectMaybe('volume', checkpoint.name), null);
    assert.equal(existsSync(record), false);
});

test('fresh bootstrap publishes ready only after the exact target database accepts authenticated SQL', async (t) => {
    await execFileAsync('docker', ['context', 'inspect']);
    const root = await mkdtemp(path.join(os.tmpdir(), 'neryth-bootstrap-ready-'));
    await chmod(root, 0o700);
    const record = path.join(root, 'runtime-bootstrap.json');
    await writeFile(record, '', { mode: 0o600 });
    let ownership;
    t.after(async () => {
        if (!ownership && existsSync(record)) {
            try {
                const journal = JSON.parse(await readFile(record, 'utf8'));
                ownership = { name: journal.postgresName, label: journal.label };
            } catch { /* incomplete journal is not an owned cleanup identity */ }
        }
        await removeOwnedNames(ownership);
        await rm(root, { recursive: true, force: true });
    });

    const create = await execFileAsync(process.execPath, [SCRIPT, 'create', record], {
        env: { PATH: process.env.PATH, HOME: process.env.HOME },
        timeout: 60_000,
    });
    assert.equal(create.stderr, '');
    const journal = JSON.parse(await readFile(record, 'utf8'));
    ownership = { name: journal.postgresName, label: journal.label };
    assert.equal(journal.state, 'ready');
    const proof = await execFileAsync('docker', [
        'exec', '-e', `PGPASSWORD=${journal.postgresPassword}`, journal.postgresId,
        'psql', '-U', journal.postgresUser, '-d', journal.postgresDatabase, '-Atc', 'SELECT 1',
    ]);
    assert.equal(proof.stdout.trim(), '1');

    const cleanup = await execFileAsync(process.execPath, [SCRIPT, 'cleanup', record], {
        env: { PATH: process.env.PATH, HOME: process.env.HOME },
        timeout: 60_000,
    });
    assert.equal(cleanup.stderr, '');
    assert.equal(existsSync(record), false);
    assert.equal(await inspectMaybe('container', journal.postgresName), null);
    assert.equal(await inspectMaybe('container', journal.redisName), null);
    assert.equal(await inspectMaybe('volume', journal.postgresVolume), null);
    assert.equal(await inspectMaybe('volume', journal.redisVolume), null);
});
