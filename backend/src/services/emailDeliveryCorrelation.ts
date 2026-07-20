import crypto from 'node:crypto';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}\.[A-Za-z0-9_-]{43}$/;
const HMAC_CONTEXT = 'neryth-email-correlation-v1\n';

export interface EmailDeliveryCorrelation {
  companyId: string;
  outboxId: string;
}

function uuidBytes(value: string): Buffer {
  if (!UUID_PATTERN.test(value)) throw new Error('EMAIL_DELIVERY_CORRELATION_ID_INVALID');
  return Buffer.from(value.replace(/-/g, ''), 'hex');
}

function bytesUuid(value: Buffer): string {
  const hex = value.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function correlationSecret(): string | null {
  const secret = process.env.EMAIL_DELIVERY_CORRELATION_SECRET;
  if (secret && Buffer.byteLength(secret, 'utf8') >= 32) return secret;
  if (
    process.env.EMAIL_DELIVERY_WEBHOOK_ENABLED === 'true'
    || process.env.SENDGRID_EVENT_WEBHOOK_ENABLED === 'true'
    || process.env.SENDGRID_INVITATION_SMTP_ENABLED === 'true'
  ) {
    throw new Error('EMAIL_DELIVERY_CORRELATION_SECRET_INVALID');
  }
  return null;
}

function verificationSecrets(): string[] {
  const current = correlationSecret();
  if (!current) return [];
  const previous = process.env.EMAIL_DELIVERY_CORRELATION_SECRET_PREVIOUS;
  return previous && Buffer.byteLength(previous, 'utf8') >= 32
    ? [current, previous]
    : [current];
}

export function buildEmailDeliveryCorrelation(
  companyId: string,
  outboxId: string,
  secret: string,
): string {
  if (Buffer.byteLength(secret, 'utf8') < 32) throw new Error('EMAIL_DELIVERY_CORRELATION_SECRET_INVALID');
  const payload = Buffer.concat([uuidBytes(companyId), uuidBytes(outboxId)]).toString('base64url');
  const signature = crypto.createHmac('sha256', secret)
    .update(HMAC_CONTEXT, 'utf8')
    .update(payload, 'utf8')
    .digest('base64url');
  return `${payload}.${signature}`;
}

export function buildConfiguredEmailDeliveryCorrelation(companyId: string, outboxId: string): string {
  const secret = correlationSecret();
  return secret ? buildEmailDeliveryCorrelation(companyId, outboxId, secret) : outboxId;
}

export function verifyEmailDeliveryCorrelation(
  token: string,
  secret: string | readonly string[] | null = verificationSecrets(),
): EmailDeliveryCorrelation | null {
  const secrets = typeof secret === 'string' ? [secret] : secret ?? [];
  if (secrets.length === 0 || !TOKEN_PATTERN.test(token)) return null;
  const [payload, suppliedText] = token.split('.');
  const supplied = Buffer.from(suppliedText, 'base64url');
  const verified = secrets.some((candidate) => {
    const expected = crypto.createHmac('sha256', candidate)
      .update(HMAC_CONTEXT, 'utf8')
      .update(payload, 'utf8')
      .digest();
    return supplied.length === expected.length && crypto.timingSafeEqual(supplied, expected);
  });
  if (!verified) return null;
  const decoded = Buffer.from(payload, 'base64url');
  if (decoded.length !== 32) return null;
  const companyId = bytesUuid(decoded.subarray(0, 16));
  const outboxId = bytesUuid(decoded.subarray(16));
  if (!UUID_PATTERN.test(companyId) || !UUID_PATTERN.test(outboxId)) return null;
  return { companyId, outboxId };
}
