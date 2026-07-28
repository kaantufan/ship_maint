import { describe, expect, it, vi } from 'vitest';
import { NotificationOutboxChannel, UserRole } from '@prisma/client';
import {
  PROCUREMENT_NOTIFICATION_EVENTS,
  defaultProcurementChannelEnabled,
  getProcurementNotificationPolicy,
  isProcurementNotificationEvent,
} from './procurementNotificationPolicy';
import { writeProcurementOutbox } from './procurementCommandService';

describe('procurement notification policy', () => {
  it('has an exhaustive closed event map', () => {
    for (const event of PROCUREMENT_NOTIFICATION_EVENTS) {
      expect(isProcurementNotificationEvent(event)).toBe(true);
      expect(getProcurementNotificationPolicy(event)?.notificationType).toBe(event);
    }
    expect(getProcurementNotificationPolicy('SYSTEM_ALERT')).toBeNull();
    expect(isProcurementNotificationEvent('unknown')).toBe(false);
    expect(PROCUREMENT_NOTIFICATION_EVENTS).toEqual(expect.arrayContaining([
      'MATERIAL_REQUEST_REOPENED',
      'MATERIAL_REQUEST_CANCELLED',
      'PURCHASE_ORDER_REOPENED',
    ]));
  });

  it('defaults procurement to in-app only', () => {
    expect(defaultProcurementChannelEnabled(NotificationOutboxChannel.IN_APP)).toBe(true);
    expect(defaultProcurementChannelEnabled(NotificationOutboxChannel.EMAIL)).toBe(false);
  });

  it('writes in-app by default and only writes email after explicit opt-in', async () => {
    const tx: any = {
      user: { findMany: vi.fn().mockResolvedValue([{
        id: 'u1',
        companyId: 'c1',
        name: 'User',
        email: 'u@example.test',
        role: UserRole.TECHNICIAN,
        emailDeliveryComplaintAt: null,
      }]) },
      facilityAssignment: { findMany: vi.fn().mockResolvedValue([{ userId: 'u1' }]) },
      notificationOutbox: { create: vi.fn().mockResolvedValue({}) },
      notificationPreference: { findMany: vi.fn().mockResolvedValue([{ userId: 'u1', channel: 'EMAIL', type: 'MATERIAL_REQUEST_APPROVED', enabled: true }]) },
    };
    await writeProcurementOutbox(tx, { id: 'actor', companyId: 'c1', name: 'Actor', role: 'MANAGER' as any }, 'c1', 'f1', 'event-1', [{ userId: 'u1', actionUrl: '/material-requests/r1', title: 'Approved', message: 'Approved', eventType: 'MATERIAL_REQUEST_APPROVED' }]);
    expect(tx.notificationOutbox.create).toHaveBeenCalledTimes(2);
    expect(tx.notificationOutbox.create.mock.calls.map((call: any[]) => call[0].data.channel)).toEqual(expect.arrayContaining(['IN_APP', 'EMAIL']));
  });

  it('rejects an unknown producer event before writing an outbox row', async () => {
    const tx: any = {
      user: { findMany: vi.fn().mockResolvedValue([{ id: 'u1', name: 'User', email: 'u@example.test' }]) },
      notificationOutbox: { create: vi.fn() },
      notificationPreference: { findMany: vi.fn().mockResolvedValue([]) },
    };
    await expect(writeProcurementOutbox(tx, { id: 'actor', companyId: 'c1', name: 'Actor', role: 'MANAGER' as any }, 'c1', 'f1', 'event-1', [{ userId: 'u1', actionUrl: '/x', title: 'x', message: 'x', eventType: 'NOT_A_REAL_EVENT' }])).rejects.toMatchObject({ code: 'PROCUREMENT_UNKNOWN_NOTIFICATION_EVENT' });
    expect(tx.notificationOutbox.create).not.toHaveBeenCalled();
  });
});
