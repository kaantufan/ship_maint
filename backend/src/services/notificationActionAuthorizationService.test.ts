import { UserRole } from '@prisma/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { TenantPrismaClient } from '../config/tenantPrisma';

const scope = vi.hoisted(() => ({
  assertEntityFacilityAccess: vi.fn(),
  resolveWorkOrderParent: vi.fn(),
}));

vi.mock('./facilityScopeService', () => ({
  assertEntityFacilityAccess: scope.assertEntityFacilityAccess,
  resolveWorkOrderParent: scope.resolveWorkOrderParent,
}));

import {
  NotificationActionAuthorizationError,
  authorizeNotificationAction,
} from './notificationActionAuthorizationService';

const actor = {
  id: 'user-1',
  companyId: 'company-1',
  role: UserRole.TECHNICIAN,
};

function notification(overrides: Record<string, unknown> = {}) {
  return {
    id: 'notification-1',
    userId: actor.id,
    companyId: actor.companyId,
    type: 'WORK_ORDER_ASSIGNED',
    metadata: {
      actionUrl: '/work-orders/11111111-1111-4111-8111-111111111111',
      facilityId: 'facility-1',
    },
    ...overrides,
  };
}

function db(row: unknown = notification()) {
  const fake = {
    notification: { findFirst: vi.fn().mockResolvedValue(row) },
    materialRequest: { findFirst: vi.fn() },
    purchaseOrder: { findFirst: vi.fn() },
    certificate: { findFirst: vi.fn() },
    survey: { findFirst: vi.fn() },
  };
  return fake as typeof fake & TenantPrismaClient;
}

describe('notification action-time authorization', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    scope.resolveWorkOrderParent.mockResolvedValue({
      id: '11111111-1111-4111-8111-111111111111',
      facilityId: 'facility-1',
      assignedToId: actor.id,
    });
    scope.assertEntityFacilityAccess.mockResolvedValue(undefined);
  });

  it('opens the Support page for a support reply without any facility check', async () => {
    const tenant = db(notification({ type: 'SYSTEM_ALERT', metadata: { source: 'SUPPORT_THREAD', threadId: 'thread-1', actionUrl: '/support' } }));

    await expect(authorizeNotificationAction(tenant, { ...actor, role: UserRole.REQUESTER }, 'notification-1')).resolves.toEqual({
      actionUrl: '/support',
      notificationId: 'notification-1',
    });
    expect(scope.assertEntityFacilityAccess).not.toHaveBeenCalled();
    // Only the exact path: anything appended is still refused.
    await expect(authorizeNotificationAction(db(notification({ metadata: { actionUrl: '/support/../admin' } })), actor, 'notification-1')).rejects.toBeInstanceOf(NotificationActionAuthorizationError);
  });

  it('returns a work-order deep link only after current tenant, user and facility revalidation', async () => {
    const tenant = db();

    await expect(authorizeNotificationAction(tenant, actor, 'notification-1')).resolves.toEqual({
      actionUrl: '/work-orders/11111111-1111-4111-8111-111111111111',
      notificationId: 'notification-1',
    });
    expect(tenant.notification.findFirst).toHaveBeenCalledWith({
      where: { id: 'notification-1', companyId: actor.companyId, userId: actor.id },
      select: { id: true, companyId: true, userId: true, type: true, metadata: true },
    });
    expect(scope.resolveWorkOrderParent).toHaveBeenCalledWith(
      tenant,
      actor,
      '11111111-1111-4111-8111-111111111111',
    );
  });

  it.each([
    ['missing notification', null],
    ['foreign recipient', notification({ userId: 'user-other' })],
    ['foreign tenant', notification({ companyId: 'company-other' })],
  ])('fails closed for %s', async (_label, row) => {
    await expect(authorizeNotificationAction(db(row), actor, 'notification-1')).rejects.toMatchObject({
      code: 'NOTIFICATION_ACTION_NOT_FOUND',
      status: 404,
    });
  });

  it('rejects stale facility metadata even when the target row is otherwise visible', async () => {
    scope.resolveWorkOrderParent.mockResolvedValue({
      id: '11111111-1111-4111-8111-111111111111',
      facilityId: 'facility-other',
      assignedToId: actor.id,
    });

    await expect(authorizeNotificationAction(db(), actor, 'notification-1')).rejects.toMatchObject({
      code: 'NOTIFICATION_ACTION_SCOPE_CHANGED',
      status: 403,
    });
  });

  it('rechecks procurement role and facility instead of trusting a push payload snapshot', async () => {
    const tenant = db(notification({
      type: 'PURCHASE_ORDER_APPROVAL_REQUIRED',
      metadata: {
        actionUrl: '/purchase-orders/22222222-2222-4222-8222-222222222222',
        facilityId: 'facility-1',
      },
    }));
    tenant.purchaseOrder.findFirst.mockResolvedValue({ id: '22222222-2222-4222-8222-222222222222', facilityId: 'facility-1' });

    await expect(authorizeNotificationAction(tenant, { ...actor, role: UserRole.REQUESTER }, 'notification-1'))
      .rejects.toBeInstanceOf(NotificationActionAuthorizationError);
    expect(tenant.purchaseOrder.findFirst).not.toHaveBeenCalled();
  });

  it.each([
    UserRole.TECHNICIAN,
    UserRole.VIEWER,
    UserRole.REQUESTER,
  ])('applies material-request owner scope after a recipient is downgraded to %s', async (role) => {
    const tenant = db(notification({
      type: 'MATERIAL_REQUEST_APPROVED',
      metadata: {
        actionUrl: '/material-requests/33333333-3333-4333-8333-333333333333',
        facilityId: 'facility-1',
      },
    }));
    tenant.materialRequest.findFirst.mockResolvedValue({
      id: '33333333-3333-4333-8333-333333333333',
      facilityId: 'facility-1',
      requestedById: 'request-owner',
    });

    await expect(authorizeNotificationAction(tenant, { ...actor, role }, 'notification-1'))
      .rejects.toMatchObject({
        code: 'NOTIFICATION_ACTION_FORBIDDEN',
        status: 403,
      });
    expect(scope.assertEntityFacilityAccess).toHaveBeenCalledWith(tenant, { ...actor, role }, 'facility-1');
  });

  it('keeps the material-request owner deep link available to its current owner', async () => {
    const tenant = db(notification({
      type: 'MATERIAL_REQUEST_APPROVED',
      metadata: {
        actionUrl: '/material-requests/33333333-3333-4333-8333-333333333333',
        facilityId: 'facility-1',
      },
    }));
    tenant.materialRequest.findFirst.mockResolvedValue({
      id: '33333333-3333-4333-8333-333333333333',
      facilityId: 'facility-1',
      requestedById: actor.id,
    });

    await expect(authorizeNotificationAction(tenant, actor, 'notification-1')).resolves.toEqual({
      notificationId: 'notification-1',
      actionUrl: '/material-requests/33333333-3333-4333-8333-333333333333',
    });
  });

  it.each([
    ['certificate', '/certificates/44444444-4444-4444-8444-444444444444'],
    ['survey', '/surveys/44444444-4444-4444-8444-444444444444'],
  ] as const)('opens a %s reminder only while the vessel is still visible to the reader', async (model, actionUrl) => {
    const tenant = db(notification({ type: 'CERTIFICATE_EXPIRING', metadata: { actionUrl, facilityId: 'facility-1' } }));
    tenant[model].findFirst.mockResolvedValue({ id: '44444444-4444-4444-8444-444444444444', facilityId: 'facility-1' });

    await expect(authorizeNotificationAction(tenant, actor, 'notification-1'))
      .resolves.toEqual({ notificationId: 'notification-1', actionUrl });
    expect(tenant[model].findFirst).toHaveBeenCalledWith({
      where: { id: '44444444-4444-4444-8444-444444444444', companyId: 'company-1' },
      select: { id: true, facilityId: true },
    });
    expect(scope.assertEntityFacilityAccess).toHaveBeenCalledWith(tenant, actor, 'facility-1');

    scope.assertEntityFacilityAccess.mockRejectedValueOnce(new Error('unassigned'));
    await expect(authorizeNotificationAction(tenant, actor, 'notification-1'))
      .rejects.toMatchObject({ code: 'NOTIFICATION_ACTION_FORBIDDEN' });

    tenant[model].findFirst.mockResolvedValueOnce({ id: '44444444-4444-4444-8444-444444444444', facilityId: 'facility-2' });
    await expect(authorizeNotificationAction(tenant, actor, 'notification-1'))
      .rejects.toMatchObject({ code: 'NOTIFICATION_ACTION_SCOPE_CHANGED' });

    tenant[model].findFirst.mockResolvedValueOnce(null);
    await expect(authorizeNotificationAction(tenant, actor, 'notification-1'))
      .rejects.toMatchObject({ code: 'NOTIFICATION_ACTION_FORBIDDEN' });
  });

  it.each([
    'https://evil.test/path',
    '//evil.test/path',
    '/%2f%2fevil.test/path',
    '/unknown/11111111-1111-4111-8111-111111111111',
    '/work-orders/not-a-uuid',
  ])('rejects unsupported or hostile action URL %s', async (actionUrl) => {
    await expect(authorizeNotificationAction(db(notification({ metadata: { actionUrl } })), actor, 'notification-1'))
      .rejects.toMatchObject({ code: 'NOTIFICATION_ACTION_UNSUPPORTED' });
  });
});
