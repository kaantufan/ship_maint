import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMockReq, createMockRes } from '../__tests__/helpers';

const { transactionMock, enrollmentCountMock, hashMock, queueInvitationIntentMock, verifyTurnstileMock, createPendingEvaluationMock } = vi.hoisted(() => ({
  transactionMock: vi.fn(),
  enrollmentCountMock: vi.fn(),
  hashMock: vi.fn(),
  queueInvitationIntentMock: vi.fn(),
  verifyTurnstileMock: vi.fn(),
  createPendingEvaluationMock: vi.fn(),
}));

vi.mock('../config/database', () => ({
  prisma: { $transaction: transactionMock, selfServiceEnrollment: { count: enrollmentCountMock } },
}));
vi.mock('../utils/emailDeliverability', () => ({
  checkEmailDeliverability: vi.fn().mockResolvedValue({ ok: true }),
}));
vi.mock('bcryptjs', () => ({ default: { hash: hashMock } }));
vi.mock('../services/tenantAccessInvitationDelivery', () => ({
  queueInvitationIntent: queueInvitationIntentMock,
}));
vi.mock('../services/turnstileService', () => ({ verifyTurnstile: verifyTurnstileMock }));
vi.mock('../services/subscriptionLifecycleService', () => ({ createPendingEvaluation: createPendingEvaluationMock }));

import router from './registration';
import { canonicalRegistrationEmailDigest, exactRegistrationEmailDigest } from '../config/selfRegistration';

type RouteLayer = {
  route?: {
    path: string;
    methods: Record<string, boolean>;
    stack: Array<{ handle: (...args: unknown[]) => unknown }>;
  };
};

function handler() {
  const layer = (router as unknown as { stack: RouteLayer[] }).stack.find((entry) => entry.route?.path === '/' && entry.route.methods.post);
  if (!layer) throw new Error('Missing POST / registration route');
  return layer.route!.stack.at(-1)!.handle;
}

const validBody = {
  companyName: 'Pilot Shipping',
  name: 'Pilot Owner',
  subdomain: 'pilot-shipping',
  email: 'Pilot@Example.com',
  password: 'Str0ng!Password',
  turnstileToken: 'turnstile-token',
  acceptedTerms: true,
  termsVersion: '2026-11-14',
  acceptedPrivacy: true,
  privacyVersion: '2026-11-14',
  marketingConsent: false,
};

describe('public evaluation self-registration', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.SELF_REGISTRATION_MODE = 'evaluation';
    process.env.SELF_REGISTRATION_HMAC_SECRET = 'h'.repeat(32);
    hashMock.mockResolvedValue('password-hash');
    enrollmentCountMock.mockResolvedValue(0);
    verifyTurnstileMock.mockResolvedValue({ success: true });
    queueInvitationIntentMock.mockResolvedValue({
      outboxId: 'outbox-1',
      expiresAt: new Date('2026-08-24T00:00:00.000Z'),
    });
    createPendingEvaluationMock.mockResolvedValue({ id: 'subscription-1' });
  });

  afterEach(() => {
    delete process.env.SELF_REGISTRATION_MODE;
    delete process.env.SELF_REGISTRATION_HMAC_SECRET;
  });

  it('creates the pending tenant admin and queues verification atomically', async () => {
    const tx = {
      company: {
        findUnique: vi.fn().mockResolvedValue(null),
        create: vi.fn().mockResolvedValue({ id: 'company-1', subdomain: 'pilot-shipping' }),
      },
      user: { create: vi.fn().mockResolvedValue({ id: 'user-1', email: 'pilot@example.com' }) },
    };
    transactionMock.mockImplementation(async (callback: (client: typeof tx) => unknown) => callback(tx));
    const req = createMockReq({ body: validBody });
    const res = createMockRes();

    await handler()(req, res);

    expect(res.statusCode).toBe(202);
    expect(res.body).toMatchObject({
      success: true,
      data: {
        status: 'PENDING_EMAIL_VERIFICATION',
        delivery: { status: 'QUEUED', accepted: false, delivered: false, inboxPlacement: 'UNKNOWN' },
      },
    });
    expect(tx.user.create).toHaveBeenCalledWith({ data: expect.objectContaining({
      companyId: 'company-1', email: 'pilot@example.com', passwordHash: 'password-hash',
      role: 'ADMIN', status: 'PENDING', isActive: false, emailVerified: false,
    }) });
    expect(tx.company.create).toHaveBeenCalledWith({ data: expect.objectContaining({
      plan: 'evaluation',
      maxUsers: 25,
      maxFacilities: 999,
      status: 'pending',
      isActive: false,
    }) });
    expect(queueInvitationIntentMock).toHaveBeenCalledWith(tx, expect.objectContaining({
      companyId: 'company-1', enforceCooldown: false, reason: 'CREATE',
    }));
    expect(createPendingEvaluationMock).toHaveBeenCalledWith(tx, expect.objectContaining({
      companyId: 'company-1', ownerUserId: 'user-1', emailHash: expect.stringMatching(/^[a-f0-9]{64}$/),
    }));
  });

  it('claims the mailbox digest and passes the exact-address digest for rows stored before folding', async () => {
    const tx = {
      company: {
        findUnique: vi.fn().mockResolvedValue(null),
        create: vi.fn().mockResolvedValue({ id: 'company-1', subdomain: 'pilot-shipping' }),
      },
      user: { create: vi.fn().mockResolvedValue({ id: 'user-1', email: 'pi.lot+promo@gmail.com' }) },
    };
    transactionMock.mockImplementation(async (callback: (client: typeof tx) => unknown) => callback(tx));
    const res = createMockRes();

    await handler()(createMockReq({ body: { ...validBody, email: 'Pi.Lot+Promo@googlemail.com' } }), res);

    expect(res.statusCode).toBe(202);
    const secret = 'h'.repeat(32);
    expect(createPendingEvaluationMock).toHaveBeenCalledWith(tx, expect.objectContaining({
      emailHash: canonicalRegistrationEmailDigest('pilot@gmail.com', secret),
      exactEmailHash: exactRegistrationEmailDigest('pi.lot+promo@googlemail.com', secret),
    }));
    expect(canonicalRegistrationEmailDigest('pilot@gmail.com', secret))
      .not.toBe(exactRegistrationEmailDigest('pi.lot+promo@googlemail.com', secret));
  });

  it.each([
    [{ ...validBody, companyName: 'x' }, 'INVALID_REGISTRATION'],
    [{ ...validBody, subdomain: 'Invalid Code!' }, 'INVALID_ORGANIZATION_CODE'],
    [{ ...validBody, unexpected: 'field' }, 'INVALID_REGISTRATION'],
  ])('rejects invalid registration input before a transaction', async (body, code) => {
    const req = createMockReq({ body });
    const res = createMockRes();

    await handler()(req, res);

    expect(res.statusCode).toBe(400);
    expect(res.body.error.code).toBe(code);
    expect(transactionMock).not.toHaveBeenCalled();
  });

  it('returns a generic accepted response for an existing workspace', async () => {
    transactionMock.mockImplementation(async (callback: (client: never) => unknown) => callback({
      company: { findUnique: vi.fn().mockResolvedValue({ id: 'existing' }) },
    } as never));
    const req = createMockReq({ body: validBody });
    const res = createMockRes();

    await handler()(req, res);

    expect(res.statusCode).toBe(202);
    expect(res.body.data.status).toBe('PENDING_EMAIL_VERIFICATION');
    // Same bcrypt cost on the conflict path, over a random secret rather than the client's field.
    expect(hashMock).toHaveBeenCalledWith(expect.any(String), 12);
    expect(hashMock).not.toHaveBeenCalledWith(validBody.password, 12);
  });

  it.each([
    ['without a password', (({ password: _ignored, ...rest }) => rest)(validBody)],
    ['with a weak password from an older client', { ...validBody, password: 'weak' }],
    ['with a non-string password from an older client', { ...validBody, password: 12345 }],
  ])('accepts a sign-up %s and never derives the stored hash from it', async (_label, body) => {
    const tx = {
      company: { findUnique: vi.fn().mockResolvedValue(null), create: vi.fn().mockResolvedValue({ id: 'company-1' }) },
      user: { create: vi.fn().mockResolvedValue({ id: 'user-1', companyId: 'company-1', email: 'pilot@example.com' }) },
    };
    transactionMock.mockImplementation(async (callback: (client: never) => unknown) => callback(tx as never));
    const req = createMockReq({ body });
    const res = createMockRes();

    await handler()(req, res);

    expect(res.statusCode).toBe(202);
    expect(hashMock).toHaveBeenCalledTimes(1);
    const [hashed] = hashMock.mock.calls[0];
    expect(typeof hashed).toBe('string');
    expect(hashed).not.toBe('weak');
    expect(hashed).not.toBe(validBody.password);
    expect(tx.user.create).toHaveBeenCalledWith({ data: expect.objectContaining({ passwordHash: 'password-hash' }) });
  });

  it('does not leak an unexpected persistence failure', async () => {
    transactionMock.mockRejectedValue(new Error('connection contains secret'));
    const req = createMockReq({ body: validBody });
    const res = createMockRes();

    await handler()(req, res);

    expect(res.statusCode).toBe(500);
    expect(res.body.error).toEqual({
      code: 'REGISTRATION_FAILED', message: 'Registration could not be completed.',
    });
  });
});
