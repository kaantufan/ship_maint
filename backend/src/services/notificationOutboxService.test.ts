import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NotificationOutboxChannel, NotificationOutboxStatus } from '@prisma/client';

const { sendMailMock, sseMock } = vi.hoisted(() => ({
  sendMailMock: vi.fn().mockResolvedValue(true),
  sseMock: vi.fn(),
}));

vi.mock('../config/email', () => ({ sendMail: sendMailMock }));
vi.mock('../routes/notificationStream', () => ({ sendSSEToUser: sseMock }));
vi.mock('../config/logger', () => ({ default: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock('../config/database', () => ({ prisma: { company: { findMany: vi.fn().mockResolvedValue([]) } } }));
vi.mock('../config/tenantPrisma', () => ({ getTenantPrisma: vi.fn() }));

import {
  processNotificationOutboxRow,
  claimNotificationOutboxRows,
  NOTIFICATION_OUTBOX_MAX_ATTEMPTS,
} from './notificationOutboxService';

function row(overrides: Record<string, unknown> = {}) {
  return {
    id: 'outbox-1', companyId: 'company-1', facilityId: 'facility-1',
    eventType: 'MATERIAL_REQUEST_APPROVED', recipientId: 'user-1',
    recipientNameSnapshot: 'Requester', recipientEmailSnapshot: 'requester@example.test',
    channel: NotificationOutboxChannel.IN_APP, actionUrl: '/material-requests/request-1',
    title: 'Approved', message: 'Approved', payload: { materialRequestId: 'request-1' },
    status: NotificationOutboxStatus.PROCESSING, attemptCount: 1,
    availableAt: new Date(), lockExpiresAt: new Date(Date.now() + 60_000), lockToken: 'lock-1',
    ...overrides,
  } as any;
}

function db(overrides: Record<string, any> = {}) {
  return {
    notificationPreference: { findFirst: vi.fn().mockResolvedValue(null) },
    notification: { upsert: vi.fn().mockResolvedValue({ id: 'notification-1', createdAt: new Date() }) },
    notificationOutbox: { updateMany: vi.fn().mockResolvedValue({ count: 1 }), findMany: vi.fn() },
    ...overrides,
  } as any;
}

describe('notification outbox processor', () => {
  beforeEach(() => {
    sendMailMock.mockReset().mockResolvedValue(true);
    sseMock.mockReset();
  });

  it('upserts in-app delivery by outbox id and never duplicates the notification', async () => {
    const tenant = db({ notificationPreference: { findFirst: vi.fn().mockResolvedValue({ enabled: true }) } });
    const first = await processNotificationOutboxRow(tenant, row());
    const second = await processNotificationOutboxRow(tenant, row());
    expect(first).toBe('sent');
    expect(second).toBe('sent');
    expect(tenant.notification.upsert).toHaveBeenCalledTimes(2);
    expect(tenant.notification.upsert.mock.calls[0][0].where).toEqual({ companyId_outboxId: { companyId: 'company-1', outboxId: 'outbox-1' } });
    expect(sseMock).toHaveBeenCalledTimes(2);
  });

  it('dead-letters an unknown event without mapping it to SYSTEM_ALERT', async () => {
    const tenant = db();
    const result = await processNotificationOutboxRow(tenant, row({ eventType: 'NOT_A_REAL_EVENT' }));
    expect(result).toBe('dead');
    expect(tenant.notification.upsert).not.toHaveBeenCalled();
    expect(tenant.notificationOutbox.updateMany.mock.calls.at(-1)?.[0].data).toMatchObject({ status: NotificationOutboxStatus.DEAD_LETTER });
    expect(tenant.notificationOutbox.updateMany.mock.calls.at(-1)?.[0].data.lastError).toContain('UNKNOWN_NOTIFICATION_EVENT');
  });

  it('retries provider failure with bounded backoff and dead-letters at the limit', async () => {
    sendMailMock.mockResolvedValue(false);
    const tenant = db({ notificationPreference: { findFirst: vi.fn().mockResolvedValue({ enabled: true }) } });
    const result = await processNotificationOutboxRow(tenant, row({ channel: NotificationOutboxChannel.EMAIL, attemptCount: NOTIFICATION_OUTBOX_MAX_ATTEMPTS }));
    expect(result).toBe('dead');
    const update = tenant.notificationOutbox.updateMany.mock.calls.at(-1)?.[0];
    expect(update.data.status).toBe(NotificationOutboxStatus.DEAD_LETTER);
    expect(update.data.lastError).toContain('NOTIFICATION_EMAIL_PROVIDER_FAILED');
  });

  it('does not process a row after losing its lease', async () => {
    const tenant = db({ notificationOutbox: { updateMany: vi.fn().mockResolvedValue({ count: 0 }) } });
    const result = await processNotificationOutboxRow(tenant, row());
    expect(result).toBe('retry');
    expect(tenant.notification.upsert).not.toHaveBeenCalled();
  });

  it('claims pending and expired processing rows with the tenant predicate and skip-locked SQL', async () => {
    const rows = [row({ status: NotificationOutboxStatus.PENDING, lockToken: null })];
    const tx = {
      $queryRaw: vi.fn().mockResolvedValue(rows),
      notificationOutbox: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
    };
    const tenant = { $transaction: vi.fn(async (callback: (value: any) => Promise<any>) => callback(tx)) } as any;
    const claimed = await claimNotificationOutboxRows(tenant, 'company-1', 10);
    expect(claimed).toHaveLength(1);
    expect(tx.$queryRaw).toHaveBeenCalledTimes(1);
    const sql = String(tx.$queryRaw.mock.calls[0][0]?.strings?.join('') ?? tx.$queryRaw.mock.calls[0][0]);
    expect(sql).toContain('FOR UPDATE SKIP LOCKED');
    expect(sql).toContain('"companyId"');
    expect(tx.notificationOutbox.updateMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ companyId: 'company-1' }) }));
    expect(claimed[0].lockToken).toEqual(expect.any(String));
  });
});
