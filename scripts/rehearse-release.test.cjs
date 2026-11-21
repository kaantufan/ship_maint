const assert = require('node:assert/strict');
const { chmod, cp, lstat, mkdir, mkdtemp, readFile, rm, symlink, writeFile } = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const test = require('node:test');

const repoRoot = path.resolve(__dirname, '..');
const rehearsalSource = path.join(repoRoot, 'scripts/rehearse-release.sh');
const guardedSource = path.join(repoRoot, 'scripts/run-guarded-predeploy-acceptance.sh');
const loopbackPreload = path.join(repoRoot, 'scripts/force-guarded-loopback-listen.cjs');
const e2eFixtures = path.join(repoRoot, 'tests/e2e/fixtures.ts');
const guardedAuditRuntime = path.join(repoRoot, 'tests/e2e/guardedAuditRuntime.ts');
const selectedFacilityAssets = path.join(repoRoot, 'tests/e2e/08-selected-facility-assets.spec.ts');
const playwrightConfig = path.join(repoRoot, 'playwright.config.ts');
const personnelInvitationDelivery = path.join(repoRoot, 'tests/e2e/09-personnel-invitation-delivery.spec.ts');
const loginAcceptance = path.join(repoRoot, 'tests/e2e/01-login.spec.ts');
const backendIndex = path.join(repoRoot, 'backend/src/index.ts');
const viteConfig = path.join(repoRoot, 'frontend/vite.config.ts');
const cp4HostileBrowser = path.join(repoRoot, 'tests/e2e/07-cp4-hostile-browser.spec.ts');
const apiWebhookAcceptance = path.join(repoRoot, 'tests/e2e/api-webhook-acceptance.spec.ts');
const notificationReportAcceptance = path.join(repoRoot, 'tests/e2e/notification-report-lifecycle.spec.ts');
const verifier = path.join(repoRoot, 'scripts/verify-playwright-release-results.cjs');
const prismaClientVerifier = path.join(repoRoot, 'scripts/verify-generated-prisma-client.cjs');
const frontendStyles = path.join(repoRoot, 'frontend/src/index.css');
const SHA = 'a'.repeat(40);
const HEAD_SHA = spawnSync('git', ['-C', repoRoot, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).stdout.trim();

test('custom select styling remains deterministically scannable for WCAG contrast', async () => {
  const { chromium } = require('@playwright/test');
  const axe = require('axe-core');
  const styles = await readFile(frontendStyles, 'utf8');
  const selectRule = styles.match(/\.select\s*\{[^}]+\}/)?.[0];
  const calendarSelectRule = styles.match(/\.calendar-select\s*\{[^}]+\}/)?.[0];
  assert.ok(selectRule, 'frontend select rule must remain present');
  assert.ok(calendarSelectRule, 'calendar select rule must remain present');

  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.setContent(`<style>
      :root { --n-panel-alt: 19 31 43; --n-text-0: 230 238 245; --n-text-1: 230 238 245; }
      select { color: rgb(var(--n-text-0)); background-color: rgb(var(--n-panel-alt)); }
      ${selectRule}
      ${calendarSelectRule}
    </style>
    <label for="status">Status</label><select id="status" class="select"><option>Open</option></select>
    <label for="period">Period</label><select id="period" class="calendar-select"><option>Week</option></select>`);
    await page.addScriptTag({ content: axe.source });
    const result = await page.evaluate(async () => globalThis.axe.run(globalThis.document, {
      runOnly: { type: 'rule', values: ['color-contrast'] },
    }));
    assert.deepEqual(result.incomplete, []);
    assert.deepEqual(result.violations, []);
  } finally {
    await browser.close();
  }
});

async function createHarness({ dirty = false, merge = false, pause = false } = {}) {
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
  const readyFile = path.join(root, 'launcher-ready');
  const pidFile = path.join(root, 'launcher-pid');
  const failPhaseFile = path.join(root, 'fail-phase');
  await writeFile(path.join(scripts, 'run-guarded-predeploy-acceptance.sh'), `#!/usr/bin/env bash
set -euo pipefail
printf '%s\\t%s\\t%s\\n' "\${NERYTH_RELEASE_EXPECTED_SHA:-}" "\${NERYTH_RELEASE_SUITE:-}" "\${NERYTH_RELEASE_LOAD_PROFILE:-}" >> "${invocationLog}"
trap 'printf "cleanup\\n" >> "${cleanupLog}"' EXIT
${pause ? `printf '%s\\n' "$$" > "${pidFile}"
: > "${readyFile}"
trap 'exit 130' INT TERM
while true; do sleep 0.1; done
` : ''}fail_phase=""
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

  return { root, bin, invocationLog, phaseLog, cleanupLog, failPhaseFile, readyFile, pidFile };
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

function runPreload(environment, source = 'process.stdout.write("loaded\\n")') {
  return spawnSync(process.execPath, ['-r', loopbackPreload, '-e', source], {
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
  const turnstileSecret = '1'.repeat(64);
  const turnstileToken = '2'.repeat(64);
  const adminTurnstileToken = '3'.repeat(64);
  const loadProfile = overrides.loadProfile === true;
  const companyId = 'codex-audit-release-preload';
  const runNonce = '4'.repeat(64);
  const databaseFingerprint = '5'.repeat(64);
  const sentinelHash = '6'.repeat(64);
  const identityManifestHash = '8'.repeat(64);
  await writeFile(controlPath, `${JSON.stringify({
    schemaVersion: loadProfile ? 2 : 1,
    expectedSha: HEAD_SHA,
    runSentinel: sentinel,
    backendPort: 41234,
    repoRoot,
    turnstileAction: 'user-login',
    turnstileHostname: '127.0.0.1',
    turnstileSecret,
    turnstileToken,
    adminTurnstileAction: 'admin-login',
    adminTurnstileToken,
    ...(loadProfile ? {
      backendHost: '127.0.0.1',
      loadProfile: 'release-100vu',
      companyId,
      runNonce,
      databaseFingerprint,
      sentinelHash,
      loadIdentityCount: 100,
      identityManifestHash,
    } : {}),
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
      TURNSTILE_SECRET_KEY: turnstileSecret,
      TURNSTILE_EXPECTED_HOSTNAME: '127.0.0.1',
      TURNSTILE_EXPECTED_ACTION: 'user-login',
      NERYTH_RELEASE_TURNSTILE_TOKEN: turnstileToken,
      NERYTH_RELEASE_ADMIN_TURNSTILE_TOKEN: adminTurnstileToken,
      E2E_GUARDED_TURNSTILE_TOKEN: turnstileToken,
      E2E_GUARDED_ADMIN_TURNSTILE_TOKEN: adminTurnstileToken,
      ...(loadProfile ? {
        NERYTH_RELEASE_LOAD_PROFILE: 'release-100vu',
        AUDIT_COMPANY_ID: companyId,
        AUDIT_RUN_NONCE: runNonce,
        AUDIT_DB_FINGERPRINT: databaseFingerprint,
        NERYTH_RELEASE_LOAD_SENTINEL_HASH: sentinelHash,
        NERYTH_RELEASE_LOAD_IDENTITIES_HASH: identityManifestHash,
      } : {}),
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

test('public wrapper exec preserves the guarded launcher PID and SIGTERM cleanup ownership', async (t) => {
  const harness = await createHarness({ pause: true });
  t.after(() => rm(harness.root, { recursive: true, force: true }));
  const child = spawn('bash', [path.join(harness.root, 'scripts/rehearse-release.sh'), '--expected-sha', SHA, '--suite', 'focused'], {
    cwd: harness.root,
    env: { PATH: `${harness.bin}:/usr/bin:/bin`, HOME: os.homedir(), TMPDIR: os.tmpdir() },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const exit = new Promise((resolve) => child.once('exit', (code, signal) => resolve({ code, signal })));
  const deadline = Date.now() + 5_000;
  while (true) {
    try {
      await lstat(harness.readyFile);
      break;
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error;
    }
    if (Date.now() > deadline) assert.fail('guarded launcher did not reach the signal checkpoint');
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  assert.equal(Number((await readFile(harness.pidFile, 'utf8')).trim()), child.pid);
  assert.equal(child.kill('SIGTERM'), true);
  assert.deepEqual(await exit, { code: 130, signal: null });
  assert.equal(await readFile(harness.cleanupLog, 'utf8'), 'cleanup\n');
  assert.throws(() => process.kill(child.pid, 0), { code: 'ESRCH' });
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

test('rejects caller runtime/provider injection and delegates only the exact Task 2C load profile', async (t) => {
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
  assert.equal(load.status, 0, load.stderr);
  assert.equal(await readFile(loadHarness.invocationLog, 'utf8'), `${SHA}\tall\trelease-100vu\n`);

  const invalidLoadHarness = await createHarness();
  t.after(() => rm(invalidLoadHarness.root, { recursive: true, force: true }));
  const invalidLoad = runHarness(invalidLoadHarness, [
    '--expected-sha', SHA,
    '--suite', 'all',
    '--load-profile', 'release-100vu-fast',
  ]);
  assert.notEqual(invalidLoad.status, 0);
  await assert.rejects(readFile(invalidLoadHarness.invocationLog, 'utf8'), { code: 'ENOENT' });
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
    async () => {
      const value = await createReleasePreloadControl();
      delete value.environment.NERYTH_RELEASE_TURNSTILE_TOKEN;
      return value;
    },
    async () => {
      const value = await createReleasePreloadControl();
      delete value.environment.NERYTH_RELEASE_ADMIN_TURNSTILE_TOKEN;
      return value;
    },
    async () => {
      const value = await createReleasePreloadControl();
      value.environment.TURNSTILE_SECRET_KEY = '3'.repeat(64);
      return value;
    },
    async () => {
      const value = await createReleasePreloadControl();
      value.environment.TURNSTILE_EXPECTED_ACTION = 'admin-login';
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

test('loopback preload publishes schema-v2 load attestation only after exact cross-matches', async (t) => {
  const accepted = await createReleasePreloadControl({ loadProfile: true });
  t.after(() => rm(accepted.runDir, { recursive: true, force: true }));
  const probe = 'process.stdout.write(JSON.stringify(globalThis[Symbol.for("neryth.releaseRehearsalProfile")]))';
  const result = runPreload(accepted.environment, probe);
  assert.equal(result.status, 0, result.stderr);
  const profile = JSON.parse(result.stdout);
  assert.deepEqual(profile, {
    schemaVersion: 2,
    backendHost: '127.0.0.1',
    backendPort: 41234,
    expectedSha: HEAD_SHA,
    loadProfile: 'release-100vu',
    companyId: accepted.environment.AUDIT_COMPANY_ID,
    runNonce: accepted.environment.AUDIT_RUN_NONCE,
    databaseFingerprint: accepted.environment.AUDIT_DB_FINGERPRINT,
    sentinelHash: accepted.environment.NERYTH_RELEASE_LOAD_SENTINEL_HASH,
    loadIdentityCount: 100,
    identityManifestHash: accepted.environment.NERYTH_RELEASE_LOAD_IDENTITIES_HASH,
  });

  const rejected = await createReleasePreloadControl({ loadProfile: true });
  t.after(() => rm(rejected.runDir, { recursive: true, force: true }));
  rejected.environment.NERYTH_RELEASE_LOAD_SENTINEL_HASH = '7'.repeat(64);
  assert.notEqual(runPreload(rejected.environment, probe).status, 0);

  const rejectedIdentityHash = await createReleasePreloadControl({ loadProfile: true });
  t.after(() => rm(rejectedIdentityHash.runDir, { recursive: true, force: true }));
  rejectedIdentityHash.environment.NERYTH_RELEASE_LOAD_IDENTITIES_HASH = '9'.repeat(64);
  assert.notEqual(runPreload(rejectedIdentityHash.environment, probe).status, 0);
});

test('attested preload answers only the exact local Turnstile contract without leaking credentials', async (t) => {
  const value = await createReleasePreloadControl();
  t.after(() => rm(value.runDir, { recursive: true, force: true }));
  const probe = `
(async () => {
  const endpoint = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
  const verify = async (method, secret, response) => {
    const body = new URLSearchParams({ secret, response, remoteip: '127.0.0.1' });
    const result = await fetch(endpoint, { method, body, headers: { 'content-type': 'application/x-www-form-urlencoded' } });
    return { status: result.status, body: await result.json() };
  };
  const output = {
    releaseProfile: globalThis[Symbol.for('neryth.releaseRehearsalProfile')] ?? null,
    accepted: await verify('POST', process.env.TURNSTILE_SECRET_KEY, process.env.E2E_GUARDED_TURNSTILE_TOKEN),
    adminAccepted: await verify('POST', process.env.TURNSTILE_SECRET_KEY, process.env.E2E_GUARDED_ADMIN_TURNSTILE_TOKEN),
    wrongToken: await verify('POST', process.env.TURNSTILE_SECRET_KEY, '9'.repeat(64)),
    wrongSecret: await verify('POST', '8'.repeat(64), process.env.E2E_GUARDED_TURNSTILE_TOKEN),
    wrongMethod: await verify('GET', process.env.TURNSTILE_SECRET_KEY, process.env.E2E_GUARDED_TURNSTILE_TOKEN),
    delegated: await (await fetch('data:text/plain,delegated')).text(),
  };
  process.stdout.write(JSON.stringify(output));
})().catch((error) => { console.error(error.message); process.exitCode = 1; });
`;
  const result = runPreload(value.environment, probe);
  assert.equal(result.status, 0, result.stderr);
  assert.doesNotMatch(result.stdout, new RegExp(value.environment.TURNSTILE_SECRET_KEY));
  assert.doesNotMatch(result.stdout, new RegExp(value.environment.E2E_GUARDED_TURNSTILE_TOKEN));
  assert.doesNotMatch(result.stdout, new RegExp(value.environment.E2E_GUARDED_ADMIN_TURNSTILE_TOKEN));
  assert.deepEqual(JSON.parse(result.stdout), {
    releaseProfile: {
      schemaVersion: 1,
      backendPort: Number(value.environment.GUARDED_BACKEND_PORT),
      generalRateLimitMax: 10_000,
    },
    accepted: { status: 200, body: { success: true, hostname: '127.0.0.1', action: 'user-login' } },
    adminAccepted: { status: 200, body: { success: true, hostname: '127.0.0.1', action: 'admin-login' } },
    wrongToken: { status: 200, body: { success: false, 'error-codes': ['invalid-input-response'] } },
    wrongSecret: { status: 200, body: { success: false, 'error-codes': ['invalid-input-response'] } },
    wrongMethod: { status: 405, body: { success: false, 'error-codes': ['invalid-request-method'] } },
    delegated: 'delegated',
  });
});

test('ordinary production and schema-v2 load ceilings stay fixed while the existing schema-v1 browser rehearsal remains bounded', async () => {
  const preloadSource = await readFile(loopbackPreload, 'utf8');
  const backendSource = await readFile(backendIndex, 'utf8');
  assert.match(preloadSource, /Symbol\.for\('neryth\.releaseRehearsalProfile'\)/);
  assert.match(preloadSource, /schemaVersion:\s*1,[\s\S]*generalRateLimitMax:\s*10_000/);
  assert.match(backendSource, /releaseProfile\?\.schemaVersion === 1[\s\S]*releaseProfile\.generalRateLimitMax === 10_000/);
  assert.match(backendSource, /max:\s*config\.nodeEnv === 'production' \? releaseGeneralRateLimitMax : 10_000/);
  assert.match(backendSource, /releaseLoadProfile\.shouldBypassGlobalLimiter/);
  assert.match(backendSource, /path:\s*req\.originalUrl/);
  assert.doesNotMatch(backendSource, /path:\s*req\.path/);
  assert.match(backendSource, /isDedicatedAuthRateLimitPath\(req\.originalUrl\)/);
  assert.doesNotMatch(backendSource, /NERYTH_RELEASE_GENERAL_RATE_LIMIT_MAX/);
});

test('guarded browser fixture keeps local Turnstile injection behind release manifest attestation', async () => {
  const source = await readFile(e2eFixtures, 'utf8');
  const auditSource = await readFile(guardedAuditRuntime, 'utf8');
  assert.match(source, /E2E_GUARDED_TURNSTILE_TOKEN/);
  assert.match(source, /E2E_GUARDED_TURNSTILE_SITE_KEY/);
  assert.match(source, /AUDIT_LAUNCH_MANIFEST/);
  assert.match(source, /ALLOW_RELEASE_REHEARSAL_FIXTURE.*NERYTH_DISPOSABLE_RELEASE/s);
  assert.match(source, /lstatSync/);
  assert.match(source, /mode.*0o600/s);
  assert.match(source, /window as any.*turnstile/s);
  assert.doesNotMatch(source, /challenges\.cloudflare\.com/);
  assert.match(source, /accessToken.*cachedSessions/s);
  assert.match(source, /attestAuthenticatedAuditSession\(page, principal, accessToken\)/);
  assert.match(auditSource, /Authorization: `Bearer \$\{accessToken\}`/);
  assert.doesNotMatch(source, /setExtraHTTPHeaders/);
  assert.doesNotMatch(auditSource, /setExtraHTTPHeaders/);
});

test('compliance release manifest tracks the quarantined-evidence browser contract', async () => {
  const manifest = JSON.parse(await readFile(
    path.join(repoRoot, 'tests/e2e/release-suite-manifest.json'),
    'utf8',
  ));
  const source = await readFile(
    path.join(repoRoot, 'tests/e2e/compliance-evidence-lifecycle.spec.ts'),
    'utf8',
  );
  const group = manifest.groups.find((candidate) => (
    candidate.phase === 'full'
      && candidate.runner === 'playwright'
      && candidate.repoRelativeFile === 'tests/e2e/compliance-evidence-lifecycle.spec.ts'
  ));
  assert.ok(group, 'the compliance browser release group must remain manifest-bound');
  const title = 'shows corrective work while quarantined evidence cannot close the finding';
  assert.ok(
    group.fullTitlePaths.includes(`Compliance evidence lifecycle (guarded disposable fixture) > ${title}`),
    'the release manifest must bind the current quarantined-evidence test title',
  );
  assert.ok(source.includes(`test('${title}'`));
  assert.doesNotMatch(
    JSON.stringify(group.fullTitlePaths),
    /closure evidence from the server lifecycle/,
  );
});

test('notification browser evidence is bound to the exact run-owned fixture row', async () => {
  const runner = await readFile(guardedSource, 'utf8');
  const flow = await readFile(notificationReportAcceptance, 'utf8');

  assert.match(runner, /NOTIFICATION_ID=""/);
  assert.match(runner, /c\.adminNotificationId/);
  assert.match(runner, /E2E_NOTIFICATION_ID="\$NOTIFICATION_ID"/);
  assert.match(flow, /E2E_NOTIFICATION_ID/);
  assert.match(flow, /data-notification-id="\$\{fixture\.notificationId\}"/);
  assert.match(flow, /notificationId:\s*fixture\.notificationId/);
  assert.match(flow, /getByRole\('button', \{ name: seededNotification\.title \}\)/);
  assert.doesNotMatch(flow, /name: seededNotification\.title, exact: true/);
  assert.match(flow, /page\.waitForRequest/);
  assert.match(flow, /actionButton\.focus\(\)/);
  assert.match(flow, /expect\(actionButton\)\.toBeFocused\(\)/);
  assert.match(flow, /actionButton\.press\('Enter', \{ noWaitAfter: true \}\)/);
  assert.doesNotMatch(flow, /actionButton\.(?:click|dispatchEvent)\(/);
  assert.match(flow, /actionRequest\.response\(\)/);
  assert.match(flow, /navigator\.onLine/);
  assert.match(flow, /seededNotification\?\.metadata\?\.actionUrl.*`\/material-requests\/\$\{fixture\.materialRequestId\}`/s);
  assert.doesNotMatch(flow, /notificationRows\.first\(\)\.locator\('button'\)/);
});

test('guarded launcher source keeps one owned lifecycle and production artifact contract', async () => {
  const source = await readFile(guardedSource, 'utf8');
  const publicSource = await readFile(rehearsalSource, 'utf8');
  assert.match(publicSource, /exec env -i[\s\S]*run-guarded-predeploy-acceptance\.sh/);
  assert.match(source, /mktemp -d/);
  assert.match(source, /chmod 700/);
  assert.match(source, /trap cleanup EXIT/);
  assert.match(source, /NODE_ENV=production/);
  assert.match(source, /env -i/);
  assert.match(source, /backend\/dist\/index\.js/);
  assert.match(source, /EMAIL_FROM="Neryth Release Rehearsal <rehearsal@neryth\.test>"/);
  assert.match(source, /CUTOVER_WRITE_MODE=enabled CUTOVER_CONTROL_PLANE_COMMISSIONING=false/);
  assert.match(source, /STORAGE_PROVIDER=s3 S3_BUCKET=neryth-release-app S3_REGION=local/);
  assert.match(source, /S3_ENDPOINT=https:\/\/127\.0\.0\.1:1/);
  assert.match(source, /B2_BUCKET=neryth-release-backup/);
  assert.match(source, /SIGNED_URL_SECRET="\$REHEARSAL_SIGNED_URL_SECRET" SMTP_PASS="\$REHEARSAL_SMTP_PASS"/);
  assert.match(source, /E2E_ORGANIZATION="\$AUDIT_COMPANY_ID"/);
  assert.doesNotMatch(source, /ts-node\/register|npm run dev -- --host/);
  assert.match(source, /TERM_GRACE_SECONDS/);
  assert.match(source, /kill -KILL/);
  assert.match(source, /verify-zero/);
  assert.match(source, /status --porcelain --untracked-files=all/);
  assert.match(source, /restart_attested_backend[\s\S]*terminate_attested_pid[\s\S]*start_backend/);
  assert.match(source, /reset_fixture\(\)[\s\S]*stop_attested_backend[\s\S]*cleanup_owned_fixture_graph[\s\S]*start_backend/);
  assert.match(source, /if \[\[ "\$SUITE" == focused \|\| "\$SUITE" == all \]\][\s\S]*run_playwright_phase focused[\s\S]*reset_fixture[\s\S]*run_playwright_phase full/);
  assert.match(source, /write_preload_control[\s\S]*flag:"wx"/);
  assert.match(source, /write_backend_manifest[\s\S]*backendPid:Number\(process\.env\.BACKEND_PID\)/);
  assert.match(source, /start_backend[\s\S]*write_preload_control[\s\S]*write_backend_manifest/);
  assert.ok(
    source.indexOf('trap early_cleanup EXIT') > source.indexOf('mktemp -d')
      && source.indexOf('trap early_cleanup EXIT') < source.indexOf('chmod 700'),
    'run-directory cleanup ownership must be installed immediately after mktemp',
  );
  assert.match(source, /VITE_ENV_DIR=.*RUN_DIR/);
  assert.match(source, /mkdir.*VITE_ENV_DIR/);
  assert.match(source, /NERYTH_RELEASE_VITE_ENV_DIR="\$VITE_ENV_DIR"/);
  const viteSource = await readFile(viteConfig, 'utf8');
  assert.match(viteSource, /envDir:\s*releaseEnvDir\(\)/);
  assert.match(viteSource, /NERYTH_RELEASE_VITE_ENV_DIR/);
  assert.match(viteSource, /readdirSync\(resolved\)\.length !== 0/);
  assert.match(source, /recover_bootstrap_ownership/);
  assert.match(source, /cleanup_bootstrap_resources/);
  assert.match(source, /guarded-runtime-bootstrap\.cjs" cleanup "\$BOOTSTRAP_PATH"/);
  assert.match(source, /recovery_record=%s/);
  assert.doesNotMatch(source, /remove_attested_(?:container|volume)/);
  assert.match(source, /containers=0 owned_volumes=0 owned_ports=0/);
  for (const identity of ['BACKEND_LAUNCH_PID', 'SIDECAR_LAUNCH_PID']) {
    assert.match(source, new RegExp(`${identity}_MARKER`));
    assert.match(source, new RegExp(`terminate_recorded_pid \\"\\$${identity}\\"`));
  }
  assert.match(source, /ACTIVE_TEST_PID_MARKER/);
  assert.match(source, /terminate_recorded_tree "\$ACTIVE_TEST_PID"/);
  assert.match(source, /ps -p "\$1" -o lstart= -o command=/);
  assert.match(source, /wait_for_pid_marker/);
  assert.match(source, /node --title="\$process_title"/);
  assert.match(source, /reap_recorded_pid/);
  assert.match(source, /if process_is_alive "\$ACTIVE_TEST_PID"; then[\s\S]*runner_exit=71[\s\S]*wait "\$ACTIVE_TEST_PID"/);
  assert.match(source, /guarded-process-group-supervisor\.cjs" run "\$ACTIVE_TEST_OWNER"/);
  assert.match(source, /cleanup_active_process_group/);
  for (const checkpoint of ['before-bootstrap-adoption', 'backend-readiness', 'sidecar-readiness', 'active-test']) {
    assert.match(source, new RegExp(`release_test_checkpoint ${checkpoint}`));
  }
  assert.match(source, /assert_recorded_pids_dead/);
});

test('guarded isolation phase runs the Task 5 PostgreSQL lifecycle with its exact opt-in URL', async () => {
  const source = await readFile(guardedSource, 'utf8');
  const manifest = JSON.parse(await readFile(path.join(repoRoot, 'tests/e2e/release-suite-manifest.json'), 'utf8'));
  assert.match(
    source,
    /NERYTH_AUTH_EMAIL_LIFECYCLE_DATABASE_URL="\$APP_DATABASE_URL"/,
    'the disposable database URL must reach the Task 5 lifecycle test under its documented name',
  );
  assert.match(
    source,
    /run_vitest_phase isolation\s+\\\s+src\/__tests__\/integration\/auth-email-lifecycle\.postgres\.test\.ts/,
    'the isolation release phase must execute the Task 5 PostgreSQL lifecycle instead of silently skipping it',
  );
  const lifecycle = manifest.groups.find(
    (group) => group.phase === 'isolation'
      && group.repoRelativeFile === 'backend/src/__tests__/integration/auth-email-lifecycle.postgres.test.ts',
  );
  assert.ok(lifecycle, 'the release verifier must bind the Task 5 lifecycle result');
  assert.equal(lifecycle.expectedStatus, 'passed');
  assert.deepEqual(lifecycle.criticalTags, ['tenant', 'auth', 'provider']);
});

test('guarded isolation manifest requires the current approval lifecycle and hostile pending rescan contracts', async () => {
  const manifest = JSON.parse(await readFile(path.join(repoRoot, 'tests/e2e/release-suite-manifest.json'), 'utf8'));
  const contracts = [
    {
      file: 'backend/src/__tests__/integration/auth-email-lifecycle.postgres.test.ts',
      suite: 'auth/email lifecycle PostgreSQL contract (opt-in)',
      title: 'consumes a purpose-bound invitation once and starts a 30-day trial only after explicit admin approval',
    },
    {
      file: 'backend/src/__tests__/integration/mobile-attachment-trigger.postgres.test.ts',
      suite: 'mobile attachment fencing against disposable PostgreSQL',
      title: 'allows exact pending scanner recovery while rejecting hostile rescan claims',
    },
  ];
  for (const contract of contracts) {
    const source = await readFile(path.join(repoRoot, contract.file), 'utf8');
    assert.ok(source.includes(`it('${contract.title}',`), 'the required contract must exist in current integration source');
    const group = manifest.groups.find((entry) => entry.phase === 'isolation' && entry.repoRelativeFile === contract.file);
    assert.ok(group, 'the isolation verifier must require the integration contract');
    assert.equal(group.expectedStatus, 'passed');
    assert.equal(group.runner, 'vitest');
    assert.equal(group.project, 'backend');
    assert.ok(group.criticalTags.includes('tenant'));
    assert.equal(group.allowedSkipReason ?? null, null);
    assert.equal(group.fullTitlePaths.filter((title) => title === `${contract.suite} > ${contract.title}`).length, 1);
  }
});

test('guarded isolation verifier rejects stale approval titles and missing failed or skipped rescan results', async () => {
  const manifestPath = path.join(repoRoot, 'tests/e2e/release-suite-manifest.json');
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  const groups = manifest.groups.filter((group) => group.phase === 'isolation');
  const expectedCount = groups.reduce((count, group) => count + group.fullTitlePaths.length, 0);
  const root = await mkdtemp(path.join(os.tmpdir(), 'neryth-release-isolation-manifest-test-'));
  const envelopePath = path.join(root, 'result.json');
  const results = groups.map((group) => ({
    name: path.join(repoRoot, group.repoRelativeFile),
    assertionResults: group.fullTitlePaths.map((fullTitlePath) => {
      const parts = fullTitlePath.split(' > ');
      return { ancestorTitles: parts.slice(0, -1), title: parts.at(-1), status: 'passed' };
    }),
  }));
  const envelope = { schemaVersion: 1, metadata: { sha: SHA, suite: 'all', phase: 'isolation', runner: 'vitest' }, result: { success: true, testResults: results } };
  const verifyResult = async (value) => {
    await writeFile(envelopePath, JSON.stringify(value), { mode: 0o600 });
    return spawnSync(process.execPath, [verifier, '--manifest', manifestPath, '--result', envelopePath, '--expected-sha', SHA, '--suite', 'all', '--phase', 'isolation'], { encoding: 'utf8' });
  };
  const findFile = (value, file) => value.result.testResults.find((entry) => entry.name === path.join(repoRoot, file));
  try {
    const complete = await verifyResult(envelope);
    assert.equal(complete.status, 0, complete.stderr);
    assert.ok(complete.stdout.includes(`expected=${expectedCount} observed=${expectedCount} skipped=0`));
    const stale = globalThis.structuredClone(envelope);
    findFile(stale, 'backend/src/__tests__/integration/auth-email-lifecycle.postgres.test.ts').assertionResults[0].title = 'stores only a hashed, purpose-bound invitation and consumes it once';
    const staleResult = await verifyResult(stale);
    assert.notEqual(staleResult.status, 0);
    assert.match(staleResult.stderr, /Missing release tests/);
    for (const mutation of ['missing', 'failed', 'pending']) {
      const altered = globalThis.structuredClone(envelope);
      const file = findFile(altered, 'backend/src/__tests__/integration/mobile-attachment-trigger.postgres.test.ts');
      const title = 'allows exact pending scanner recovery while rejecting hostile rescan claims';
      const index = file.assertionResults.findIndex((entry) => entry.title === title);
      assert.notEqual(index, -1);
      if (mutation === 'missing') file.assertionResults.splice(index, 1);
      else file.assertionResults[index].status = mutation;
      const result = await verifyResult(altered);
      assert.notEqual(result.status, 0, `${mutation} rescan must block release verification`);
      assert.match(result.stderr, mutation === 'missing' ? /Missing release tests/ : mutation === 'pending' ? /Security-critical release test skipped/ : /Release test status mismatch/);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('guarded PostgreSQL release phases expose only the attested non-owner app URL and execute every real integration guard sequentially', async () => {
  const source = await readFile(guardedSource, 'utf8');
  const manifest = JSON.parse(await readFile(path.join(repoRoot, 'tests/e2e/release-suite-manifest.json'), 'utf8'));
  assert.match(source, /OWNER_DATABASE_URL=.*POSTGRES_USER.*POSTGRES_PASSWORD/);
  assert.match(source, /APP_DATABASE_URL=.*POSTGRES_APP_USER.*POSTGRES_APP_PASSWORD/);
  assert.match(source, /guarded-runtime-bootstrap\.cjs" provision-app-role "\$BOOTSTRAP_PATH"/);
  assert.match(source, /No pending migrations to apply/);
  assert.match(
    source,
    /\[\[ "\$MIGRATION_DIRECTORY_COUNT" =~ \^\[1-9\]\[0-9\]\*\$ \]\]/,
    'the guarded release must require a positive migration-directory count',
  );
  assert.match(source, /OWNER_MIGRATION_PENDING0 migration_directories=\$\{MIGRATION_DIRECTORY_COUNT\}/);
  assert.doesNotMatch(
    source,
    /OWNER_MIGRATION_PENDING0 migration_directories=\d+/,
    'the release gate must bind the exact checked-out migration manifest instead of a stale literal count',
  );
  assert.match(source, /unset POSTGRES_USER POSTGRES_PASSWORD OWNER_DATABASE_URL OWNER_DIRECT_URL/);
  assert.match(source, /CURRENT_USER.*rolsuper.*rolbypassrls.*rolcreatedb.*rolcreaterole.*table_owner/s);
  assert.match(
    source,
    /purge_owned_immutable_fixture_rows\(\)[\s\S]*LOCK TABLE "mobile_change_events" IN ACCESS EXCLUSIVE MODE[\s\S]*triggerBefore[\s\S]*ALTER TABLE "mobile_change_events" DISABLE TRIGGER "mobile_change_event_immutable_trigger"[\s\S]*ALTER TABLE "mobile_change_events" ENABLE TRIGGER "mobile_change_event_immutable_trigger"/,
    'immutable fixture evidence must be removed only by the guarded owner transaction',
  );
  assert.match(
    source,
    /purge_owned_immutable_fixture_rows\(\)[\s\S]*features\.disposableAuditFixture !== true[\s\S]*features\.runNonce !== runNonce/,
    'the owner cleanup must re-attest the disposable company nonce',
  );
  assert.match(
    source,
    /purge_owned_immutable_fixture_rows\(\)[\s\S]*compgen -e[\s\S]*export DATABASE_URL="\$owner_database_url"[\s\S]*node - <<'NODE'/,
    'the owner credential must reach only the Node child environment, never an env utility argument',
  );
  assert.doesNotMatch(
    source,
    /env -i[^\n]*DATABASE_URL="\$owner_database_url"/,
    'the owner credential must not be exposed through process arguments',
  );
  assert.doesNotMatch(
    source,
    /(?:start_backend|run_playwright_phase|run_vitest_phase)\(\)[\s\S]{0,2500}DATABASE_URL="\$OWNER_DATABASE_URL"/,
    'the owner URL must never enter backend, browser, or Vitest processes',
  );
  assert.match(
    source,
    /vitest\.mjs" run "\$@" --no-file-parallelism --maxWorkers=1[\s\\]+--reporter=default --reporter=json --outputFile\.json="\$raw"/,
    'real PostgreSQL suites must run in one deterministic worker against the shared disposable database',
  );
  assert.match(
    source,
    /cleanup_owned_fixture_graph\(\)[\s\S]*purge_owned_immutable_fixture_rows[\s\S]*fixture_command cleanup-children[\s\S]*purge_owned_immutable_fixture_rows[\s\S]*fixture_command cleanup-companies/,
    'fixture cleanup must purge immutable evidence before and after deleting trigger-producing children',
  );
  assert.match(
    source,
    /purge_owned_disposable_database_rows\(\)[\s\S]*TRUNCATE TABLE "companies", "admin_users" CASCADE/,
    'the attested owner must reset integration rows without granting the application role an immutable-evidence bypass',
  );
  assert.match(
    source,
    /stop_attested_backend[\s\S]*cleanup_owned_fixture_graph[\s\S]*create_fixture[\s\S]*start_backend/,
    'fixture reset must quiesce the backend around the guarded owner cleanup',
  );

  const environmentNames = [
    'NERYTH_AUTH_EMAIL_LIFECYCLE_DATABASE_URL',
    'NERYTH_TASK5_INTEGRATION_DATABASE_URL',
    'NERYTH_EMAIL_QUARANTINE_INTEGRATION_DATABASE_URL',
    'NERYTH_SECURITY_OUTBOX_TEST_DATABASE_URL',
    'NERYTH_SENDGRID_MONITOR_TEST_DATABASE_URL',
    'NERYTH_CP3_INTEGRATION_DATABASE_URL',
    'NERYTH_PART_UPDATE_TEST_DATABASE_URL',
    'NERYTH_INVENTORY_SUPPLIER_TEST_DATABASE_URL',
    'NERYTH_MR_PO_MAPPING_TEST_DATABASE_URL',
    'NERYTH_PROCUREMENT_LIFECYCLE_TEST_DATABASE_URL',
    'NERYTH_PO_CANCEL_RECEIPT_TEST_DATABASE_URL',
    'NERYTH_WO_COMPLETION_TEST_DATABASE_URL',
    'NERYTH_WORK_EXECUTION_TEST_DATABASE_URL',
    'PM_TEST_DATABASE_URL',
    'NERYTH_SHIFT_HANDOVER_TEST_DATABASE_URL',
    'NERYTH_COMPLIANCE_EVIDENCE_TEST_DATABASE_URL',
    'NERYTH_NOTIFICATION_REPORT_TEST_DATABASE_URL',
    'NERYTH_OPERATIONS_REMEDIATION_TEST_DATABASE_URL',
    'NERYTH_MOBILE_ATTACHMENT_TRIGGER_TEST_DATABASE_URL',
    'NERYTH_HOSTILE_ISOLATION_RELEASE_GATE_DATABASE_URL',
    'NERYTH_TASK4_INTEGRATION_DATABASE_URL',
  ];
  for (const name of environmentNames) {
    assert.match(source, new RegExp(`${name}="\\$APP_DATABASE_URL"`));
  }
  assert.match(source, /RUN_POSTGRES_INTEGRATION=1/);
  assert.match(source, /TASK4_COMPLAINT_SCHEMA="task4_complaint_\$\(openssl rand -hex 12\)"/);
  assert.match(source, /GRANT USAGE, CREATE ON SCHEMA/);
  assert.match(source, /NERYTH_TASK4_COMPLAINT_SCHEMA="\$TASK4_COMPLAINT_SCHEMA"/);
  assert.doesNotMatch(source, /BLOCKED_OWNER_LEGACY_REPLAY|owner_legacy_replay_unproven|exit 78/);

  const expectedFiles = [
    'src/__tests__/integration/auth-email-lifecycle.postgres.test.ts',
    'src/services/tenantAccessInvitationMigration.test.ts',
    'src/services/emailDeliveryWebhook.integration.test.ts',
    'src/services/emailSubmissionQuarantineMigration.test.ts',
    'src/services/securityEventOutboxService.integration.test.ts',
    'src/services/sendgridDeliverabilityMonitor.integration.test.ts',
    'src/__tests__/workOrderMaterialCommandGuardMigrationContract.test.ts',
    'src/__tests__/integration/part-update.postgres.test.ts',
    'src/__tests__/integration/inventory-supplier-concurrency.postgres.test.ts',
    'src/__tests__/integration/material-request-po-receipt.postgres.test.ts',
    'src/__tests__/integration/procurement-lifecycle.postgres.test.ts',
    'src/__tests__/integration/purchase-order-cancel-receipt.postgres.test.ts',
    'src/__tests__/integration/work-order-completion.postgres.test.ts',
    'src/__tests__/integration/work-execution-lifecycle.postgres.test.ts',
    'src/__tests__/integration/pm-thresholds.postgres.test.ts',
    'src/__tests__/integration/shift-handover.postgres.test.ts',
    'src/__tests__/integration/compliance-evidence-lifecycle.postgres.test.ts',
    'src/__tests__/integration/notification-report-lifecycle.postgres.test.ts',
    'src/__tests__/integration/operations-authorization-races.postgres.test.ts',
    'src/__tests__/integration/mobile-attachment-trigger.postgres.test.ts',
    'src/__tests__/integration/hostile-isolation-release-gate.postgres.test.ts',
  ];
  let previous = source.indexOf('run_vitest_phase isolation');
  for (const file of expectedFiles) {
    const index = source.indexOf(file, previous);
    assert.ok(index > previous, `${file} must be present in the bounded sequential PostgreSQL phase`);
    previous = index;
  }
  const hostile = manifest.groups.find((group) => (
    group.phase === 'isolation'
      && group.repoRelativeFile === 'backend/src/__tests__/integration/hostile-isolation-release-gate.postgres.test.ts'
  ));
  assert.ok(hostile);
  assert.equal(hostile.expectedStatus, 'passed');
  assert.deepEqual(hostile.criticalTags, ['tenant', 'facility', 'rbac', 'mobile', 'pgvector', 'app-role']);
  const invitation = manifest.groups.find((group) => (
    group.phase === 'isolation'
      && group.repoRelativeFile === 'backend/src/services/tenantAccessInvitationMigration.test.ts'
  ));
  assert.ok(invitation);
  assert.equal(invitation.expectedStatus, 'passed');
  assert.deepEqual(invitation.criticalTags, ['tenant', 'auth', 'provider', 'app-role']);
});

test('release-load lifecycle keeps sentinel and tokens out of argv/logs and under the existing signal cleanup owner', async () => {
  const source = await readFile(guardedSource, 'utf8');
  const trapIndex = source.indexOf('trap cleanup EXIT');
  const sentinelWriteIndex = source.indexOf('> "$LOAD_SENTINEL_PATH"');
  assert.ok(trapIndex >= 0 && sentinelWriteIndex > trapIndex, 'cleanup ownership must precede sentinel creation');
  assert.match(source, /openssl rand -hex 32 \| tr -d '\\n' > "\$LOAD_SENTINEL_PATH"/);
  assert.match(source, /chmod 600 "\$LOAD_SENTINEL_PATH" "\$LOAD_IDENTITIES_PATH" "\$LOAD_RESULT_PATH"/);
  assert.match(source, /rm -f "\$LOAD_SENTINEL_PATH" "\$LOAD_IDENTITIES_PATH" "\$LOAD_RESULT_PATH"/);
  assert.match(source, /load_secret_files=0/);
  assert.match(source, /process_groups=0/);
  assert.match(source, /recovery_record=consumed/);
  assert.match(source, /run_release_load_phase[\s\S]*guarded-process-group-supervisor\.cjs[\s\S]*k6 run --quiet --no-color/);
  assert.match(source, /release_test_checkpoint active-load-test/);
  assert.match(source, /release_test_control_action active-load-test/);
  assert.match(source, /threshold-fail[\s\S]*active-load-test[\s\S]*release-100vu/);
  assert.match(source, /NERYTH_RELEASE_INTERNAL_LOAD_FAULT=threshold-fail-owned/);
  assert.match(source, /RELEASE_LOAD_THRESHOLD_FAILURE status=%s/);
  assert.match(source, /ACTIVE_LOAD_PROFILE="none"/);
  assert.match(source, /NERYTH_RELEASE_LOAD_PROFILE="\$ACTIVE_LOAD_PROFILE"/);
  assert.match(source, /NERYTH_RELEASE_LOAD_IDENTITIES_HASH="\$RELEASE_LOAD_IDENTITIES_HASH"/);
  assert.match(source, /ACTIVE_LOAD_PROFILE=release-100vu[\s\S]*reset_fixture[\s\S]*run_release_load_phase/);
  assert.match(source, /\[\[ "\$runner_exit" == 0 \]\] \|\| return "\$runner_exit"/);
  assert.match(source, /m\.warmupIterations!==500[\s\S]*m\.mainIterations!==30000[\s\S]*m\.main429s!==0/);
  assert.match(source, /s\.requestWindow!=="5m"[\s\S]*s\.schedulerDuration!=="5m10ms"[\s\S]*s\.scheduledRps!==100[\s\S]*s\.requestIterations!==30000/);
  assert.match(source, /scheduler_padding=%s[\s\S]*request_window=5m[\s\S]*scheduler_duration=5m10ms/);
  assert.doesNotMatch(source, /RELEASE_LOAD_SENTINEL="/);
  assert.doesNotMatch(source, /(?:echo|printf)[^\n]*RELEASE_LOAD_SENTINEL/);
  assert.doesNotMatch(source, /(?:echo|printf)[^\n]*(?:accessToken|JWT_SECRET)/);
});

test('phase-separated standard startup expands an empty optional load environment under Bash nounset', async () => {
  const source = await readFile(guardedSource, 'utf8');
  assert.match(source, /\$\{load_environment\[@\]\+"\$\{load_environment\[@\]\}"\}/);

  const probe = spawnSync('/bin/bash', ['-uc', 'f(){ local load_environment=(); env -i PATH="$PATH" ${load_environment[@]+"${load_environment[@]}"} /usr/bin/true; }; f'], {
    encoding: 'utf8',
  });
  assert.equal(probe.status, 0, probe.stderr);
});

test('hermetic build owns an exact shared dependency install and removes only that install', async () => {
  const source = await readFile(guardedSource, 'utf8');
  assert.match(source, /SHARED_NODE_MODULES="\$ROOT_DIR\/shared\/node_modules"/);
  assert.match(source, /SHARED_INSTALL_OWNED=0/);
  assert.match(source, /\[\[ ! -e "\$SHARED_NODE_MODULES" && ! -L "\$SHARED_NODE_MODULES" \]\]/);
  assert.match(
    source,
    /SHARED_INSTALL_OWNED=1[\s\S]*cd "\$ROOT_DIR\/shared"[\s\S]*npm ci --ignore-scripts --no-audit --no-fund/,
  );
  assert.ok(
    source.indexOf('npm ci --ignore-scripts --no-audit --no-fund')
      < source.indexOf('echo "Release rehearsal: hermetic backend and frontend build"'),
    'the exact shared install must exist before the backend prebuild compiles shared',
  );
  assert.match(
    source,
    /\[\[ "\$SHARED_INSTALL_OWNED" == 1 \]\][\s\S]*\[\[ ! -L "\$SHARED_NODE_MODULES" && -d "\$SHARED_NODE_MODULES" \]\][\s\S]*rm -rf -- "\$SHARED_NODE_MODULES"/,
  );
});

test('hermetic build fails closed unless the generated Prisma client matches the exact schema', async (t) => {
  const source = await readFile(guardedSource, 'utf8');
  assert.match(
    source,
    /PRISMA_SOURCE_SCHEMA="\$ROOT_DIR\/backend\/prisma\/schema\.prisma"[\s\S]*PRISMA_GENERATED_SCHEMA="\$ROOT_DIR\/backend\/node_modules\/\.prisma\/client\/schema\.prisma"/,
  );
  assert.match(
    source,
    /\[\[ -f "\$schema" && ! -L "\$schema" \]\][\s\S]*cp -- "\$PRISMA_SOURCE_SCHEMA" "\$PRISMA_CANONICAL_SOURCE"[\s\S]*cp -- "\$PRISMA_GENERATED_SCHEMA" "\$PRISMA_CANONICAL_GENERATED"[\s\S]*chmod 600 "\$PRISMA_CANONICAL_SOURCE" "\$PRISMA_CANONICAL_GENERATED"/,
  );
  assert.match(
    source,
    /prisma format --schema "\$PRISMA_CANONICAL_SOURCE"[\s\S]*prisma format --schema "\$PRISMA_CANONICAL_GENERATED"[\s\S]*verify-generated-prisma-client\.cjs"[\s\S]*"\$PRISMA_CANONICAL_SOURCE" "\$PRISMA_CANONICAL_GENERATED"/,
  );
  assert.ok(
    source.indexOf('verify-generated-prisma-client.cjs')
      < source.indexOf('echo "Release rehearsal: hermetic backend and frontend build"'),
    'the generated-client precondition must precede the TypeScript build',
  );
  assert.doesNotMatch(source, /npx[^\n]*prisma generate/);

  const root = await mkdtemp(path.join(os.tmpdir(), 'neryth-prisma-client-precondition-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const committed = path.join(root, 'committed.prisma');
  const generated = path.join(root, 'generated.prisma');
  const canonicalCommitted = path.join(root, 'canonical-committed.prisma');
  const canonicalGenerated = path.join(root, 'canonical-generated.prisma');
  await writeFile(committed, 'model Exact {\n  id   String @id\n}\n');
  await writeFile(generated, 'model Exact {\n  id String @id\n}\n');
  const committedBefore = await lstat(committed);
  const generatedBefore = await lstat(generated);
  const committedContent = await readFile(committed);
  const generatedContent = await readFile(generated);
  await cp(committed, canonicalCommitted);
  await cp(generated, canonicalGenerated);
  await chmod(canonicalCommitted, 0o600);
  await chmod(canonicalGenerated, 0o600);
  for (const schema of [canonicalCommitted, canonicalGenerated]) {
    const formatted = spawnSync('npx', ['--no-install', 'prisma', 'format', '--schema', schema], {
      cwd: path.join(repoRoot, 'backend'),
      env: { PATH: process.env.PATH, HOME: os.homedir(), TMPDIR: os.tmpdir() },
      encoding: 'utf8',
    });
    assert.equal(formatted.status, 0, formatted.stderr);
  }

  const matching = spawnSync(process.execPath, [prismaClientVerifier, canonicalCommitted, canonicalGenerated], { encoding: 'utf8' });
  assert.equal(matching.status, 0, matching.stderr);
  assert.match(matching.stdout, /^PRISMA_CLIENT_SCHEMA_MATCH sha256=[0-9a-f]{64}\n$/);
  assert.deepEqual(await readFile(committed), committedContent);
  assert.deepEqual(await readFile(generated), generatedContent);
  assert.equal((await lstat(committed)).mtimeMs, committedBefore.mtimeMs);
  assert.equal((await lstat(generated)).mtimeMs, generatedBefore.mtimeMs);
  assert.equal((await lstat(canonicalCommitted)).mode & 0o777, 0o600);
  assert.equal((await lstat(canonicalGenerated)).mode & 0o777, 0o600);

  await writeFile(canonicalGenerated, 'model Stale {\n  id String @id\n}\n');
  const stale = spawnSync(process.execPath, [prismaClientVerifier, canonicalCommitted, canonicalGenerated], { encoding: 'utf8' });
  assert.equal(stale.status, 1);
  assert.match(stale.stderr, /generated client schema is stale/);
});

test('release frontend artifact ignores every repository-local Vite env file', { timeout: 90_000 }, async (t) => {
  const frontendRoot = path.join(repoRoot, 'frontend');
  const isolatedRoot = await mkdtemp(path.join(os.tmpdir(), 'neryth-vite-env-probe-'));
  const isolatedFrontend = path.join(isolatedRoot, 'frontend');
  const isolatedShared = path.join(isolatedRoot, 'shared');
  const excludedRoots = [path.join(frontendRoot, 'node_modules'), path.join(frontendRoot, 'dist')];
  await cp(frontendRoot, isolatedFrontend, {
    recursive: true,
    filter: (source) => !excludedRoots.some((excluded) => source === excluded || source.startsWith(`${excluded}${path.sep}`)),
  });
  await cp(path.join(repoRoot, 'shared'), isolatedShared, { recursive: true });
  await symlink(path.join(frontendRoot, 'node_modules'), path.join(isolatedFrontend, 'node_modules'), 'dir');
  const envFiles = ['.env', '.env.local', '.env.production', '.env.production.local']
    .map((name) => path.join(isolatedFrontend, name));
  for (const file of envFiles) {
    try {
      await lstat(file);
      assert.fail(`Refusing to inspect or replace pre-existing ignored Vite env file: ${path.basename(file)}`);
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error;
    }
  }
  const envDir = path.join(isolatedRoot, 'vite-env');
  await mkdir(envDir);
  await chmod(envDir, 0o700);
  const marker = 'neryth-hostile-vite-env-marker';
  t.after(async () => {
    await rm(isolatedRoot, { recursive: true, force: true });
  });
  for (const [index, file] of envFiles.entries()) {
    await writeFile(file, `VITE_API_URL=https://${marker}-${index}.invalid/api\nVITE_REHEARSAL_SECRET=${marker}-${index}\n`, { mode: 0o600, flag: 'wx' });
  }
  const result = spawnSync('npm', ['run', 'build'], {
    cwd: isolatedFrontend,
    env: {
      PATH: process.env.PATH,
      HOME: os.homedir(),
      TMPDIR: os.tmpdir(),
      NERYTH_RELEASE_VITE_ENV_DIR: envDir,
      VITE_TURNSTILE_SITE_KEY: 'local-contract-key',
    },
    encoding: 'utf8',
    timeout: 75_000,
  });
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  const scan = spawnSync('rg', ['-F', '-l', marker, 'dist'], { cwd: isolatedFrontend, encoding: 'utf8' });
  assert.equal(scan.status, 1, `Hostile ignored Vite env data reached the artifact: ${scan.stdout}`);
});

test('focused facility flow stays bounded and service-worker routing is spec-scoped', async () => {
  const source = await readFile(selectedFacilityAssets, 'utf8');
  assert.match(source, /test\.step/);
  assert.match(source, /DEFERRED_DEADLINE_MS = 5_000/);
  assert.match(source, /test\.use\(\{ serviceWorkers: 'block' \}\)/);
  assert.match(source, /navigator\.serviceWorker\.controller === null/);
  assert.doesNotMatch(source, /getRegistrations\(|\.unregister\(/);
  assert.doesNotMatch(source, /await\s+[A-Za-z][A-Za-z0-9]*\.promise/);
  assert.doesNotMatch(source, /FACILITY_(FLOW_MARKER|SELECTOR_DIAGNOSTIC)/);
  const selectorHelper = source.slice(
    source.indexOf('async function openTopFacilitySelector'),
    source.indexOf('async function selectFacilityFromTopSelector'),
  );
  assert.match(selectorHelper, /expect\.poll/);
  for (const phase of ['facility-list', 'selector-hydration', 'selector-open']) {
    assert.match(selectorHelper, new RegExp(`test\\.step\\('open-selector:${phase}'`));
  }
  assert.match(selectorHelper, /awaitBounded\(page, guardedFacilitiesList\(page\), 'guarded-facilities-list'\)/);
  assert.match(selectorHelper, /aria-expanded.*false/s);
  assert.match(selectorHelper, /guardedFacilitiesList\(page\)/);
  assert.match(selectorHelper, /isSelectableFacility/);
  assert.doesNotMatch(selectorHelper, /knownAssignedFacilityNames|knownText/);
  assert.ok(
    selectorHelper.indexOf('guardedFacilitiesList(page)') < selectorHelper.indexOf('selector.click()'),
    'facility/principal readiness must be proven before the first selector click',
  );
  assert.match(selectorHelper, /await expect\(selector\)\.toBeEnabled\(\)/);
  assert.ok(
    selectorHelper.indexOf('await expect(selector).toBeEnabled()') < selectorHelper.indexOf('selector.click()'),
    'the hydrated selector must be actionable before the sole open click',
  );
  assert.equal((selectorHelper.match(/selector\.click\(\)/g) ?? []).length, 1);
  assert.doesNotMatch(selectorHelper, /for \(let attempt|setTimeout/);
  const terminologyHelper = source.slice(
    source.indexOf('async function expectAssetTerminology'),
    source.indexOf('function deferred'),
  );
  assert.equal((terminologyHelper.match(/expect\(/g) ?? []).length, 11);
  assert.equal((terminologyHelper.match(/Promise\.all\(/g) ?? []).length, 1);
  assert.match(terminologyHelper, /for \(const candidate of ASSET_TERMINOLOGY\)/);
  const terminologyFlow = source.slice(
    source.indexOf("test('uses selected-facility terminology"),
    source.indexOf("test('uses the top selector"),
  );
  assert.match(terminologyFlow, /test\.step\(`terminology: \$\{terminology\.facilityName\}`/);
  const reloadFlow = source.slice(
    source.indexOf("test('uses the top selector"),
    source.indexOf("test('keeps A cleared"),
  );
  for (const phase of ['initial-assets-default', 'assets-first-load', 'selector-close', 'normal-reload', 'cache-bypass-reload']) {
    assert.match(reloadFlow, new RegExp(`test\\.step\\('selected-facility:${phase}'`));
  }
  assert.doesNotMatch(reloadFlow, /goto\('\/dashboard'/);
  assert.match(reloadFlow, /selected-facility:initial-assets-default[\s\S]*goto\('\/assets', \{ waitUntil: 'domcontentloaded' \}\)/);
  assert.equal((reloadFlow.match(/awaitBounded\(/g) ?? []).length, 3);
  assert.match(reloadFlow, /reload\(\{ waitUntil: 'domcontentloaded' \}\)/);
  const configSource = await readFile(playwrightConfig, 'utf8');
  assert.match(configSource, /timeout:\s*30_000/);
  assert.doesNotMatch(configSource, /serviceWorkers:\s*['"]block['"]/);
  assert.match(guardedSource ? await readFile(guardedSource, 'utf8') : '', /--retries=0/);
});

test('CP4 onboarding dismissal handles both semantic Joyride dialog roles inside its portal', async () => {
  const source = await readFile(cp4HostileBrowser, 'utf8');
  const helper = source.slice(
    source.indexOf('async function dismissOnboardingTour'),
    source.indexOf('async function selectFacility'),
  );
  assert.match(helper, /#react-joyride-portal/);
  assert.match(helper, /\[role="dialog"\], \[role="alertdialog"\]/);
  assert.match(helper, /go to dashboard\|panele git/i);
  assert.match(helper, /assistant[\s\S]*toBeHidden/);
  assert.doesNotMatch(helper, /getByRole\('alertdialog'/);
  assert.doesNotMatch(helper, /waitForTimeout/);
});

test('CP4 manager acceptance exposes bounded semantic phase evidence', async () => {
  const source = await readFile(cp4HostileBrowser, 'utf8');
  const flow = source.slice(
    source.indexOf("test('manager reaches approval inbox"),
    source.indexOf("test('technician can submit"),
  );
  for (const phase of ['login', 'dashboard', 'tour', 'bell', 'panel', 'approval-link', 'navigation']) {
    assert.match(flow, new RegExp(`test\\.step\\('cp4-manager:${phase}'`));
  }
});

test('CP4 technician selects the fixture-owned inventory facility before creating a request', async () => {
  const source = await readFile(cp4HostileBrowser, 'utf8');
  const flow = source.slice(
    source.indexOf("test('technician can submit"),
    source.indexOf("test('requester cannot"),
  );
  assert.match(flow, /E2E_CP4_SLA_DISABLED_ID/);
  assert.match(flow, /selectFacility\(page, process\.env\.E2E_CP4_SLA_DISABLED_ID!\)/);
  assert.ok(
    flow.indexOf('selectFacility(page') < flow.indexOf("page.goto('/material-requests')"),
    'fixture-owned facility selection must precede the material-request inventory query',
  );
});

test('CP4 requester approval denial targets the fixture heading unambiguously', async () => {
  const source = await readFile(cp4HostileBrowser, 'utf8');
  const flow = source.slice(
    source.indexOf("test('requester cannot"),
    source.indexOf("test('manager records"),
  );
  assert.match(flow, /getByRole\('heading', \{ name: \/CP4 hostile-browser pending approval fixture\/i \}\)/);
  assert.doesNotMatch(flow, /getByRole\('heading'\)\)/);
});

test('CP4 fixed-stock receipt proves the authoritative destination and durable partial quantity', async () => {
  const source = await readFile(cp4HostileBrowser, 'utf8');
  const flow = source.slice(
    source.indexOf("test('manager records"),
    source.indexOf("test('capability direct"),
  );
  assert.match(flow, /detailResponse\.json\(\)/);
  assert.match(flow, /inventoryDisposition === 'STOCK'/);
  assert.match(flow, /inventoryItem\.id\)\.toBe\(stockLine\.inventoryItemId\)/);
  assert.match(flow, /fixedDestination[\s\S]*toContainText\(stockLine\.inventoryItem\.name\)/);
  assert.match(flow, /getByRole\('combobox'\)[\s\S]*toHaveCount\(0\)/);
  assert.match(flow, /receiptRequest\.postDataJSON\(\)/);
  assert.match(flow, /inventoryItemId: stockLine\.inventoryItemId/);
  assert.match(flow, /const \{ accessToken \} = await login\(page, managerUser!\)/);
  assert.match(flow, /await page\.reload\(\)[\s\S]*getByText\(\/partially received\|kısmi teslim\/i\)[\s\S]*page\.request\.get\(`\/api\/purchase-orders\/\$\{purchaseOrderId\}`/);
  assert.match(flow, /Authorization: `Bearer \$\{accessToken\}`/);
  assert.match(flow, /'Cache-Control': 'no-cache'/);
  assert.match(flow, /'X-Facility-ID': process\.env\.E2E_CP4_SLA_DISABLED_ID!/);
  assert.match(flow, /durableReadback\.json\(\)/);
  assert.doesNotMatch(flow, /durableDetailResponse\.json\(\)/);
  assert.doesNotMatch(flow.slice(flow.indexOf('await page.reload()')), /waitForResponse\(isPurchaseOrderDetailResponse\)/);
  assert.match(flow, /receivedQuantityDecimal\)\.toBe\(receiptQuantity\)/);
});

test('CP4 offline mutation captures a redacted native-event diagnostic without weakening assertions', async () => {
  const source = await readFile(cp4HostileBrowser, 'utf8');
  const flow = source.slice(
    source.indexOf("test('offline mutation"),
    source.indexOf("test('keyboard, semantic"),
  );
  const probeIndex = flow.indexOf('__cp4OfflineEventProbe');
  const offlineIndex = flow.indexOf('context.setOffline(true)');
  assert.ok(probeIndex > 0 && probeIndex < offlineIndex);
  assert.match(flow, /addEventListener\('offline',[\s\S]*once: true/);
  assert.match(flow, /offlineEventObserved/);
  assert.doesNotMatch(flow, /dispatchEvent\(new Event\('offline'\)\)/);
  assert.match(flow, /document\.querySelector\('main'\)/);
  assert.match(flow, /document\.querySelectorAll<HTMLElement>\('\[role="status"\]'\)[\s\S]*filter\(isVisible\)/);
  for (const field of [
    'path', 'navigatorOnline', 'readyState', 'mainCount', 'visibleStatuses',
    'createButton', 'globalOfflineBanner', 'routeHeading', 'offlineEventObserved',
  ]) {
    assert.match(flow, new RegExp(`${field}:`));
  }
  assert.match(flow, /const diagnosticMessage = `CP4 offline diagnostic: \$\{JSON\.stringify\(offlineDiagnostic\)\}`/);
  assert.match(flow, /expect\(domDiagnostic\.path, diagnosticMessage\)\.toBe\('\/material-requests'\)/);
  assert.match(flow, /expect\(domDiagnostic\.mainCount, diagnosticMessage\)\.toBe\(1\)/);
  assert.match(flow, /expect\(domDiagnostic\.navigatorOnline, diagnosticMessage\)\.toBe\(false\)/);
  assert.match(flow, /expect\(domDiagnostic\.routeHeading, diagnosticMessage\)\.toMatch\(\/material requests\|malzeme talepleri\/i\)/);
  assert.match(flow, /const hasOfflineNotice = domDiagnostic\.globalOfflineBanner\.visible/);
  assert.match(flow, /expect\(hasOfflineNotice, diagnosticMessage\)\.toBe\(true\)/);
  assert.match(flow, /const createMutationBlocked = domDiagnostic\.createButton\.count === 0/);
  assert.match(flow, /expect\(createMutationBlocked, diagnosticMessage\)\.toBe\(true\)/);
  assert.doesNotMatch(flow, /getByText\(\/offline/);
  assert.doesNotMatch(flow, /expect\.poll/);
  assert.doesNotMatch(flow, /document\.cookie|localStorage|sessionStorage|authorization|accessToken|refreshToken|innerHTML|outerHTML|location\.href/i);
});

test('CP4 network subscription has one pre-paint root owner with balanced cleanup', async () => {
  const appSource = await readFile(path.join(repoRoot, 'frontend/src/App.tsx'), 'utf8');
  const layoutSource = await readFile(path.join(repoRoot, 'frontend/src/components/Layout.tsx'), 'utf8');
  assert.match(appSource, /useLayoutEffect\(\(\) => useNetworkStore\.getState\(\)\.initialize\(\), \[\]\)/);
  assert.doesNotMatch(appSource, /useEffect\(\(\) => \{[\s\S]{0,120}useNetworkStore\.getState\(\)\.initialize\(\)/);
  assert.doesNotMatch(layoutSource, /useNetworkStore|\binitialize\(\)/);
});

test('CP4 responsive audit reuses one authenticated dashboard across named breakpoints', async () => {
  const source = await readFile(cp4HostileBrowser, 'utf8');
  const flow = source.slice(
    source.indexOf("test('keyboard, semantic links"),
    source.indexOf("test('notification dialog"),
  );
  const loopStart = flow.indexOf('for (const width');
  assert.ok(loopStart > 0);
  assert.equal((flow.match(/page\.goto\('\/dashboard'\)/g) ?? []).length, 1);
  assert.ok(flow.indexOf("page.goto('/dashboard')") < loopStart);
  assert.ok(flow.indexOf('dismissOnboardingTour(page)') < loopStart);
  assert.ok(flow.indexOf("expect(page.getByRole('main')).toBeVisible()") < loopStart);
  const loop = flow.slice(loopStart);
  assert.match(loop, /test\.step\(`cp4-responsive:\$\{width\}`/);
  assert.doesNotMatch(loop, /page\.goto|dismissOnboardingTour/);
  assert.match(
    loop,
    /emulateMedia[\s\S]*setViewportSize[\s\S]*document\.getAnimations\(\)[\s\S]*assertSemanticLinks[\s\S]*scanA11y/,
  );
});

test('accessibility route matrix reuses one authenticated browser session', async () => {
  const source = await readFile(path.join(repoRoot, 'tests/e2e/accessibility-core.spec.ts'), 'utf8');
  assert.match(source, /async function dismissAccessibilityOnboardingOverlay/);
  const flow = source.slice(
    source.indexOf("test('guarded browser axe scan"),
    source.indexOf('testInfo.snapshotSuffix'),
  );
  assert.match(flow, /let authenticated = false;/);
  assert.match(flow, /if \(contract\.route !== '\/login' && !authenticated\)/);
  assert.match(flow, /await dismissAccessibilityOnboardingOverlay\(page\)/);
  assert.match(flow, /authenticated = true;/);
  assert.ok(
    flow.indexOf('await dismissAccessibilityOnboardingOverlay(page)') < flow.indexOf('authenticated = true'),
    'the onboarding overlay must be dismissed before the authenticated route matrix starts',
  );
  assert.equal((flow.match(/await login\(page, TEST_USERS\.admin\)/g) ?? []).length, 1);
  assert.match(source, /button\[data-action="skip"\]/);
  assert.doesNotMatch(source, /portalButtons\.first\(\)|skip tour\|turu atla/);
  assert.match(source, /include\('#react-joyride-portal'\)/);
  assert.match(source, /onboarding axe incomplete/);
  assert.match(source, /onboarding axe violations/);
  assert.match(source, /waitForTimeout\(800\)/);
  assert.match(source, /await page\.reload\(\)/);
  assert.match(source, /not\.toBeVisible\(\)/);
  assert.match(flow, /page\.locator\('h1:not\(\.sr-only\)'\)\.first\(\)/);
  assert.doesNotMatch(flow, /page\.getByRole\('heading', \{ level: 1 \}\)\.first\(\)/);
});

test('facility cards do not expose a translucent text state to reduced-motion audits', async () => {
  const source = await readFile(path.join(repoRoot, 'frontend/src/pages/Facilities.tsx'), 'utf8');
  assert.match(source, /useReducedMotion/);
  assert.match(source, /const shouldReduceMotion = useReducedMotion\(\);/);
  assert.match(source, /initial=\{shouldReduceMotion \? false : \{ opacity: 0, y: 12 \}\}/);
  assert.match(source, /transition=\{shouldReduceMotion \? \{ duration: 0 \} : \{ delay: i \* 0\.05 \}\}/);
});

test('shared facility selector performs one semantic open action', async () => {
  const source = await readFile(e2eFixtures, 'utf8');
  const helper = source.slice(
    source.indexOf('export async function selectAuditFacility'),
    source.indexOf('export const test = base.extend'),
  );
  assert.match(helper, /getByTestId\('facility-switcher-trigger'\)/);
  assert.doesNotMatch(helper, /guardedFacilitiesList\(page\)/);
  assert.match(helper, /trigger\.getAttribute\('data-state'\)/);
  assert.match(helper, /text\?\.includes\('Audit '\)/);
  assert.match(helper, /expect\.poll/);
  assert.equal((helper.match(/trigger\.click\(\)/g) ?? []).length, 1);
  assert.doesNotMatch(helper, /for \(let attempt/);
  assert.doesNotMatch(helper, /waitForTimeout|force:\s*true/);
  assert.ok(helper.indexOf("state === 'closed'") < helper.indexOf('await trigger.click()'));
  assert.ok(helper.indexOf('expect.poll') < helper.indexOf('await trigger.click()'));
  assert.match(helper, /await expect\(listbox\)\.toBeVisible\(\{ timeout: 10_000 \}\)/);
  assert.match(helper, /toHaveAttribute\('data-state', 'open', \{ timeout: 10_000 \}\)/);
  assert.match(helper, /toHaveAttribute\('aria-expanded', 'true', \{ timeout: 10_000 \}\)/);
  assert.match(helper, /await expect\(option\)\.toBeVisible\(\{ timeout: 10_000 \}\)/);
  assert.match(helper, /toContainText\(fixtureName, \{ timeout: 10_000 \}\)/);
  assert.ok(helper.indexOf('await expect(listbox).toBeVisible') < helper.indexOf("toHaveAttribute('aria-expanded', 'true',"));
});

test('API management mutations stay on the authenticated browser cookie origin', async () => {
  const source = await readFile(apiWebhookAcceptance, 'utf8');
  assert.match(source, /const browserApi = `\$\{new URL\(page\.url\(\)\)\.origin\}\/api`/);
  for (const route of [
    /page\.request\.post\(`\$\{browserApi\}\/api-keys\/\$\{keyId\}\/rotate`/,
    /page\.request\.get\(`\$\{browserApi\}\/api-keys`/,
    /page\.request\.delete\(`\$\{browserApi\}\/api-keys\/\$\{keyId\}`/,
    /page\.request\.post\(`\$\{browserApi\}\/webhooks`/,
    /page\.request\.get\(`\$\{browserApi\}\/webhooks`/,
    /page\.request\.delete\(`\$\{browserApi\}\/webhooks\/\$\{subscriptionId\}`/,
  ]) assert.match(source, route);
  assert.doesNotMatch(source, /backendApiUrl\}\/api-keys|backendApiUrl\}\/webhooks/);
});

test('guarded tenant-access reader rejects missing tokens and unsafe backend targets at runtime', () => {
  const probe = `
const { guardedTenantAccessList } = require('./tests/e2e/fixtures.ts');
if (typeof guardedTenantAccessList !== 'function') {
  throw new Error('guardedTenantAccessList export is missing');
}
const baseEnvironment = {
  NODE_ENV: 'development',
  ALLOW_AUDIT_FIXTURE: 'NERYTH_DISPOSABLE_AUDIT',
  E2E_BASE_URL: 'http://127.0.0.1:4173',
  AUDIT_COMPANY_ID: 'codex-audit-runtime-reader',
  AUDIT_EMAIL_SUFFIX: 'runtime-reader',
  AUDIT_RUN_NONCE: 'a'.repeat(64),
  AUDIT_DB_FINGERPRINT: 'b'.repeat(64),
  E2E_ADMIN_EMAIL: 'audit.admin.runtime-reader@neryth.test',
  E2E_ORGANIZATION: 'codex-audit-runtime-reader',
  SENDGRID_INVITATION_SMTP_ENABLED: 'false',
  SENDGRID_EVENT_WEBHOOK_ENABLED: 'false',
  EMAIL_DELIVERY_WEBHOOK_ENABLED: 'false',
  AUDIT_ATTESTATION_URL: 'http://127.0.0.1:4174/attest',
  AUDIT_BACKEND_API_URL: 'http://127.0.0.1:4173/api',
};
const page = {
  request: { get: async () => { throw new Error('request must not run'); } },
};
async function rejected(overrides) {
  Object.assign(process.env, baseEnvironment, overrides);
  try {
    await guardedTenantAccessList(page);
    return 'accepted';
  } catch (error) {
    return error instanceof Error ? error.message : 'non-error rejection';
  }
}
(async () => {
  const result = {
    missingToken: await rejected({}),
    remoteHost: await rejected({ AUDIT_BACKEND_API_URL: 'http://example.test/api' }),
    wrongPath: await rejected({ AUDIT_BACKEND_API_URL: 'http://127.0.0.1:4173/api/tenant-access' }),
  };
  process.stdout.write(JSON.stringify(result));
})().catch(() => { process.exitCode = 1; });
`;
  const runner = path.join(repoRoot, 'backend/node_modules/.bin/ts-node');
  const result = spawnSync(runner, [
    '--transpile-only',
    '--compiler-options',
    JSON.stringify({ module: 'commonjs', moduleResolution: 'node', esModuleInterop: true }),
    '-e',
    probe,
  ], {
    cwd: repoRoot,
    env: { PATH: process.env.PATH, HOME: os.homedir() },
    encoding: 'utf8',
  });
  assert.equal(result.status, 0, result.stderr);
  const observed = JSON.parse(result.stdout);
  assert.match(observed.missingToken, /this page's attested login-response token/);
  assert.match(observed.remoteHost, /refused an unowned or provider-enabled runtime/);
  assert.match(observed.wrongPath, /refused an unowned or provider-enabled runtime/);
});

test('guarded tenant-access reader confines the bearer token to one exact request without leakage', async () => {
  const source = await readFile(e2eFixtures, 'utf8');
  assert.match(source, /const guardedPageAccessTokens = new WeakMap<Page, string>\(\)/);
  assert.match(source, /guardedPageAccessTokens\.set\(page, accessToken\)/);
  assert.match(source, /guardedPageAccessTokens\.delete\(page\)/);
  assert.match(source, /page\.request\.get\(`\$\{environment\.backendApiUrl\}\/tenant-access`,\s*\{\s*headers:/s);
  assert.match(source, /Authorization: `Bearer \$\{accessToken\}`/);
  assert.doesNotMatch(source, /setExtraHTTPHeaders/);
  assert.doesNotMatch(source, /console\.(?:log|info|warn|error|debug)\([^)]*accessToken/s);
  assert.doesNotMatch(source, /return\s+accessToken/);
  assert.match(source, /guardedFacilitiesList[\s\S]*page\.request\.get\(`\$\{environment\.backendApiUrl\}\/facilities`/);
});

test('real login cache waits for authenticated persisted principal without storing bearer tokens', async () => {
  const source = await readFile(e2eFixtures, 'utf8');
  const uncachedLogin = source.slice(
    source.indexOf('await installGuardedReleaseTurnstile(page)'),
    source.indexOf('export async function selectAuditFacility'),
  );
  assert.match(source, /readPersistedAuthenticatedPrincipal/);
  assert.match(source, /page\.goto\('\/dashboard', \{ waitUntil: 'domcontentloaded', timeout: 10_000 \}\)/);
  assert.match(source, /isAuthenticated[\s\S]*state\.user\?\.id[\s\S]*state\.user\?\.companyId/);
  assert.match(source, /['"]token['"][\s\S]*['"]refreshToken['"]/);
  assert.ok(
    uncachedLogin.indexOf('toHaveURL') < uncachedLogin.indexOf('readPersistedAuthenticatedPrincipal'),
    'post-login navigation must complete before persisted auth is snapshotted',
  );
  assert.ok(
    uncachedLogin.indexOf('readPersistedAuthenticatedPrincipal') < uncachedLogin.indexOf('cachedSessions.set'),
    'validated persisted auth must be captured before the session is cached',
  );
});

test('login fixture suppresses the principal greeting without spending the test timeout budget', async () => {
  const source = await readFile(e2eFixtures, 'utf8');
  const loginFlow = source.slice(
    source.indexOf('export async function login'),
    source.indexOf('export async function selectAuditFacility'),
  );
  assert.match(source, /postLoginGreetingStorageKey[\s\S]*assistant-greeting:shown/);
  assert.match(source, /window\.sessionStorage\.setItem\(key, JSON\.stringify\(true\)\)/);
  assert.match(loginFlow, /greetingKey: postLoginGreetingStorageKey\(cached\.principal\)/);
  assert.ok(
    loginFlow.indexOf('suppressPostLoginGreeting(page, principal as AuthenticatedPrincipal)')
      < loginFlow.lastIndexOf('toHaveURL'),
    'the fresh principal-scoped marker must be written before waiting for routed UI',
  );
  assert.doesNotMatch(loginFlow, /greeting\.waitFor|timeout:\s*1_500/);
});

test('full login acceptance uses the same attested login preparation as cached fixtures', async () => {
  const fixtureSource = await readFile(e2eFixtures, 'utf8');
  const acceptanceSource = await readFile(loginAcceptance, 'utf8');
  assert.match(fixtureSource, /export async function prepareLoginPage[\s\S]*installGuardedReleaseTurnstile\(page\)[\s\S]*page\.goto\('\/login'\)/);
  assert.match(fixtureSource, /export async function login[\s\S]*prepareLoginPage\(page\)/);
  assert.match(fixtureSource, /expect\(identifier\)\.toBeVisible\(\{ timeout: 10_000 \}\)/);
  assert.match(fixtureSource, /expect\(password\)\.toBeVisible\(\{ timeout: 10_000 \}\)/);
  assert.match(fixtureSource, /expect\(submit\)\.toBeEnabled\(\{ timeout: 10_000 \}\)/);
  assert.match(acceptanceSource, /await login\(page, TEST_USERS\.admin\)/);
  assert.match(acceptanceSource, /invalid credentials[\s\S]*await prepareLoginPage\(page\)/i);
});

test('focused invitation acceptance leaves browser bodies untouched and reads durable state twice', async () => {
  const source = await readFile(personnelInvitationDelivery, 'utf8');
  assert.match(source, /test\.use\(\{ serviceWorkers: 'block' \}\)/);
  assert.match(source, /navigator\.serviceWorker\.controller === null/);
  assert.doesNotMatch(source, /createResponse\.(?:json|text|body)\(\)/);
  assert.doesNotMatch(source, /listResponse\.(?:json|text|body)\(\)/);
  assert.equal((source.match(/guardedTenantAccessList\(loggedInAdmin\)/g) ?? []).length, 2);
  assert.equal((source.match(/guardedListResponse\.json\(\)/g) ?? []).length, 1);
  assert.equal((source.match(/guardedReloadResponse\.json\(\)/g) ?? []).length, 1);
  assert.match(source, /outboxId: durableOutboxId/);

  const scoped = spawnSync('rg', [
    '-l',
    "test\\.use\\(\\{ serviceWorkers: 'block' \\}\\)",
    'tests/e2e',
  ], { cwd: repoRoot, encoding: 'utf8' });
  assert.equal(scoped.status, 0, scoped.stderr);
  assert.deepEqual(scoped.stdout.trim().split('\n').sort(), [
    'tests/e2e/08-selected-facility-assets.spec.ts',
    'tests/e2e/09-personnel-invitation-delivery.spec.ts',
    'tests/e2e/procurement-lifecycle.spec.ts',
    'tests/e2e/work-execution-lifecycle.spec.ts',
  ]);
});

test('machine-readable verifier synthetic adversarial matrix passes', () => {
  const result = spawnSync(process.execPath, [verifier, '--self-test'], { encoding: 'utf8' });
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  assert.match(result.stdout, /SELF_TEST PASS/);
});
