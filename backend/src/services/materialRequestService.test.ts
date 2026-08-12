import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MaterialRequestStatus, UserRole } from '@prisma/client';
import {
    approveMaterialRequest,
    convertMaterialRequestToPurchaseOrder,
    createMaterialRequest,
    getMaterialRequest,
    listMaterialRequests,
    MaterialRequestError,
    rejectMaterialRequest,
    submitMaterialRequest,
} from './materialRequestService';

const facilityId = 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11';
const requestId = 'b0eebc99-9c0b-4ef8-bb6d-6bb9bd380a22';
const actor = { id: 'tech-1', companyId: 'company-1', name: 'Tech', role: UserRole.TECHNICIAN };
const request = {
    id: requestId,
    companyId: actor.companyId,
    facilityId,
    requestedById: actor.id,
    status: MaterialRequestStatus.DRAFT,
    facility: { id: facilityId, name: 'Workshop' },
    requestedBy: { id: actor.id, name: actor.name, email: 'tech@example.test' },
    approvedBy: null,
    items: [],
    purchaseOrder: null,
};

function mockDb() {
    return {
        facility: { findFirst: vi.fn().mockResolvedValue({ id: facilityId }) },
        facilityAssignment: {
            findFirst: vi.fn().mockResolvedValue({ id: 'assignment-1' }),
            findMany: vi.fn().mockResolvedValue([{ facilityId }]),
        },
        materialRequest: {
            findFirst: vi.fn().mockResolvedValue(request),
            findMany: vi.fn().mockResolvedValue([request]),
        },
    } as any;
}

describe('material request legacy compatibility surface', () => {
    let db: ReturnType<typeof mockDb>;

    beforeEach(() => { db = mockDb(); });

    it.each([
        ['create', () => createMaterialRequest(db, {}, actor)],
        ['submit', () => submitMaterialRequest(db, requestId, {}, actor)],
        ['approve', () => approveMaterialRequest(db, requestId, {}, actor)],
        ['reject', () => rejectMaterialRequest(db, requestId, {}, actor)],
        ['convert', () => convertMaterialRequestToPurchaseOrder(db, requestId, {}, actor)],
    ])('fails closed for deprecated %s mutator', async (_name, invoke) => {
        await expect(invoke()).rejects.toMatchObject({
            status: 410,
            code: 'PROCUREMENT_LEGACY_MUTATOR_DISABLED',
        });
        expect((db as any).$transaction).toBeUndefined();
    });

    it.each([UserRole.TECHNICIAN, UserRole.VIEWER, UserRole.REQUESTER])('lists only assigned facilities and requester-owned rows for %s', async (role) => {
        await listMaterialRequests(db, { ...actor, role }, { status: MaterialRequestStatus.DRAFT });
        expect(db.materialRequest.findMany).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({
                companyId: actor.companyId,
                facilityId: { in: [facilityId] },
                facility: { is: { isActive: true, deletedAt: null } },
                requestedById: actor.id,
                status: MaterialRequestStatus.DRAFT,
            }),
        }));
    });

    it('checks explicit facility access before listing', async () => {
        db.facility.findFirst.mockResolvedValueOnce(null);
        await expect(listMaterialRequests(db, actor, { facilityId })).rejects.toMatchObject({
            status: 404,
            code: 'FACILITY_NOT_FOUND',
        });
        expect(db.materialRequest.findMany).not.toHaveBeenCalled();
    });

    it('loads a request only inside the actor company and assigned facility', async () => {
        await expect(getMaterialRequest(db, requestId, actor)).resolves.toEqual(request);
        expect(db.materialRequest.findFirst).toHaveBeenCalledWith(expect.objectContaining({
            where: { id: requestId, companyId: actor.companyId },
        }));
    });

    it.each([UserRole.TECHNICIAN, UserRole.VIEWER, UserRole.REQUESTER])('does not disclose a same-facility request to a non-owner %s', async (role) => {
        const nonOwner = { ...actor, id: `${role.toLowerCase()}-other`, role };
        db.materialRequest.findFirst.mockResolvedValue({ ...request, requestedById: 'request-owner' });

        await expect(getMaterialRequest(db, requestId, nonOwner)).rejects.toMatchObject({
            status: 404,
            code: 'MATERIAL_REQUEST_NOT_FOUND',
        });
    });

    it.each([UserRole.MANAGER, UserRole.ADMIN])('keeps same-facility reads available to %s', async (role) => {
        const managerOrAdmin = { ...actor, id: `${role.toLowerCase()}-1`, role };
        db.materialRequest.findFirst.mockResolvedValue({ ...request, requestedById: 'request-owner' });

        await expect(getMaterialRequest(db, requestId, managerOrAdmin)).resolves.toMatchObject({ id: requestId });
    });

    it('returns a metadata-safe not found when the request is absent', async () => {
        db.materialRequest.findFirst.mockResolvedValue(null);
        await expect(getMaterialRequest(db, requestId, actor)).rejects.toBeInstanceOf(MaterialRequestError);
        await expect(getMaterialRequest(db, requestId, actor)).rejects.toMatchObject({
            status: 404,
            code: 'MATERIAL_REQUEST_NOT_FOUND',
        });
    });
});
