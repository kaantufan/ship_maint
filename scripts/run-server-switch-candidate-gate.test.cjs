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
  fs.writeFileSync(path.join(bin, 'k6'), '#!/bin/sh\nexit 0\n', { mode: 0o700 });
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
      sourceIp: '192.0.2.10',
      sshAlias: 'neryth-candidate', deployUser: 'nerythdeploy',
      repoPath: `/srv/neryth-rehearsals/${sha}/source`, stateDir: '/home/nerythdeploy/.local/state/neryth',
      knownHostsFile: knownHosts, hostKeyFingerprint: `SHA256:${'A'.repeat(43)}`,
    },
    images: { backend: `sha256:${'b'.repeat(64)}`, frontend: `sha256:${'c'.repeat(64)}`, worker: `sha256:${'d'.repeat(64)}` },
    workload: { virtualUsers: 100, soakDurationSeconds: 1800, staticPaths: ['/', '/login'], apiHealthVirtualUser: 0, apiHealthEveryIterations: 10 },
    hostile: {
      tenant: { accessToken: 'a.b.c', technicianAccessToken: 'd.e.f', deleteAuthorizedAccessToken: 'g.h.i',
        authorizedFacilityId: '11111111-1111-4111-8111-111111111111', foreignWorkOrderId: 'tenant-foreign' },
      facility: { accessToken: 'a.b.c', foreignWorkOrderId: 'facility-foreign' },
      rbac: { viewerAccessToken: 'a.b.c' },
    },
    evidence: {
      fixtureAttestationSha256: '1'.repeat(64), fixtureStateDigest: '2'.repeat(64),
      fixtureObservationSha256: '8'.repeat(64), fixtureObservedAt: '2026-08-21T10:00:00Z',
      fixtureRunNonce: '3'.repeat(32), requestSha256: '7'.repeat(64), originApplyReceiptSha256: '4'.repeat(64),
      originActiveObservationSha256: '9'.repeat(64), originActiveObservedAt: '2026-08-21T10:00:01Z',
      originOriginalConfigSha256: '5'.repeat(64), originOverrideConfigSha256: '6'.repeat(64),
      ownerIpv4: '198.51.100.23',
    },
  }), { mode: 0o600 });
  return { dir, bin, results, manifestPath };
}

function cleanEnvironment(extra = {}) {
  const environment = { ...process.env, ...extra };
  for (const name of ['SSH_AUTH_SOCK', 'SSH_ASKPASS', 'HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NO_PROXY',
    'http_proxy', 'https_proxy', 'all_proxy', 'no_proxy']) delete environment[name];
  return environment;
}

test('user-owned PATH tools are rejected before remote access or load', () => {
  const item = fixture();
  const result = spawnSync('bash', [runner, '--dry-run', '--expected-sha', sha,
    '--request', item.manifestPath, '--result-dir', item.results], {
    cwd: root,
    encoding: 'utf8',
    env: cleanEnvironment({ PATH: `${item.bin}:${process.env.PATH}` }),
  });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /root-owned|trusted command owner|immutable tool/i);
  assert.deepEqual(fs.readdirSync(item.results), []);
});

test('runner requires action-time approval, pinned signing key, strict SSH, immutable outputs, and immediate signature read-back', () => {
  assert.match(source, /RUN_SERVER_SWITCH_CANDIDATE_LOAD:\$\{EXPECTED_SHA\}/);
  assert.match(source, /RELEASE_EVIDENCE_SIGNING_KEY/);
  assert.match(source, /RELEASE_EVIDENCE_ALLOWED_SIGNERS/);
  assert.match(source, /neryth-server-switch-candidate-v1/);
  assert.match(source, /StrictHostKeyChecking=yes/);
  assert.match(source, /UserKnownHostsFile/);
  assert.match(source, /hostKeyFingerprint/);
  assert.match(source, /PermitLocalCommand=no/);
  assert.match(source, /ProxyCommand=none/);
  assert.match(source, /NODE_OPTIONS/);
  assert.match(source, /HTTPS_PROXY/);
  assert.match(source, /BASH_FUNC_/);
  assert.match(source, /rev-parse --verify 'HEAD\^\{commit\}'/);
  assert.match(source, /diff --cached --quiet --exit-code/);
  assert.match(source, /fixture-cleanup-receipt/);
  assert.match(source, /origin-restore-receipt/);
  assert.match(source, /validate-request/);
  assert.match(source, /build-manifest/);
  assert.match(source, /BatchMode=yes/);
  assert.match(source, /Candidate output already exists; refusing to overwrite/);
  assert.doesNotMatch(source, /SSH_KEYGEN_BIN[^\n]*-Y sign|ssh-keygen[^\n]*-Y sign/);
  assert.match(source, /OWNER_SIGNING_LAUNCHER/);
  assert.match(source, /readonly SUDO_BIN='\/usr\/bin\/sudo'/);
  assert.match(source, /-Y verify/);
  assert.match(source, /sample-server-switch-candidate-resources\.sh/);
  assert.match(source, /kill -TERM "\$K6_PID"/);
  assert.match(source, /kill -TERM "\$SAMPLER_PID"/);
  assert.match(source, /RM_BIN.*-f -- "\$MANIFEST_PATH"/);
  assert.match(source, /teardown\(\)[\s\S]*MANIFEST_PATH[\s\S]*RM_BIN.*MANIFEST_PATH/);
  assert.match(source, /--create/);
  assert.match(source, /--verify/);
  assert.match(source, /--recover/);
  assert.match(source, /candidate-fixture-journal/);
  assert.match(source, /Prior candidate recovery completed; use a fresh run nonce/);
  assert.match(source, /ORIGIN_TOOL.*--apply/s);
  assert.match(source, /FIXTURE_MAY_EXIST=true/);
  assert.match(source, /ORIGIN_MAY_BE_ACTIVE=true/);
  assert.match(source, /teardown.*failed/i);
  assert.match(source, /REMOTE_RUNTIME_PRODUCER/);
  assert.match(source, /candidate-toolchain-install\.json/);
  assert.match(source, /api\.ipify\.org/);
  assert.ok(source.indexOf('--preflight --expected-sha') < source.indexOf('--create --expected-sha'));
  assert.ok(source.indexOf('Root resource sampler wrapper preflight') < source.indexOf('--create --expected-sha'));
  assert.doesNotMatch(source, /sudo[^\n]*\.\/scripts\/produce-admin-control-plane-runtime-acceptance/);
  assert.match(source, /REMOTE_SAMPLER/);
  assert.match(source, /sudo -n \$\{REMOTE_SAMPLER_WRAPPER\} --expected-sha \$\{EXPECTED_SHA\}/);
  assert.doesNotMatch(source, /sudo -n (?:\/bin\/(?:ba)?sh|\/usr\/bin\/env)[^\n]*REMOTE_SAMPLER/);
  assert.ok(source.indexOf('assert_immutable_tool "$OWNER_SIGNING_LAUNCHER"')
    < source.indexOf('"$SUDO_BIN" -n "$OWNER_SIGNING_LAUNCHER" --runtime-acceptance'));
  assert.match(source, /"\$SUDO_BIN" -n "\$OWNER_SIGNING_LAUNCHER" --candidate-receipt/);
  assert.doesNotMatch(source, /derived_key_type=/);
  assert.ok(source.startsWith('#!/bin/bash\n'));
  assert.doesNotMatch(source, /\/usr\/bin\/shasum/);
  assert.match(source, /PERL5OPT/);
  assert.match(source, /"\$CURL_BIN" -q/);
  assert.match(source, /run-server-switch-candidate-resource-sample/);
  assert.match(source, /monitor_owner_ipv4/);
  assert.match(source, /server-switch-candidate-owner-ip-observation/);
  assert.match(source, /kill -TERM "\$K6_PID"/);
  assert.match(source, /Owner IPv4 changed or could not be revalidated while the origin exception was active/);
  assert.match(source, /ADMIN_RUNTIME_ACCEPTANCE_SIGNING_KEY/);
  assert.match(source, /Candidate and admin runtime acceptance signing keys must be distinct/);
  assert.match(source, /runtime-acceptance\.json\.signing-request\.json/);
  assert.match(source, /finalize-admin-runtime-acceptance-signature/);
  assert.match(source, /Hostinger runtime .*trust differs from the owner-pinned trust/);
  assert.match(source, /noPrivateKeyOnHost/);
  assert.ok(source.indexOf('Owner-held runtime signer') < source.indexOf('--create --expected-sha'));
  assert.match(source, /REMOTE_ORIGIN_GUARD.*server-switch-origin-guard/);
  assert.match(source, /REMOTE_ORIGIN_GUARD\} preflight/);
  assert.match(source, /candidate-origin-recovery-receipt/);
  assert.ok(source.indexOf('monitor_owner_ipv4 &') < source.indexOf('ORIGIN_TOOL" --apply'));
  assert.match(source, /kill -TERM "\$RUNNER_PID"/);
  assert.match(source, /REMOTE_EVIDENCE_EXPORTER/);
  assert.doesNotMatch(source, /sudo -n \/bin\/cat/);
  for (const option of ['ControlMaster=no', 'ControlPath=none', 'ControlPersist=no', 'ClearAllForwardings=yes']) {
    assert.match(source, new RegExp(option), `runner must pin ${option}`);
  }
  assert.doesNotMatch(source, /ssh -G|ssh_clearallforwardings/);
  assert.match(source, /RUNTIME_INSTALL_ALLOWED_SIGNERS/);
  assert.match(source, /RUNTIME_COMMISSION_ALLOWED_SIGNERS/);
  assert.match(source, /neryth-runtime-acceptance-installer-v1/);
  assert.match(source, /neryth-runtime-acceptance-install/);
  assert.match(source, /runtime-authority-commission\.json/);
  assert.match(source, /validate-commission-bundle/);
  assert.match(source, /commissionReceiptSha256/);
  assert.match(source, /commissionId/);
  assert.match(source, /commissionedAuthorities/);
  assert.match(source, /--commission-preflight "\$COMMISSION_PREFLIGHT"/);
  assert.match(source, /\.artifactCount == 32/);
  assert.match(source, /adminTransferInternal/);
  assert.match(source, /fixtureWrapperInternal/);
  assert.match(source, /fixtureContract/);
  assert.match(source, /FIXTURE_TOOL" --preflight/);
  assert.match(source, /--commission-preflight "\$COMMISSION_PREFLIGHT"/);
  assert.match(source, /commission-signature/);
  assert.match(source, /neryth-runtime-authority-commission-v1/);
  assert.match(source, /readonly GIT_BIN="\$\{TOOL_ROOT\}\/git"/);
  assert.match(source, /\["git","k6","node"\]/);
});

test('runner rejects ambient proxy and Node injection before dry-run trust checks', () => {
  const item = fixture();
  const result = spawnSync('bash', [runner, '--dry-run', '--expected-sha', sha,
    '--request', item.manifestPath, '--result-dir', item.results], {
    cwd: root, encoding: 'utf8', env: cleanEnvironment({ PATH: `${item.bin}:${process.env.PATH}`, NODE_OPTIONS: '--require=/tmp/evil.js' }),
  });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /unsafe ambient environment/);
});

test('canonical package gate retains every critical control-plane suite and shell entrypoint', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  const command = pkg.scripts['check:server-switch'];
  for (const file of [
    'scripts/verify-admin-control-plane-cutover-receipt.test.cjs',
    'scripts/server-switch-admin-control-plane-transfer.test.cjs',
    'scripts/owner-mac-sign-admin-control-plane-request.test.cjs',
    'scripts/commission-admin-runtime-authority.test.cjs',
    'scripts/produce-owner-runtime-attestations.test.cjs',
  ]) assert.match(command, new RegExp(file.replaceAll('.', '\\.')));
  assert.match(command, /--test-concurrency=1/);
  for (const file of ['scripts/server-switch-admin-control-plane-transfer.sh',
    'scripts/launch-owner-runtime-attestations.sh']) assert.ok(command.includes(file), file);
  const ci = fs.readFileSync(path.join(root, '.github', 'workflows', 'ci.yml'), 'utf8');
  assert.match(ci, /npm run check:server-switch/);
});
