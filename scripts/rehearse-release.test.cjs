const assert = require('node:assert/strict');
const { chmod, cp, lstat, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const test = require('node:test');

const repoRoot = path.resolve(__dirname, '..');
const ts = require(path.join(repoRoot, 'backend/node_modules/typescript'));
const rehearsalSource = path.join(repoRoot, 'scripts/rehearse-release.sh');
const guardedSource = path.join(repoRoot, 'scripts/run-guarded-predeploy-acceptance.sh');
const releaseFixtureSource = path.join(repoRoot, 'backend/prisma/user-testing-fixture.ts');
const purchaseOrderCancelReceiptGate = path.join(repoRoot, 'backend/src/__tests__/integration/purchase-order-cancel-receipt.postgres.test.ts');
const materialRequestReceiptGate = path.join(repoRoot, 'backend/src/__tests__/integration/material-request-po-receipt.postgres.test.ts');
const partUpdateGate = path.join(repoRoot, 'backend/src/__tests__/integration/part-update.postgres.test.ts');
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
const agentsGuide = path.join(repoRoot, 'AGENTS.md');
const backendPackage = path.join(repoRoot, 'backend/package.json');
const sessionBoundLayout = path.join(repoRoot, 'frontend/src/components/SessionBoundLayout.tsx');
const authorizationPrincipal = path.join(repoRoot, 'frontend/src/services/authorizationPrincipal.ts');
const capabilitiesHook = path.join(repoRoot, 'frontend/src/hooks/useCapabilities.ts');
const secureSignOutHook = path.join(repoRoot, 'frontend/src/hooks/useSecureSignOut.ts');
const verifier = path.join(repoRoot, 'scripts/verify-playwright-release-results.cjs');
const releaseSuiteManifest = path.join(repoRoot, 'tests/e2e/release-suite-manifest.json');
const aiRagReleaseGate = path.join(repoRoot, 'backend/src/__tests__/integration/ai-rag-release-gate.test.ts');
const AI_RAG_SUITE_TITLE = 'AI/RAG real pgvector release gate (opt-in)';
const tenantRestIsolationGate = path.join(repoRoot, 'backend/src/__tests__/integration/tenant-rest-isolation.postgres.test.ts');
const TENANT_REST_ISOLATION_SUITE_TITLE = 'tenant/facility hostile REST isolation against disposable PostgreSQL (opt-in)';
const passwordResetDatabaseHelper = path.join(repoRoot, 'scripts/guarded-password-reset-db.cjs');
const passwordResetPhaseRunner = path.join(repoRoot, 'scripts/guarded-password-reset-phase.cjs');
const guardedNetworkPreload = path.join(repoRoot, 'scripts/guarded-loopback-connect-only.cjs');
const {
  assertAbsentIdentity: assertPasswordResetIdentityAbsent,
  assertContainerIdentity: assertPasswordResetContainerIdentity,
  assertDroppableIdentity: assertPasswordResetDroppableIdentity,
  expectedComment: expectedPasswordResetComment,
  readRecord: readPasswordResetRecord,
} = require(passwordResetDatabaseHelper);
const SHA = 'a'.repeat(40);
const HEAD_SHA = spawnSync('git', ['-C', repoRoot, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).stdout.trim();

const VITEST_FACTORY_MODIFIERS = new Set(['each', 'skipIf', 'runIf']);

async function regularFilesUnder(root) {
  const files = [];
  for (const entry of await readdir(root, { withFileTypes: true })) {
    const pathname = path.join(root, entry.name);
    if (entry.isDirectory()) files.push(...await regularFilesUnder(pathname));
    else if (entry.isFile()) files.push(pathname);
    else throw new Error(`Refusing unsupported scan entry: ${pathname}`);
  }
  return files;
}

function vitestApiRoot(expression) {
  if (ts.isIdentifier(expression)) return expression.text;
  if (ts.isPropertyAccessExpression(expression)) return vitestApiRoot(expression.expression);
  if (ts.isCallExpression(expression)) return vitestApiRoot(expression.expression);
  return null;
}

function isVitestInvocation(call, api) {
  return isVitestInvocationFromNames(call, new Set([api]));
}

function isVitestInvocationFromNames(call, apiNames) {
  if (!ts.isCallExpression(call) || !apiNames.has(vitestApiRoot(call.expression))) return false;
  if (ts.isCallExpression(call.expression)) return true;
  return !(
    ts.isPropertyAccessExpression(call.expression)
      && VITEST_FACTORY_MODIFIERS.has(call.expression.name.text)
  );
}

function expressionResolvesToVitestApi(expression, apiNames) {
  if (ts.isParenthesizedExpression(expression)) return expressionResolvesToVitestApi(expression.expression, apiNames);
  if (ts.isConditionalExpression(expression)) {
    return expressionResolvesToVitestApi(expression.whenTrue, apiNames)
      && expressionResolvesToVitestApi(expression.whenFalse, apiNames);
  }
  return apiNames.has(vitestApiRoot(expression));
}

function collectDescribeAliases(sourceFile) {
  const aliases = new Set(['describe']);
  let changed = true;
  while (changed) {
    changed = false;
    const visit = (node) => {
      if (
        ts.isVariableDeclaration(node)
          && ts.isIdentifier(node.name)
          && node.initializer
          && !aliases.has(node.name.text)
          && expressionResolvesToVitestApi(node.initializer, aliases)
      ) {
        aliases.add(node.name.text);
        changed = true;
      }
      ts.forEachChild(node, visit);
    };
    visit(sourceFile);
  }
  return aliases;
}

function sourceLocation(sourceFile, node) {
  const position = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile));
  return `${position.line + 1}:${position.character + 1}`;
}

function staticVitestTitle(node, sourceFile, label) {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
    assert.ok(node.text.length > 0, `${label} title must not be empty at ${sourceLocation(sourceFile, node)}.`);
    return node.text;
  }
  throw new Error(`${label} title must be a static string literal at ${sourceLocation(sourceFile, node)}.`);
}

function suiteBody(call, sourceFile, label) {
  const callback = call.arguments[1];
  assert.ok(
    callback && (ts.isArrowFunction(callback) || ts.isFunctionExpression(callback)) && ts.isBlock(callback.body),
    `${label} must have a block callback at ${sourceLocation(sourceFile, call)}.`,
  );
  return callback.body;
}

function extractVitestTitlePaths(source, targetSuiteTitle) {
  const sourceFile = ts.createSourceFile(
    'ai-rag-release-gate.test.ts',
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
  let targetSuite = null;
  const describeAliases = collectDescribeAliases(sourceFile);

  const findTargetSuite = (node) => {
    if (ts.isCallExpression(node) && isVitestInvocationFromNames(node, describeAliases) && node.arguments.length > 0) {
      const title = node.arguments[0];
      if ((ts.isStringLiteral(title) || ts.isNoSubstitutionTemplateLiteral(title)) && title.text === targetSuiteTitle) {
        assert.equal(targetSuite, null, `Target describe suite is duplicated: ${targetSuiteTitle}.`);
        targetSuite = node;
      }
    }
    ts.forEachChild(node, findTargetSuite);
  };
  findTargetSuite(sourceFile);
  assert.ok(targetSuite, `Target describe suite is missing: ${targetSuiteTitle}.`);

  const titles = [];
  const collect = (node, suitePath) => {
    if (ts.isCallExpression(node) && isVitestInvocationFromNames(node, describeAliases)) {
      assert.ok(node.arguments.length > 0, `Nested describe is missing a title at ${sourceLocation(sourceFile, node)}.`);
      const nestedTitle = staticVitestTitle(node.arguments[0], sourceFile, 'Nested describe');
      const nestedBody = suiteBody(node, sourceFile, 'Nested describe');
      ts.forEachChild(nestedBody, (child) => collect(child, [...suitePath, nestedTitle]));
      return;
    }
    if (ts.isCallExpression(node) && (isVitestInvocation(node, 'it') || isVitestInvocation(node, 'test'))) {
      assert.ok(node.arguments.length > 0, `Vitest test is missing a title at ${sourceLocation(sourceFile, node)}.`);
      const title = staticVitestTitle(node.arguments[0], sourceFile, 'Vitest test');
      titles.push([...suitePath, title].join(' > '));
      return;
    }
    if (ts.isFunctionLike(node)) return;
    ts.forEachChild(node, (child) => collect(child, suitePath));
  };

  const body = suiteBody(targetSuite, sourceFile, 'Target describe suite');
  ts.forEachChild(body, (child) => collect(child, [targetSuiteTitle]));
  assert.ok(titles.length > 0, `Target describe suite has no collected Vitest tests: ${targetSuiteTitle}.`);
  return titles;
}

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
      E2E_GUARDED_TURNSTILE_TOKEN: turnstileToken,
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
  assert.deepEqual(JSON.parse(result.stdout), {
    releaseProfile: {
      schemaVersion: 1,
      backendPort: Number(value.environment.GUARDED_BACKEND_PORT),
      generalRateLimitMax: 10_000,
    },
    accepted: { status: 200, body: { success: true, hostname: '127.0.0.1', action: 'user-login' } },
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

test('guarded launcher source keeps one owned lifecycle and production artifact contract', async () => {
  const source = await readFile(guardedSource, 'utf8');
  const fixtureSource = await readFile(releaseFixtureSource, 'utf8');
  const purchaseOrderGateSource = await readFile(purchaseOrderCancelReceiptGate, 'utf8');
  const materialRequestGateSource = await readFile(materialRequestReceiptGate, 'utf8');
  const partUpdateGateSource = await readFile(partUpdateGate, 'utf8');
  const publicSource = await readFile(rehearsalSource, 'utf8');
  assert.match(publicSource, /exec env -i[\s\S]*run-guarded-predeploy-acceptance\.sh/);
  assert.match(source, /^umask 077$/m);
  assert.ok(
    source.indexOf('umask 077') < source.indexOf('mktemp -d'),
    'the restrictive umask must be active before the release run directory is created',
  );
  assert.match(source, /mktemp -d/);
  assert.match(source, /chmod 700/);
  assert.match(source, /stat -c '%a' "\$RUN_DIR"/);
  assert.match(source, /stat -f '%Lp' "\$RUN_DIR"/);
  assert.ok(
    source.indexOf("stat -c '%a'") < source.indexOf("stat -f '%Lp'"),
    'GNU stat must be attempted before the BSD fallback',
  );
  assert.match(source, /Unable to verify release run directory mode/);
  assert.match(source, /trap cleanup EXIT/);
  assert.match(source, /NODE_ENV=production/);
  assert.match(source, /env -i/);
  assert.match(source, /backend\/dist\/index\.js/);
  assert.match(source, /EMAIL_FROM="Neryth Release Rehearsal <rehearsal@neryth\.test>"/);
  assert.match(source, /CUTOVER_WRITE_MODE=enabled CUTOVER_CONTROL_PLANE_COMMISSIONING=false/);
  assert.match(source, /STORAGE_PROVIDER=s3 S3_BUCKET=neryth-release-app S3_REGION=local/);
  assert.match(source, /S3_ENDPOINT=https:\/\/127\.0\.0\.1:1/);
  assert.match(source, /B2_BUCKET=neryth-release-backup/);
  assert.match(source, /SIGNED_URL_SECRET="\$REHEARSAL_SIGNED_URL_SECRET" SECRET_ENCRYPTION_KEY="\$REHEARSAL_SECRET_ENCRYPTION_KEY" SMTP_PASS="\$REHEARSAL_SMTP_PASS"/);
  assert.match(source, /E2E_ORGANIZATION="\$AUDIT_COMPANY_ID"/);
  assert.doesNotMatch(source, /ts-node\/register|npm run dev -- --host/);
  assert.match(source, /TERM_GRACE_SECONDS/);
  assert.match(source, /kill -KILL/);
  assert.match(source, /verify-zero/);
  assert.match(source, /status --porcelain --untracked-files=all/);
  assert.match(source, /restart_attested_backend[\s\S]*terminate_attested_pid[\s\S]*start_backend/);
  assert.match(source, /if \[\[ "\$SUITE" == focused \|\| "\$SUITE" == all \]\][\s\S]*run_playwright_phase focused[\s\S]*reset_fixture[\s\S]*restart_attested_backend[\s\S]*run_playwright_phase full/);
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
  assert.match(source, /record_cleanup_failure\(\)[\s\S]*cleanup_failures=/);
  assert.match(source, /GUARDED_CLEANUP_FAILED[^\n]*steps=%s global_zero=%s/);
  assert.match(fixtureSource, /console\.log\(JSON\.stringify\(counts\)\);[\s\S]*Disposable release database is not globally empty\./);
  assert.doesNotMatch(fixtureSource, /Disposable release database is not globally empty:.*JSON\.stringify/);
  assert.match(purchaseOrderGateSource, /const ownedCompanyIds = new Set\(\[companyId\]\)/);
  assert.match(purchaseOrderGateSource, /afterAll\([\s\S]*?\$transaction[\s\S]*?notificationOutbox\.deleteMany[\s\S]*?company\.deleteMany/);
  assert.match(materialRequestGateSource, /afterAll\([\s\S]*?\$transaction[\s\S]*?stockMovement\.deleteMany[\s\S]*?company\.delete/);
  assert.doesNotMatch(materialRequestGateSource, /company\.delete\([^;]+\.catch\(/);
  assert.doesNotMatch(partUpdateGateSource, /company\.delete\([^;]+\.catch\(/);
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
  assert.match(source, /ACTIVE_LOAD_PROFILE=release-100vu[\s\S]*reset_fixture[\s\S]*restart_attested_backend[\s\S]*run_release_load_phase/);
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
  const markerFiles = [];
  for (const file of await regularFilesUnder(path.join(isolatedFrontend, 'dist'))) {
    if ((await readFile(file)).includes(marker)) markerFiles.push(path.relative(isolatedFrontend, file));
  }
  assert.deepEqual(markerFiles, [], `Hostile ignored Vite env data reached the artifact: ${markerFiles.join(', ')}`);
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
  for (const phase of ['facility-list', 'selector-open']) {
    assert.match(selectorHelper, new RegExp(`test\\.step\\('open-selector:${phase}'`));
  }
  assert.doesNotMatch(selectorHelper, /selector-hydration|expect\.poll/);
  assert.match(selectorHelper, /awaitBounded\(page, guardedFacilitiesList\(page\), 'guarded-facilities-list'\)/);
  assert.match(selectorHelper, /aria-expanded.*true/s);
  assert.match(selectorHelper, /guardedFacilitiesList\(page\)/);
  assert.match(selectorHelper, /isSelectableFacility/);
  assert.doesNotMatch(selectorHelper, /knownAssignedFacilityNames|knownText/);
  assert.ok(
    selectorHelper.indexOf('guardedFacilitiesList(page)') < selectorHelper.indexOf('selector.click()'),
    'the real facility contract must be proven before the first selector click',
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

test('CP4 onboarding dismissal waits for dashboard mount and leaves an uncovered painted page', async () => {
  const source = await readFile(e2eFixtures, 'utf8');
  const sourceFile = ts.createSourceFile(
    'fixtures.ts',
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
  const helperDeclarations = [];
  const findHelper = (node) => {
    if (ts.isFunctionDeclaration(node) && node.name?.text === 'dismissOnboardingTour') {
      helperDeclarations.push(node);
    }
    ts.forEachChild(node, findHelper);
  };
  findHelper(sourceFile);
  assert.equal(helperDeclarations.length, 1, 'dismissOnboardingTour must have one function declaration.');
  const helperDeclaration = helperDeclarations[0];
  assert.ok(helperDeclaration.body, 'dismissOnboardingTour must have a block body.');
  const helper = helperDeclaration.getText(sourceFile);

  assert.match(helper, /#react-joyride-portal/);
  assert.match(helper, /\[role="dialog"\], \[role="alertdialog"\]/);
  assert.match(helper, /go to dashboard\|panele git/i);
  assert.doesNotMatch(helper, /getByRole\('alertdialog'/);
  assert.doesNotMatch(helper, /waitForTimeout/);
  assert.doesNotMatch(helper, /assistant\.isVisible/);

  const property = (object, name) => {
    assert.ok(ts.isObjectLiteralExpression(object));
    const assignment = object.properties.find(
      (candidate) => ts.isPropertyAssignment(candidate) && candidate.name.getText(sourceFile) === name,
    );
    assert.ok(assignment && ts.isPropertyAssignment(assignment), `missing ${name} property`);
    return assignment.initializer;
  };
  const numericValue = (node) => {
    assert.ok(ts.isNumericLiteral(node));
    return Number(node.getText(sourceFile).replaceAll('_', ''));
  };
  const awaitedCall = (statement) => {
    assert.ok(ts.isExpressionStatement(statement) && ts.isAwaitExpression(statement.expression));
    assert.ok(ts.isCallExpression(statement.expression.expression));
    return statement.expression.expression;
  };
  const methodName = (call) => {
    assert.ok(ts.isPropertyAccessExpression(call.expression));
    return call.expression.name.text;
  };
  const declarations = helperDeclaration.body.statements
    .filter(ts.isVariableStatement)
    .flatMap((statement) => [...statement.declarationList.declarations]);

  const dashboardDeclaration = declarations.find(
    (declaration) => ts.isIdentifier(declaration.name) && declaration.name.text === 'dashboardContent',
  );
  assert.ok(dashboardDeclaration?.initializer && ts.isCallExpression(dashboardDeclaration.initializer));
  assert.equal(dashboardDeclaration.initializer.expression.getText(sourceFile), 'page.locator');
  assert.ok(ts.isStringLiteral(dashboardDeclaration.initializer.arguments[0]));
  assert.equal(dashboardDeclaration.initializer.arguments[0].text, 'main [data-tour="dashboard-header"]');
  const dashboardWaitIndex = helperDeclaration.body.statements.findIndex((statement) => (
    ts.isExpressionStatement(statement)
    && ts.isAwaitExpression(statement.expression)
    && statement.expression.expression.getText(sourceFile).startsWith('dashboardContent.waitFor(')
  ));
  assert.ok(dashboardWaitIndex >= 0, 'dashboard content readiness must be awaited directly');
  const dashboardWait = awaitedCall(helperDeclaration.body.statements[dashboardWaitIndex]);
  assert.equal(methodName(dashboardWait), 'waitFor');
  assert.ok(ts.isStringLiteral(property(dashboardWait.arguments[0], 'state')));
  assert.equal(property(dashboardWait.arguments[0], 'state').text, 'visible');
  assert.equal(numericValue(property(dashboardWait.arguments[0], 'timeout')), 10_000);

  const assistantDeclaration = declarations
    .find((declaration) => ts.isIdentifier(declaration.name) && declaration.name.text === 'assistant');
  assert.ok(assistantDeclaration?.initializer && ts.isCallExpression(assistantDeclaration.initializer));
  assert.ok(ts.isPropertyAccessExpression(assistantDeclaration.initializer.expression));
  assert.equal(assistantDeclaration.initializer.expression.expression.getText(sourceFile), 'page');
  assert.equal(assistantDeclaration.initializer.expression.name.text, 'locator');
  assert.equal(assistantDeclaration.initializer.arguments.length, 1);
  assert.ok(ts.isStringLiteral(assistantDeclaration.initializer.arguments[0]));
  assert.equal(
    assistantDeclaration.initializer.arguments[0].text,
    '[role="dialog"][aria-labelledby="personal-assistant-title"]',
  );

  const assistantProbeIndex = helperDeclaration.body.statements.findIndex(
    (statement) => ts.isTryStatement(statement)
      && /assistant\.waitFor/.test(statement.tryBlock.getText(sourceFile)),
  );
  assert.ok(assistantProbeIndex > dashboardWaitIndex, 'assistant probe must follow dashboard readiness');
  const assistantProbe = helperDeclaration.body.statements[assistantProbeIndex];
  assert.ok(ts.isTryStatement(assistantProbe));
  assert.equal(assistantProbe.tryBlock.statements.length, 2);
  const assistantVisibleWait = awaitedCall(assistantProbe.tryBlock.statements[0]);
  assert.equal(assistantVisibleWait.expression.expression.getText(sourceFile), 'assistant');
  assert.equal(methodName(assistantVisibleWait), 'waitFor');
  assert.ok(ts.isStringLiteral(property(assistantVisibleWait.arguments[0], 'state')));
  assert.equal(property(assistantVisibleWait.arguments[0], 'state').text, 'visible');
  assert.equal(numericValue(property(assistantVisibleWait.arguments[0], 'timeout')), 3_000);
  assert.equal(assistantProbe.tryBlock.statements[1].getText(sourceFile), 'assistantVisible = true;');
  assert.ok(assistantProbe.catchClause);
  assert.equal(assistantProbe.catchClause.block.statements.length, 1);
  assert.equal(assistantProbe.catchClause.block.statements[0].getText(sourceFile), 'assistantVisible = false;');

  const assistantLifecycleIndex = helperDeclaration.body.statements.findIndex(
    (statement) => ts.isIfStatement(statement)
      && statement.expression.getText(sourceFile) === 'assistantVisible',
  );
  assert.ok(assistantLifecycleIndex > assistantProbeIndex);
  const assistantLifecycle = helperDeclaration.body.statements[assistantLifecycleIndex];
  assert.ok(ts.isIfStatement(assistantLifecycle));
  assert.ok(ts.isBlock(assistantLifecycle.thenStatement));
  const lifecycleCalls = assistantLifecycle.thenStatement.statements.map(awaitedCall);
  assert.deepEqual(
    lifecycleCalls.map(methodName),
    ['click', 'toBeHidden', 'waitFor'],
    'visible assistant lifecycle must stay click -> hidden -> detached',
  );

  const hiddenCall = lifecycleCalls[1];
  assert.equal(numericValue(property(hiddenCall.arguments[0], 'timeout')), 3_000);

  const detachedCall = lifecycleCalls[2];
  assert.equal(detachedCall.expression.expression.getText(sourceFile), 'assistant');
  assert.ok(ts.isStringLiteral(property(detachedCall.arguments[0], 'state')));
  assert.equal(property(detachedCall.arguments[0], 'state').text, 'detached');
  assert.equal(numericValue(property(detachedCall.arguments[0], 'timeout')), 3_000);

  const topLevelAwaitedCalls = helperDeclaration.body.statements
    .map((statement, index) => ({ statement, index }))
    .filter(({ statement }) => ts.isExpressionStatement(statement) && ts.isAwaitExpression(statement.expression))
    .map(({ statement, index }) => ({ call: awaitedCall(statement), index }));
  const fontReadyEntry = topLevelAwaitedCalls.find(
    ({ call }) => call.expression.getText(sourceFile) === 'page.waitForFunction',
  );
  assert.ok(fontReadyEntry && fontReadyEntry.index > assistantLifecycleIndex);
  const fontReadyCall = fontReadyEntry.call;
  assert.equal(fontReadyCall.expression.expression.getText(sourceFile), 'page');
  assert.equal(fontReadyCall.arguments.length, 3);
  assert.ok(ts.isArrowFunction(fontReadyCall.arguments[0]));
  const fontPredicate = fontReadyCall.arguments[0].body;
  assert.ok(ts.isBlock(fontPredicate));
  assert.equal(fontPredicate.statements.length, 2);
  const fontReadyStatement = fontPredicate.statements[0];
  assert.ok(ts.isExpressionStatement(fontReadyStatement));
  assert.ok(ts.isAwaitExpression(fontReadyStatement.expression));
  assert.equal(fontReadyStatement.expression.expression.getText(sourceFile), 'document.fonts.ready');
  const fontStatusStatement = fontPredicate.statements[1];
  assert.ok(ts.isReturnStatement(fontStatusStatement));
  assert.ok(fontStatusStatement.expression && ts.isBinaryExpression(fontStatusStatement.expression));
  assert.equal(fontStatusStatement.expression.left.getText(sourceFile), 'document.fonts.status');
  assert.equal(fontStatusStatement.expression.operatorToken.kind, ts.SyntaxKind.EqualsEqualsEqualsToken);
  assert.ok(ts.isStringLiteral(fontStatusStatement.expression.right));
  assert.equal(fontStatusStatement.expression.right.text, 'loaded');
  assert.ok(ts.isIdentifier(fontReadyCall.arguments[1]));
  assert.equal(fontReadyCall.arguments[1].text, 'undefined');
  assert.equal(numericValue(property(fontReadyCall.arguments[2], 'timeout')), 3_000);

  const paintEntry = topLevelAwaitedCalls.find(
    ({ call }) => call.expression.getText(sourceFile) === 'page.evaluate',
  );
  assert.ok(paintEntry && paintEntry.index > fontReadyEntry.index);
  const paintCall = paintEntry.call;
  assert.equal(paintCall.expression.expression.getText(sourceFile), 'page');
  assert.equal(paintCall.arguments.length, 1);
  assert.ok(ts.isArrowFunction(paintCall.arguments[0]) && ts.isBlock(paintCall.arguments[0].body));
  const animationFrameCalls = [];
  const resolveCalls = [];
  const collectPaintCalls = (node) => {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
      if (node.expression.text === 'requestAnimationFrame') animationFrameCalls.push(node);
      if (node.expression.text === 'resolve') resolveCalls.push(node);
    }
    ts.forEachChild(node, collectPaintCalls);
  };
  collectPaintCalls(paintCall.arguments[0].body);
  assert.equal(animationFrameCalls.length, 2, 'paint barrier must retain exactly two animation frames');
  assert.equal(resolveCalls.length, 1, 'paint barrier must resolve exactly once');
  assert.ok(ts.isArrowFunction(animationFrameCalls[0].arguments[0]));
  assert.ok(
    animationFrameCalls[1].pos >= animationFrameCalls[0].arguments[0].pos
      && animationFrameCalls[1].end <= animationFrameCalls[0].arguments[0].end,
    'second animation frame must be nested inside the first',
  );

  const finalAbsenceEntry = topLevelAwaitedCalls.find(({ call, index }) => (
    index > paintEntry.index
    && methodName(call) === 'toHaveCount'
    && call.expression.expression.getText(sourceFile) === 'expect(assistant)'
  ));
  assert.ok(finalAbsenceEntry, 'helper must prove the assistant is absent after the paint barrier');
  assert.equal(numericValue(finalAbsenceEntry.call.arguments[0]), 0);
  assert.equal(numericValue(property(finalAbsenceEntry.call.arguments[1], 'timeout')), 3_000);
});

test('CP4 quick-action measurements prove the assistant overlay is detached and each link is hit-testable', async () => {
  const source = await readFile(cp4HostileBrowser, 'utf8');
  const sourceFile = ts.createSourceFile(
    '07-cp4-hostile-browser.spec.ts',
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
  const functions = [];
  const collectFunctions = (node) => {
    if (ts.isFunctionDeclaration(node) && node.name?.text === 'assertQuickActionTargetSizes') {
      functions.push(node);
    }
    ts.forEachChild(node, collectFunctions);
  };
  collectFunctions(sourceFile);
  assert.equal(functions.length, 1);
  const declaration = functions[0];
  assert.ok(declaration.body);
  const body = declaration.body.getText(sourceFile);
  assert.match(
    body,
    /page\.locator\('\[role="dialog"\]\[aria-labelledby="personal-assistant-title"\]'\)/,
  );
  assert.match(body, /expect\(assistantOverlay\)\.toHaveCount\(0,\s*\{\s*timeout:\s*3_000\s*\}\)/);
  assert.match(body, /document\.elementFromPoint\(/);
  assert.match(body, /element\.contains\(topElement\)/);
  assert.match(body, /pointerReachable/);
  assert.match(body, /expect\(\s*target\.pointerReachable[\s\S]*?\)\.toBe\(true\)/);
  assert.doesNotMatch(body, /waitForTimeout|force:\s*true/);
});

test('AGENTS backend dev-runner description matches the package manifest', async () => {
  const [guide, backendManifestSource] = await Promise.all([
    readFile(agentsGuide, 'utf8'),
    readFile(backendPackage, 'utf8'),
  ]);
  const backendManifest = JSON.parse(backendManifestSource);
  assert.equal(backendManifest.scripts.dev, 'tsx watch --clear-screen=false src/index.ts');
  assert.match(
    guide,
    /npm run dev\s+# concurrently: backend \(tsx watch --clear-screen=false\) \+ frontend \(vite\)/,
  );
  assert.doesNotMatch(guide, /npm run dev\s+# concurrently: backend \(ts-node-dev\)/);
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
  assert.match(flow, /durableDetailResponse\.json\(\)/);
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
  assert.match(loop, /setViewportSize[\s\S]*emulateMedia[\s\S]*assertSemanticLinks[\s\S]*scanA11y/);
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
  assert.match(source, /isAuthenticated[\s\S]*state\.user\?\.id[\s\S]*state\.user\?\.companyId/);
  assert.match(source, /['"]token['"][\s\S]*['"]refreshToken['"]/);
  assert.match(source, /isAuthorizationReady[\s\S]*authzEpoch[\s\S]*capabilities/);
  assert.match(source, /hasOwnProperty\.call\(state, 'isAuthorizationReady'\)/);
  assert.match(source, /hasOwnProperty\.call\(state\.user, 'authzEpoch'\)/);
  assert.match(source, /hasOwnProperty\.call\(state\.user, 'capabilities'\)/);
  assert.match(source, /CACHED_AUTH_SEED_MARKER/);
  assert.match(source, /sessionStorage\.getItem\(marker\) === '1'/);
  assert.ok(
    source.indexOf("sessionStorage.setItem(marker, '1')")
      < source.indexOf('localStorage.setItem(key, value)'),
    'the one-shot marker must fail closed before the cached identity is seeded',
  );
  assert.ok(
    uncachedLogin.indexOf('toHaveURL') < uncachedLogin.indexOf('readPersistedAuthenticatedPrincipal'),
    'post-login navigation must complete before persisted auth is snapshotted',
  );
  assert.ok(
    uncachedLogin.indexOf('readPersistedAuthenticatedPrincipal') < uncachedLogin.indexOf('cachedSessions.set'),
    'validated persisted auth must be captured before the session is cached',
  );
});

test('persisted-session authorization bootstrap gates the interactive keyed shell above Layout', async () => {
  const barrier = await readFile(sessionBoundLayout, 'utf8');
  const layout = await readFile(path.join(repoRoot, 'frontend/src/components/Layout.tsx'), 'utf8');
  const principal = await readFile(authorizationPrincipal, 'utf8');
  const capabilities = await readFile(capabilitiesHook, 'utf8');
  assert.match(barrier, /isAuthorizationReady/);
  assert.match(barrier, /authorizationPrincipalQueryOptions/);
  assert.match(barrier, /enabled:\s*isAuthenticated && isOnline/);
  assert.match(barrier, /if \(!isAuthorizationReady\)[\s\S]*<BootstrapFallback/);
  assert.match(barrier, /return <Layout key=\{sessionEpoch\} \/>/);
  assert.match(principal, /queryKeys\.auth\.principal/);
  assert.match(principal, /retry:\s*false/);
  assert.match(capabilities, /authorizationPrincipalQueryOptions/);
  assert.doesNotMatch(capabilities, /authAPI\.me/);
  assert.match(barrier, /common\.connectionError/);
  assert.match(barrier, /common\.retry/);
  assert.match(barrier, /auth\.logout/);
  assert.doesNotMatch(layout, /queryKeys\.auth\.me|authAPI\.me/);
});

test('normal and bootstrap logout share one bounded fail-closed termination boundary', async () => {
  const barrier = await readFile(sessionBoundLayout, 'utf8');
  const layout = await readFile(path.join(repoRoot, 'frontend/src/components/Layout.tsx'), 'utf8');
  const hook = await readFile(secureSignOutHook, 'utf8');
  assert.match(barrier, /useSecureSignOut/);
  assert.match(layout, /useSecureSignOut/);
  assert.match(hook, /let signOutInFlight: Promise<void> \| null = null/);
  assert.match(hook, /AbortController/);
  assert.match(hook, /SERVER_LOGOUT_TIMEOUT_MS/);
  assert.match(hook, /authAPI\.logout\(\{ signal: controller\.signal \}\)/);
  assert.match(hook, /finally[\s\S]*clearLocalSessionBoundary\(\)/);
  assert.match(hook, /localStorage\.removeItem\('auth-storage'\)/);
  assert.match(barrier, /disabled=\{isSigningOut\}/);
  assert.match(layout, /disabled=\{isSigningOut\}/);
});

test('full login acceptance uses the same attested login preparation as cached fixtures', async () => {
  const fixtureSource = await readFile(e2eFixtures, 'utf8');
  const acceptanceSource = await readFile(loginAcceptance, 'utf8');
  assert.match(fixtureSource, /export async function prepareLoginPage[\s\S]*installGuardedReleaseTurnstile\(page\)[\s\S]*page\.goto\('\/login'\)/);
  assert.match(fixtureSource, /export async function login[\s\S]*prepareLoginPage\(page\)/);
  assert.match(acceptanceSource, /await login\(page, TEST_USERS\.admin\)/);
  assert.match(acceptanceSource, /invalid credentials[\s\S]*await prepareLoginPage\(page\)/i);
  assert.match(acceptanceSource, /test\.use\(\{ serviceWorkers: 'block' \}\)/);
  assert.match(acceptanceSource, /test\.step\('auth-refresh:login-and-converge'/);
  assert.match(acceptanceSource, /test\.step\('auth-refresh:bounded-secure-logout'/);
  assert.match(acceptanceSource, /await dismissOnboardingTour\(page\)/);
  assert.doesNotMatch(acceptanceSource, /waitForTimeout/);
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

  const scopedFiles = [];
  for (const file of await regularFilesUnder(path.join(repoRoot, 'tests/e2e'))) {
    if (/test\.use\(\{ serviceWorkers: 'block' \}\)/.test(await readFile(file, 'utf8'))) {
      scopedFiles.push(path.relative(repoRoot, file));
    }
  }
  assert.deepEqual(scopedFiles.sort(), [
    'tests/e2e/01-login.spec.ts',
    'tests/e2e/08-selected-facility-assets.spec.ts',
    'tests/e2e/09-personnel-invitation-delivery.spec.ts',
  ]);
});

test('machine-readable verifier synthetic adversarial matrix passes', () => {
  const result = spawnSync(process.execPath, [verifier, '--self-test'], { encoding: 'utf8' });
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  assert.match(result.stdout, /SELF_TEST PASS/);
});

test('AI/RAG release manifest stays in exact source order with the real pgvector gate', async () => {
  const manifest = JSON.parse(await readFile(releaseSuiteManifest, 'utf8'));
  const source = await readFile(aiRagReleaseGate, 'utf8');
  const sourceTitles = extractVitestTitlePaths(source, AI_RAG_SUITE_TITLE);
  const manifestGroup = manifest.groups.find((group) => (
    group.phase === 'ai-rag'
      && group.runner === 'vitest'
      && group.project === 'backend'
      && group.repoRelativeFile === 'backend/src/__tests__/integration/ai-rag-release-gate.test.ts'
  ));

  assert.ok(manifestGroup, 'AI/RAG real pgvector release gate must be declared in the release manifest.');
  assert.deepEqual(manifestGroup.fullTitlePaths, sourceTitles);
});

test('tenant REST isolation gate stays opt-in, guarded, and exact in the isolation manifest', async () => {
  const [guarded, gateSource, manifestSource] = await Promise.all([
    readFile(guardedSource, 'utf8'),
    readFile(tenantRestIsolationGate, 'utf8'),
    readFile(releaseSuiteManifest, 'utf8'),
  ]);
  const manifest = JSON.parse(manifestSource);
  const sourceTitles = extractVitestTitlePaths(gateSource, TENANT_REST_ISOLATION_SUITE_TITLE);
  const manifestGroup = manifest.groups.find((group) => (
    group.phase === 'isolation'
      && group.runner === 'vitest'
      && group.project === 'backend'
      && group.repoRelativeFile === 'backend/src/__tests__/integration/tenant-rest-isolation.postgres.test.ts'
  ));

  assert.match(gateSource, /process\.env\.NERYTH_TENANT_REST_ISOLATION_TEST_DATABASE_URL/);
  assert.doesNotMatch(gateSource, /NERYTH_TENANT_REST_ISOLATION_TEST_DATABASE_URL\s*\|\|\s*process\.env\.DATABASE_URL/);
  assert.match(gateSource, /loopback-only disposable dependencies/);
  assert.match(guarded, /NERYTH_TENANT_REST_ISOLATION_TEST_DATABASE_URL="\$DATABASE_URL"/);
  assert.match(guarded, /NERYTH_TENANT_REST_ISOLATION_TEST_BASE_URL="http:\/\/127\.0\.0\.1:\$\{BACKEND_PORT\}"/);
  assert.match(guarded, /NERYTH_TENANT_REST_ISOLATION_TURNSTILE_TOKEN="\$TURNSTILE_USER_TOKEN"/);
  assert.match(guarded, /NERYTH_TENANT_REST_ISOLATION_DISPOSABLE_GUARD=NERYTH_DISPOSABLE_RELEASE/);
  assert.match(gateSource, /disposableRuntimeGuard !== 'NERYTH_DISPOSABLE_RELEASE'/);
  assert.match(
    guarded,
    /run_vitest_phase isolation[^\n]*src\/__tests__\/integration\/tenant-rest-isolation\.postgres\.test\.ts/,
  );
  assert.ok(manifestGroup, 'Tenant REST isolation gate must be declared in the isolation manifest.');
  assert.deepEqual(manifestGroup.criticalTags, ['tenant', 'facility', 'rbac']);
  assert.deepEqual(manifestGroup.fullTitlePaths, sourceTitles);
});

test('41 hermetic PostgreSQL release tests stay serial, exact, and separate from external smoke', async (t) => {
  const manifest = JSON.parse(await readFile(releaseSuiteManifest, 'utf8'));
  const guarded = await readFile(guardedSource, 'utf8');
  const verifierSource = await readFile(verifier, 'utf8');
  const phaseGroups = manifest.groups.filter((group) => (
    ['postgres-core', 'mail-state', 'password-reset'].includes(group.phase)
  ));
  const expectedCounts = { 'postgres-core': 25, 'mail-state': 15, 'password-reset': 1 };
  for (const [phase, count] of Object.entries(expectedCounts)) {
    assert.equal(
      phaseGroups.filter((group) => group.phase === phase)
        .reduce((total, group) => total + group.fullTitlePaths.length, 0),
      count,
    );
    assert.match(verifierSource, new RegExp(`['"]${phase}['"]`));
  }
  assert.equal(phaseGroups.reduce((total, group) => total + group.fullTitlePaths.length, 0), 41);
  assert.match(verifierSource, /ALL_ONLY_PHASES = new Set\(\['postgres-core', 'mail-state', 'password-reset'\]\)/);
  assert.match(verifierSource, /assert\.equal\(suite, 'all', `Release phase \$\{phase\} is available only in suite=all\.`\)/);
  assert.match(guarded, /run_serial_vitest_phase postgres-core[\s\S]*run_serial_vitest_phase mail-state/);
  assert.match(guarded, /run_vitest_phase "\$phase" --no-file-parallelism --maxWorkers=1/);
  assert.match(guarded, /elif \[\[ "\$phase" == postgres-core \]\]; then[\s\S]*NODE_OPTIONS="--require=\$ROOT_DIR\/scripts\/guarded-loopback-connect-only\.cjs"[\s\S]*NERYTH_GUARDED_TEST_NETWORK=NERYTH_DISPOSABLE_RELEASE/);
  assert.match(guarded, /if \[\[ "\$SUITE" == all \]\]; then[\s\S]*Release rehearsal phase: postgres-core[\s\S]*Release rehearsal phase: mail-state[\s\S]*Release rehearsal phase: password-reset/);
  assert.doesNotMatch(guarded, /system-production-smoke\.test\.ts/);
  assert.equal(phaseGroups.some((group) => group.repoRelativeFile.endsWith('system-production-smoke.test.ts')), false);

  const suiteByFile = new Map([
    ['backend/src/__tests__/integration/inventory-supplier-concurrency.postgres.test.ts', 'inventory supplier locking against disposable PostgreSQL'],
    ['backend/src/__tests__/integration/work-order-completion.postgres.test.ts', 'work order completion transaction visibility'],
    ['backend/src/__tests__/integration/material-request-po-receipt.postgres.test.ts', 'material request PO receipt real PostgreSQL contract'],
    ['backend/src/__tests__/integration/pm-thresholds.postgres.test.ts', 'PM thresholds against disposable PostgreSQL'],
    ['backend/src/__tests__/integration/part-update.postgres.test.ts', 'part update CAS against disposable PostgreSQL'],
    ['backend/src/__tests__/integration/purchase-order-cancel-receipt.postgres.test.ts', 'purchase-order cancel versus receipt real PostgreSQL race'],
    ['backend/src/__tests__/workOrderMaterialCommandGuardMigrationContract.test.ts', 'CP3 P0-A PostgreSQL metadata integration (opt-in)'],
    ['backend/src/services/sendgridDeliverabilityMonitor.integration.test.ts', 'SendGrid provider incident PostgreSQL contract (opt-in)'],
    ['backend/src/services/tenantAccessInvitationMigration.test.ts', 'tenant invitation PostgreSQL concurrency contract (opt-in)'],
    ['backend/src/services/emailSubmissionQuarantineMigration.test.ts', 'email submission quarantine PostgreSQL concurrency contract (opt-in)'],
    ['backend/src/routes/authPasswordReset.integration.test.ts', 'password reset lifecycle against an owned disposable PostgreSQL database'],
  ]);
  assert.deepEqual([...new Set(phaseGroups.map((group) => group.repoRelativeFile))].sort(), [...suiteByFile.keys()].sort());
  for (const file of [
    'backend/src/__tests__/workOrderMaterialCommandGuardMigrationContract.test.ts',
    'backend/src/services/tenantAccessInvitationMigration.test.ts',
    'backend/src/services/emailSubmissionQuarantineMigration.test.ts',
  ]) {
    const source = await readFile(path.join(repoRoot, file), 'utf8');
    assert.match(source, /process\.env\.NODE_ENV === 'test'/);
    assert.match(source, /process\.env\.NERYTH_GUARDED_TEST_NETWORK === 'NERYTH_DISPOSABLE_RELEASE'/);
    assert.match(source, /Boolean\(process\.env\.NERYTH_[A-Z0-9_]+(?:DATABASE_URL|INTEGRATION_DATABASE_URL)\)/);
  }

  const runDir = await mkdtemp(path.join(os.tmpdir(), 'neryth-hermetic-pg-titles-'));
  t.after(() => rm(runDir, { recursive: true, force: true }));
  const raw = path.join(runDir, 'titles.json');
  const collected = spawnSync(process.execPath, [
    path.join(repoRoot, 'backend/node_modules/vitest/vitest.mjs'), 'run',
    ...[...suiteByFile.keys()].map((file) => file.replace(/^backend\//, '')),
    '--no-file-parallelism', '--maxWorkers=1', '--reporter=json', `--outputFile=${raw}`,
  ], {
    cwd: path.join(repoRoot, 'backend'),
    encoding: 'utf8',
    env: {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      TMPDIR: process.env.TMPDIR || os.tmpdir(),
      NODE_ENV: 'test',
    },
  });
  assert.equal(collected.status, 0, `${collected.stdout}\n${collected.stderr}`);
  const report = JSON.parse(await readFile(raw, 'utf8'));
  for (const group of phaseGroups) {
    const fileResult = report.testResults.find((candidate) => (
      candidate.name.split(path.sep).join('/').endsWith(group.repoRelativeFile)
    ));
    assert.ok(fileResult, `Missing source-title collection for ${group.repoRelativeFile}`);
    const suiteTitle = suiteByFile.get(group.repoRelativeFile);
    const actualTitles = fileResult.assertionResults
      .filter((assertion) => assertion.ancestorTitles.includes(suiteTitle))
      .map((assertion) => [...assertion.ancestorTitles, assertion.title].join(' > '));
    assert.deepEqual(group.fullTitlePaths, actualTitles);
  }
});

test('mail-state and password-reset guarded runtimes fail closed without provider or secret argv exposure', async () => {
  const [guarded, network, databaseHelper, phaseRunner, passwordResetTest] = await Promise.all([
    readFile(guardedSource, 'utf8'),
    readFile(guardedNetworkPreload, 'utf8'),
    readFile(passwordResetDatabaseHelper, 'utf8'),
    readFile(passwordResetPhaseRunner, 'utf8'),
    readFile(path.join(repoRoot, 'backend/src/routes/authPasswordReset.integration.test.ts'), 'utf8'),
  ]);
  assert.match(guarded, /NODE_OPTIONS="--require=\$ROOT_DIR\/scripts\/guarded-loopback-connect-only\.cjs"/);
  assert.match(guarded, /NERYTH_GUARDED_TEST_NETWORK=NERYTH_DISPOSABLE_RELEASE/);
  assert.match(guarded, /SENDGRID_INVITATION_SMTP_ENABLED=false[\s\S]*SENDGRID_EVENT_WEBHOOK_ENABLED=false[\s\S]*EMAIL_DELIVERY_WEBHOOK_ENABLED=false/);
  assert.match(guarded, /EMAIL_DELIVERY_CORRELATION_SECRET="\$REHEARSAL_EMAIL_DELIVERY_CORRELATION_SECRET"/);
  assert.match(network, /Guarded test attempted a non-loopback or unowned-port network connection/);
  assert.match(network, /Guarded test attempted a non-loopback or unowned-port fetch/);
  assert.match(guarded, /NERYTH_GUARDED_LOOPBACK_PORTS="\$POSTGRES_PORT"/);
  assert.match(guarded, /elif \[\[ "\$phase" == isolation \]\]; then[\s\S]*NERYTH_GUARDED_LOOPBACK_PORTS="\$POSTGRES_PORT,\$BACKEND_PORT"/);
  assert.match(phaseRunner, /NERYTH_GUARDED_LOOPBACK_PORTS: String\(record\.postgresPort\)/);
  assert.match(databaseHelper, /PASSWORD_RESET_DB_ZERO databases=0 roles=0/);
  assert.match(databaseHelper, /Refusing to drop an unattested password-reset database/);
  assert.match(databaseHelper, /COMMENT ON DATABASE \$\{RESET_DATABASE\}/);
  assert.match(phaseRunner, /NERYTH_PASSWORD_RESET_TEST_ACK: record\.ack/);
  assert.match(phaseRunner, /NERYTH_PASSWORD_RESET_TEST_SENTINEL: record\.sentinel/);
  assert.match(phaseRunner, /NERYTH_PASSWORD_RESET_LIFECYCLE_ONLY: 'NERYTH_GUARDED_RELEASE'/);
  assert.match(phaseRunner, /NERYTH_GUARDED_TEST_NETWORK: 'NERYTH_DISPOSABLE_RELEASE'/);
  assert.match(phaseRunner, /NODE_OPTIONS: `--require=\$\{networkPreload\}`/);
  assert.match(phaseRunner, /\[databaseHelper, 'attest', recordPath\]/);
  assert.match(phaseRunner, /const helperEnvironment = \{[\s\S]*NERYTH_GUARDED_TEST_NETWORK:[\s\S]*NODE_OPTIONS:/);
  assert.match(phaseRunner, /\[databaseHelper, 'attest', recordPath\], \{ env: helperEnvironment \}/);
  assert.match(passwordResetTest, /NERYTH_GUARDED_TEST_NETWORK === 'NERYTH_DISPOSABLE_RELEASE'[\s\S]*Boolean\(disposableDatabaseGuard\)/);
  assert.match(guarded, /provision_password_reset_database[\s\S]*release_test_checkpoint password-reset-provisioned[\s\S]*password_reset_db_command attest[\s\S]*run_vitest_phase password-reset[\s\S]*password_reset_db_command attest[\s\S]*cleanup_password_reset_database/);
  assert.ok(
    guarded.indexOf('cleanup_password_reset_database || record_cleanup_failure password-reset')
      < guarded.indexOf('cleanup_bootstrap_resources || record_cleanup_failure bootstrap'),
    'Password-reset sibling must be dropped while its attested PostgreSQL owner is still available.',
  );
  assert.doesNotMatch(guarded, /(?:echo|printf)[^\n]*(?:PASSWORD_RESET_PASSWORD|PASSWORD_RESET_SENTINEL)/);
  assert.doesNotMatch(phaseRunner, /spawnSync\([^\n]*databaseUrl/);
});

test('guarded network preload rejects Unix sockets and every non-loopback TCP target', async () => {
  const run = (source, allowedPorts = '5432,6379') => spawnSync(process.execPath, ['-r', guardedNetworkPreload, '-e', source], {
    cwd: repoRoot,
    encoding: 'utf8',
    env: {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      NERYTH_GUARDED_TEST_NETWORK: 'NERYTH_DISPOSABLE_RELEASE',
      NERYTH_GUARDED_LOOPBACK_PORTS: allowedPorts,
    },
  });
  const accepted = run(`
    const guard = require(${JSON.stringify(guardedNetworkPreload)});
    const hosts = ['127.0.0.1', 'localhost', '::1', '::ffff:127.0.0.1'];
    if (!hosts.every(guard.isLoopbackHost)) process.exit(2);
    if (guard.requestedHost([{ host: '127.0.0.1', port: 5432 }]) !== '127.0.0.1') process.exit(3);
    if (guard.requestedPort([{ host: '127.0.0.1', port: 5432 }]) !== 5432) process.exit(4);
    if (guard.requestedPort([{ host: '127.0.0.1', port: '5432' }]) !== 5432) process.exit(5);
    if (guard.requestedPort([5432, 'localhost']) !== 5432) process.exit(6);
    if (guard.requestedPort([{ host: 'localhost' }]) !== null) process.exit(7);
    for (const port of ['', '0', '065535', '5432.0', '0x1538', '65536', '999999']) {
      if (guard.requestedPort([{ host: '127.0.0.1', port }]) !== null) process.exit(8);
    }
  `);
  assert.equal(accepted.status, 0, accepted.stderr);

  const loopbackPort = await new Promise((resolve, reject) => {
    const reservation = require('node:net').createServer();
    reservation.once('error', reject);
    reservation.listen(0, '127.0.0.1', () => {
      const address = reservation.address();
      reservation.close((error) => error ? reject(error) : resolve(address.port));
    });
  });
  const actualLoopback = run(`
    const net = require('node:net');
    const port = ${loopbackPort};
    const server = net.createServer((socket) => socket.end('ok'));
    server.listen(port, '127.0.0.1', () => {
      const client = net.connect({ host: '127.0.0.1', port }, () => {});
      client.on('data', () => {});
      client.on('end', () => server.close(() => process.exit(0)));
      client.on('error', () => process.exit(7));
    });
  `, String(loopbackPort));
  assert.equal(actualLoopback.status, 0, actualLoopback.stderr);

  const actualFetch = run(`
    const http = require('node:http');
    const port = ${loopbackPort};
    const server = http.createServer((_request, response) => response.end('ok'));
    server.listen(port, '127.0.0.1', async () => {
      try {
        const response = await fetch('http://127.0.0.1:' + port + '/');
        if (response.status !== 200 || await response.text() !== 'ok') process.exitCode = 8;
      } catch (error) {
        console.error(error);
        process.exitCode = 9;
      } finally {
        server.close(() => process.exit(process.exitCode ?? 0));
      }
    });
  `, String(loopbackPort));
  assert.equal(actualFetch.status, 0, actualFetch.stderr);

  for (const source of [
    `require('node:net').connect({ path: '/var/run/docker.sock' })`,
    `require('node:net').connect('/var/run/docker.sock')`,
    `require('node:net').connect({ host: '8.8.8.8', port: 53 })`,
    `require('node:net').connect({ host: '2001:4860:4860::8888', port: 53 })`,
    `require('node:net').connect({ host: 'example.com', port: 443 })`,
    `require('node:net').connect({ host: '127.0.0.1' })`,
    `require('node:net').connect({ host: '127.0.0.1', port: 5433 })`,
  ]) {
    const rejected = run(source);
    assert.notEqual(rejected.status, 0);
    assert.match(rejected.stderr, /Guarded test attempted a non-loopback or unowned-port network connection/);
  }
});

test('password-reset ownership record and partial-cleanup identities fail closed', async (t) => {
  const runDir = await mkdtemp(path.join(os.tmpdir(), 'neryth-password-reset-owner-test-'));
  t.after(() => rm(runDir, { recursive: true, force: true }));
  await chmod(runDir, 0o700);
  const recordPath = path.join(runDir, 'record.json');
  const record = {
    schemaVersion: 1,
    state: 'creating',
    postgresId: 'a'.repeat(64),
    bootstrapLabel: 'b'.repeat(48),
    postgresPort: 6543,
    postgresUser: 'audit_owner',
    postgresDatabase: 'audit_database',
    database: 'neryth_reset_test',
    user: 'neryth_reset_test',
    ack: 'NERYTH_DISPOSABLE_PASSWORD_RESET',
    password: 'c'.repeat(64),
    sentinel: 'd'.repeat(64),
  };
  await writeFile(recordPath, `${JSON.stringify(record)}\n`, { mode: 0o600 });
  assert.deepEqual(readPasswordResetRecord(recordPath), record);

  const inspect = {
    Id: record.postgresId,
    Config: { Image: 'pgvector/pgvector:0.8.2-pg16-bookworm', Labels: { 'com.neryth.guard': record.bootstrapLabel } },
    NetworkSettings: { Ports: { '5432/tcp': [{ HostIp: '127.0.0.1', HostPort: '6543' }] } },
  };
  assert.doesNotThrow(() => assertPasswordResetContainerIdentity(inspect, record));
  assert.throws(
    () => assertPasswordResetContainerIdentity({ ...inspect, Config: { ...inspect.Config, Labels: { 'com.neryth.guard': 'e'.repeat(48) } } }, record),
    /container attestation failed/,
  );
  assert.doesNotThrow(() => assertPasswordResetIdentityAbsent({ database: '', role: '' }));
  assert.throws(() => assertPasswordResetIdentityAbsent({ database: 'preexisting', role: '' }), /already exists/);

  const comment = expectedPasswordResetComment(record);
  assert.doesNotThrow(() => assertPasswordResetDroppableIdentity(record, {
    database: 'neryth_reset_test|neryth_reset_test|',
    role: `neryth_reset_test|${comment}`,
  }));
  assert.throws(() => assertPasswordResetDroppableIdentity(record, {
    database: 'neryth_reset_test|neryth_reset_test|foreign-comment',
    role: `neryth_reset_test|${comment}`,
  }), /unattested password-reset database/);
  assert.throws(() => assertPasswordResetDroppableIdentity({ ...record, state: 'ready' }, {
    database: 'neryth_reset_test|neryth_reset_test|',
    role: 'neryth_reset_test|',
  }), /unattested password-reset database/);

  await chmod(recordPath, 0o644);
  assert.throws(() => readPasswordResetRecord(recordPath), /mode-0600/);
  await chmod(recordPath, 0o600);
  const symlinkPath = path.join(runDir, 'record-link.json');
  await symlink(recordPath, symlinkPath);
  assert.throws(() => readPasswordResetRecord(symlinkPath), /mode-0600 regular file/);
  await chmod(runDir, 0o755);
  assert.throws(() => readPasswordResetRecord(recordPath), /parent must be private/);
});

test('AI/RAG source-title extractor preserves quoted, templated, unindented, and parameterized tests', () => {
  const source = [
    `describe("${AI_RAG_SUITE_TITLE}", () => {`,
    "it('single-quoted', () => {});",
    '  test("double-quoted", () => {});',
    'it(`template-literal`, () => {});',
    "test.each([['case']])('parameterized', () => {});",
    "describe('nested suite', () => { test('nested test', () => {}); });",
    '});',
  ].join('\n');
  const titles = extractVitestTitlePaths(source, AI_RAG_SUITE_TITLE);

  assert.deepEqual(titles, [
    `${AI_RAG_SUITE_TITLE} > single-quoted`,
    `${AI_RAG_SUITE_TITLE} > double-quoted`,
    `${AI_RAG_SUITE_TITLE} > template-literal`,
    `${AI_RAG_SUITE_TITLE} > parameterized`,
    `${AI_RAG_SUITE_TITLE} > nested suite > nested test`,
  ]);
  assert.notDeepEqual(titles, [`${AI_RAG_SUITE_TITLE} > single-quoted`]);
});

test('AI/RAG source-title extractor fails closed for dynamic, empty, and missing suites', () => {
  const source = (body, suiteTitle = `'${AI_RAG_SUITE_TITLE}'`) => [
    `describe(${suiteTitle}, () => {`,
    body,
    '});',
  ].join('\n');

  assert.throws(
    () => extractVitestTitlePaths(source("const title = 'dynamic'; it(title, () => {});"), AI_RAG_SUITE_TITLE),
    /Vitest test title must be a static string literal/,
  );
  assert.throws(
    () => extractVitestTitlePaths(source('it(`dynamic ${title}`, () => {});'), AI_RAG_SUITE_TITLE),
    /Vitest test title must be a static string literal/,
  );
  assert.throws(
    () => extractVitestTitlePaths(source("it('', () => {});"), AI_RAG_SUITE_TITLE),
    /Vitest test title must not be empty/,
  );
  assert.throws(
    () => extractVitestTitlePaths(source(''), AI_RAG_SUITE_TITLE),
    /Target describe suite has no collected Vitest tests/,
  );
  assert.throws(
    () => extractVitestTitlePaths(source("it('other', () => {});", "'different suite'"), AI_RAG_SUITE_TITLE),
    /Target describe suite is missing/,
  );
});
