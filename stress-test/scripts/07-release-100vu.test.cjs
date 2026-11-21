const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const test = require('node:test');

const sourcePath = path.join(__dirname, '07-release-100vu.js');

test('release 100-user profile locks the two scenarios and thresholds', () => {
  const source = fs.readFileSync(sourcePath, 'utf8');
  assert.match(source, /executor:\s*['"]per-vu-iterations['"]/);
  assert.match(source, /vus:\s*100/);
  assert.match(source, /iterations:\s*5/);
  assert.match(source, /executor:\s*['"]constant-arrival-rate['"]/);
  assert.match(source, /startTime:\s*['"]30s['"]/);
  assert.match(source, /rate:\s*100/);
  assert.match(source, /timeUnit:\s*['"]1s['"]/);
  assert.match(source, /duration:\s*['"]5m10ms['"]/);
  assert.match(source, /gracefulStop:\s*['"]10s['"]/);
  assert.match(source, /preAllocatedVUs:\s*100/);
  assert.match(source, /maxVUs:\s*100/);
  assert.match(source, /warmup_iterations[^\n]*count==500/);
  assert.match(source, /main_iterations[^\n]*count==30000/);
  assert.match(source, /main_scheduler_padding[^\n]*count>=1[^\n]*count<=2/);
  assert.match(source, /requestWindow:\s*['"]5m['"]/);
  assert.match(source, /schedulerDuration:\s*['"]5m10ms['"]/);
  assert.match(source, /scheduledRps:\s*100/);
  assert.match(source, /requestIterations:\s*MAIN_REQUEST_ITERATIONS/);
  assert.match(source, /dropped_iterations\{scenario:main\}[^\n]*count==0/);
  assert.match(source, /http_req_failed\{scenario:main\}[^\n]*rate<0\.001/);
  assert.match(source, /main_duration[^\n]*p\(95\)<400/);
  assert.match(source, /main_failures[^\n]*rate<0\.001/);
  assert.match(source, /main_429s[^\n]*count==0/);
  assert.doesNotMatch(source, /__ENV\.(?:LOAD_VUS|LOAD_DURATION|LOAD_RATE|MAX_VUS)/);
});

test('identity and endpoint selection are deterministic and redirects are errors', () => {
  const source = fs.readFileSync(sourcePath, 'utf8');
  assert.match(source, /iteration\s*=\s*exec\.scenario\.iterationInTest[\s\S]*identityIndex\s*=\s*iteration\s*%\s*100/);
  assert.match(source, /iteration\s*>=\s*MAIN_REQUEST_ITERATIONS[\s\S]*mainSchedulerPadding\.add\(1[\s\S]*return/);
  assert.match(source, /Math\.floor\([^\n]*\/\s*100\)/);
  assert.match(source, /\(identityIndex\s*\+\s*cycle\)\s*%\s*10/);
  assert.match(source, /bucket\s*<=\s*3/);
  assert.match(source, /bucket\s*<=\s*6/);
  assert.match(source, /bucket\s*<=\s*8/);
  assert.match(source, /redirects:\s*0/);
  assert.match(source, /timeout:\s*['"]5s['"]/);
  assert.match(source, /response\.status\s*===\s*200/);
  assert.match(source, /warmup_identity_success\{identity:/);
  const requestIndex = source.indexOf('const response = http.get');
  const paddingGuardIndex = source.indexOf('iteration >= MAIN_REQUEST_ITERATIONS');
  assert.ok(paddingGuardIndex >= 0 && paddingGuardIndex < requestIndex);
  assert.ok(source.indexOf('mainIterations.add', source.indexOf('export default function')) < requestIndex);
  assert.ok(source.indexOf("endpoint.tag === 'facilities'", source.indexOf('export default function')) < requestIndex);
  assert.equal(source.match(/http\.get\(/g)?.length, 1);
});

test('tokens and sentinel are read only from external files and never logged', () => {
  const source = fs.readFileSync(sourcePath, 'utf8');
  assert.match(source, /open\(__ENV\.NERYTH_RELEASE_LOAD_IDENTITIES_FILE\)/);
  assert.match(source, /open\(__ENV\.NERYTH_RELEASE_LOAD_SENTINEL_FILE\)/);
  assert.match(source, /x-neryth-release-load-sentinel/);
  assert.doesNotMatch(source, /console\.(?:log|info|warn|error|debug)\([^)]*(?:token|sentinel)/i);
  assert.doesNotMatch(source, /NERYTH_TEST_TOKEN|NERYTH_TENANT_TOKENS/);
});

test('owner-injected threshold fault exits through k6 without relaxing the production profile', () => {
  const source = fs.readFileSync(sourcePath, 'utf8');
  assert.match(source, /NERYTH_RELEASE_INTERNAL_LOAD_FAULT/);
  assert.match(source, /threshold-fail-owned/);
  assert.match(source, /release_test_forced_threshold/);
  assert.match(source, /threshold:\s*['"]count==0['"]/);
  assert.match(source, /abortOnFail:\s*true/);
  assert.match(source, /delayAbortEval:\s*['"]10s['"]/);
  assert.match(source, /releaseTestForcedThreshold\.add\(1/);
  assert.match(source, /thresholdFault[\s\S]*vus:\s*100[\s\S]*iterations:\s*1/);
  assert.match(source, /main_iterations[^\n]*count==30000/);
  assert.match(source, /main_duration[^\n]*p\(95\)<400/);
});

test('installed k6 accepts the locked profile with an exact external identity set', (t) => {
  const installed = spawnSync('k6', ['version'], { encoding: 'utf8' });
  if (installed.error?.code === 'ENOENT') {
    t.skip('k6 is not installed');
    return;
  }
  assert.equal(installed.status, 0, `${installed.stdout}\n${installed.stderr}`);
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-release-k6-contract-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  fs.chmodSync(directory, 0o700);
  const identityPath = path.join(directory, 'identities.json');
  const sentinelPath = path.join(directory, 'sentinel');
  const resultPath = path.join(directory, 'result.json');
  fs.writeFileSync(sentinelPath, `${'a'.repeat(64)}\n`, { mode: 0o600 });
  fs.writeFileSync(identityPath, JSON.stringify({
    schemaVersion: 1,
    profile: 'release-100vu',
    expectedSha: 'b'.repeat(40),
    companyId: 'codex-audit-k6-contract',
    runNonce: 'c'.repeat(64),
    databaseFingerprint: 'd'.repeat(64),
    sentinelHash: 'e'.repeat(64),
    backendBaseUrl: 'http://127.0.0.1:43123',
    dataset: { identities: 100, assignments: 100, facilities: 11, workOrders: 220, notifications: 500, refreshTokens: 0 },
    runtime: { distDigest: 'f'.repeat(64), host: { os: 'darwin.test', arch: 'arm64', cpus: 8, memoryBytes: 1024 } },
    identities: Array.from({ length: 100 }, (_, index) => ({ index, userId: `user-${index}`, facilityId: `facility-${index % 11}`, accessToken: 'a.b.c' })),
  }), { mode: 0o600 });
  const result = spawnSync('k6', ['inspect', '--include-system-env-vars', sourcePath], {
    env: {
      PATH: process.env.PATH,
      HOME: os.homedir(),
      NERYTH_RELEASE_LOAD_IDENTITIES_FILE: identityPath,
      NERYTH_RELEASE_LOAD_SENTINEL_FILE: sentinelPath,
      NERYTH_RELEASE_LOAD_RESULT_FILE: resultPath,
    },
    encoding: 'utf8',
  });
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  assert.doesNotMatch(result.stdout, /a\.b\.c|a{64}/);
});
