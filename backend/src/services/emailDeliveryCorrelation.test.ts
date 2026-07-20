import { afterEach, describe, expect, it } from 'vitest';
import {
  buildConfiguredEmailDeliveryCorrelation,
  buildEmailDeliveryCorrelation,
  verifyEmailDeliveryCorrelation,
} from './emailDeliveryCorrelation';

const COMPANY_ID = '11111111-1111-4111-8111-111111111111';
const OUTBOX_ID = '22222222-2222-4222-8222-222222222222';
const SECRET = 'email-delivery-webhook-test-secret-at-least-32-bytes';

afterEach(() => {
  delete process.env.EMAIL_DELIVERY_WEBHOOK_ENABLED;
  delete process.env.EMAIL_DELIVERY_WEBHOOK_SECRET;
  delete process.env.EMAIL_DELIVERY_CORRELATION_SECRET;
  delete process.env.EMAIL_DELIVERY_CORRELATION_SECRET_PREVIOUS;
});

describe('email delivery correlation token', () => {
  it('round-trips tenant and outbox UUIDs through a compact domain-separated MAC', () => {
    const token = buildEmailDeliveryCorrelation(COMPANY_ID, OUTBOX_ID, SECRET);
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}\.[A-Za-z0-9_-]{43}$/);
    expect(token).toHaveLength(87);
    expect(verifyEmailDeliveryCorrelation(token, SECRET)).toEqual({ companyId: COMPANY_ID, outboxId: OUTBOX_ID });
  });

  it.each(['payload', 'signature'])('rejects tampered %s bytes', (part) => {
    const token = buildEmailDeliveryCorrelation(COMPANY_ID, OUTBOX_ID, SECRET);
    const [payload, signature] = token.split('.');
    const tampered = part === 'payload'
      ? `${payload.slice(0, -1)}${payload.endsWith('A') ? 'B' : 'A'}.${signature}`
      : `${payload}.${signature.slice(0, -1)}${signature.endsWith('A') ? 'B' : 'A'}`;
    expect(verifyEmailDeliveryCorrelation(tampered, SECRET)).toBeNull();
  });

  it('cannot be minted or verified with the provider-adapter webhook key', () => {
    const token = buildEmailDeliveryCorrelation(COMPANY_ID, OUTBOX_ID, SECRET);
    expect(verifyEmailDeliveryCorrelation(token, 'provider-adapter-webhook-secret-at-least-32-bytes')).toBeNull();
  });

  it('fails closed when callbacks are enabled without a usable secret', () => {
    process.env.EMAIL_DELIVERY_WEBHOOK_ENABLED = 'true';
    expect(() => buildConfiguredEmailDeliveryCorrelation(COMPANY_ID, OUTBOX_ID))
      .toThrow('EMAIL_DELIVERY_CORRELATION_SECRET_INVALID');
  });

  it('keeps legacy submission usable while callbacks are disabled', () => {
    expect(buildConfiguredEmailDeliveryCorrelation(COMPANY_ID, OUTBOX_ID)).toBe(OUTBOX_ID);
  });

  it('mints with the current key and verifies tokens from the bounded previous-key overlap', () => {
    const current = 'current-email-correlation-secret-at-least-32-bytes';
    const previous = 'previous-email-correlation-secret-at-least-32-bytes';
    process.env.EMAIL_DELIVERY_WEBHOOK_ENABLED = 'true';
    process.env.EMAIL_DELIVERY_CORRELATION_SECRET = current;
    process.env.EMAIL_DELIVERY_CORRELATION_SECRET_PREVIOUS = previous;

    const oldToken = buildEmailDeliveryCorrelation(COMPANY_ID, OUTBOX_ID, previous);
    const newToken = buildConfiguredEmailDeliveryCorrelation(COMPANY_ID, OUTBOX_ID);

    expect(verifyEmailDeliveryCorrelation(oldToken)).toEqual({ companyId: COMPANY_ID, outboxId: OUTBOX_ID });
    expect(verifyEmailDeliveryCorrelation(newToken)).toEqual({ companyId: COMPANY_ID, outboxId: OUTBOX_ID });
    expect(verifyEmailDeliveryCorrelation(newToken, previous)).toBeNull();
  });
});
