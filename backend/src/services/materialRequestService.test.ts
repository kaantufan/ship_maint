import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MaterialRequestStatus, Prisma, UserRole } from '@prisma/client';
import {
    approveMaterialRequest,
    convertMaterialRequestToPurchaseOrder,
    createMaterialRequest,
    rejectMaterialRequest,
    submitMaterialRequest,
} from './materialRequestService';

const facilityId = 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11';
const requestId = 'b0eebc99-9c0b-4ef8-bb6d-6bb9bd380a22';
const itemId = 'c0eebc99-9c0b-4ef8-bb6d-6bb9bd380a33';
const technician = { id: 'tech-1', companyId: 'company-1', name: 'Tech', role: UserRole.TECHNICIAN };
const manager = { id: 'manager-1', companyId: 'company-1', name: 'Manager', role: UserRole.MANAGER };

const baseRequest = (status: MaterialRequestStatus = MaterialRequestStatus.DRAFT) => ({
    id: requestId,
    companyId: 'company-1',
    facilityId,
    requestedById: technician.id,
    approvedById: null,
    status,
    reason: 'Two spark plugs required',
    rejectionReason: null,
    approvedAt: null,
    version: status === MaterialRequestStatus.DRAFT ? 1 : 2,
    facility: { id: facilityId, name: 'Workshop' },
    requestedBy: { id: technician.id, name: technician.name, email: 'tech@example.test' },
    approvedBy: null,
    items: [{ id: 'request-item-1', inventoryItemId: itemId, quantity: 2, itemNameSnapshot: 'Spark plug', unitSnapshot: 'adet', partNumberSnapshot: 'SP-1' }],
    purchaseOrder: null,
});

function mockDb(request = baseRequest()) {
    const db: any = {
        facility: { findFirst: vi.fn().mockResolvedValue({ id: facilityId }) },
        facilityAssignment: {
            findFirst: vi.fn().mockResolvedValue({ id: 'assignment-1' }),
            findMany: vi.fn().mockResolvedValue([{ facilityId }]),
        },
        user: {
            findFirst: vi.fn().mockResolvedValue({ id: technician.id }),
            findMany: vi.fn().mockResolvedValue([{ id: manager.id, role: UserRole.MANAGER, facilityAssignments: [{ id: 'assignment-manager' }] }]),
        },
        inventoryItem: {
            findMany: vi.fn().mockResolvedValue([{ id: itemId, name: 'Spark plug', unit: 'adet', partNumber: 'SP-1' }]),
        },
        materialRequest: {
            create: vi.fn().mockResolvedValue(request),
            findFirst: vi.fn().mockResolvedValue(request),
            findMany: vi.fn().mockResolvedValue([request]),
            updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        },
        notification: { createMany: vi.fn().mockResolvedValue({ count: 1 }) },
        purchaseOrder: {
            create: vi.fn().mockResolvedValue({ id: 'po-1', poNumber: 'PO-2026-ABC123', status: 'PENDING_APPROVAL', items: [] }),
        },
        $transaction: vi.fn().mockImplementation(async (fn: (tx: any) => unknown) => fn(db)),
    };
    return db;
}

describe('material request approval workflow', () => {
    let db: ReturnType<typeof mockDb>;

    beforeEach(() => { db = mockDb(); });

    it('creates a draft with tenant/facility snapshots and no client-controlled status', async () => {
        await createMaterialRequest(db, {
            facilityId,
            reason: 'Two spark plugs required',
            items: [{ inventoryItemId: itemId, quantity: 2 }],
        }, technician);
        expect(db.materialRequest.create).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({ companyId: technician.companyId, requestedById: technician.id, status: 'DRAFT' }),
        }));
        expect(db.materialRequest.create.mock.calls[0][0].data.items.create[0]).toEqual(expect.objectContaining({
            inventoryItemId: itemId, quantity: 2, itemNameSnapshot: 'Spark plug',
        }));
    });

    it('submits with optimistic locking and notifies facility managers', async () => {
        await submitMaterialRequest(db, requestId, { expectedVersion: 1 }, technician);
        expect(db.materialRequest.updateMany).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({ status: 'DRAFT', version: 1 }),
            data: expect.objectContaining({ status: 'PENDING_APPROVAL', version: { increment: 1 } }),
        }));
        expect(db.notification.createMany).toHaveBeenCalledWith(expect.objectContaining({
            data: [expect.objectContaining({ userId: manager.id, type: 'MATERIAL_REQUEST_SUBMITTED' })],
        }));
    });

    it('approves only a pending request and notifies its requester', async () => {
        db.materialRequest.findFirst.mockResolvedValue(baseRequest(MaterialRequestStatus.PENDING_APPROVAL));
        await approveMaterialRequest(db, requestId, { expectedVersion: 2 }, manager);
        expect(db.materialRequest.updateMany).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({ status: 'PENDING_APPROVAL', version: 2 }),
            data: expect.objectContaining({ status: 'APPROVED', approvedById: manager.id }),
        }));
        expect(db.notification.createMany).toHaveBeenCalledWith(expect.objectContaining({
            data: [expect.objectContaining({ userId: technician.id, type: 'MATERIAL_REQUEST_APPROVED' })],
        }));
    });

    it('requires a rejection reason and records it atomically', async () => {
        db.materialRequest.findFirst.mockResolvedValue(baseRequest(MaterialRequestStatus.PENDING_APPROVAL));
        await rejectMaterialRequest(db, requestId, { expectedVersion: 2, reason: 'Stock is already available' }, manager);
        expect(db.materialRequest.updateMany).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({ status: 'REJECTED', rejectionReason: 'Stock is already available' }),
        }));
        await expect(rejectMaterialRequest(db, requestId, { expectedVersion: 2 }, manager))
            .rejects.toMatchObject({ status: 400, code: 'INVALID_MATERIAL_REQUEST' });
    });

  it('converts an approved request into a pending-approval PO and prevents duplicate conversion', async () => {
        db.materialRequest.findFirst.mockResolvedValue(baseRequest(MaterialRequestStatus.APPROVED));
        const po = await convertMaterialRequestToPurchaseOrder(db, requestId, {
            expectedVersion: 2, vendorName: 'Parts supplier', notes: 'Quote required',
        }, manager);
        expect(po).toEqual(expect.objectContaining({ id: 'po-1' }));
        expect(db.purchaseOrder.create).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({ materialRequestId: requestId, status: 'PENDING_APPROVAL' }),
        }));
        expect(db.materialRequest.updateMany).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({ status: 'CONVERTED', version: { increment: 1 } }),
        }));
        db.materialRequest.findFirst.mockResolvedValue({ ...baseRequest(MaterialRequestStatus.APPROVED), purchaseOrder: { id: 'po-existing' } });
        await expect(convertMaterialRequestToPurchaseOrder(db, requestId, {
            expectedVersion: 2, vendorName: 'Parts supplier',
        }, manager)).rejects.toMatchObject({ status: 409, code: 'MATERIAL_REQUEST_ALREADY_CONVERTED' });
  });

  it('converts fractional request quantities without truncating the legacy PO mirror', async () => {
    db.materialRequest.findFirst.mockResolvedValue({
      ...baseRequest(MaterialRequestStatus.APPROVED),
      items: [{
        id: 'request-item-1',
        inventoryItemId: itemId,
        quantity: new Prisma.Decimal('2.5'),
        itemNameSnapshot: 'Spark plug',
        unitSnapshot: 'adet',
        partNumberSnapshot: 'SP-1',
      }],
    });

    await convertMaterialRequestToPurchaseOrder(db, requestId, {
      expectedVersion: 2,
      vendorName: 'Parts supplier',
    }, manager);

    const line = db.purchaseOrder.create.mock.calls[0][0].data.items.create[0];
    expect(line.quantity).toBeNull();
    expect(line.quantityDecimal.toString()).toBe('2.5');
  });

    it('prevents the requester from approving their own request', async () => {
        db.materialRequest.findFirst.mockResolvedValue(baseRequest(MaterialRequestStatus.PENDING_APPROVAL));
        await expect(approveMaterialRequest(db, requestId, { expectedVersion: 2 }, { ...technician, role: UserRole.MANAGER }))
            .rejects.toMatchObject({ status: 403, code: 'MATERIAL_REQUEST_SELF_APPROVAL' });
    });
});
