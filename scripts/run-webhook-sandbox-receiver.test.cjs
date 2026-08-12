const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const root = path.resolve(__dirname, '..');
const receiver = path.join(root, 'scripts', 'run-webhook-sandbox-receiver.mjs');

test('sandbox receiver is loopback-only, bounded, and syntax-valid', () => {
  assert.equal(fs.existsSync(receiver), true);
  execFileSync('node', ['--check', receiver], { cwd: root });
  const source = fs.readFileSync(receiver, 'utf8');
  assert.match(source, /127\.0\.0\.1|localhost/);
  assert.match(source, /HMAC|signature|timestamp/i);
  assert.match(source, /replay/i);
  assert.doesNotMatch(source, /deploy\.sh|cloudflare|sendgrid|publish/i);
});

test('receiver refuses a non-loopback bind', () => {
  const result = require('node:child_process').spawnSync('node', [receiver], {
    cwd: root,
    env: { ...process.env, WEBHOOK_RECEIVER_HOST: '0.0.0.0' },
    encoding: 'utf8',
  });
  assert.notEqual(result.status, 0);
  assert.match(`${result.stdout}${result.stderr}`, /loopback/i);
});

test('signature is timestamp-bound and replay-safe', async () => {
  const { signatureFor, verifyWebhookRequest } = await import(receiver);
  const replayKeys = new Set();
  const secret = 's'.repeat(32);
  const body = '{"event":"verification"}';
  const timestamp = '1700000000';
  const deliveryId = 'delivery-1';
  const signature = signatureFor(secret, timestamp, deliveryId, body);
  assert.deepEqual(verifyWebhookRequest({ secret, timestamp, deliveryId, signature: `sha256=${signature}`, body, nowSeconds: 1700000000, replayKeys }), { ok: true, replayKey: deliveryId });
  assert.deepEqual(verifyWebhookRequest({ secret, timestamp, deliveryId, signature, body, nowSeconds: 1700000000, replayKeys }), { ok: false, code: 'REPLAY' });
  assert.equal(verifyWebhookRequest({ secret, timestamp, deliveryId: 'delivery-2', signature, body, nowSeconds: 1700001000, replayKeys }).ok, false);
});
