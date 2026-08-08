const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const test = require('node:test');

const root = path.resolve(__dirname, '..');
const runner = path.join(__dirname, 'run-server-switch-candidate-gate.sh');
const source = fs.readFileSync(runner, 'utf8');
const sha = 'a'.repeat(40);

function fixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-candidate-runner-'));
  fs.chmodSync(dir, 0o700);
  const bin = path.join(dir, 'bin');
  const results = path.join(dir, 'results');
  fs.mkdirSync(bin, { mode: 0o700 });
  fs.mkdirSync(results, { mode: 0o700 });
  for (const command of ['k6', 'gpg']) fs.writeFileSync(path.join(bin, command), '#!/bin/sh\nexit 0\n', { mode: 0o700 });
  fs.writeFileSync(path.join(bin, 'ssh'), '#!/bin/sh\nprintf "hostname 203.0.113.44\\n"\n', { mode: 0o700 });
  const manifestPath = path.join(dir, 'manifest.json');
  fs.writeFileSync(manifestPath, JSON.stringify({
    schemaVersion: 1,
    profile: 'server-switch-candidate-100vu',
    expectedSha: sha,
    target: {
      origin: 'https://app.neryth.com', hostname: 'app.neryth.com', ip: '203.0.113.44',
      sshAlias: 'neryth-candidate', deployUser: 'nerythdeploy',
      repoPath: '/home/nerythdeploy/neryth', stateDir: '/home/nerythdeploy/.local/state/neryth',
    },
    images: { backend: `sha256:${'b'.repeat(64)}`, frontend: `sha256:${'c'.repeat(64)}`, worker: `sha256:${'d'.repeat(64)}` },
    workload: { virtualUsers: 100, soakDurationSeconds: 1800, staticPaths: ['/', '/login'], apiHealthVirtualUser: 0, apiHealthEveryIterations: 10 },
    hostile: {
      tenant: { accessToken: 'a.b.c', foreignWorkOrderId: 'tenant-foreign' },
      facility: { accessToken: 'a.b.c', foreignWorkOrderId: 'facility-foreign' },
      rbac: { viewerAccessToken: 'a.b.c' },
    },
  }), { mode: 0o600 });
  return { dir, bin, results, manifestPath };
}

test('dry-run validates immutable local inputs and pinned SSH target without launching load', () => {
  const item = fixture();
  const result = spawnSync('bash', [runner, '--dry-run', '--expected-sha', sha,
    '--manifest', item.manifestPath, '--result-dir', item.results], {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, PATH: `${item.bin}:${process.env.PATH}` },
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /result=LOCAL_CONTRACT_VALID/);
  assert.deepEqual(fs.readdirSync(item.results), []);
});

test('runner requires action-time approval, pinned signing key, strict SSH, immutable outputs, and immediate signature read-back', () => {
  assert.match(source, /RUN_SERVER_SWITCH_CANDIDATE_LOAD:\$\{EXPECTED_SHA\}/);
  assert.match(source, /RELEASE_EVIDENCE_SIGNING_FINGERPRINT/);
  assert.match(source, /NERYTH_CANDIDATE_ORIGIN_ATTESTATION/);
  assert.match(source, /\^\[A-Za-z0-9_-\]\{43,128\}\$/);
  assert.match(source, /--include-system-env-vars --quiet --no-color/);
  assert.match(source, /StrictHostKeyChecking=yes/);
  assert.match(source, /BatchMode=yes/);
  assert.match(source, /Candidate output already exists; refusing to overwrite/);
  assert.match(source, /--status-fd 1 --verify/);
  assert.match(source, /VALIDSIG/);
  assert.match(source, /sample-server-switch-candidate-resources\.sh/);
  assert.match(source, /kill -TERM "\$K6_PID"/);
  assert.match(source, /kill -TERM "\$SAMPLER_PID"/);
  assert.doesNotMatch(source, /printf[^\n]*origin_attestation|echo[^\n]*origin_attestation/);
});
