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
const CLEAN_RECEIPT = /GUARDED_CLEANUP original_exit=\d+ global_zero=(?:unavailable|\{[^\n]+\}) containers=0 owned_volumes=0 owned_ports=0 attested_pids=0 load_secret_files=0 temp_files=0 sha_unchanged=1 tree_clean=1/;

async function controlFor(t, checkpoint, action) {
    const root = await mkdtemp(path.join(os.tmpdir(), 'neryth-release-fault-'));
    await chmod(root, 0o700);
    const control = path.join(root, 'control.json');
    await writeFile(control, JSON.stringify({ schemaVersion: 1, expectedSha, checkpoint, action }), { mode: 0o600 });
    t.after(() => rm(root, { recursive: true, force: true }));
    return control;
}

function launcherEnv(control) {
    return {
        PATH: process.env.PATH,
        HOME: os.homedir(),
        TMPDIR: os.tmpdir(),
        NERYTH_RELEASE_EXPECTED_SHA: expectedSha,
        NERYTH_RELEASE_SUITE: 'focused',
        NERYTH_RELEASE_LOAD_PROFILE: 'none',
        NERYTH_RELEASE_TEST_CONTROL: control,
    };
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
