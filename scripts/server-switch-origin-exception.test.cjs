const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const {
  buildAppOnlyOverride,
  buildOriginGuardCommand,
  buildRemoteRestoreCommand,
  readCommissionPreflight,
  validateActiveObservation,
  validateApplyReceipt,
  validateCloudflareReadback,
  validateRestoreReceipt,
  validateGuardRemote,
  validateState,
  sshArgs,
  sshEnvironment,
} = require('./server-switch-origin-exception.cjs');

const sha = 'a'.repeat(40);
const runNonce = 'b'.repeat(32);
const requestSha256 = 'c'.repeat(64);
const authority = {
  sourceTree: 'd'.repeat(40),
  installReceiptSha256: 'e'.repeat(64),
  commissionId: 'f'.repeat(64),
  commissionReceiptSha256: '0'.repeat(64),
};
const source = `
(cloudflare_origin_only) {
    route {
        @direct_origin not remote_ip 173.245.48.0/20 2c0f:f248::/32
        abort @direct_origin
    }
}

neryth.com {
    import cloudflare_origin_only
}
app.{$APP_DOMAIN:localhost} {
    import cloudflare_origin_only
}
admin.{$APP_DOMAIN:localhost} {
    import cloudflare_origin_only
}
`;

test('override allows one owner IPv4 only on app host and never trusts its forwarding headers', () => {
  const override = buildAppOnlyOverride(source, '198.51.100.23');
  assert.match(override, /candidate_owner_origin_only/);
  assert.match(override, /198\.51\.100\.23\/32/);
  assert.match(override, /2c0f:f248::\/32 198\.51\.100\.23\/32/);
  assert.match(override, /app\.\{\$APP_DOMAIN:localhost\}[\s\S]*import candidate_owner_origin_only/);
  assert.match(override, /neryth\.com[\s\S]*import cloudflare_origin_only/);
  assert.match(override, /admin\.\{\$APP_DOMAIN:localhost\}[\s\S]*import cloudflare_origin_only/);
  assert.equal((override.match(/198\.51\.100\.23\/32/g) || []).length, 1);
  assert.throws(() => buildAppOnlyOverride(source, '0.0.0.0'), /public owner IPv4/);
});

test('active observation cryptographically binds exact override and live watchdog proof', () => {
  const observedAt = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
  const value = {
    schemaVersion: 1, kind: 'server-switch-origin-exception-active-observation', expectedSha: sha,
    result: 'ACTIVE_OBSERVED', runNonce, requestSha256, observedAt, originalConfigSha256: '1'.repeat(64),
    overrideConfigSha256: '2'.repeat(64), reconstructedOriginalConfigSha256: '1'.repeat(64),
    trustedProxyBeforeSha256: '3'.repeat(64), trustedProxyAfterSha256: '3'.repeat(64),
    expectedActiveConfigSha256: '4'.repeat(64), activeConfigSha256: '4'.repeat(64),
    watchdogUnit: `neryth-candidate-origin-${sha.slice(0, 12)}-${runNonce.slice(0, 8)}`, watchdogActive: true,
    watchdogLoadState: 'loaded', watchdogActiveState: 'active',
    directTlsVerified: true, directHealthStatus: 200,
    authority,
  };
  validateActiveObservation(value, sha, Date.now());
  assert.throws(() => validateActiveObservation({ ...value, activeConfigSha256: '5'.repeat(64) }, sha, Date.now()), /active config/);
  assert.throws(() => validateActiveObservation({ ...value, trustedProxyAfterSha256: '6'.repeat(64) }, sha, Date.now()), /trusted proxy/);
});

test('apply and restore evidence binds config hashes, watchdog, source IP, TLS, DNS, and direct abort', () => {
  const apply = {
    schemaVersion: 1, kind: 'server-switch-origin-exception-apply', expectedSha: sha,
    result: 'ACTIVE', runNonce, requestSha256,
    targetIp: '203.0.113.44', sourceOriginIp: '192.0.2.10', ownerIpv4: '198.51.100.23',
    originalConfigSha256: '1'.repeat(64), overrideConfigSha256: '2'.repeat(64),
    reconstructedOriginalConfigSha256: '1'.repeat(64),
    trustedProxyBeforeSha256: '3'.repeat(64), trustedProxyAfterSha256: '3'.repeat(64),
    expectedActiveConfigSha256: '4'.repeat(64), activeConfigSha256: '4'.repeat(64),
    watchdogUnit: `neryth-candidate-origin-${sha.slice(0, 12)}-${runNonce.slice(0, 8)}`, watchdogArmed: true,
    watchdogLoadState: 'loaded', watchdogActiveState: 'active',
    appOnly: true, trustedProxyUnchanged: true, directTlsVerified: true,
    directHealthStatus: 200, publicDnsStillSource: true,
    cloudflareReadbackSha256: '7'.repeat(64),
    authority,
  };
  validateApplyReceipt(apply, sha);
  assert.throws(() => validateApplyReceipt({ ...apply, cloudflareReadbackSha256: undefined }, sha),
    /Cloudflare source proof/);
  const restore = {
    schemaVersion: 1, kind: 'server-switch-origin-exception-restore', expectedSha: sha,
    result: 'RESTORED', runNonce, requestSha256, targetIp: apply.targetIp, ownerIpv4: apply.ownerIpv4,
    restoreSourceIp: apply.ownerIpv4,
    applyReceiptSha256: '3'.repeat(64), originalConfigSha256: apply.originalConfigSha256,
    overrideConfigSha256: apply.overrideConfigSha256, directTlsVerified: true,
    directOriginAborted: true, publicDnsStillSource: true, cloudflareReadbackSha256: '8'.repeat(64),
    restoredExpectedActiveConfigSha256: '9'.repeat(64), restoredActiveConfigSha256: '9'.repeat(64),
    authority,
  };
  validateRestoreReceipt(restore, { expectedSha: sha, applyReceiptSha256: '3'.repeat(64), apply });
  assert.throws(() => validateRestoreReceipt({ ...restore, directOriginAborted: false }, { expectedSha: sha, applyReceiptSha256: '3'.repeat(64), apply }), /direct-origin abort/);
  assert.throws(() => validateRestoreReceipt({ ...restore, restoredActiveConfigSha256: '0'.repeat(64) },
    { expectedSha: sha, applyReceiptSha256: '3'.repeat(64), apply }), /active production config/);
});

test('recovery state permits only the canonical runtime override and exact production restore', () => {
  const state = {
    schemaVersion: 1, kind: 'server-switch-origin-exception-state', expectedSha: sha,
    runNonce, requestSha256, targetIp: '203.0.113.44', sourceOriginIp: '192.0.2.10',
    ownerIpv4: '198.51.100.23', sshAlias: 'neryth-candidate',
    knownHostsFile: '/private/evidence/known-hosts', originalConfigSha256: '1'.repeat(64),
    overrideConfigSha256: '2'.repeat(64), reconstructedOriginalConfigSha256: '1'.repeat(64),
    trustedProxyBeforeSha256: '3'.repeat(64), trustedProxyAfterSha256: '3'.repeat(64),
    watchdogUnit: `neryth-candidate-origin-${sha.slice(0, 12)}-${runNonce.slice(0, 8)}`,
    remoteOverridePath: `/var/lib/neryth/server-switch-origin/${sha}-${runNonce}.Caddyfile`,
    remoteJournalPath: `/var/lib/neryth/server-switch-origin/${sha}-${runNonce}.journal.json`,
    authority,
  };
  validateState(state, sha);
  const restore = buildRemoteRestoreCommand(state);
  assert.equal(restore, `/usr/bin/sudo -n /usr/local/libexec/neryth-gate/server-switch-origin-guard recover --expected-sha ${sha} --run-nonce ${runNonce} --request-sha256 ${requestSha256} --original-sha256 ${'1'.repeat(64)} --override-sha256 ${'2'.repeat(64)}`);
  assert.match(buildOriginGuardCommand(state, 'arm'), / arm .*--owner-ipv4 198\.51\.100\.23$/);
  assert.doesNotMatch(restore, /docker|compose|awk|sha256sum|systemctl|bash|sh -c/);
  const remote = { schemaVersion: 1, kind: 'neryth-server-switch-origin-guard', mode: 'recover',
    releaseSha: sha, runNonce, requestSha256, sourceIp: state.ownerIpv4,
    originalConfigSha256: state.originalConfigSha256, overrideConfigSha256: state.overrideConfigSha256,
    journalPath: state.remoteJournalPath, overridePath: state.remoteOverridePath,
    ...authority,
    expectedActiveConfigSha256: '4'.repeat(64), activeConfigSha256: '4'.repeat(64),
    overrideRemoved: true, watchdogActive: false, productionConfigRestored: true };
  validateGuardRemote(remote, state, 'recover');
  assert.throws(() => validateGuardRemote({ ...remote, commissionId: '1'.repeat(64) }, state, 'recover'),
    /commission authority/);
  assert.throws(() => validateGuardRemote({ ...remote, overrideRemoved: false }, state, 'recover'), /recovery proof/);
  assert.throws(() => validateState({ ...state, remoteOverridePath: '/tmp/evil;id' }, sha), /recovery paths/);
});

test('origin implementation delegates every mutation and readback to the fixed root guard', () => {
  const implementation = fs.readFileSync(require.resolve('./server-switch-origin-exception.cjs'), 'utf8');
  assert.match(implementation, /server-switch-origin-guard/);
  assert.match(implementation, /buildOriginGuardCommand\(state, 'arm'\)/);
  assert.match(implementation, /buildOriginGuardCommand\(state, 'apply'\)/);
  assert.match(implementation, /buildOriginGuardCommand\(state, 'status'\)/);
  assert.match(implementation, /buildRemoteRestoreCommand\(state\)/);
  assert.match(implementation, /readCommissionPreflight\(args\.commissionPreflight/);
  assert.match(implementation, /commissionReceiptSha256/);
  assert.doesNotMatch(implementation, /docker compose|systemd-run|sha256sum|\| awk|\.docker\/cli-plugins|DOCKER_CONFIG/);
  assert.ok(implementation.indexOf('writeExclusive(args.stateOut') < implementation.indexOf("buildOriginGuardCommand(state, 'arm')"));
  for (const option of ['ControlMaster=no', 'ControlPath=none', 'ControlPersist=no', 'ClearAllForwardings=yes']) {
    assert.match(implementation, new RegExp(option), `origin SSH must pin ${option}`);
  }
});

test('origin recovery SSH target cannot change after preflight config mutation', () => {
  const state = { targetIp: '186.240.150.172', knownHostsFile: '/private/evidence/known-hosts' };
  const before = sshArgs(state, '/usr/bin/true');
  process.env.HOME = '/tmp/hostile-home';
  const after = sshArgs({ ...state, sshAlias: 'attacker-alias' }, '/usr/bin/true');
  assert.deepEqual(after, before);
  assert.deepEqual(after.slice(0, 2), ['-F', '/dev/null']);
  assert.ok(after.includes('186.240.150.172'));
  assert.ok(after.includes('/Users/kaantufan/.ssh/neryth'));
  assert.deepEqual(sshEnvironment(), { PATH: '/usr/bin:/bin', HOME: '/var/empty',
    LANG: 'C', LC_ALL: 'C', TZ: 'UTC' });
});

test('origin accepts only the exact 32-artifact commissioned authority', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-origin-commission-'));
  fs.chmodSync(dir, 0o700);
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'preflight.json');
  const value = { schemaVersion: 1, kind: 'neryth-runtime-authority-preflight',
    tool: 'evidence-exporter', releaseSha: sha, ...authority, artifactCount: 32,
    artifacts: Array.from({ length: 32 }, (_, index) => ({ index })), ready: true };
  fs.writeFileSync(file, `${JSON.stringify(value)}\n`, { mode: 0o600, flag: 'wx' });
  assert.deepEqual(readCommissionPreflight(file, sha), authority);
  value.artifactCount = 29;
  value.artifacts = value.artifacts.slice(0, 29);
  fs.writeFileSync(file, `${JSON.stringify(value)}\n`, { mode: 0o600 });
  assert.throws(() => readCommissionPreflight(file, sha), /commission preflight/i);
});

test('Cloudflare source readback is fresh, exact-four-record, and cannot be precreated or forged', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-cf-readback-'));
  fs.chmodSync(dir, 0o700);
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'readback.json');
  const observedAt = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
  const recordNames = ['neryth.com', 'www.neryth.com', 'app.neryth.com', 'admin.neryth.com'];
  const value = { schemaVersion: 2, kind: 'server-switch-cloudflare-source-origin-readback',
    expectedSha: sha, result: 'SOURCE_STILL_ACTIVE', runNonce, requestSha256, observedAt,
    hostingerTargetIp: '203.0.113.44', sourceOriginIp: '192.0.2.10', publicDnsStillSource: true,
    records: recordNames.map((name, index) => ({ id: String(index + 1).repeat(32), name, type: 'A',
      content: '192.0.2.10', proxied: true, modifiedOn: observedAt })) };
  fs.writeFileSync(file, `${JSON.stringify(value)}\n`, { mode: 0o600, flag: 'wx' });
  validateCloudflareReadback(file, sha, '203.0.113.44', '192.0.2.10', runNonce, requestSha256);
  const stale = { ...value, observedAt: '2026-01-01T00:00:00Z' };
  fs.writeFileSync(file, `${JSON.stringify(stale)}\n`, { mode: 0o600 });
  assert.throws(() => validateCloudflareReadback(file, sha, '203.0.113.44', '192.0.2.10',
    runNonce, requestSha256), /stale/i);
  const forged = { ...value, records: value.records.map((record) => ({ ...record })) };
  forged.records[3].content = '203.0.113.44';
  fs.writeFileSync(file, `${JSON.stringify(forged)}\n`, { mode: 0o600 });
  assert.throws(() => validateCloudflareReadback(file, sha, '203.0.113.44', '192.0.2.10',
    runNonce, requestSha256), /invalid/i);
  fs.writeFileSync(file, `${JSON.stringify({ ...value, requestSha256: 'd'.repeat(64) })}\n`, { mode: 0o600 });
  assert.throws(() => validateCloudflareReadback(file, sha, '203.0.113.44', '192.0.2.10',
    runNonce, requestSha256), /invalid/i);
  assert.match(require('node:fs').readFileSync(require.resolve('./server-switch-origin-exception.cjs'), 'utf8'),
    /Cloudflare readback output is occupied/);
});
