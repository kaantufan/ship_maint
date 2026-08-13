import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMockReq, createMockRes } from '../__tests__/helpers';

const { transactionMock, hashMock, queueInvitationIntentMock } = vi.hoisted(() => ({
  transactionMock: vi.fn(),
  hashMock: vi.fn(),
  queueInvitationIntentMock: vi.fn(),
}));

vi.mock('../config/database', () => ({ prisma: { $transaction: transactionMock } }));
vi.mock('bcryptjs', () => ({ default: { hash: hashMock } }));
vi.mock('../services/tenantAccessInvitationDelivery', () => ({
  queueInvitationIntent: queueInvitationIntentMock,
}));

import router from './registration';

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
};

describe('beta self-registration', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.ENABLE_SELF_REGISTRATION = 'true';
    process.env.SELF_REGISTRATION_BETA_ALLOWLIST = 'pilot@example.com';
    hashMock.mockResolvedValue('password-hash');
    queueInvitationIntentMock.mockResolvedValue({ outboxId: 'outbox-1' });
  });

  afterEach(() => {
    delete process.env.ENABLE_SELF_REGISTRATION;
    delete process.env.SELF_REGISTRATION_BETA_ALLOWLIST;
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
        companyId: 'company-1', userId: 'user-1', workspace: 'pilot-shipping',
        delivery: { outboxId: 'outbox-1', status: 'QUEUED', accepted: false, delivered: false },
      },
    });
    expect(tx.user.create).toHaveBeenCalledWith({ data: expect.objectContaining({
      companyId: 'company-1', email: 'pilot@example.com', passwordHash: 'password-hash',
      role: 'ADMIN', status: 'PENDING', emailVerified: false,
    }) });
    expect(queueInvitationIntentMock).toHaveBeenCalledWith(tx, expect.objectContaining({
      companyId: 'company-1', enforceCooldown: false, reason: 'CREATE',
    }));
  });

  it.each([
    [{ ...validBody, companyName: 'x' }, 'INVALID_REGISTRATION'],
    [{ ...validBody, subdomain: 'Invalid Code!' }, 'INVALID_ORGANIZATION_CODE'],
    [{ ...validBody, password: 'weak' }, 'INVALID_PASSWORD_POLICY'],
  ])('rejects invalid registration input before a transaction', async (body, code) => {
    const req = createMockReq({ body });
    const res = createMockRes();

    await handler()(req, res);

    expect(res.statusCode).toBe(400);
    expect(res.body.error.code).toBe(code);
    expect(transactionMock).not.toHaveBeenCalled();
  });

  it('returns a bounded conflict for an existing workspace', async () => {
    transactionMock.mockImplementation(async (callback: (client: never) => unknown) => callback({
      company: { findUnique: vi.fn().mockResolvedValue({ id: 'existing' }) },
    } as never));
    const req = createMockReq({ body: validBody });
    const res = createMockRes();

    await handler()(req, res);

    expect(res.statusCode).toBe(409);
    expect(res.body.error.code).toBe('REGISTRATION_CONFLICT');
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
