import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MaterialRequestStatus, PurchaseOrderStatus, UserRole } from '@prisma/client';

const mocks = vi.hoisted(() => ({
  executeProcurementCommand: vi.fn(),
  writeProcurementAudit: vi.fn().mockResolvedValue(undefined),
  writeProcurementOutbox: vi.fn().mockResolvedValue(undefined),
  assertCanApproveMaterialRequest: vi.fn().mockResolvedValue(undefined),
  resolvePurchaseOrderApprovers: vi.fn().mockResolvedValue({ eligibleIds: ['manager'] }),
  buildNestedPurchaseOrderItems: vi.fn((items: unknown[]) => items),
}));

vi.mock('./procurementCommandService', () => ({
  executeProcurementCommand: mocks.executeProcurementCommand,
  writeProcurementAudit: mocks.writeProcurementAudit,
  writeProcurementOutbox: mocks.writeProcurementOutbox,
}));
vi.mock('./procurementAuthorizationService', () => ({
  assertCanApproveMaterialRequest: mocks.assertCanApproveMaterialRequest,
  isMaterialRequestWriterRole: (role: UserRole) => (
    [UserRole.TECHNICIAN, UserRole.MANAGER, UserRole.ADMIN, UserRole.SUPER_ADMIN] as UserRole[]
  ).includes(role),
  resolveMaterialRequestApprovers: vi.fn().mockResolvedValue({ eligibleIds: ['manager'] }),
  resolvePurchaseOrderApprovers: mocks.resolvePurchaseOrderApprovers,
  assertCanApprovePurchaseOrder: vi.fn(),
}));
vi.mock('./purchaseOrderService', () => ({
  buildNestedPurchaseOrderItems: mocks.buildNestedPurchaseOrderItems,
  purchaseOrderService: { create: vi.fn(), update: vi.fn() },
}));

import {
  convertMaterialRequestDurable,
  mapPurchaseOrderItemInventoryDurable,
} from './procurementWorkflowService';

const loadReconciliationCli = () => import(
  /* @vite-ignore */ `${process.cwd()}/scripts/reconcile-material-request-po-mappings.ts`
);

const actor = { id: 'manager', companyId: 'company', name: 'Manager', role: UserRole.MANAGER } as const;
const request = {
  id: 'request', companyId: 'company', facilityId: 'facility', requestedById: 'requester',
  status: MaterialRequestStatus.APPROVED, version: 3, reason: 'Filters', purchaseOrder: null,
  items: [{ id: 'request-line', inventoryItemId: 'inventory', itemNameSnapshot: 'Filter', partNumberSnapshot: 'F-1', quantity: '1' }],
};

function mappingDb(overrides: Record<string, unknown> = {}): any {
  const order = { id: 'po', companyId: 'company', facilityId: 'facility', status: PurchaseOrderStatus.SENT, version: 4 };
  const line = { id: 'line', purchaseOrderId: 'po', companyId: 'company', facilityId: 'facility', inventoryDisposition: 'UNRESOLVED', inventoryItemId: null, version: 1 };
  return {
    materialRequest: { findFirst: vi.fn().mockResolvedValue(request), updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
    purchaseOrder: { findFirst: vi.fn().mockResolvedValue(order), create: vi.fn().mockResolvedValue({ ...order, id: 'converted', items: [] }) },
    purchaseOrderItem: { findFirst: vi.fn().mockResolvedValue(line), updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
    inventoryItem: { findFirst: vi.fn().mockResolvedValue({ id: 'inventory', companyId: 'company', facilityId: 'facility', deletedAt: null }), findMany: vi.fn().mockResolvedValue([{ id: 'inventory' }]) },
    facility: { findFirst: vi.fn().mockResolvedValue({ id: 'facility' }) },
    facilityAssignment: { findFirst: vi.fn().mockResolvedValue({ id: 'assignment' }) },
    user: { findMany: vi.fn().mockResolvedValue([]) },
    ...overrides,
  };
}

describe('material request purchase-order inventory mappings', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.executeProcurementCommand.mockImplementation(async (_db: any, _actor: any, _input: any, authorize: any, handler: any, options: any = {}) => {
      await authorize();
      await options.authorizeInTransaction?.(_db);
      return { result: await handler(_db, 'command-1'), replayed: false, commandId: 'command-1' };
    });
  });

  it('preserves only active same-facility inventory mappings on conversion', async () => {
    const db = mappingDb();
    await convertMaterialRequestDurable(db, actor, 'request', 3, { vendorName: 'Vendor' }, 'convert-key');

    expect(db.inventoryItem.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: { in: ['inventory'] }, companyId: 'company', facilityId: 'facility', deletedAt: null },
    }));
    expect(mocks.buildNestedPurchaseOrderItems).toHaveBeenCalledWith([
      expect.objectContaining({ inventoryItemId: 'inventory', inventoryDisposition: 'STOCK' }),
    ], 'company', 'facility');
    // The requester's bell renders this from the key, in the reader's language.
    const recipients = mocks.writeProcurementOutbox.mock.calls.flatMap((call: unknown[]) => call[5] as Array<{ eventType: string; payload?: unknown }>);
    const payload = recipients.find((recipient) => recipient.eventType === 'MATERIAL_REQUEST_CONVERTED')?.payload as
      { i18nKey?: string; i18nParams?: Record<string, unknown> } | undefined;
    expect(payload?.i18nKey).toBe('notifications.events.materialRequestConverted');
    expect(payload?.i18nParams).toHaveProperty('number');
  });

  it('fails closed when conversion inventory ids are missing, duplicated, or outside the facility', async () => {
    const missing = mappingDb();
    missing.inventoryItem.findMany.mockResolvedValue([]);
    await expect(convertMaterialRequestDurable(missing, actor, 'request', 3, { vendorName: 'Vendor' }, 'missing-source')).rejects.toMatchObject({ code: 'MATERIAL_REQUEST_INVENTORY_SCOPE' });

    const duplicateRequest = { ...request, items: [request.items[0], { ...request.items[0], id: 'request-line-2' }] };
    const duplicate = mappingDb({ materialRequest: { findFirst: vi.fn().mockResolvedValue(duplicateRequest), updateMany: vi.fn().mockResolvedValue({ count: 1 }) } });
    await expect(convertMaterialRequestDurable(duplicate, actor, 'request', 3, { vendorName: 'Vendor' }, 'duplicate-source')).rejects.toMatchObject({ code: 'MATERIAL_REQUEST_INVENTORY_SCOPE' });
  });

  it('maps an unresolved line with a facility-scoped version CAS and audit', async () => {
    const db = mappingDb();
    const result = await mapPurchaseOrderItemInventoryDurable(db, actor, 'po', 'line', {
      inventoryItemId: 'inventory', expectedItemVersion: 1, idempotencyKey: 'mapping-key',
    });

    expect(result.result).toMatchObject({ id: 'line', inventoryDisposition: 'STOCK', inventoryItemId: 'inventory', version: 2 });
    expect(db.purchaseOrderItem.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ purchaseOrderId: 'po', companyId: 'company', facilityId: 'facility', inventoryDisposition: 'UNRESOLVED', version: 1 }),
      data: { inventoryDisposition: 'STOCK', inventoryItemId: 'inventory', version: { increment: 1 } },
    }));
    expect(mocks.writeProcurementAudit).toHaveBeenCalledWith(expect.anything(), actor, expect.objectContaining({
      action: 'MAP_INVENTORY', fromState: 'UNRESOLVED', toState: 'STOCK', metadata: { purchaseOrderItemId: 'line', inventoryItemId: 'inventory', commandId: 'command-1' },
    }));
  });

  it('fails closed for stale, foreign, inactive, and non-manager mapping attempts', async () => {
    const stale = mappingDb({ purchaseOrderItem: { findFirst: vi.fn().mockResolvedValue({ id: 'line', purchaseOrderId: 'po', companyId: 'company', facilityId: 'facility', inventoryDisposition: 'UNRESOLVED', version: 2 }), updateMany: vi.fn() } });
    await expect(mapPurchaseOrderItemInventoryDurable(stale, actor, 'po', 'line', { inventoryItemId: 'inventory', expectedItemVersion: 1, idempotencyKey: 'stale' })).rejects.toMatchObject({ code: 'PROCUREMENT_VERSION_CONFLICT' });

    const inactive = mappingDb({ inventoryItem: { findFirst: vi.fn().mockResolvedValue(null), findMany: vi.fn() } });
    await expect(mapPurchaseOrderItemInventoryDurable(inactive, actor, 'po', 'line', { inventoryItemId: 'inventory', expectedItemVersion: 1, idempotencyKey: 'inactive' })).rejects.toMatchObject({ code: 'INVENTORY_MAPPING_NOT_FOUND' });

    const foreignFacility = mappingDb({ inventoryItem: { findFirst: vi.fn().mockResolvedValue(null), findMany: vi.fn() } });
    await expect(mapPurchaseOrderItemInventoryDurable(foreignFacility, actor, 'po', 'line', { inventoryItemId: 'other-facility-item', expectedItemVersion: 1, idempotencyKey: 'foreign-facility' })).rejects.toMatchObject({ code: 'INVENTORY_MAPPING_NOT_FOUND' });

    const unassigned = mappingDb();
    unassigned.facilityAssignment.findFirst.mockResolvedValue(null);
    await expect(mapPurchaseOrderItemInventoryDurable(unassigned, actor, 'po', 'line', { inventoryItemId: 'inventory', expectedItemVersion: 1, idempotencyKey: 'foreign-manager' })).rejects.toMatchObject({ code: 'FACILITY_ACCESS_DENIED' });

    await expect(mapPurchaseOrderItemInventoryDurable(mappingDb(), { ...actor, role: UserRole.TECHNICIAN }, 'po', 'line', { inventoryItemId: 'inventory', expectedItemVersion: 1, idempotencyKey: 'role' })).rejects.toMatchObject({ code: 'PROCUREMENT_MAPPING_FORBIDDEN' });
  });

  it('rejects terminal, already received, and assignment-revoked mapping races', async () => {
    const terminal = mappingDb({ purchaseOrder: { findFirst: vi.fn().mockResolvedValue({ id: 'po', companyId: 'company', facilityId: 'facility', status: PurchaseOrderStatus.RECEIVED, version: 4 }), create: vi.fn() } });
    await expect(mapPurchaseOrderItemInventoryDurable(terminal, actor, 'po', 'line', { inventoryItemId: 'inventory', expectedItemVersion: 1, idempotencyKey: 'terminal' })).rejects.toMatchObject({ code: 'PROCUREMENT_MAPPING_STATE_CONFLICT' });

    const received = mappingDb({ purchaseOrderItem: { findFirst: vi.fn().mockResolvedValue({ id: 'line', purchaseOrderId: 'po', companyId: 'company', facilityId: 'facility', inventoryDisposition: 'UNRESOLVED', version: 1, receivedQuantityDecimal: '0.001' }), updateMany: vi.fn() } });
    await expect(mapPurchaseOrderItemInventoryDurable(received, actor, 'po', 'line', { inventoryItemId: 'inventory', expectedItemVersion: 1, idempotencyKey: 'received' })).rejects.toMatchObject({ code: 'PROCUREMENT_MAPPING_STATE_CONFLICT' });

    const revoked = mappingDb();
    revoked.facilityAssignment.findFirst.mockResolvedValueOnce({ id: 'assignment' }).mockResolvedValueOnce(null);
    await expect(mapPurchaseOrderItemInventoryDurable(revoked, actor, 'po', 'line', { inventoryItemId: 'inventory', expectedItemVersion: 1, idempotencyKey: 'revoked' })).rejects.toMatchObject({ code: 'FACILITY_ACCESS_DENIED' });
  });

  it('replays a completed mapping after the PO advances without re-evaluating line eligibility', async () => {
    const db = mappingDb({
      purchaseOrder: { findFirst: vi.fn().mockResolvedValue({ id: 'po', companyId: 'company', facilityId: 'facility', status: PurchaseOrderStatus.RECEIVED, version: 9 }), create: vi.fn() },
      purchaseOrderItem: { findFirst: vi.fn().mockResolvedValue({ id: 'line', inventoryDisposition: 'STOCK', version: 2, receivedQuantityDecimal: '1' }), updateMany: vi.fn() },
    });
    const previous = { id: 'line', purchaseOrderId: 'po', inventoryDisposition: 'STOCK', inventoryItemId: 'inventory', version: 2 };
    mocks.executeProcurementCommand.mockImplementationOnce(async (_db: any, _actor: any, _input: any, authorize: any, _handler: any, options: any = {}) => {
      await authorize();
      await options.authorizeInTransaction?.(db);
      return { result: previous, replayed: true, commandId: 'command-1' };
    });

    await expect(mapPurchaseOrderItemInventoryDurable(db, actor, 'po', 'line', {
      inventoryItemId: 'inventory', expectedItemVersion: 1, idempotencyKey: 'mapping-key',
    })).resolves.toEqual({ result: previous, replayed: true, commandId: 'command-1' });
    expect(db.purchaseOrderItem.updateMany).not.toHaveBeenCalled();
  });

  it('keeps reconciliation dry-run candidates unmatched or ambiguous instead of guessing', async () => {
    // Vitest transforms the TypeScript CLI seam through ESM import. Native
    // require cannot parse its exported TypeScript in a clean Node runtime.
    const { decideLegacyMapping, parseReconciliationCliArgs } = await loadReconciliationCli();
    const line = { description: 'Filter (F-1)', quantityDecimal: '1.000' };
    expect(decideLegacyMapping(line, [])).toEqual({ kind: 'NO_MATCH' });
    expect(decideLegacyMapping(line, [
      { inventoryItemId: 'inventory-a', itemNameSnapshot: 'Filter', partNumberSnapshot: 'F-1', quantity: '1' },
      { inventoryItemId: 'inventory-b', itemNameSnapshot: 'Filter', partNumberSnapshot: 'F-1', quantity: '1.000' },
    ])).toEqual({ kind: 'AMBIGUOUS' });
    expect(parseReconciliationCliArgs(['--company-id', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'])).toEqual({
      companyId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', apply: false,
    });
    expect(parseReconciliationCliArgs(['--company-id', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', '--apply']).apply).toBe(true);
  });

  it('runs reconciliation through an injected tenant DB: dry-run is write-free and apply uses CAS plus audit', async () => {
    const { executeMaterialRequestPoReconciliation } = await loadReconciliationCli();
    const candidate = (overrides: Record<string, unknown> = {}) => ({
      id: 'line', purchaseOrderId: 'po', companyId: 'company', facilityId: 'facility', description: 'Filter (F-1)', quantityDecimal: '1', version: 1,
      purchaseOrder: { id: 'po', facilityId: 'facility', status: 'SENT', materialRequest: { id: 'request', facilityId: 'facility', items: [{ inventoryItemId: 'inventory', itemNameSnapshot: 'Filter', partNumberSnapshot: 'F-1', quantity: '1' }] } },
      ...overrides,
    });
    const makeDb = (lines: any[], updateCount = 1, inventory: any = { id: 'inventory' }, currentOrder?: any) => {
      const tx = {
        $queryRaw: vi.fn().mockResolvedValue([]),
        purchaseOrder: { findFirst: vi.fn().mockResolvedValue(currentOrder ?? lines[0]?.purchaseOrder ?? null) },
        inventoryItem: { findFirst: vi.fn().mockResolvedValue(inventory) },
        purchaseOrderItem: { updateMany: vi.fn().mockResolvedValue({ count: updateCount }) },
        procurementAudit: { create: vi.fn().mockResolvedValue({}) },
      };
      return {
        purchaseOrderItem: { findMany: vi.fn().mockResolvedValue(lines) },
        inventoryItem: { findFirst: vi.fn().mockResolvedValue(inventory) },
        $transaction: vi.fn(async (callback: any) => callback(tx)),
        tx,
      };
    };
    const options = { companyId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', apply: false };
    const dryRun = makeDb([candidate()]);
    await expect(executeMaterialRequestPoReconciliation(options, dryRun, vi.fn())).resolves.toBe(0);
    expect(dryRun.$transaction).not.toHaveBeenCalled();
    expect(dryRun.tx.purchaseOrderItem.updateMany).not.toHaveBeenCalled();
    expect(dryRun.tx.procurementAudit.create).not.toHaveBeenCalled();

    const ambiguous = makeDb([candidate({ purchaseOrder: { id: 'po', facilityId: 'facility', status: 'SENT', materialRequest: { id: 'request', facilityId: 'facility', items: [
      { inventoryItemId: 'inventory', itemNameSnapshot: 'Filter', partNumberSnapshot: 'F-1', quantity: '1' },
      { inventoryItemId: 'second', itemNameSnapshot: 'Filter', partNumberSnapshot: 'F-1', quantity: '1' },
    ] } } })]);
    await expect(executeMaterialRequestPoReconciliation(options, ambiguous, vi.fn())).resolves.toBe(2);
    expect(ambiguous.$transaction).not.toHaveBeenCalled();

    const unavailable = makeDb([candidate()], 1, null);
    await expect(executeMaterialRequestPoReconciliation(options, unavailable, vi.fn())).resolves.toBe(2);
    expect(unavailable.$transaction).not.toHaveBeenCalled();

    const scopeMismatch = makeDb([candidate({ facilityId: 'other-facility' })]);
    await expect(executeMaterialRequestPoReconciliation(options, scopeMismatch, vi.fn())).resolves.toBe(2);
    expect(scopeMismatch.$transaction).not.toHaveBeenCalled();

    const stale = makeDb([candidate()], 0);
    await expect(executeMaterialRequestPoReconciliation({ ...options, apply: true }, stale, vi.fn())).resolves.toBe(2);
    expect(stale.tx.purchaseOrderItem.updateMany).toHaveBeenCalledOnce();
    expect(stale.tx.procurementAudit.create).not.toHaveBeenCalled();

    const apply = makeDb([candidate()]);
    await expect(executeMaterialRequestPoReconciliation({ ...options, apply: true }, apply, vi.fn())).resolves.toBe(0);
    expect(apply.tx.purchaseOrderItem.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ inventoryDisposition: 'UNRESOLVED', version: 1, receivedQuantityDecimal: expect.anything() }),
    }));
    expect(apply.tx.procurementAudit.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ action: 'MAP_INVENTORY', metadata: expect.objectContaining({ purchaseOrderItemId: 'line', inventoryItemId: 'inventory' }) }) }));
  });

  it('re-reads the locked parent during APPLY and fails closed on terminal, source drift, or unavailable targets', async () => {
    const { executeMaterialRequestPoReconciliation } = await loadReconciliationCli();
    const candidate = (overrides: Record<string, unknown> = {}) => ({
      id: 'line', purchaseOrderId: 'po', companyId: 'company', facilityId: 'facility', description: 'Filter (F-1)', quantityDecimal: '1', version: 1,
      purchaseOrder: { id: 'po', facilityId: 'facility', status: 'SENT', materialRequest: { id: 'request', facilityId: 'facility', items: [{ inventoryItemId: 'inventory', itemNameSnapshot: 'Filter', partNumberSnapshot: 'F-1', quantity: '1' }] } },
      ...overrides,
    });
    const makeDb = (outerLine: any, currentOrder: any) => {
      const tx = {
        $queryRaw: vi.fn().mockResolvedValue([]),
        purchaseOrder: { findFirst: vi.fn().mockResolvedValue(currentOrder) },
        inventoryItem: { findFirst: vi.fn().mockResolvedValue({ id: 'inventory' }) },
        purchaseOrderItem: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
        procurementAudit: { create: vi.fn().mockResolvedValue({}) },
      };
      return {
        purchaseOrderItem: { findMany: vi.fn().mockResolvedValue([outerLine]) },
        inventoryItem: { findFirst: vi.fn().mockResolvedValue({ id: 'inventory' }) },
        $transaction: vi.fn(async (callback: any) => callback(tx)),
        tx,
      };
    };
    const options = { companyId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', apply: true };
    const outer = candidate();
    const cancelled = makeDb(outer, { ...outer.purchaseOrder, status: 'CANCELLED' });
    const cancelledOutput = vi.fn();
    await expect(executeMaterialRequestPoReconciliation(options, cancelled, cancelledOutput)).resolves.toBe(2);
    expect(cancelled.tx.$queryRaw).toHaveBeenCalledOnce();
    expect(cancelled.tx.purchaseOrderItem.updateMany).not.toHaveBeenCalled();
    expect(cancelled.tx.procurementAudit.create).not.toHaveBeenCalled();
    expect(JSON.parse(cancelledOutput.mock.calls[0][0])).toMatchObject({ counts: { terminal: 1 }, decisions: [expect.objectContaining({ outcome: 'TERMINAL' })] });

    const ambiguous = makeDb(outer, {
      ...outer.purchaseOrder,
      materialRequest: {
        ...outer.purchaseOrder.materialRequest,
        items: [
          ...outer.purchaseOrder.materialRequest.items,
          { inventoryItemId: 'other-inventory', itemNameSnapshot: 'Filter', partNumberSnapshot: 'F-1', quantity: '1' },
        ],
      },
    });
    await expect(executeMaterialRequestPoReconciliation(options, ambiguous, vi.fn())).resolves.toBe(2);
    expect(ambiguous.tx.purchaseOrderItem.updateMany).not.toHaveBeenCalled();
    expect(ambiguous.tx.procurementAudit.create).not.toHaveBeenCalled();

    const changedSource = makeDb(outer, {
      ...outer.purchaseOrder,
      materialRequest: {
        ...outer.purchaseOrder.materialRequest,
        items: [{ inventoryItemId: 'different-inventory', itemNameSnapshot: 'Filter', partNumberSnapshot: 'F-1', quantity: '1' }],
      },
    });
    await expect(executeMaterialRequestPoReconciliation(options, changedSource, vi.fn())).resolves.toBe(2);
    expect(changedSource.tx.purchaseOrderItem.updateMany).not.toHaveBeenCalled();
    expect(changedSource.tx.procurementAudit.create).not.toHaveBeenCalled();

    const unavailable = makeDb(outer, outer.purchaseOrder);
    unavailable.tx.inventoryItem.findFirst.mockResolvedValue(null);
    const unavailableOutput = vi.fn();
    await expect(executeMaterialRequestPoReconciliation(options, unavailable, unavailableOutput)).resolves.toBe(2);
    expect(unavailable.tx.purchaseOrderItem.updateMany).not.toHaveBeenCalled();
    expect(unavailable.tx.procurementAudit.create).not.toHaveBeenCalled();
    expect(JSON.parse(unavailableOutput.mock.calls[0][0])).toMatchObject({ counts: { unavailable: 1 }, decisions: [expect.objectContaining({ outcome: 'UNAVAILABLE' })] });
  });
});
