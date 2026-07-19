const assert = require('node:assert/strict');
const { chmod, cp, mkdir, mkdtemp, readFile, rm, symlink, writeFile } = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const test = require('node:test');

const repoRoot = path.resolve(__dirname, '..');
const rehearsalSource = path.join(repoRoot, 'scripts/rehearse-release.sh');
const guardedSource = path.join(repoRoot, 'scripts/run-guarded-predeploy-acceptance.sh');
const loopbackPreload = path.join(repoRoot, 'scripts/force-guarded-loopback-listen.cjs');
const verifier = path.join(repoRoot, 'scripts/verify-playwright-release-results.cjs');
const SHA = 'a'.repeat(40);
const HEAD_SHA = spawnSync('git', ['-C', repoRoot, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).stdout.trim();

async function createHarness({ dirty = false, merge = false } = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'neryth-release-rehearsal-test-'));
  const scripts = path.join(root, 'scripts');
  const bin = path.join(root, 'bin');
  await mkdir(scripts, { recursive: true });
  await mkdir(bin, { recursive: true });
  await cp(rehearsalSource, path.join(scripts, 'rehearse-release.sh'));
  await chmod(path.join(scripts, 'rehearse-release.sh'), 0o755);
  await writeFile(path.join(root, 'package.json'), '{}\n');
  if (merge) {
    await mkdir(path.join(root, '.git'), { recursive: true });
    await writeFile(path.join(root, '.git', 'MERGE_HEAD'), `${'b'.repeat(40)}\n`);
  }

  const invocationLog = path.join(root, 'launcher-invocations.log');
  const phaseLog = path.join(root, 'launcher-phases.log');
  const cleanupLog = path.join(root, 'launcher-cleanup.log');
  const failPhaseFile = path.join(root, 'fail-phase');
  await writeFile(path.join(scripts, 'run-guarded-predeploy-acceptance.sh'), `#!/usr/bin/env bash
set -euo pipefail
printf '%s\\t%s\\t%s\\n' "\${NERYTH_RELEASE_EXPECTED_SHA:-}" "\${NERYTH_RELEASE_SUITE:-}" "\${NERYTH_RELEASE_LOAD_PROFILE:-}" >> "${invocationLog}"
trap 'printf "cleanup\\n" >> "${cleanupLog}"' EXIT
fail_phase=""
[[ ! -f "${failPhaseFile}" ]] || fail_phase="$(<"${failPhaseFile}")"
run_phase() {
  printf '%s\\n' "$1" >> "${phaseLog}"
  [[ "$fail_phase" != "$1" ]] || exit 73
}
run_phase build
case "\${NERYTH_RELEASE_SUITE:-}" in
  focused) run_phase focused ;;
  full) run_phase full ;;
  isolation) run_phase isolation ;;
  ai-rag) run_phase ai-rag ;;
  all) run_phase focused; run_phase fixture-reset; run_phase full; run_phase isolation; run_phase ai-rag ;;
esac
`, { mode: 0o755 });
  await writeFile(path.join(bin, 'git'), `#!/usr/bin/env bash
set -euo pipefail
case "$*" in
  "rev-parse --show-toplevel") printf '%s\\n' "${root}" ;;
  "rev-parse HEAD") printf '%s\\n' "${SHA}" ;;
  "status --porcelain --untracked-files=all") ${dirty ? "printf '%s\\n' '?? injected'" : ':'} ;;
  "rev-parse --git-path MERGE_HEAD") printf '%s\\n' "${path.join(root, '.git', 'MERGE_HEAD')}" ;;
  *) printf 'unexpected fake git invocation: %s\\n' "$*" >&2; exit 97 ;;
esac
`, { mode: 0o755 });

  return { root, bin, invocationLog, phaseLog, cleanupLog, failPhaseFile };
}

function runHarness(harness, args, extraEnv = {}) {
  return spawnSync('bash', [path.join(harness.root, 'scripts/rehearse-release.sh'), ...args], {
    cwd: harness.root,
    env: {
      PATH: `${harness.bin}:/usr/bin:/bin`,
      HOME: os.homedir(),
      TMPDIR: os.tmpdir(),
      ...extraEnv,
    },
    encoding: 'utf8',
  });
}

function runPreload(environment) {
  return spawnSync(process.execPath, ['-r', loopbackPreload, '-e', 'process.stdout.write("loaded\\n")'], {
    cwd: repoRoot,
    env: { PATH: process.env.PATH, HOME: os.homedir(), ...environment },
    encoding: 'utf8',
  });
}

async function createReleasePreloadControl(overrides = {}) {
  const runDir = await mkdtemp(path.join(os.tmpdir(), 'neryth-release-preload-test-'));
  await chmod(runDir, overrides.parentMode ?? 0o700);
  const controlPath = path.join(runDir, 'loopback-preload-control.json');
  const sentinel = 'c'.repeat(64);
  await writeFile(controlPath, `${JSON.stringify({
    schemaVersion: 1,
    expectedSha: HEAD_SHA,
    runSentinel: sentinel,
    backendPort: 41234,
    repoRoot,
  })}\n`, { mode: overrides.fileMode ?? 0o600 });
  await chmod(controlPath, overrides.fileMode ?? 0o600);
  return {
    runDir,
    controlPath,
    environment: {
      NODE_ENV: 'production',
      ALLOW_RELEASE_REHEARSAL_FIXTURE: 'NERYTH_DISPOSABLE_RELEASE',
      NERYTH_RELEASE_EXPECTED_SHA: HEAD_SHA,
      NERYTH_RELEASE_RUN_SENTINEL: sentinel,
      NERYTH_RELEASE_CONTROL_FILE: controlPath,
      GUARDED_BACKEND_PORT: '41234',
    },
  };
}

test('delegates exactly once with the exact SHA, suite, and no-load profile', async (t) => {
  const harness = await createHarness();
  t.after(() => rm(harness.root, { recursive: true, force: true }));
  const result = runHarness(harness, ['--expected-sha', SHA, '--suite', 'all']);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(await readFile(harness.invocationLog, 'utf8'), `${SHA}\tall\tnone\n`);
  assert.equal(await readFile(harness.phaseLog, 'utf8'), 'build\nfocused\nfixture-reset\nfull\nisolation\nai-rag\n');
  assert.equal(await readFile(harness.cleanupLog, 'utf8'), 'cleanup\n');
});

test('propagates every owned lifecycle phase failure and the underlying trap cleans once', async (t) => {
  for (const phase of ['build', 'focused', 'fixture-reset', 'full', 'isolation', 'ai-rag']) {
    const harness = await createHarness();
    t.after(() => rm(harness.root, { recursive: true, force: true }));
    await writeFile(harness.failPhaseFile, `${phase}\n`);
    const result = runHarness(harness, ['--expected-sha', SHA, '--suite', 'all']);
    assert.equal(result.status, 73, `wrong exit for ${phase}: ${result.stderr}`);
    assert.equal((await readFile(harness.invocationLog, 'utf8')).trim().split('\n').length, 1);
    assert.equal(await readFile(harness.cleanupLog, 'utf8'), 'cleanup\n');
    const observed = (await readFile(harness.phaseLog, 'utf8')).trim().split('\n');
    assert.equal(observed.at(-1), phase);
  }
});

test('rejects invalid SHA, suite, arguments, dirty worktree, and merge state before delegation', async (t) => {
  const cases = [
    { args: ['--expected-sha', 'abc', '--suite', 'all'] },
    { args: ['--expected-sha', SHA, '--suite', 'unknown'] },
    { args: ['--expected-sha', SHA, '--suite', 'all', '--grep', 'safe'] },
    { args: ['--expected-sha', 'b'.repeat(40), '--suite', 'all'] },
    { args: ['--expected-sha', SHA, '--suite', 'all'], harness: { dirty: true } },
    { args: ['--expected-sha', SHA, '--suite', 'all'], harness: { merge: true } },
  ];
  for (const entry of cases) {
    const harness = await createHarness(entry.harness);
    t.after(() => rm(harness.root, { recursive: true, force: true }));
    const result = runHarness(harness, entry.args);
    assert.notEqual(result.status, 0, `unexpected success for ${entry.args.join(' ')}`);
    await assert.rejects(readFile(harness.invocationLog, 'utf8'), { code: 'ENOENT' });
  }
});

test('rejects caller runtime/provider injection and the reserved Task 2C load profile', async (t) => {
  for (const extraEnv of [
    { DATABASE_URL: 'postgresql://forbidden' },
    { E2E_ADMIN_EMAIL: 'forbidden@example.test' },
    { OPENAI_API_KEY: 'forbidden' },
    { SMTP_PASS: 'forbidden' },
    { NERYTH_TASK5_INTEGRATION_DATABASE_URL: 'postgresql://forbidden' },
    { NERYTH_RELEASE_CONTROL_FILE: '/tmp/forbidden' },
  ]) {
    const harness = await createHarness();
    t.after(() => rm(harness.root, { recursive: true, force: true }));
    const result = runHarness(harness, ['--expected-sha', SHA, '--suite', 'all'], extraEnv);
    assert.notEqual(result.status, 0);
    await assert.rejects(readFile(harness.invocationLog, 'utf8'), { code: 'ENOENT' });
  }

  const loadHarness = await createHarness();
  t.after(() => rm(loadHarness.root, { recursive: true, force: true }));
  const load = runHarness(loadHarness, [
    '--expected-sha', SHA,
    '--suite', 'all',
    '--load-profile', 'release-100vu',
  ]);
  assert.notEqual(load.status, 0);
  assert.match(load.stderr, /Task 2C|not implemented/i);
});

test('loopback preload preserves the disposable development audit gate', () => {
  const accepted = runPreload({
    NODE_ENV: 'development',
    ALLOW_AUDIT_FIXTURE: 'NERYTH_DISPOSABLE_AUDIT',
    GUARDED_BACKEND_PORT: '41234',
  });
  assert.equal(accepted.status, 0, accepted.stderr);
  assert.equal(accepted.stdout, 'loaded\n');

  for (const environment of [
    { NODE_ENV: 'development', GUARDED_BACKEND_PORT: '41234' },
    { NODE_ENV: 'production', ALLOW_AUDIT_FIXTURE: 'NERYTH_DISPOSABLE_AUDIT', GUARDED_BACKEND_PORT: '41234' },
  ]) {
    assert.notEqual(runPreload(environment).status, 0);
  }
});

test('loopback preload requires and consumes one owner-only release attestation', async (t) => {
  const accepted = await createReleasePreloadControl();
  t.after(() => rm(accepted.runDir, { recursive: true, force: true }));
  const first = runPreload(accepted.environment);
  assert.equal(first.status, 0, first.stderr);
  assert.equal(first.stdout, 'loaded\n');
  assert.notEqual(runPreload(accepted.environment).status, 0, 'consumed control file must not be reusable');

  const cases = [
    async () => {
      const value = await createReleasePreloadControl();
      delete value.environment.NERYTH_RELEASE_RUN_SENTINEL;
      return value;
    },
    async () => {
      const value = await createReleasePreloadControl();
      value.environment.NERYTH_RELEASE_EXPECTED_SHA = 'abc';
      return value;
    },
    async () => {
      const value = await createReleasePreloadControl();
      value.environment.NERYTH_RELEASE_EXPECTED_SHA = 'd'.repeat(40);
      return value;
    },
    async () => {
      const value = await createReleasePreloadControl();
      value.environment.NERYTH_RELEASE_RUN_SENTINEL = 'e'.repeat(64);
      return value;
    },
    () => createReleasePreloadControl({ fileMode: 0o644 }),
    () => createReleasePreloadControl({ parentMode: 0o755 }),
    async () => {
      const value = await createReleasePreloadControl();
      const symlinkPath = path.join(value.runDir, 'control-link.json');
      await symlink(value.controlPath, symlinkPath);
      value.environment.NERYTH_RELEASE_CONTROL_FILE = symlinkPath;
      return value;
    },
  ];
  for (const createCase of cases) {
    const value = await createCase();
    t.after(() => rm(value.runDir, { recursive: true, force: true }));
    assert.notEqual(runPreload(value.environment).status, 0);
  }
});

test('guarded launcher source keeps one owned lifecycle and production artifact contract', async () => {
  const source = await readFile(guardedSource, 'utf8');
  assert.match(source, /mktemp -d/);
  assert.match(source, /chmod 700/);
  assert.match(source, /trap cleanup EXIT/);
  assert.match(source, /NODE_ENV=production/);
  assert.match(source, /env -i/);
  assert.match(source, /backend\/dist\/index\.js/);
  assert.match(source, /EMAIL_FROM="Neryth Release Rehearsal <rehearsal@neryth\.test>"/);
  assert.doesNotMatch(source, /ts-node\/register|npm run dev -- --host/);
  assert.match(source, /TERM_GRACE_SECONDS/);
  assert.match(source, /kill -KILL/);
  assert.match(source, /verify-zero/);
  assert.match(source, /status --porcelain --untracked-files=all/);
});

test('machine-readable verifier synthetic adversarial matrix passes', () => {
  const result = spawnSync(process.execPath, [verifier, '--self-test'], { encoding: 'utf8' });
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  assert.match(result.stdout, /SELF_TEST PASS/);
});
