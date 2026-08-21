const assert = require('node:assert/strict');
const test = require('node:test');

const {
  buildAppOnlyOverride,
  buildRemoteRestoreCommand,
  validateApplyReceipt,
  validateRestoreReceipt,
  validateState,
} = require('./server-switch-origin-exception.cjs');

const sha = 'a'.repeat(40);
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

test('apply and restore evidence binds config hashes, watchdog, source IP, TLS, DNS, and direct abort', () => {
  const apply = {
    schemaVersion: 1, kind: 'server-switch-origin-exception-apply', expectedSha: sha,
    result: 'ACTIVE', targetIp: '203.0.113.44', ownerIpv4: '198.51.100.23',
    originalConfigSha256: '1'.repeat(64), overrideConfigSha256: '2'.repeat(64),
    watchdogUnit: `neryth-candidate-origin-${sha.slice(0, 12)}`, watchdogArmed: true,
    appOnly: true, trustedProxyUnchanged: true, directTlsVerified: true,
    directHealthStatus: 200, publicDnsStillSource: true,
    cloudflareReadbackSha256: '7'.repeat(64),
  };
  validateApplyReceipt(apply, sha);
  assert.throws(() => validateApplyReceipt({ ...apply, cloudflareReadbackSha256: undefined }, sha),
    /Cloudflare source proof/);
  const restore = {
    schemaVersion: 1, kind: 'server-switch-origin-exception-restore', expectedSha: sha,
    result: 'RESTORED', targetIp: apply.targetIp, ownerIpv4: apply.ownerIpv4,
    restoreSourceIp: apply.ownerIpv4,
    applyReceiptSha256: '3'.repeat(64), originalConfigSha256: apply.originalConfigSha256,
    overrideConfigSha256: apply.overrideConfigSha256, directTlsVerified: true,
    directOriginAborted: true, publicDnsStillSource: true, cloudflareReadbackSha256: '8'.repeat(64),
  };
  validateRestoreReceipt(restore, { expectedSha: sha, applyReceiptSha256: '3'.repeat(64), apply });
  assert.throws(() => validateRestoreReceipt({ ...restore, directOriginAborted: false }, { expectedSha: sha, applyReceiptSha256: '3'.repeat(64), apply }), /direct-origin abort/);
});

test('recovery state permits only the canonical runtime override and exact production restore', () => {
  const state = {
    schemaVersion: 1, kind: 'server-switch-origin-exception-state', expectedSha: sha,
    targetIp: '203.0.113.44', ownerIpv4: '198.51.100.23', sshAlias: 'neryth-candidate',
    knownHostsFile: '/private/evidence/known-hosts', originalConfigSha256: '1'.repeat(64),
    overrideConfigSha256: '2'.repeat(64), watchdogUnit: `neryth-candidate-origin-${sha.slice(0, 12)}`,
    remoteOverridePath: `/home/nerythdeploy/.local/state/neryth/candidate-origin-${sha}.Caddyfile`,
  };
  validateState(state, sha);
  const restore = buildRemoteRestoreCommand(state);
  assert.match(restore, /caddy reload --config \/etc\/caddy\/Caddyfile/);
  assert.match(restore, /systemctl stop neryth-candidate-origin-/);
  assert.throws(() => validateState({ ...state, remoteOverridePath: '/tmp/evil;id' }, sha), /recovery paths/);
});
