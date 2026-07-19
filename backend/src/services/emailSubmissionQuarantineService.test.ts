import { describe, expect, it, vi } from 'vitest';
import {
  NotificationDeliveryStatus,
  NotificationOutboxChannel,
  NotificationOutboxStatus,
} from '@prisma/client';
import {
  armEmailSubmission,
  quarantineEmailSubmission,
  reconcileExpiredEmailSubmissions,
} from './emailSubmissionQuarantineService';

const now = new Date('2026-07-19T10:00:00.000Z');
const row = {
  id: 'outbox-1',
  companyId: 'company-1',
  channel: NotificationOutboxChannel.EMAIL,
  lockToken: 'lock-1',
  domainEventId: 'event-1',
};

describe('email submission quarantine state machine', () => {
  it('arms one owned email submission with a deterministic deadline and correlation evidence', async () => {
    const updateMany = vi.fn().mockResolvedValue({ count: 1 });
    const db = { notificationOutbox: { updateMany } } as any;

    const armed = await armEmailSubmission(db, row, now, 'company-1.outbox-1');

    expect(armed).toMatchObject({
      startedAt: now,
      deadlineAt: new Date('2026-07-19T10:02:00.000Z'),
      transportCorrelationId: 'company-1.outbox-1',
      transportMessageId: expect.stringContaining('@'),
      attemptId: expect.any(String),
    });
    expect(updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        id: 'outbox-1',
        companyId: 'company-1',
        status: NotificationOutboxStatus.PROCESSING,
        lockToken: 'lock-1',
      }),
      data: expect.objectContaining({
        deliveryStatus: NotificationDeliveryStatus.SUBMITTING,
        submissionDeadlineAt: new Date('2026-07-19T10:02:00.000Z'),
      }),
    }));
  });

  it('does not arm non-email work or a row whose optimistic ownership was lost', async () => {
    const updateMany = vi.fn().mockResolvedValue({ count: 0 });
    const db = { notificationOutbox: { updateMany } } as any;

    await expect(armEmailSubmission(db, { ...row, channel: NotificationOutboxChannel.IN_APP }, now, 'ignored'))
      .resolves.toBeNull();
    expect(updateMany).not.toHaveBeenCalled();

    await expect(armEmailSubmission(db, row, now, 'company-1.outbox-1')).resolves.toBeNull();
    expect(updateMany).toHaveBeenCalledTimes(1);
  });

  it('quarantines only the matching attempt and truncates provider-safe reason evidence', async () => {
    const updateMany = vi.fn()
      .mockResolvedValueOnce({ count: 1 })
      .mockResolvedValueOnce({ count: 0 });
    const db = { notificationOutbox: { updateMany } } as any;
    const reason = 'X'.repeat(250);

    await expect(quarantineEmailSubmission(db, row, 'attempt-1', reason, now)).resolves.toBe(true);
    expect(updateMany.mock.calls[0][0]).toMatchObject({
      where: {
        id: 'outbox-1',
        companyId: 'company-1',
        status: NotificationOutboxStatus.PROCESSING,
        lockToken: 'lock-1',
        deliveryStatus: NotificationDeliveryStatus.SUBMITTING,
        submissionAttemptId: 'attempt-1',
      },
      data: expect.objectContaining({
        status: NotificationOutboxStatus.QUARANTINED,
        deliveryStatus: NotificationDeliveryStatus.SUBMISSION_UNKNOWN,
        quarantineReason: 'X'.repeat(200),
        lastError: 'EMAIL_SUBMISSION_UNKNOWN',
      }),
    });
    await expect(quarantineEmailSubmission(db, row, 'stale-attempt', reason, now)).resolves.toBe(false);
  });

  it('quarantines bounded stale candidates in the scoped non-raw fallback', async () => {
    const findMany = vi.fn().mockResolvedValue([{ id: 'outbox-1' }, { id: 'outbox-2' }]);
    const updateMany = vi.fn().mockResolvedValue({ count: 1 });
    const db = { notificationOutbox: { findMany, updateMany } } as any;

    await expect(reconcileExpiredEmailSubmissions(db, 'company-1', now, 500)).resolves.toBe(1);

    expect(findMany).toHaveBeenCalledWith({
      where: {
        companyId: 'company-1',
        channel: NotificationOutboxChannel.EMAIL,
        status: NotificationOutboxStatus.PROCESSING,
        deliveryStatus: NotificationDeliveryStatus.SUBMITTING,
        submissionDeadlineAt: { lte: now },
      },
      select: { id: true },
      orderBy: [{ submissionDeadlineAt: 'asc' }, { id: 'asc' }],
      take: 100,
    });
    expect(updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        companyId: 'company-1',
        id: { in: ['outbox-1', 'outbox-2'] },
        status: NotificationOutboxStatus.PROCESSING,
        deliveryStatus: NotificationDeliveryStatus.SUBMITTING,
      }),
      data: expect.objectContaining({
        status: NotificationOutboxStatus.QUARANTINED,
        deliveryStatus: NotificationDeliveryStatus.SUBMISSION_UNKNOWN,
        quarantineReason: 'SUBMISSION_DEADLINE_EXPIRED',
      }),
    }));
  });

  it('does not issue a fallback mutation when no stale candidates remain', async () => {
    const findMany = vi.fn().mockResolvedValue([]);
    const updateMany = vi.fn();
    const db = { notificationOutbox: { findMany, updateMany } } as any;

    await expect(reconcileExpiredEmailSubmissions(db, 'company-1', now, 0)).resolves.toBe(0);

    expect(findMany.mock.calls[0][0].take).toBe(1);
    expect(updateMany).not.toHaveBeenCalled();
  });

  it('uses the single-statement tenant-scoped raw reconciliation path when available', async () => {
    const queryRaw = vi.fn().mockResolvedValue([{ id: 'outbox-1' }, { id: 'outbox-2' }]);
    const db = { $queryRaw: queryRaw, notificationOutbox: { findMany: vi.fn(), updateMany: vi.fn() } } as any;

    await expect(reconcileExpiredEmailSubmissions(db, 'company-1', now, 2)).resolves.toBe(2);

    const query = queryRaw.mock.calls[0][0];
    expect(query.strings.join(' ')).toContain('FOR UPDATE SKIP LOCKED');
    expect(query.values).toContain('company-1');
    expect(db.notificationOutbox.findMany).not.toHaveBeenCalled();
  });
});
