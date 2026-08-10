const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const test = require('node:test');

const sourcePath = path.join(__dirname, '08-server-switch-candidate-100vu.js');
const source = fs.readFileSync(sourcePath, 'utf8');

test('external candidate profile is locked to Host override, 100 VU, and a 30-minute soak', () => {
  assert.match(source, /hosts:\s*\{\s*\[manifest\.target\.hostname\]:\s*manifest\.target\.ip\s*\}/);
  assert.match(source, /executor:\s*['"]constant-vus['"]/);
  assert.match(source, /vus:\s*100/);
  assert.match(source, /duration:\s*['"]30m['"]/);
  assert.match(source, /soakDurationSeconds:\s*1800/);
  assert.match(source, /p\(95\)<400/);
  assert.match(source, /rate<0\.005/);
  assert.match(source, /candidate_429s[^\n]*count==0/);
  assert.match(source, /dropped_iterations\{scenario:soak\}[^\n]*count==0/);
  assert.doesNotMatch(source, /LOAD_VUS|LOAD_DURATION|LOAD_RATE|MAX_VUS/);
  assert.match(source, /virtualUserIndex === 0 && iteration % 10 === 0/);
  assert.match(source, /['"]\/api\/health['"]/);
  assert.doesNotMatch(source, /['"]\/api\/v1\/health['"]/);
  assert.match(source, /staticPaths\[\(virtualUserIndex \+ iteration\) % 2\]/);
});

test('tenant, facility, and viewer RBAC hostile probes require exact negative statuses', () => {
  assert.match(source, /hostile\.tenant\.foreignWorkOrderId[\s\S]*404/);
  assert.match(source, /hostile\.facility\.foreignWorkOrderId[\s\S]*403/);
  assert.match(source, /['"]\/api\/v1\/api-keys['"][\s\S]*403/);
  for (const metric of ['tenant_probe_failures', 'facility_probe_failures', 'rbac_probe_failures']) {
    assert.match(source, new RegExp(`${metric}[^\\n]*count==0`));
  }
  assert.equal(source.match(/http\.post\(/g), null);
});

test('direct origin requires a secret attestation and fails before the 30-minute scenarios when denied', () => {
  assert.match(source, /NERYTH_CANDIDATE_ORIGIN_ATTESTATION/);
  assert.match(source, /\^\[A-Za-z0-9_-\]\{43,128\}\$/);
  assert.match(source, /export function setup\(\)/);
  assert.match(source, /X-Neryth-Origin-Attestation/);
  assert.match(source, /attested direct-origin preflight was not exactly 200/);
  const summary = source.slice(source.indexOf('export function handleSummary'));
  assert.doesNotMatch(summary, /originAttestation|NERYTH_CANDIDATE_ORIGIN_ATTESTATION/);
});

test('hostile tokens are external manifest inputs and absent from the sanitized summary', () => {
  assert.match(source, /open\(__ENV\.NERYTH_CANDIDATE_MANIFEST_FILE\)/);
  const summary = source.slice(source.indexOf('export function handleSummary'));
  assert.doesNotMatch(summary, /accessToken/);
  assert.doesNotMatch(source, /console\.(?:log|info|warn|error|debug)/);
});

test('installed k6 accepts the immutable external profile contract', (t) => {
  const probe = spawnSync('k6', ['version'], { encoding: 'utf8' });
  if (probe.status !== 0) return t.skip('k6 is not installed');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-candidate-k6-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.chmodSync(dir, 0o700);
  const manifestPath = path.join(dir, 'manifest.json');
  const resultPath = path.join(dir, 'result.json');
  fs.writeFileSync(manifestPath, JSON.stringify({
    schemaVersion: 1,
    profile: 'server-switch-candidate-100vu',
    expectedSha: 'a'.repeat(40),
    target: { origin: 'https://app.neryth.com', hostname: 'app.neryth.com', ip: '203.0.113.44' },
    images: { backend: `sha256:${'b'.repeat(64)}`, worker: `sha256:${'c'.repeat(64)}`, frontend: `sha256:${'d'.repeat(64)}` },
    workload: { virtualUsers: 100, soakDurationSeconds: 1800, staticPaths: ['/', '/login'], apiHealthVirtualUser: 0, apiHealthEveryIterations: 10 },
    hostile: {
      tenant: { accessToken: 'a.b.c', foreignWorkOrderId: 'tenant-foreign' },
      facility: { accessToken: 'a.b.c', foreignWorkOrderId: 'facility-foreign' },
      rbac: { viewerAccessToken: 'a.b.c' },
    },
  }), { mode: 0o600 });
  const result = spawnSync('k6', ['inspect', '--include-system-env-vars', sourcePath], {
    encoding: 'utf8',
    env: {
      PATH: process.env.PATH,
      HOME: os.homedir(),
      NERYTH_CANDIDATE_MANIFEST_FILE: manifestPath,
      NERYTH_CANDIDATE_LOAD_RESULT_FILE: resultPath,
      NERYTH_CANDIDATE_ORIGIN_ATTESTATION: 'e'.repeat(48),
    },
  });
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  assert.doesNotMatch(result.stdout, /a\.b\.c/);
});
