import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NotificationDeliveryStatus, NotificationOutboxStatus, UserRole } from '@prisma/client';

const { getTenantPrismaMock, reconcileMock, authorizeActionMock } = vi.hoisted(() => ({
  getTenantPrismaMock: vi.fn(),
  reconcileMock: vi.fn(),
  authorizeActionMock: vi.fn(),
}));

vi.mock('../config/tenantPrisma', () => ({ getTenantPrisma: getTenantPrismaMock }));
vi.mock('../middleware', () => ({ authenticate: (_req: any, _res: any, next: any) => next() }));
vi.mock('../services/emailOutboxReconciliationService', () => ({
  reconcileGenericEmailOutbox: reconcileMock,
}));
vi.mock('../services/notificationActionAuthorizationService', () => ({
  authorizeNotificationAction: authorizeActionMock,
  NotificationActionAuthorizationError: class NotificationActionAuthorizationError extends Error {
    status: number;
    code: string;
    constructor(status: number, code: string, message: string) {
      super(message);
      this.status = status;
      this.code = code;
    }
  },
}));
vi.mock('../config/logger', () => ({ default: { error: vi.fn() } }));

import router from './notifications';
import { NotificationActionAuthorizationError } from '../services/notificationActionAuthorizationService';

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
    authorizeActionMock.mockResolvedValue({
      notificationId: 'notification-1',
      actionUrl: '/material-requests/11111111-1111-4111-8111-111111111111',
    });
  });

  it('passes only the current tenant actor to action-time deep-link authorization', async () => {
    const res = response();
    await routeHandler('post', '/:id/authorize-action')({
      user: { id: 'user-1', companyId: 'company-1', role: UserRole.TECHNICIAN },
      params: { id: 'notification-1' },
    } as never, res);

    expect(authorizeActionMock).toHaveBeenCalledWith(
      { tenant: true },
      { id: 'user-1', companyId: 'company-1', role: UserRole.TECHNICIAN },
      'notification-1',
    );
    expect(res.json).toHaveBeenCalledWith({
      success: true,
      data: {
        notificationId: 'notification-1',
        actionUrl: '/material-requests/11111111-1111-4111-8111-111111111111',
      },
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
    } as never, res);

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
    } as never, res);

    expect(res.status).toHaveBeenCalledWith(400);
    expect(getTenantPrismaMock).not.toHaveBeenCalled();
    expect(reconcileMock).not.toHaveBeenCalled();
  });

  it('maps a typed action authorization rejection to its stable contract', async () => {
    authorizeActionMock.mockRejectedValue(
      new NotificationActionAuthorizationError(403, 'NOTIFICATION_ACTION_FORBIDDEN', 'No action access'),
    );
    const res = response();

    await routeHandler('post', '/:id/authorize-action')({
      user: { id: 'user-1', companyId: 'company-1', role: UserRole.TECHNICIAN },
      params: { id: 'notification-1' },
    } as never, res);

    expect(res.status).toHaveBeenCalledWith(403);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({
      error: expect.objectContaining({ code: 'NOTIFICATION_ACTION_FORBIDDEN' }),
    }));
  });

  it('does not leak an unknown action authorization failure', async () => {
    authorizeActionMock.mockRejectedValue(new Error('database detail'));
    const res = response();

    await routeHandler('post', '/:id/authorize-action')({
      user: { id: 'user-1', companyId: 'company-1', role: UserRole.TECHNICIAN },
      params: { id: 'notification-1' },
    } as never, res);

    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({
      error: expect.objectContaining({ code: 'NOTIFICATION_ACTION_FAILED' }),
    }));
  });
});
