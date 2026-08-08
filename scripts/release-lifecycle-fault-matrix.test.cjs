'use strict';

const assert = require('node:assert/strict');
const { chmod, mkdtemp, rm, writeFile } = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const test = require('node:test');

const repoRoot = path.resolve(__dirname, '..');
const launcher = path.join(repoRoot, 'scripts/run-guarded-predeploy-acceptance.sh');
const expectedSha = spawnSync('git', ['-C', repoRoot, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).stdout.trim();
const CLEAN_RECEIPT = /GUARDED_CLEANUP original_exit=\d+ global_zero=(?:unavailable|\{[^\n]+\}) password_reset_zero=(?:not-run|PASSWORD_RESET_DB_ZERO databases=0 roles=0) containers=0 owned_volumes=0 owned_ports=0 attested_pids=0 process_groups=0 load_secret_files=0 temp_files=0 recovery_record=consumed sha_unchanged=1 tree_clean=1/;
const LOAD_ZERO = '{"companies":0,"users":0,"outbox":0,"deliveryEvents":0,"materialRequests":0,"purchaseOrders":0,"purchaseReceipts":0,"procurementAudits":0,"inventoryItems":0}';
const LOAD_CLEAN_RECEIPT = new RegExp(`GUARDED_CLEANUP original_exit=(\\d+) global_zero=${LOAD_ZERO.replace(/[{}]/g, '\\$&')} password_reset_zero=not-run containers=0 owned_volumes=0 owned_ports=0 attested_pids=0 process_groups=0 load_secret_files=0 temp_files=0 recovery_record=consumed sha_unchanged=1 tree_clean=1`);

async function controlFor(t, checkpoint, action) {
    const root = await mkdtemp(path.join(os.tmpdir(), 'neryth-release-fault-'));
    await chmod(root, 0o700);
    const control = path.join(root, 'control.json');
    await writeFile(control, JSON.stringify({ schemaVersion: 1, expectedSha, checkpoint, action }), { mode: 0o600 });
    t.after(() => rm(root, { recursive: true, force: true }));
    return control;
}

function launcherEnv(control, loadProfile = 'none') {
    return {
        PATH: process.env.PATH,
        HOME: os.homedir(),
        TMPDIR: os.tmpdir(),
        NERYTH_RELEASE_EXPECTED_SHA: expectedSha,
        NERYTH_RELEASE_SUITE: 'focused',
        NERYTH_RELEASE_LOAD_PROFILE: loadProfile,
        NERYTH_RELEASE_TEST_CONTROL: control,
    };
}

function collectOutput(child) {
    let output = '';
    child.stdout.on('data', (chunk) => { output += chunk.toString(); });
    child.stderr.on('data', (chunk) => { output += chunk.toString(); });
    return () => output;
}

function assertLauncherStillRunning(child, output, checkpoint) {
    if (child.exitCode !== null || child.signalCode !== null) {
        assert.fail(
            `real launcher exited before ${checkpoint} `
            + `(code=${child.exitCode} signal=${child.signalCode}): ${output.slice(-4000)}`,
        );
    }
}

async function waitForCheckpoint(child, output, checkpoint) {
    const deadline = Date.now() + 220_000;
    while (!output().includes(`RELEASE_TEST_CHECKPOINT phase=${checkpoint} action=pause`)) {
        assertLauncherStillRunning(child, output(), checkpoint);
        if (Date.now() > deadline) {
            child.kill('SIGTERM');
            assert.fail(`real launcher did not reach ${checkpoint}: ${output().slice(-4000)}`);
        }
        await new Promise((resolve) => setTimeout(resolve, 100));
    }
}

test('checkpoint polling reports an early launcher exit without waiting for the phase deadline', async () => {
    const startedAt = Date.now();
    await assert.rejects(
        waitForCheckpoint({ exitCode: 2, signalCode: null }, () => 'preflight failed', 'active-test'),
        /real launcher exited before active-test .*preflight failed/,
    );
    assert.ok(Date.now() - startedAt < 1_000, 'early launcher exits must fail in under one second');
});

function assertLoadCleanup(output, originalExit) {
    const match = output.match(LOAD_CLEAN_RECEIPT);
    assert.ok(match, `exact load cleanup receipt missing: ${output.slice(-4000)}`);
    assert.equal(Number(match[1]), originalExit);
    assert.doesNotMatch(output, /GUARDED_CLEANUP_FAILED/);
    assert.doesNotMatch(output, /RELEASE_REHEARSAL_PASS/);
}

function assertCleanFailure(result, checkpoint) {
    const output = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
    assert.notEqual(result.status, 0, `fault checkpoint unexpectedly passed: ${checkpoint}`);
    assert.match(output, new RegExp(`RELEASE_TEST_CHECKPOINT phase=${checkpoint} action=fail`));
    assert.match(output, new RegExp(`GUARDED_CLEANUP original_exit=97`));
    assert.match(output, CLEAN_RECEIPT);
    assert.doesNotMatch(output, /GUARDED_CLEANUP_FAILED/);
}

for (const checkpoint of ['before-bootstrap-adoption', 'backend-readiness', 'sidecar-readiness']) {
    test(`real launcher cleans exact resources after ${checkpoint} failure`, { timeout: 180_000 }, async (t) => {
        const control = await controlFor(t, checkpoint, 'fail');
        const result = spawnSync('bash', [launcher], {
            cwd: repoRoot,
            env: launcherEnv(control),
            encoding: 'utf8',
            timeout: 170_000,
        });
        assertCleanFailure(result, checkpoint);
    });
}

test('real launcher forwards active-test SIGTERM into exact cleanup ownership', { timeout: 180_000 }, async (t) => {
    const checkpoint = 'active-test';
    const control = await controlFor(t, checkpoint, 'pause');
    const child = spawn('bash', [launcher], { cwd: repoRoot, env: launcherEnv(control), stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    child.stdout.on('data', (chunk) => { output += chunk.toString(); });
    child.stderr.on('data', (chunk) => { output += chunk.toString(); });
    const exit = new Promise((resolve) => child.once('exit', (code, signal) => resolve({ code, signal })));
    const deadline = Date.now() + 170_000;
    while (!output.includes(`RELEASE_TEST_CHECKPOINT phase=${checkpoint} action=pause`)) {
        assertLauncherStillRunning(child, output, checkpoint);
        if (Date.now() > deadline) {
            child.kill('SIGTERM');
            assert.fail(`real launcher did not reach ${checkpoint}: ${output.slice(-2000)}`);
        }
        await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.equal(child.kill('SIGTERM'), true);
    const result = await exit;
    assert.equal(result.signal, null);
    assert.equal(result.code, 130);
    assert.match(output, /GUARDED_CLEANUP original_exit=130/);
    assert.match(output, CLEAN_RECEIPT);
    assert.doesNotMatch(output, /GUARDED_CLEANUP_FAILED/);
});

test('real release load propagates a deterministic k6 threshold failure and cleans exact ownership', { timeout: 240_000 }, async (t) => {
    const checkpoint = 'active-load-test';
    const control = await controlFor(t, checkpoint, 'threshold-fail');
    const result = spawnSync('bash', [launcher], {
        cwd: repoRoot,
        env: launcherEnv(control, 'release-100vu'),
        encoding: 'utf8',
        timeout: 230_000,
    });
    const output = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
    assert.notEqual(result.status, 0, output.slice(-4000));
    assert.match(output, /RELEASE_TEST_CHECKPOINT phase=active-load-test action=threshold-fail/);
    const thresholdStatus = output.match(/RELEASE_LOAD_THRESHOLD_FAILURE status=(\d+)/);
    assert.ok(thresholdStatus, `truthful threshold status missing: ${output.slice(-4000)}`);
    assert.equal(Number(thresholdStatus[1]), result.status);
    assertLoadCleanup(output, result.status);
});

for (const signal of ['SIGINT', 'SIGTERM']) {
    test(`real release load forwards active-load ${signal} into exact cleanup ownership`, { timeout: 240_000 }, async (t) => {
        const checkpoint = 'active-load-test';
        const control = await controlFor(t, checkpoint, 'pause');
        const child = spawn('bash', [launcher], {
            cwd: repoRoot,
            env: launcherEnv(control, 'release-100vu'),
            stdio: ['ignore', 'pipe', 'pipe'],
        });
        t.after(() => {
            if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
        });
        const output = collectOutput(child);
        const exit = new Promise((resolve) => child.once('exit', (code, childSignal) => resolve({ code, signal: childSignal })));
        await waitForCheckpoint(child, output, checkpoint);
        assert.equal(child.kill(signal), true);
        const result = await exit;
        assert.equal(result.signal, null);
        assert.equal(result.code, 130);
        assertLoadCleanup(output(), 130);
    });
}
