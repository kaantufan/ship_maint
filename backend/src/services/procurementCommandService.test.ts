import { describe, expect, it, vi } from 'vitest';
import { NotificationOutboxChannel, ProcurementAuditAction, ProcurementCommandStatus, ProcurementCommandType, UserRole } from '@prisma/client';
import { executeProcurementCommand, normalizedProcurementPayload, procurementPayloadHash, writeProcurementAudit, writeProcurementOutbox } from './procurementCommandService';

const actor = { id: 'actor', companyId: 'company', name: 'Actor', role: UserRole.TECHNICIAN } as const;
const input = {
  idempotencyKey: 'receipt-1',
  commandType: ProcurementCommandType.PURCHASE_RECEIPT_CREATE,
  companyId: actor.companyId,
  facilityId: 'facility',
  purchaseOrderId: 'po',
  payload: { items: [{ quantity: '0.1', purchaseOrderItemId: 'line' }] },
};

function db(existing: any = null) {
  const tx = {
    procurementCommand: {
      findFirst: vi.fn().mockResolvedValue(null),
      create: vi.fn().mockResolvedValue({ id: 'command' }),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
  };
  return {
    procurementCommand: { findFirst: vi.fn().mockResolvedValue(existing), create: vi.fn().mockResolvedValue({ id: 'failed-command' }) },
    $transaction: vi.fn(async (callback: (tx: any) => Promise<unknown>) => callback(tx)),
    tx,
  } as any;
}

describe('procurement command idempotency', () => {
  it('normalizes key material and rejects numeric decimal payloads', () => {
    expect(normalizedProcurementPayload(input, actor)).toContain('0.1');
    expect(procurementPayloadHash(input, actor)).toMatch(/^[a-f0-9]{64}$/);
    expect(normalizedProcurementPayload({ ...input, expectedVersion: 2 }, actor)).toContain('"expectedVersion":"2"');
    expect(() => normalizedProcurementPayload({ ...input, payload: { quantity: 0.1 } }, actor)).toThrowError(/canonical strings/);
    expect(() => normalizedProcurementPayload({ ...input, payload: { unsupported: () => undefined } }, actor))
      .toThrowError(/Unsupported procurement payload value/);
  });

  it('persists handler result and replays the stored result', async () => {
    const first = db();
    const authorize = vi.fn().mockResolvedValue(undefined);
    const handler = vi.fn().mockResolvedValue({ status: 'RECEIVED', quantity: '0.1' });
    const created = await executeProcurementCommand(first, actor, input, authorize, handler);
    expect(created.replayed).toBe(false);
    expect(handler).toHaveBeenCalledOnce();
    expect(first.tx.procurementCommand.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: ProcurementCommandStatus.PENDING }) }));
    expect(first.tx.procurementCommand.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: ProcurementCommandStatus.COMPLETED }) }));

    const stored = { id: created.commandId, payloadHash: procurementPayloadHash(input, actor), status: ProcurementCommandStatus.COMPLETED, result: { status: 'RECEIVED' } };
    const replayDb = db(stored);
    const replay = await executeProcurementCommand(replayDb, actor, input, authorize, handler);
    expect(replay.replayed).toBe(true);
    expect(replay.result).toEqual(stored.result);
    expect(handler).toHaveBeenCalledOnce();
    expect(authorize).toHaveBeenCalledTimes(2);
  });

  it('rejects idempotency key reuse with a different normalized payload', async () => {
    const stored = { id: 'command', payloadHash: 'different', status: ProcurementCommandStatus.COMPLETED, result: {} };
    await expect(executeProcurementCommand(db(stored), actor, input, async () => undefined, async () => ({}))).rejects.toMatchObject({ code: 'PROCUREMENT_IDEMPOTENCY_KEY_REUSE' });
  });

  it('leaves a failed command marker after a handler rollback', async () => {
    const first = db();
    await expect(executeProcurementCommand(
      first,
      actor,
      input,
      async () => undefined,
      async () => { throw Object.assign(new Error('state conflict'), { code: 'PROCUREMENT_VERSION_CONFLICT' }); },
    )).rejects.toMatchObject({ code: 'PROCUREMENT_VERSION_CONFLICT' });
    expect(first.procurementCommand.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ status: ProcurementCommandStatus.FAILED, errorCode: 'PROCUREMENT_VERSION_CONFLICT' }),
    }));
  });

  it('rejects invalid command scopes, parents, versions, and tenant mismatches', async () => {
    await expect(executeProcurementCommand(db(), actor, { ...input, companyId: '' }, async () => undefined, async () => ({})))
      .rejects.toMatchObject({ code: 'PROCUREMENT_SCOPE_REQUIRED' });
    await expect(executeProcurementCommand(db(), actor, { ...input, idempotencyKey: 'bad key' }, async () => undefined, async () => ({})))
      .rejects.toMatchObject({ code: 'PROCUREMENT_INVALID_IDEMPOTENCY_KEY' });
    await expect(executeProcurementCommand(db(), actor, { ...input, purchaseOrderId: undefined, materialRequestId: undefined }, async () => undefined, async () => ({})))
      .rejects.toMatchObject({ code: 'PROCUREMENT_PARENT_REQUIRED' });
    await expect(executeProcurementCommand(db(), actor, { ...input, expectedVersion: 0 }, async () => undefined, async () => ({})))
      .rejects.toMatchObject({ code: 'PROCUREMENT_INVALID_VERSION' });
    await expect(executeProcurementCommand(db(), actor, { ...input, companyId: 'other-company' }, async () => undefined, async () => ({})))
      .rejects.toMatchObject({ code: 'PROCUREMENT_TENANT_MISMATCH' });
  });

  it('keeps pending/failed idempotency rows deterministic and handles a transaction race', async () => {
    const pending = { id: 'pending', payloadHash: procurementPayloadHash(input, actor), status: ProcurementCommandStatus.PENDING, result: null };
    await expect(executeProcurementCommand(db(pending), actor, input, async () => undefined, async () => ({})))
      .rejects.toMatchObject({ code: 'PROCUREMENT_COMMAND_FAILED' });

    const failed = { id: 'failed', payloadHash: procurementPayloadHash(input, actor), status: ProcurementCommandStatus.FAILED, errorCode: 'BUSINESS_FAILED', result: null };
    await expect(executeProcurementCommand(db(failed), actor, input, async () => undefined, async () => ({})))
      .rejects.toMatchObject({ code: 'BUSINESS_FAILED' });

    const raced = db();
    const winner = { id: 'winner', payloadHash: procurementPayloadHash(input, actor), status: ProcurementCommandStatus.COMPLETED, result: { status: 'DONE' } };
    raced.tx.procurementCommand.findFirst.mockResolvedValue(winner);
    const authorize = vi.fn().mockResolvedValue(undefined);
    const replay = await executeProcurementCommand(raced, actor, input, authorize, async () => ({ status: 'NEVER' }));
    expect(replay).toEqual({ result: winner.result, replayed: true, commandId: 'winner' });
    expect(authorize).toHaveBeenCalledTimes(2);
  });

  it('handles duplicate-key P2002 replay and command completion CAS failure', async () => {
    const raced = db();
    const winner = { id: 'winner', payloadHash: procurementPayloadHash(input, actor), status: ProcurementCommandStatus.COMPLETED, result: { status: 'DONE' } };
    raced.procurementCommand.findFirst.mockResolvedValueOnce(null).mockResolvedValueOnce(winner);
    raced.tx.procurementCommand.findFirst.mockResolvedValue(winner);
    raced.$transaction.mockRejectedValueOnce({ code: 'P2002' });
    const authorizeInTransaction = vi.fn().mockResolvedValue(undefined);
    const replay = await executeProcurementCommand(
      raced,
      actor,
      input,
      async () => undefined,
      async () => ({ status: 'NEVER' }),
      { authorizeInTransaction },
    );
    expect(replay.replayed).toBe(true);
    expect(authorizeInTransaction).toHaveBeenCalledWith(raced.tx);

    const cas = db();
    cas.tx.procurementCommand.updateMany.mockResolvedValueOnce({ count: 0 });
    await expect(executeProcurementCommand(cas, actor, input, async () => undefined, async () => ({ status: 'DONE' })))
      .rejects.toMatchObject({ code: 'PROCUREMENT_COMMAND_WRITE_FAILED' });
    expect(cas.procurementCommand.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: ProcurementCommandStatus.FAILED }) }));
  });

  it('revalidates the live role and facility assignment inside the transaction', async () => {
    const guarded = db();
    guarded.tx.user = { findFirst: vi.fn().mockResolvedValue({ id: actor.id, role: UserRole.VIEWER }) };
    guarded.tx.facility = { findFirst: vi.fn().mockResolvedValue({ id: input.facilityId }) };
    guarded.tx.facilityAssignment = { findFirst: vi.fn().mockResolvedValue({ id: 'assignment' }) };
    const handler = vi.fn().mockResolvedValue({ status: 'MUST_NOT_RUN' });
    await expect(executeProcurementCommand(guarded, actor, input, async () => undefined, handler))
      .rejects.toMatchObject({ code: 'PROCUREMENT_ACTOR_ROLE_CHANGED' });
    expect(handler).not.toHaveBeenCalled();
    expect(guarded.tx.user.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ companyId: actor.companyId, isActive: true }) }));
  });

  it('runs aggregate authorization on the transaction client before mutation and replay', async () => {
    const first = db();
    const authorizeInTransaction = vi.fn(async (tx: any) => { tx.authorizationChecked = true; });
    const handler = vi.fn(async (tx: any) => {
      expect(tx.authorizationChecked).toBe(true);
      return { status: 'APPROVED' };
    });
    await executeProcurementCommand(first, actor, input, async () => undefined, handler, { authorizeInTransaction });
    expect(authorizeInTransaction).toHaveBeenCalledWith(first.tx);
    expect(handler).toHaveBeenCalledOnce();

    const stored = {
      id: 'command-replay',
      payloadHash: procurementPayloadHash(input, actor),
      status: ProcurementCommandStatus.COMPLETED,
      result: { status: 'APPROVED' },
    };
    const replayDb = db(stored);
    const replayAuthorization = vi.fn().mockResolvedValue(undefined);
    const replay = await executeProcurementCommand(
      replayDb,
      actor,
      input,
      async () => undefined,
      async () => ({ status: 'MUST_NOT_RUN' }),
      { authorizeInTransaction: replayAuthorization },
    );
    expect(replay.replayed).toBe(true);
    expect(replayAuthorization).toHaveBeenCalledWith(replayDb.tx);
  });

  it('writes tenant-scoped audit and preference-aware outbox rows', async () => {
    const tx: any = {
      procurementAudit: { create: vi.fn().mockResolvedValue({}) },
      user: { findMany: vi.fn().mockResolvedValue([{
        id: 'manager',
        companyId: actor.companyId,
        name: 'Manager',
        email: 'manager@example.test',
        role: UserRole.MANAGER,
        emailDeliveryComplaintAt: null,
      }]) },
      facilityAssignment: { findMany: vi.fn().mockResolvedValue([{ userId: 'manager' }]) },
      notificationPreference: { findMany: vi.fn().mockResolvedValue([{ userId: 'manager', channel: NotificationOutboxChannel.EMAIL, type: 'PURCHASE_ORDER_APPROVAL_REQUIRED', enabled: true }]) },
      notificationOutbox: { create: vi.fn().mockResolvedValue({}) },
    };
    await writeProcurementAudit(tx, actor, { companyId: actor.companyId, facilityId: 'facility', purchaseOrderId: 'po', action: ProcurementAuditAction.APPROVE, toState: 'APPROVED' });
    expect(tx.procurementAudit.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ purchaseOrderId: 'po', actorId: actor.id }) }));
    await expect(writeProcurementAudit(tx, actor, { companyId: actor.companyId, facilityId: 'facility', action: ProcurementAuditAction.APPROVE }))
      .rejects.toMatchObject({ code: 'PROCUREMENT_AUDIT_PARENT_REQUIRED' });

    await writeProcurementOutbox(tx, actor, actor.companyId, 'facility', 'event-1', [
      { userId: 'manager', actionUrl: '/purchase-orders/po', title: 'Approve', message: 'Approve', eventType: 'PURCHASE_ORDER_APPROVAL_REQUIRED' },
      { userId: 'manager', channel: NotificationOutboxChannel.EMAIL, actionUrl: '/purchase-orders/po', title: 'Approve', message: 'Approve', eventType: 'PURCHASE_ORDER_APPROVAL_REQUIRED' },
    ]);
    expect(tx.notificationOutbox.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ companyId: actor.companyId, recipientId: 'manager', channel: NotificationOutboxChannel.EMAIL }) }));
    expect(tx.notificationOutbox.create.mock.calls.some((call: any[]) => call[0].data.channel === NotificationOutboxChannel.IN_APP)).toBe(true);
    await expect(writeProcurementOutbox(tx, actor, actor.companyId, 'facility', 'event-2', [{ userId: 'manager', actionUrl: '//evil', title: 'Bad', message: 'Bad', eventType: 'PURCHASE_ORDER_APPROVAL_REQUIRED' }]))
      .rejects.toMatchObject({ code: 'PROCUREMENT_INVALID_ACTION_URL' });
    await expect(writeProcurementOutbox(tx, actor, actor.companyId, 'facility', '', []))
      .rejects.toMatchObject({ code: 'PROCUREMENT_EVENT_REQUIRED' });
  });

  it('locks and revalidates live actor, facility, and assignment rows', async () => {
    const guarded = db();
    guarded.tx.$queryRaw = vi.fn().mockResolvedValue([]);
    guarded.tx.user = { findFirst: vi.fn().mockResolvedValue({ id: actor.id, role: actor.role }) };
    guarded.tx.facility = { findFirst: vi.fn().mockResolvedValue({ id: input.facilityId }) };
    guarded.tx.facilityAssignment = { findFirst: vi.fn().mockResolvedValue({ id: 'assignment' }) };
    await expect(executeProcurementCommand(guarded, actor, input, async () => undefined, async () => ({ ok: true })))
      .resolves.toEqual(expect.objectContaining({ replayed: false }));
    expect(guarded.tx.$queryRaw).toHaveBeenCalledTimes(3);
    expect(guarded.tx.facilityAssignment.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ companyId: actor.companyId, facilityId: input.facilityId, userId: actor.id }),
    }));

    const admin = { ...actor, id: 'admin', role: UserRole.ADMIN };
    const adminDb = db();
    adminDb.tx.$queryRaw = vi.fn().mockResolvedValue([]);
    adminDb.tx.user = { findFirst: vi.fn().mockResolvedValue({ id: admin.id, role: admin.role }) };
    adminDb.tx.facility = { findFirst: vi.fn().mockResolvedValue({ id: input.facilityId }) };
    adminDb.tx.facilityAssignment = { findFirst: vi.fn() };
    await expect(executeProcurementCommand(adminDb, admin, { ...input, idempotencyKey: 'admin-key-1' }, async () => undefined, async () => ({ ok: true })))
      .resolves.toEqual(expect.objectContaining({ replayed: false }));
    expect(adminDb.tx.$queryRaw).toHaveBeenCalledTimes(2);
    expect(adminDb.tx.facilityAssignment.findFirst).not.toHaveBeenCalled();

    const missingFacility = db();
    missingFacility.tx.user = { findFirst: vi.fn().mockResolvedValue({ id: actor.id, role: actor.role }) };
    missingFacility.tx.facility = { findFirst: vi.fn().mockResolvedValue(null) };
    missingFacility.tx.facilityAssignment = { findFirst: vi.fn() };
    await expect(executeProcurementCommand(missingFacility, actor, { ...input, idempotencyKey: 'missing-facility-1' }, async () => undefined, async () => ({ ok: true })))
      .rejects.toMatchObject({ code: 'FACILITY_NOT_FOUND' });

    const missingAssignment = db();
    missingAssignment.tx.user = { findFirst: vi.fn().mockResolvedValue({ id: actor.id, role: actor.role }) };
    missingAssignment.tx.facility = { findFirst: vi.fn().mockResolvedValue({ id: input.facilityId }) };
    missingAssignment.tx.facilityAssignment = { findFirst: vi.fn().mockResolvedValue(null) };
    await expect(executeProcurementCommand(missingAssignment, actor, { ...input, idempotencyKey: 'missing-assignment-1' }, async () => undefined, async () => ({ ok: true })))
      .rejects.toMatchObject({ code: 'FACILITY_ACCESS_DENIED' });
  });

  it('rejects unsupported canonical payload values and preserves original failures when marker persistence races', async () => {
    expect(() => normalizedProcurementPayload({ ...input, payload: { unsupported: undefined } }, actor))
      .toThrowError(/Unsupported procurement payload value/);
    expect(() => normalizedProcurementPayload({ ...input, payload: { unsupported: Symbol('value') } }, actor))
      .toThrowError(/Unsupported procurement payload value/);

    const failedMarker = db();
    failedMarker.procurementCommand.create.mockRejectedValueOnce({ code: 'P2002' });
    await expect(executeProcurementCommand(
      failedMarker,
      actor,
      { ...input, idempotencyKey: 'persist-race-1' },
      async () => undefined,
      async () => { throw Object.assign(new Error('business failure'), { code: 'BUSINESS_FAILURE' }); },
    )).rejects.toMatchObject({ code: 'BUSINESS_FAILURE' });
  });

  it('handles transaction-race and P2002 winners that are mismatched or failed', async () => {
    const raceMismatch = db();
    raceMismatch.tx.procurementCommand.findFirst.mockResolvedValue({
      id: 'race-mismatch', payloadHash: 'different', status: ProcurementCommandStatus.COMPLETED, result: {},
    });
    await expect(executeProcurementCommand(raceMismatch, actor, input, async () => undefined, async () => ({})))
      .rejects.toMatchObject({ code: 'PROCUREMENT_IDEMPOTENCY_KEY_REUSE' });

    const raceFailed = db();
    raceFailed.tx.procurementCommand.findFirst.mockResolvedValue({
      id: 'race-failed', payloadHash: procurementPayloadHash(input, actor), status: ProcurementCommandStatus.FAILED, errorCode: 'RACE_FAILED', result: null,
    });
    await expect(executeProcurementCommand(raceFailed, actor, input, async () => undefined, async () => ({})))
      .rejects.toMatchObject({ code: 'RACE_FAILED' });

    const p2002Mismatch = db();
    p2002Mismatch.$transaction.mockRejectedValueOnce({ code: 'P2002' }).mockImplementationOnce(async (callback: (tx: any) => Promise<unknown>) => callback(p2002Mismatch.tx));
    p2002Mismatch.tx.procurementCommand.findFirst.mockResolvedValue({
      id: 'p2002-mismatch', payloadHash: 'different', status: ProcurementCommandStatus.COMPLETED, result: {},
    });
    await expect(executeProcurementCommand(p2002Mismatch, actor, { ...input, idempotencyKey: 'p2002-mismatch-1' }, async () => undefined, async () => ({})))
      .rejects.toMatchObject({ code: 'PROCUREMENT_IDEMPOTENCY_KEY_REUSE' });

    const p2002Failed = db();
    p2002Failed.$transaction.mockRejectedValueOnce({ code: 'P2002' }).mockImplementationOnce(async (callback: (tx: any) => Promise<unknown>) => callback(p2002Failed.tx));
    p2002Failed.tx.procurementCommand.findFirst.mockResolvedValue({
      id: 'p2002-failed', payloadHash: procurementPayloadHash(input, actor), status: ProcurementCommandStatus.FAILED, errorCode: 'P2002_FAILED', result: null,
    });
    await expect(executeProcurementCommand(p2002Failed, actor, { ...input, idempotencyKey: 'p2002-failed-1' }, async () => undefined, async () => ({})))
      .rejects.toMatchObject({ code: 'P2002_FAILED' });
  });

  it('uses safe in-app defaults when notification preferences are unavailable', async () => {
    const tx: any = {
      user: { findMany: vi.fn().mockResolvedValue([{
        id: 'manager',
        companyId: actor.companyId,
        name: 'Manager',
        email: 'manager@example.test',
        role: UserRole.MANAGER,
        emailDeliveryComplaintAt: null,
      }]) },
      facilityAssignment: { findMany: vi.fn().mockResolvedValue([{ userId: 'manager' }]) },
      notificationOutbox: { create: vi.fn().mockResolvedValue({}) },
    };
    await writeProcurementOutbox(tx, actor, actor.companyId, 'facility', 'event-no-preferences', [
      { userId: 'manager', actionUrl: '/purchase-orders/po', title: 'Approve', message: 'Approve', eventType: 'PURCHASE_ORDER_APPROVAL_REQUIRED' },
    ]);
    expect(tx.notificationOutbox.create).toHaveBeenCalledTimes(1);
    expect(tx.notificationOutbox.create.mock.calls[0][0].data.channel).toBe(NotificationOutboxChannel.IN_APP);
  });

  it('filters recipients by live tenant and facility scope while keeping tenant admins exempt', async () => {
    const recipient = {
      id: 'recipient',
      companyId: actor.companyId,
      name: 'Recipient',
      email: 'recipient@example.test',
      role: UserRole.TECHNICIAN,
      emailDeliveryComplaintAt: null,
    };
    const notificationOutbox = { create: vi.fn().mockResolvedValue({}) };
    const tx: any = {
      user: { findMany: vi.fn().mockResolvedValue([recipient]) },
      facilityAssignment: { findMany: vi.fn().mockResolvedValue([]) },
      notificationOutbox,
    };
    const event = [{
      userId: recipient.id,
      actionUrl: '/material-requests/request-1',
      title: 'Cancelled',
      message: 'Cancelled',
      eventType: 'MATERIAL_REQUEST_CANCELLED',
    }];

    await writeProcurementOutbox(tx, actor, actor.companyId, 'facility', 'revoked-event', event);
    expect(notificationOutbox.create).not.toHaveBeenCalled();

    tx.user.findMany.mockResolvedValueOnce([{ ...recipient, companyId: 'other-company' }]);
    tx.facilityAssignment.findMany.mockResolvedValueOnce([{ userId: recipient.id }]);
    await writeProcurementOutbox(tx, actor, actor.companyId, 'facility', 'cross-tenant-event', event);
    expect(notificationOutbox.create).not.toHaveBeenCalled();

    tx.user.findMany.mockResolvedValueOnce([{ ...recipient, role: UserRole.ADMIN }]);
    tx.facilityAssignment.findMany.mockResolvedValueOnce([]);
    await writeProcurementOutbox(tx, actor, actor.companyId, 'facility', 'admin-event', event);
    expect(notificationOutbox.create).toHaveBeenCalledTimes(1);

    tx.user.findMany.mockResolvedValueOnce([recipient]);
    tx.facilityAssignment.findMany.mockResolvedValueOnce([{ userId: recipient.id }]);
    await writeProcurementOutbox(tx, actor, actor.companyId, 'facility', 'assigned-event', event);
    expect(notificationOutbox.create).toHaveBeenCalledTimes(2);
  });
});
