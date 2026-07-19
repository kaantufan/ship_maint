import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NotificationDeliveryStatus, NotificationOutboxStatus, UserRole } from '@prisma/client';

const { getTenantPrismaMock, reconcileMock } = vi.hoisted(() => ({
  getTenantPrismaMock: vi.fn(),
  reconcileMock: vi.fn(),
}));

vi.mock('../config/tenantPrisma', () => ({ getTenantPrisma: getTenantPrismaMock }));
vi.mock('../middleware', () => ({ authenticate: (_req: any, _res: any, next: any) => next() }));
vi.mock('../services/emailOutboxReconciliationService', () => ({
  reconcileGenericEmailOutbox: reconcileMock,
}));
vi.mock('../config/logger', () => ({ default: { error: vi.fn() } }));

import router from './notifications';

function routeHandler(method: string, path: string) {
  const layer = (router as any).stack.find((candidate: any) => (
    candidate.route?.path === path && candidate.route?.methods?.[method]
  ));
  if (!layer) throw new Error(`Missing route ${method.toUpperCase()} ${path}`);
  return layer.route.stack.at(-1).handle;
}

function response() {
  const res: any = {
    status: vi.fn(),
    json: vi.fn(),
  };
  res.status.mockReturnValue(res);
  return res;
}

describe('notification email reconciliation route', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getTenantPrismaMock.mockReturnValue({ tenant: true });
    reconcileMock.mockResolvedValue({
      id: 'outbox-1',
      status: NotificationOutboxStatus.PENDING,
      deliveryStatus: NotificationDeliveryStatus.QUEUED,
    });
  });

  it('passes only the exact tenant actor and code-only operator decision to the service', async () => {
    const res = response();
    await routeHandler('post', '/outbox/:id/email-reconciliation')({
      user: { id: 'admin-1', companyId: 'company-1', name: 'Admin', role: UserRole.ADMIN },
      params: { id: 'outbox-1' },
      body: {
        expectedOutboxVersion: '2026-07-19T10:00:00.000Z',
        decision: 'RETRY_APPROVED',
        reasonCode: 'PROVIDER_CONFIRMED_NOT_ACCEPTED',
      },
    } as any, res);

    expect(getTenantPrismaMock).toHaveBeenCalledWith('company-1');
    expect(reconcileMock).toHaveBeenCalledWith(
      { tenant: true },
      { id: 'admin-1', companyId: 'company-1', name: 'Admin', role: UserRole.ADMIN },
      'outbox-1',
      {
        expectedOutboxVersion: '2026-07-19T10:00:00.000Z',
        decision: 'RETRY_APPROVED',
        reasonCode: 'PROVIDER_CONFIRMED_NOT_ACCEPTED',
      },
    );
    expect(res.json).toHaveBeenCalledWith({
      success: true,
      data: {
        id: 'outbox-1',
        status: NotificationOutboxStatus.PENDING,
        deliveryStatus: NotificationDeliveryStatus.QUEUED,
      },
    });
  });

  it('rejects unknown fields before tenant lookup or service mutation', async () => {
    const res = response();
    await routeHandler('post', '/outbox/:id/email-reconciliation')({
      user: { id: 'admin-1', companyId: 'company-1', role: UserRole.ADMIN },
      params: { id: 'outbox-1' },
      body: {
        expectedOutboxVersion: '2026-07-19T10:00:00.000Z',
        decision: 'CANCELLED',
        reasonCode: 'SECURITY_RESPONSE',
        reason: 'free text must never cross this boundary',
      },
    } as any, res);

    expect(res.status).toHaveBeenCalledWith(400);
    expect(getTenantPrismaMock).not.toHaveBeenCalled();
    expect(reconcileMock).not.toHaveBeenCalled();
  });
});
