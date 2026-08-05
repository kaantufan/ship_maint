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
  assert.doesNotMatch(api.replace(pushTokenEndpoint, ''), /\/api\/v1\/mobile\/devices|publicKey|SIGNING_KEY/);
  const signing = fs.readFileSync(path.join(root, 'src/security/deviceSigning.ts'), 'utf8');
  assert.match(signing, /allowCreate: boolean/);
  assert.match(signing, /if \(!input\.allowCreate\) throw new Error\('SIGNING_KEY_MISSING'\)/);
});
