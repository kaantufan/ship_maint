import http from 'node:http';
import { createHmac, timingSafeEqual, randomBytes } from 'node:crypto';

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1']);
const MAX_BODY_BYTES = 512 * 1024;
const MAX_CLOCK_SKEW_SECONDS = 300;
const MAX_REPLAY_KEYS = 1000;

export function signatureFor(secret, timestamp, deliveryId, body) {
  return createHmac('sha256', secret).update(`${timestamp}.${deliveryId}.${body}`, 'utf8').digest('hex');
}

export function verifyWebhookRequest({ secret, timestamp, deliveryId, signature, body, nowSeconds = Math.floor(Date.now() / 1000), replayKeys = new Set() }) {
  const normalizedSignature = String(signature).replace(/^sha256=/, '');
  if (!secret || !/^\d+$/.test(String(timestamp)) || !deliveryId || String(deliveryId).length > 200 || !/^[0-9a-f]{64}$/i.test(normalizedSignature)) return { ok: false, code: 'INVALID_SIGNATURE' };
  const parsedTimestamp = Number(timestamp);
  if (!Number.isSafeInteger(parsedTimestamp) || Math.abs(nowSeconds - parsedTimestamp) > MAX_CLOCK_SKEW_SECONDS) return { ok: false, code: 'STALE_TIMESTAMP' };
  const expected = Buffer.from(signatureFor(secret, String(timestamp), String(deliveryId), body), 'hex');
  const actual = Buffer.from(normalizedSignature, 'hex');
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) return { ok: false, code: 'INVALID_SIGNATURE' };
  const replayKey = String(deliveryId);
  if (replayKeys.has(replayKey)) return { ok: false, code: 'REPLAY' };
  replayKeys.add(replayKey);
  while (replayKeys.size > MAX_REPLAY_KEYS) replayKeys.delete(replayKeys.values().next().value);
  return { ok: true, replayKey };
}

export function createSandboxReceiver({ secret, host = process.env.WEBHOOK_RECEIVER_HOST || '127.0.0.1', port = Number(process.env.WEBHOOK_RECEIVER_PORT || 0), nowSeconds } = {}) {
  if (!LOOPBACK_HOSTS.has(host)) throw new Error('Webhook sandbox receiver only binds to a loopback host.');
  if (!secret || typeof secret !== 'string' || secret.length < 32) throw new Error('Webhook sandbox receiver requires a disposable secret.');
  const replayKeys = new Set();
  const server = http.createServer((req, res) => {
    if (req.method === 'GET' && req.url === '/health') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    if (req.method !== 'POST') { res.writeHead(405); res.end(); return; }
    let bytes = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      bytes += chunk.length;
      if (bytes <= MAX_BODY_BYTES) chunks.push(chunk);
      else req.destroy();
    });
    req.on('end', () => {
      if (bytes > MAX_BODY_BYTES) { res.writeHead(413); res.end(); return; }
      const body = Buffer.concat(chunks).toString('utf8');
      const verification = verifyWebhookRequest({
        secret,
        timestamp: req.headers['x-webhook-timestamp'],
        deliveryId: req.headers['x-webhook-delivery'],
        signature: req.headers['x-webhook-signature'],
        body,
        nowSeconds,
        replayKeys,
      });
      if (!verification.ok) { res.writeHead(401, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: verification.code })); return; }
      res.writeHead(202, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ accepted: true }));
    });
  });
  return { server, host, port, replayKeys };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const host = process.env.WEBHOOK_RECEIVER_HOST || '127.0.0.1';
  const secret = process.env.WEBHOOK_RECEIVER_SECRET || randomBytes(32).toString('hex');
  const receiver = createSandboxReceiver({ secret, host });
  receiver.server.listen(receiver.port, receiver.host, () => {
    const address = receiver.server.address();
    console.log(JSON.stringify({ host: receiver.host, port: typeof address === 'object' && address ? address.port : null, ready: true }));
  });
  const close = () => receiver.server.close(() => process.exit(0));
  process.once('SIGINT', close);
  process.once('SIGTERM', close);
}
