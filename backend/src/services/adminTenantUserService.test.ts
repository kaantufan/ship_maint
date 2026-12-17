import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Prisma, PrismaClient } from '@prisma/client';

const { quotaMock, invalidateUserCacheMock, disconnectPersonnelSocketsMock } = vi.hoisted(() => ({
  quotaMock: vi.fn(), invalidateUserCacheMock: vi.fn(), disconnectPersonnelSocketsMock: vi.fn(),
}));

vi.mock('./tenantQuotaService', () => ({ lockAndCheckTenantQuota: quotaMock }));
vi.mock('../middleware/auth', () => ({ invalidateUserCache: invalidateUserCacheMock }));
vi.mock('../socket/socketServer', () => ({ disconnectPersonnelSockets: disconnectPersonnelSocketsMock }));

import { changeAdminTenantUserAccess, listAdminTenantUsers } from './adminTenantUserService';

const NOW = new Date('2026-08-24T12:00:00.000Z');

function user(overrides: Record<string, unknown> = {}) {
  return {
    id: 'user-1', companyId: 'company-1', name: 'Operator One', email: 'operator@example.test',
    role: 'TECHNICIAN', status: 'APPROVED', isActive: true, emailVerified: true, deletedAt: null,
    updatedAt: new Date('2026-08-24T11:00:00.000Z'),
    activityLogs: [{ createdAt: new Date('2026-08-24T11:30:00.000Z') }],
    ...overrides,
  };
}

function db(overrides: Record<string, unknown> = {}) {
  const client = new PrismaClient();
  let transactionClient: Prisma.TransactionClient;
  const transaction = vi.fn(async (callback: (tx: Prisma.TransactionClient) => unknown) => callback(transactionClient));
  const base = Object.assign(Object.create(client) as PrismaClient, {
    $queryRaw: vi.fn().mockResolvedValue([{ id: 'locked' }]),
    company: { findFirst: vi.fn().mockResolvedValue({ id: 'company-1' }) },
    user: {
      findMany: vi.fn().mockResolvedValue([]), findFirst: vi.fn().mockResolvedValue(user()),
      count: vi.fn().mockResolvedValue(1), updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
    refreshToken: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
    deviceSession: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
    adminAuditLog: { create: vi.fn() },
    $transaction: transaction,
  });
  transactionClient = base;
  Object.assign(base, overrides);
  return base;
}

describe('platform-admin tenant user management', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    quotaMock.mockResolvedValue({ allowed: true, current: 1, max: 2 });
  });

  it('lists a tenant-bound page, excludes SUPER_ADMIN, and marks the final active tenant admin', async () => {
    const tenant = db();
    tenant.user.findMany.mockResolvedValue([user({ id: 'admin-1', role: 'ADMIN' })]);
    tenant.user.count.mockResolvedValueOnce(1).mockResolvedValueOnce(1);

    await expect(listAdminTenantUsers(tenant, {
      companyId: 'company-1', page: 2, pageSize: 10, search: '  operator  ',
    })).resolves.toMatchObject({
      total: 1, page: 2, pageSize: 10, totalPages: 1,
      data: [{ id: 'admin-1', lastActiveAdminRequired: true }],
    });
    expect(tenant.user.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        companyId: 'company-1', role: { not: 'SUPER_ADMIN' }, deletedAt: null,
        OR: [
          { name: { contains: 'operator', mode: 'insensitive' } },
          { email: { contains: 'operator', mode: 'insensitive' } },
        ],
      }),
      skip: 10, take: 10,
    }));
  });

  it('rejects cross-tenant and SUPER_ADMIN targets before mutation', async () => {
    const missing = db();
    missing.user.findFirst.mockResolvedValue(null);
    await expect(changeAdminTenantUserAccess(missing, {
      companyId: 'company-1', userId: 'foreign-user', action: 'SUSPEND', reason: 'Requested by owner', now: NOW,
    })).rejects.toMatchObject({ code: 'TENANT_USER_NOT_FOUND' });
    expect(missing.user.updateMany).not.toHaveBeenCalled();

    const elevated = db();
    elevated.user.findFirst.mockResolvedValue(user({ role: 'SUPER_ADMIN' }));
    await expect(changeAdminTenantUserAccess(elevated, {
      companyId: 'company-1', userId: 'user-1', action: 'SUSPEND', reason: 'Requested by owner', now: NOW,
    })).rejects.toMatchObject({ code: 'TENANT_SUPER_ADMIN_FORBIDDEN' });
    expect(elevated.user.updateMany).not.toHaveBeenCalled();
  });

  it('preserves the final active tenant administrator', async () => {
    const tenant = db();
    tenant.user.findFirst.mockResolvedValue(user({ role: 'ADMIN' }));
    tenant.user.count.mockResolvedValue(1);
    await expect(changeAdminTenantUserAccess(tenant, {
      companyId: 'company-1', userId: 'user-1', action: 'SUSPEND', reason: 'Requested by owner', now: NOW,
    })).rejects.toMatchObject({ code: 'LAST_ACTIVE_ADMIN_REQUIRED' });
    expect(tenant.user.updateMany).not.toHaveBeenCalled();
  });

  it('suspends with token clearing, security-version rotation, and session revocation', async () => {
    const tenant = db();
    await expect(changeAdminTenantUserAccess(tenant, {
      companyId: 'company-1', userId: 'user-1', action: 'SUSPEND', reason: '  Contract ended  ', now: NOW,
    })).resolves.toMatchObject({ action: 'SUSPEND', reason: 'Contract ended' });
    expect(tenant.user.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ id: 'user-1', companyId: 'company-1', isActive: true }),
      data: expect.objectContaining({
        isActive: false, securityVersion: { increment: 1 }, passwordResetToken: null,
        pendingEmailChangeToken: null, emailVerificationToken: null,
      }),
    }));
    expect(tenant.refreshToken.updateMany).toHaveBeenCalledWith({
      where: { userId: 'user-1', companyId: 'company-1', revokedAt: null }, data: { revokedAt: NOW },
    });
    expect(tenant.deviceSession.updateMany).toHaveBeenCalledWith({
      where: { userId: 'user-1', companyId: 'company-1', isActive: true }, data: { isActive: false },
    });
    expect(invalidateUserCacheMock).toHaveBeenCalledWith('user-1');
    expect(disconnectPersonnelSocketsMock).toHaveBeenCalledWith(
      'company-1', ['user-1'], 'platform-admin-access-changed',
    );
  });

  it('rejects unverified reactivation and enforces the tenant quota before activation', async () => {
    const unverified = db();
    unverified.user.findFirst.mockResolvedValue(user({ isActive: false, emailVerified: false }));
    await expect(changeAdminTenantUserAccess(unverified, {
      companyId: 'company-1', userId: 'user-1', action: 'REACTIVATE', reason: 'Access restored', now: NOW,
    })).rejects.toMatchObject({ code: 'TENANT_USER_EMAIL_UNVERIFIED' });
    expect(quotaMock).not.toHaveBeenCalled();

    const full = db();
    full.user.findFirst.mockResolvedValue(user({ isActive: false }));
    quotaMock.mockResolvedValueOnce({ allowed: false, current: 2, max: 2 });
    await expect(changeAdminTenantUserAccess(full, {
      companyId: 'company-1', userId: 'user-1', action: 'REACTIVATE', reason: 'Access restored', now: NOW,
    })).rejects.toMatchObject({ code: 'USER_LIMIT_REACHED' });
    expect(quotaMock).toHaveBeenCalledWith(full, 'company-1', 'user');
    expect(full.user.updateMany).not.toHaveBeenCalled();
  });

  it.each(['VIEWER', 'REQUESTER'])('reactivates a %s without using a seat when the seat limit is full', async (role) => {
    const tenant = db();
    tenant.user.findFirst.mockResolvedValue(user({ isActive: false, role }));
    quotaMock.mockResolvedValue({ allowed: false, current: 2, max: 2 });
    await expect(changeAdminTenantUserAccess(tenant, {
      companyId: 'company-1', userId: 'user-1', action: 'REACTIVATE', reason: 'Access restored', now: NOW,
    })).resolves.toMatchObject({ after: { isActive: true } });
    expect(tenant.user.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ isActive: true }) }));
  });

  it.each([
    [{ userId: '' }, 'INVALID_TENANT_USER_ACCESS_INPUT'],
    [{ action: 'DELETE' }, 'INVALID_TENANT_USER_ACCESS_INPUT'],
    [{ reason: '  ' }, 'INVALID_TENANT_USER_ACCESS_REASON'],
    [{ reason: 'x'.repeat(501) }, 'INVALID_TENANT_USER_ACCESS_REASON'],
    [{ now: new Date(NaN) }, 'INVALID_TENANT_USER_ACCESS_INPUT'],
  ])('rejects malformed access changes before taking locks: %j', async (overrides, code) => {
    const tenant = db();
    await expect(changeAdminTenantUserAccess(tenant, {
      companyId: 'company-1', userId: 'user-1', action: 'REACTIVATE', reason: 'Access restored', now: NOW,
      ...overrides,
    } as Parameters<typeof changeAdminTenantUserAccess>[1])).rejects.toMatchObject({ code });
    expect(tenant.$transaction).not.toHaveBeenCalled();
    expect(tenant.$queryRaw).not.toHaveBeenCalled();
    expect(invalidateUserCacheMock).not.toHaveBeenCalled();
  });

  it('rejects already-active reactivation and a lost activation race without publishing cache changes', async () => {
    const active = db();
    await expect(changeAdminTenantUserAccess(active, {
      companyId: 'company-1', userId: 'user-1', action: 'REACTIVATE', reason: 'Access restored', now: NOW,
    })).rejects.toMatchObject({ code: 'TENANT_USER_ALREADY_ACTIVE' });
    expect(quotaMock).not.toHaveBeenCalled();

    const raced = db();
    raced.user.findFirst.mockResolvedValue(user({ isActive: false }));
    raced.user.updateMany.mockResolvedValue({ count: 0 });
    await expect(changeAdminTenantUserAccess(raced, {
      companyId: 'company-1', userId: 'user-1', action: 'REACTIVATE', reason: 'Access restored', now: NOW,
    })).rejects.toMatchObject({ code: 'TENANT_USER_STATE_CONFLICT' });
    expect(invalidateUserCacheMock).not.toHaveBeenCalled();
    expect(disconnectPersonnelSocketsMock).not.toHaveBeenCalled();
  });

  it('enlists the audit callback in a caller-owned transaction before publishing restored access', async () => {
    const tenant = db({ $transaction: undefined });
    tenant.user.findFirst.mockResolvedValue(user({ isActive: false }));
    const onChanged = vi.fn().mockImplementation(async (transaction, result) => {
      expect(transaction).toBe(tenant);
      expect(result.after.isActive).toBe(true);
      expect(invalidateUserCacheMock).not.toHaveBeenCalled();
    });
    await expect(changeAdminTenantUserAccess(tenant, {
      companyId: 'company-1', userId: 'user-1', action: 'REACTIVATE', reason: '  Access restored  ', now: NOW,
    }, onChanged)).resolves.toMatchObject({ reason: 'Access restored', after: { isActive: true } });
    expect(onChanged).toHaveBeenCalledOnce();
    expect(tenant.user.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ companyId: 'company-1', isActive: false, emailVerified: true, deletedAt: null }),
      data: { isActive: true, securityVersion: { increment: 1 } },
    }));
    expect(invalidateUserCacheMock).toHaveBeenCalledWith('user-1');
    expect(tenant.refreshToken.updateMany).not.toHaveBeenCalled();
  });

  it('withholds access publication when the transactional audit callback fails', async () => {
    const tenant = db();
    tenant.user.findFirst.mockResolvedValue(user({ isActive: false }));
    await expect(changeAdminTenantUserAccess(tenant, {
      companyId: 'company-1', userId: 'user-1', action: 'REACTIVATE', reason: 'Access restored', now: NOW,
    }, async () => { throw new Error('audit unavailable'); })).rejects.toThrow('audit unavailable');
    expect(invalidateUserCacheMock).not.toHaveBeenCalled();
    expect(disconnectPersonnelSocketsMock).not.toHaveBeenCalled();
  });
});
