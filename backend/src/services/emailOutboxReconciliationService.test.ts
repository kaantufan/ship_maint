import { describe, expect, it, vi } from 'vitest';
import {
  NotificationDeliveryStatus,
  NotificationOutboxStatus,
  NotificationReconciliationDecision,
  UserRole,
} from '@prisma/client';
import { reconcileGenericEmailOutbox } from './emailOutboxReconciliationService';

const companyId = '11111111-1111-4111-8111-111111111111';
const outboxId = '22222222-2222-4222-8222-222222222222';
const recipientId = '33333333-3333-4333-8333-333333333333';
const updatedAt = new Date('2026-07-19T10:00:00.000Z');
const now = new Date('2026-07-19T10:05:00.000Z');
const actor = { id: 'admin-1', companyId, name: 'Admin', role: UserRole.ADMIN };

function harness(recipientOverrides: Record<string, unknown> = {}) {
  const candidate = {
    id: outboxId,
    recipientId,
    eventType: 'PURCHASE_ORDER_APPROVAL_REQUIRED',
  };
  const notificationOutbox = {
    findFirst: vi.fn()
      .mockResolvedValueOnce(candidate)
      .mockResolvedValueOnce({
        ...candidate,
        status: NotificationOutboxStatus.QUARANTINED,
        deliveryStatus: NotificationDeliveryStatus.SUBMISSION_UNKNOWN,
        updatedAt,
      }),
    updateMany: vi.fn().mockResolvedValue({ count: 1 }),
  };
  const tx = {
    $queryRaw: vi.fn()
      .mockResolvedValueOnce([{ id: recipientId }])
      .mockResolvedValueOnce([{ id: outboxId }]),
    notificationOutbox,
    user: { findFirst: vi.fn().mockResolvedValue({
      id: recipientId,
      isActive: true,
      deletedAt: null,
      emailDeliveryComplaintAt: null,
      ...recipientOverrides,
    }) },
    activityLog: { create: vi.fn().mockResolvedValue({ id: 'audit-1' }) },
  };
  const db = {
    notificationOutbox,
    $transaction: vi.fn((run: (value: typeof tx) => unknown) => run(tx)),
  } as any;
  return { db, tx, notificationOutbox };
}

describe('generic email outbox reconciliation', () => {
  it('requeues one quarantined procurement email and writes a code-only audit in the same transaction', async () => {
    const h = harness();
    await expect(reconcileGenericEmailOutbox(h.db, actor, outboxId, {
      expectedOutboxVersion: updatedAt.toISOString(),
      decision: NotificationReconciliationDecision.RETRY_APPROVED,
      reasonCode: 'PROVIDER_CONFIRMED_NOT_ACCEPTED',
    }, now)).resolves.toEqual({
      id: outboxId,
      status: NotificationOutboxStatus.PENDING,
      deliveryStatus: NotificationDeliveryStatus.QUEUED,
    });
    const lockSql = h.tx.$queryRaw.mock.calls.map(([query]: any[]) => query.strings.join(' '));
    expect(lockSql[0]).toContain('FROM "users"');
    expect(lockSql[1]).toContain('FROM "notification_outbox"');
    expect(h.notificationOutbox.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ companyId, recipientId, updatedAt }),
      data: expect.objectContaining({
        status: NotificationOutboxStatus.PENDING,
        deliveryStatus: NotificationDeliveryStatus.QUEUED,
        reconciliationReasonCode: 'PROVIDER_CONFIRMED_NOT_ACCEPTED',
      }),
    }));
    expect(h.tx.activityLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        companyId,
        userId: actor.id,
        metadata: {
          outboxId,
          decision: NotificationReconciliationDecision.RETRY_APPROVED,
          reasonCode: 'PROVIDER_CONFIRMED_NOT_ACCEPTED',
        },
      }),
    });
  });

  it('fails closed when a complaint marker races ahead of an approved retry', async () => {
    const h = harness({ emailDeliveryComplaintAt: new Date('2026-07-19T10:01:00.000Z') });
    await expect(reconcileGenericEmailOutbox(h.db, actor, outboxId, {
      expectedOutboxVersion: updatedAt.toISOString(),
      decision: NotificationReconciliationDecision.RETRY_APPROVED,
      reasonCode: 'PROVIDER_CONFIRMED_NOT_ACCEPTED',
    }, now)).rejects.toMatchObject({ code: 'EMAIL_RECONCILIATION_INELIGIBLE' });
    expect(h.notificationOutbox.updateMany).not.toHaveBeenCalled();
    expect(h.tx.activityLog.create).not.toHaveBeenCalled();
  });

  it('rejects non-ADMIN roles and decision-incompatible reason codes before mutation', async () => {
    const forbidden = harness();
    await expect(reconcileGenericEmailOutbox(forbidden.db, { ...actor, role: UserRole.SUPER_ADMIN }, outboxId, {
      expectedOutboxVersion: updatedAt.toISOString(),
      decision: NotificationReconciliationDecision.CANCELLED,
      reasonCode: 'SECURITY_RESPONSE',
    }, now)).rejects.toMatchObject({ code: 'EMAIL_RECONCILIATION_ADMIN_REQUIRED' });
    expect(forbidden.notificationOutbox.findFirst).not.toHaveBeenCalled();

    const invalid = harness();
    await expect(reconcileGenericEmailOutbox(invalid.db, actor, outboxId, {
      expectedOutboxVersion: updatedAt.toISOString(),
      decision: NotificationReconciliationDecision.RETRY_APPROVED,
      reasonCode: 'SECURITY_RESPONSE',
    }, now)).rejects.toMatchObject({ code: 'EMAIL_RECONCILIATION_REASON_CODE_INVALID' });
    expect(invalid.notificationOutbox.findFirst).not.toHaveBeenCalled();
  });

  it.each([
    [{ expectedOutboxVersion: null, decision: NotificationReconciliationDecision.CANCELLED, reasonCode: 'SECURITY_RESPONSE' }, 'EXPECTED_OUTBOX_VERSION_REQUIRED'],
    [{ expectedOutboxVersion: '2026-07-19T10:00:00Z', decision: NotificationReconciliationDecision.CANCELLED, reasonCode: 'SECURITY_RESPONSE' }, 'EXPECTED_OUTBOX_VERSION_REQUIRED'],
    [{ expectedOutboxVersion: updatedAt.toISOString(), decision: 'RELEASE', reasonCode: 'SECURITY_RESPONSE' }, 'EMAIL_RECONCILIATION_INVALID'],
  ])('rejects malformed operator input before reading durable state', async (input, code) => {
    const h = harness();

    await expect(reconcileGenericEmailOutbox(h.db, actor, outboxId, input, now))
      .rejects.toMatchObject({ code });

    expect(h.notificationOutbox.findFirst).not.toHaveBeenCalled();
    expect(h.notificationOutbox.updateMany).not.toHaveBeenCalled();
    expect(h.tx.activityLog.create).not.toHaveBeenCalled();
  });

  it('rejects a malformed outbox identifier before durable lookup', async () => {
    const h = harness();

    await expect(reconcileGenericEmailOutbox(h.db, actor, '../other-tenant', {
      expectedOutboxVersion: updatedAt.toISOString(),
      decision: NotificationReconciliationDecision.CANCELLED,
      reasonCode: 'SECURITY_RESPONSE',
    }, now)).rejects.toMatchObject({ code: 'EMAIL_RECONCILIATION_INVALID' });

    expect(h.notificationOutbox.findFirst).not.toHaveBeenCalled();
    expect(h.db.$transaction).not.toHaveBeenCalled();
  });

  it('hides missing and non-procurement candidates behind the same not-found result', async () => {
    for (const candidate of [null, { id: outboxId, recipientId, eventType: 'SECURITY_PASSWORD_RESET' }]) {
      const h = harness();
      h.notificationOutbox.findFirst.mockReset().mockResolvedValue(candidate);

      await expect(reconcileGenericEmailOutbox(h.db, actor, outboxId, {
        expectedOutboxVersion: updatedAt.toISOString(),
        decision: NotificationReconciliationDecision.CANCELLED,
        reasonCode: 'SECURITY_RESPONSE',
      }, now)).rejects.toMatchObject({ code: 'EMAIL_RECONCILIATION_NOT_FOUND' });

      expect(h.db.$transaction).not.toHaveBeenCalled();
      expect(h.notificationOutbox.updateMany).not.toHaveBeenCalled();
    }
  });

  it.each([
    [[[]], 'recipient'],
    [[[{ id: recipientId }], []], 'outbox'],
  ])('fails closed when the locked %s disappears', async (rawResults, _label) => {
    const h = harness();
    h.tx.$queryRaw.mockReset();
    for (const result of rawResults) h.tx.$queryRaw.mockResolvedValueOnce(result);

    await expect(reconcileGenericEmailOutbox(h.db, actor, outboxId, {
      expectedOutboxVersion: updatedAt.toISOString(),
      decision: NotificationReconciliationDecision.CANCELLED,
      reasonCode: 'SECURITY_RESPONSE',
    }, now)).rejects.toMatchObject({ code: 'EMAIL_RECONCILIATION_NOT_FOUND' });

    expect(h.notificationOutbox.updateMany).not.toHaveBeenCalled();
    expect(h.tx.activityLog.create).not.toHaveBeenCalled();
  });

  it('fails closed when the locked row is missing or changed since operator review', async () => {
    const missing = harness();
    missing.notificationOutbox.findFirst.mockReset()
      .mockResolvedValueOnce({ id: outboxId, recipientId, eventType: 'PURCHASE_ORDER_APPROVAL_REQUIRED' })
      .mockResolvedValueOnce(null);
    await expect(reconcileGenericEmailOutbox(missing.db, actor, outboxId, {
      expectedOutboxVersion: updatedAt.toISOString(),
      decision: NotificationReconciliationDecision.CANCELLED,
      reasonCode: 'SECURITY_RESPONSE',
    }, now)).rejects.toMatchObject({ code: 'EMAIL_RECONCILIATION_NOT_FOUND' });
    expect(missing.notificationOutbox.updateMany).not.toHaveBeenCalled();

    const stale = harness();
    await expect(reconcileGenericEmailOutbox(stale.db, actor, outboxId, {
      expectedOutboxVersion: new Date(updatedAt.getTime() - 1_000).toISOString(),
      decision: NotificationReconciliationDecision.CANCELLED,
      reasonCode: 'SECURITY_RESPONSE',
    }, now)).rejects.toMatchObject({ code: 'EMAIL_RECONCILIATION_STALE' });
    expect(stale.notificationOutbox.updateMany).not.toHaveBeenCalled();
    expect(stale.tx.activityLog.create).not.toHaveBeenCalled();
  });

  it('rejects a row that is no longer quarantined before mutating it', async () => {
    const h = harness();
    h.notificationOutbox.findFirst.mockReset()
      .mockResolvedValueOnce({ id: outboxId, recipientId, eventType: 'PURCHASE_ORDER_APPROVAL_REQUIRED' })
      .mockResolvedValueOnce({
        id: outboxId,
        recipientId,
        eventType: 'PURCHASE_ORDER_APPROVAL_REQUIRED',
        status: NotificationOutboxStatus.PENDING,
        deliveryStatus: NotificationDeliveryStatus.QUEUED,
        updatedAt,
      });

    await expect(reconcileGenericEmailOutbox(h.db, actor, outboxId, {
      expectedOutboxVersion: updatedAt.toISOString(),
      decision: NotificationReconciliationDecision.CANCELLED,
      reasonCode: 'SECURITY_RESPONSE',
    }, now)).rejects.toMatchObject({ code: 'EMAIL_RECONCILIATION_INELIGIBLE' });

    expect(h.notificationOutbox.updateMany).not.toHaveBeenCalled();
    expect(h.tx.activityLog.create).not.toHaveBeenCalled();
  });

  it('cancels a quarantined email without requiring retry eligibility and writes the audit atomically', async () => {
    const h = harness({ isActive: false, deletedAt: now, emailDeliveryComplaintAt: now });

    await expect(reconcileGenericEmailOutbox(h.db, actor, outboxId, {
      expectedOutboxVersion: updatedAt.toISOString(),
      decision: NotificationReconciliationDecision.CANCELLED,
      reasonCode: 'SECURITY_RESPONSE',
    }, now)).resolves.toEqual({
      id: outboxId,
      status: NotificationOutboxStatus.DEAD_LETTER,
      deliveryStatus: NotificationDeliveryStatus.SUBMISSION_UNKNOWN,
    });

    expect(h.notificationOutbox.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        status: NotificationOutboxStatus.DEAD_LETTER,
        deliveryStatus: NotificationDeliveryStatus.SUBMISSION_UNKNOWN,
        processedAt: now,
        lastError: 'EMAIL_SUBMISSION_CANCELLED',
        reconciliationDecision: NotificationReconciliationDecision.CANCELLED,
      }),
    }));
    expect(h.tx.activityLog.create).toHaveBeenCalledTimes(1);
  });

  it('does not audit when the optimistic reconciliation update loses ownership', async () => {
    const h = harness();
    h.notificationOutbox.updateMany.mockResolvedValue({ count: 0 });

    await expect(reconcileGenericEmailOutbox(h.db, actor, outboxId, {
      expectedOutboxVersion: updatedAt.toISOString(),
      decision: NotificationReconciliationDecision.CANCELLED,
      reasonCode: 'SECURITY_RESPONSE',
    }, now)).rejects.toMatchObject({ code: 'EMAIL_RECONCILIATION_STALE' });

    expect(h.notificationOutbox.updateMany).toHaveBeenCalledTimes(1);
    expect(h.tx.activityLog.create).not.toHaveBeenCalled();
  });
});
