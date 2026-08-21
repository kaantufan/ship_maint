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
  const knownHosts = path.join(dir, 'known-hosts');
  fs.writeFileSync(knownHosts, 'candidate key\n', { mode: 0o600 });
  for (const command of ['k6', 'gpg']) fs.writeFileSync(path.join(bin, command), '#!/bin/sh\nexit 0\n', { mode: 0o700 });
  fs.writeFileSync(path.join(bin, 'ssh'), `#!/bin/sh
printf '%s\n' \\
  'user nerythdeploy' \\
  'hostname 203.0.113.44' \\
  'port 22' \\
  'identitiesonly yes' \\
  'permitlocalcommand no' \\
  'stricthostkeychecking true' \\
  'userknownhostsfile ${knownHosts}'
`, { mode: 0o700 });
  fs.writeFileSync(path.join(bin, 'ssh-keygen'), `#!/bin/sh\nprintf '256 SHA256:${'A'.repeat(43)} candidate (ED25519)\\n'\n`, { mode: 0o700 });
  fs.writeFileSync(path.join(bin, 'git'), `#!/bin/sh
case " $* " in
  *" rev-parse "*) printf '${sha}\\n' ;;
  *) exit 0 ;;
esac
`, { mode: 0o700 });
  const manifestPath = path.join(dir, 'manifest.json');
  fs.writeFileSync(manifestPath, JSON.stringify({
    schemaVersion: 1,
    profile: 'server-switch-candidate-100vu',
    expectedSha: sha,
    target: {
      origin: 'https://app.neryth.com', hostname: 'app.neryth.com', ip: '203.0.113.44',
      sshAlias: 'neryth-candidate', deployUser: 'nerythdeploy',
      repoPath: '/home/nerythdeploy/neryth', stateDir: '/home/nerythdeploy/.local/state/neryth',
      knownHostsFile: knownHosts, hostKeyFingerprint: `SHA256:${'A'.repeat(43)}`,
    },
    images: { backend: `sha256:${'b'.repeat(64)}`, frontend: `sha256:${'c'.repeat(64)}`, worker: `sha256:${'d'.repeat(64)}` },
    workload: { virtualUsers: 100, soakDurationSeconds: 1800, staticPaths: ['/', '/login'], apiHealthVirtualUser: 0, apiHealthEveryIterations: 10 },
    hostile: {
      tenant: { accessToken: 'a.b.c', foreignWorkOrderId: 'tenant-foreign' },
      facility: { accessToken: 'a.b.c', foreignWorkOrderId: 'facility-foreign' },
      rbac: { viewerAccessToken: 'a.b.c' },
    },
    evidence: {
      fixtureAttestationSha256: '1'.repeat(64), fixtureStateDigest: '2'.repeat(64),
      fixtureRunNonce: '3'.repeat(32), originApplyReceiptSha256: '4'.repeat(64),
      originOriginalConfigSha256: '5'.repeat(64), originOverrideConfigSha256: '6'.repeat(64),
      ownerIpv4: '198.51.100.23',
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
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  assert.match(result.stdout, /result=LOCAL_CONTRACT_VALID/);
  assert.deepEqual(fs.readdirSync(item.results), []);
});

test('runner requires action-time approval, pinned signing key, strict SSH, immutable outputs, and immediate signature read-back', () => {
  assert.match(source, /RUN_SERVER_SWITCH_CANDIDATE_LOAD:\$\{EXPECTED_SHA\}/);
  assert.match(source, /RELEASE_EVIDENCE_SIGNING_FINGERPRINT/);
  assert.match(source, /StrictHostKeyChecking=yes/);
  assert.match(source, /UserKnownHostsFile/);
  assert.match(source, /hostKeyFingerprint/);
  assert.match(source, /permitlocalcommand/);
  assert.match(source, /proxycommand/);
  assert.match(source, /NODE_OPTIONS/);
  assert.match(source, /HTTPS_PROXY/);
  assert.match(source, /BASH_FUNC_/);
  assert.match(source, /rev-parse --verify 'HEAD\^\{commit\}'/);
  assert.match(source, /diff --cached --quiet --exit-code/);
  assert.match(source, /fixture-cleanup-receipt/);
  assert.match(source, /origin-restore-receipt/);
  assert.match(source, /--slurpfile secret/);
  assert.match(source, /foreignTenantWorkOrderId == \.hostile\.tenant\.foreignWorkOrderId/);
  assert.match(source, /BatchMode=yes/);
  assert.match(source, /Candidate output already exists; refusing to overwrite/);
  assert.match(source, /--status-fd 1 --verify/);
  assert.match(source, /VALIDSIG/);
  assert.match(source, /sample-server-switch-candidate-resources\.sh/);
  assert.match(source, /kill -TERM "\$K6_PID"/);
  assert.match(source, /kill -TERM "\$SAMPLER_PID"/);
  assert.match(source, /rm -f -- "\$MANIFEST_PATH"/);
});

test('runner rejects ambient proxy and Node injection before dry-run trust checks', () => {
  const item = fixture();
  const result = spawnSync('bash', [runner, '--dry-run', '--expected-sha', sha,
    '--manifest', item.manifestPath, '--result-dir', item.results], {
    cwd: root, encoding: 'utf8', env: { ...process.env, PATH: `${item.bin}:${process.env.PATH}`, NODE_OPTIONS: '--require=/tmp/evil.js' },
  });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /unsafe ambient environment/);
});
