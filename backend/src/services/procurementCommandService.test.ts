import { describe, expect, it, vi } from 'vitest';
import { ProcurementCommandStatus, ProcurementCommandType, UserRole } from '@prisma/client';
import { executeProcurementCommand, normalizedProcurementPayload, procurementPayloadHash } from './procurementCommandService';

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
});
