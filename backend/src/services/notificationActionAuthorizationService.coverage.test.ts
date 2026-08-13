import { UserRole } from '@prisma/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { TenantPrismaClient } from '../config/tenantPrisma';

const scope = vi.hoisted(() => ({ assertEntityFacilityAccess: vi.fn(), resolveWorkOrderParent: vi.fn() }));
vi.mock('./facilityScopeService', () => ({
  assertEntityFacilityAccess: scope.assertEntityFacilityAccess,
  resolveWorkOrderParent: scope.resolveWorkOrderParent,
}));

import { authorizeNotificationAction } from './notificationActionAuthorizationService';

const actor = { id: 'manager-1', companyId: 'company-1', role: UserRole.MANAGER };
const PO_ID = '22222222-2222-4222-8222-222222222222';
const REQUEST_ID = '33333333-3333-4333-8333-333333333333';

type NotificationActionTestDb = {
  notification: { findFirst: ReturnType<typeof vi.fn> };
  materialRequest: { findFirst: ReturnType<typeof vi.fn> };
  purchaseOrder: { findFirst: ReturnType<typeof vi.fn> };
};

function tenant(metadata: unknown): NotificationActionTestDb & TenantPrismaClient {
  return {
    notification: { findFirst: vi.fn().mockResolvedValue({ id: 'notification-1', userId: actor.id, companyId: actor.companyId, type: 'ACTION', metadata }) },
    materialRequest: { findFirst: vi.fn() },
    purchaseOrder: { findFirst: vi.fn() },
  } as unknown as NotificationActionTestDb & TenantPrismaClient;
}

describe('notification action authorization branch coverage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    scope.assertEntityFacilityAccess.mockResolvedValue(undefined);
  });

  it('allows only the recipient home action when metadata has no facility', async () => {
    await expect(authorizeNotificationAction(tenant({ actionUrl: '/' }), actor, 'notification-1'))
      .resolves.toEqual({ notificationId: 'notification-1', actionUrl: '/' });
  });

  it('revalidates procurement inbox role and facility access', async () => {
    const db = tenant({ actionUrl: '/procurement-inbox', facilityId: 'facility-1' });
    await expect(authorizeNotificationAction(db, actor, 'notification-1')).resolves.toMatchObject({ actionUrl: '/procurement-inbox' });
    expect(scope.assertEntityFacilityAccess).toHaveBeenCalledWith(db, actor, 'facility-1');

    scope.assertEntityFacilityAccess.mockRejectedValueOnce(new Error('foreign facility'));
    await expect(authorizeNotificationAction(db, actor, 'notification-1')).rejects.toMatchObject({ code: 'NOTIFICATION_ACTION_FORBIDDEN' });
    await expect(authorizeNotificationAction(tenant({ actionUrl: '/procurement-inbox' }), actor, 'notification-1'))
      .rejects.toMatchObject({ code: 'NOTIFICATION_ACTION_SCOPE_CHANGED' });
  });

  it('allows a current viewer purchase order and rejects missing or foreign rows', async () => {
    const db = tenant({ actionUrl: `/purchase-orders/${PO_ID}`, facilityId: 'facility-1' });
    db.purchaseOrder.findFirst.mockResolvedValue({ id: PO_ID, facilityId: 'facility-1' });
    await expect(authorizeNotificationAction(db, { ...actor, role: UserRole.VIEWER }, 'notification-1'))
      .resolves.toMatchObject({ actionUrl: `/purchase-orders/${PO_ID}` });

    db.purchaseOrder.findFirst.mockResolvedValueOnce(null);
    await expect(authorizeNotificationAction(db, actor, 'notification-1')).rejects.toMatchObject({ code: 'NOTIFICATION_ACTION_FORBIDDEN' });
    db.purchaseOrder.findFirst.mockResolvedValueOnce({ id: PO_ID, facilityId: 'facility-2' });
    await expect(authorizeNotificationAction(db, actor, 'notification-1')).rejects.toMatchObject({ code: 'NOTIFICATION_ACTION_SCOPE_CHANGED' });
  });

  it('rejects missing material requests and facility access revoked after delivery', async () => {
    const db = tenant({ actionUrl: `/material-requests/${REQUEST_ID}`, facilityId: 'facility-1' });
    db.materialRequest.findFirst.mockResolvedValueOnce(null);
    await expect(authorizeNotificationAction(db, actor, 'notification-1')).rejects.toMatchObject({ code: 'NOTIFICATION_ACTION_FORBIDDEN' });

    db.materialRequest.findFirst.mockResolvedValue({ id: REQUEST_ID, facilityId: 'facility-1', requestedById: actor.id });
    scope.assertEntityFacilityAccess.mockRejectedValueOnce(new Error('revoked'));
    await expect(authorizeNotificationAction(db, actor, 'notification-1')).rejects.toMatchObject({ code: 'NOTIFICATION_ACTION_FORBIDDEN' });
  });

  it('converts failed work-order resolution to the stable forbidden contract', async () => {
    scope.resolveWorkOrderParent.mockRejectedValueOnce(new Error('missing'));
    await expect(authorizeNotificationAction(tenant({
      actionUrl: '/work-orders/11111111-1111-4111-8111-111111111111', facilityId: 'facility-1',
    }), actor, 'notification-1')).rejects.toMatchObject({ code: 'NOTIFICATION_ACTION_FORBIDDEN' });
  });

  it.each([
    null, [], {}, { actionUrl: '' }, { actionUrl: '/safe?next=evil' }, { actionUrl: '/safe#fragment' },
    { actionUrl: '/safe\\evil' }, { actionUrl: '/safe\u0000evil' }, { actionUrl: '/%5cevil' },
    { actionUrl: '/', facilityId: 42 }, { actionUrl: '/', facilityId: 'x'.repeat(129) },
  ])('rejects malformed metadata and hostile navigation shapes', async (metadata) => {
    await expect(authorizeNotificationAction(tenant(metadata), actor, 'notification-1'))
      .rejects.toMatchObject({ code: 'NOTIFICATION_ACTION_UNSUPPORTED' });
  });
});
