const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const root = path.resolve(__dirname, '../..');
const files = ['src/api/client.ts', 'src/auth/session.ts', 'src/db/vault.ts', 'src/sync/engine.ts'];

test('has no token, lease, PRAGMA, DB path, payload, or principal logging surface', () => {
  for (const file of files) {
    const source = fs.readFileSync(path.join(root, file), 'utf8');
    assert.doesNotMatch(source, /console\.|logger\.|Sentry\.|captureMessage|captureException/, file);
  }
});

test('does not expose automatic device public-key replacement after login', () => {
  const api = fs.readFileSync(path.join(root, 'src/api/client.ts'), 'utf8');
  const pushTokenEndpoint = /`\/api\/v1\/mobile\/devices\/\$\{encodeURIComponent\(registration\.deviceId\)\}\/push-token`/g;
  assert.match(api, pushTokenEndpoint);
  const list = api.slice(api.indexOf('  async listDevices('), api.indexOf('  async revokeDevice('));
  const revoke = api.slice(api.indexOf('  async revokeDevice('), api.indexOf('  async logout('));
  assert.match(list, /'\/api\/v1\/mobile\/devices',[\s\S]*method: 'GET'[\s\S]*MobileDeviceListResponseSchema/);
  assert.match(revoke, /MOBILE_DEVICE_ID_PATTERN\.test\(deviceId\)/);
  assert.match(revoke, /`\/api\/v1\/mobile\/devices\/\$\{encodeURIComponent\(deviceId\)\}`,[\s\S]*method: 'DELETE'[\s\S]*MobileDeviceRevocationResponseSchema/);
  assert.doesNotMatch(api, /publicKey|SIGNING_KEY|replaceDeviceKey|rotateDeviceKey/);
  const signing = fs.readFileSync(path.join(root, 'src/security/deviceSigning.ts'), 'utf8');
  assert.match(signing, /allowCreate: boolean/);
  assert.match(signing, /if \(!input\.allowCreate\) throw new Error\('SIGNING_KEY_MISSING'\)/);
});
