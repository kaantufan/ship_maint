const assert = require('node:assert/strict');
const { chmod, cp, mkdir, mkdtemp, readFile, rm, writeFile } = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const test = require('node:test');

const repoRoot = path.resolve(__dirname, '..');
const rehearsalSource = path.join(repoRoot, 'scripts/rehearse-release.sh');
const guardedSource = path.join(repoRoot, 'scripts/run-guarded-predeploy-acceptance.sh');
const verifier = path.join(repoRoot, 'scripts/verify-playwright-release-results.cjs');
const SHA = 'a'.repeat(40);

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
