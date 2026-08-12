import crypto from 'crypto';

const MAX_SIGNATURE_SKEW_SECONDS = 300;

export function signWebhookDelivery(secret: string, timestamp: string, deliveryId: string, body: string): string {
  return crypto.createHmac('sha256', secret).update(`${timestamp}.${deliveryId}.${body}`, 'utf8').digest('hex');
}

export function verifyWebhookDelivery(input: {
  secret: string;
  timestamp: string;
  deliveryId: string;
  body: string;
  signature: string;
  nowSeconds?: number;
  replayKeys: Set<string>;
}): { ok: true } | { ok: false; code: string } {
  const now = input.nowSeconds ?? Math.floor(Date.now() / 1000);
  if (!/^\d+$/.test(input.timestamp)) return { ok: false, code: 'WEBHOOK_SIGNATURE_INVALID' };
  const timestamp = Number(input.timestamp);
  if (!Number.isSafeInteger(timestamp) || Math.abs(now - timestamp) > MAX_SIGNATURE_SKEW_SECONDS) {
    return { ok: false, code: 'WEBHOOK_TIMESTAMP_STALE' };
  }
  if (!input.deliveryId || input.deliveryId.length > 200) return { ok: false, code: 'WEBHOOK_DELIVERY_ID_INVALID' };
  const signature = input.signature.startsWith('sha256=') ? input.signature.slice(7) : input.signature;
  if (!/^[0-9a-f]{64}$/i.test(signature)) return { ok: false, code: 'WEBHOOK_SIGNATURE_INVALID' };
  const expected = Buffer.from(signWebhookDelivery(input.secret, input.timestamp, input.deliveryId, input.body), 'hex');
  const actual = Buffer.from(signature, 'hex');
  if (expected.length !== actual.length || !crypto.timingSafeEqual(expected, actual)) return { ok: false, code: 'WEBHOOK_SIGNATURE_INVALID' };
  if (input.replayKeys.has(input.deliveryId)) return { ok: false, code: 'WEBHOOK_REPLAY' };
  input.replayKeys.add(input.deliveryId);
  return { ok: true };
}
