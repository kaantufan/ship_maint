import { MaterialRequestStatus, UserRole } from '@prisma/client';
import type { TenantPrismaClient } from '../config/tenantPrisma';

export type MaterialRequestActor = {
    id: string;
    companyId: string;
    name: string;
    role: UserRole;
};

export class MaterialRequestError extends Error {
    constructor(readonly status: number, readonly code: string, message: string) {
        super(message);
        this.name = 'MaterialRequestError';
        Object.setPrototypeOf(this, new.target.prototype);
    }
}

const isTenantAdmin = (role: UserRole): boolean => role === UserRole.ADMIN || role === UserRole.SUPER_ADMIN;
const OWNER_SCOPED_ROLES: UserRole[] = [UserRole.TECHNICIAN, UserRole.VIEWER, UserRole.REQUESTER];

async function assertFacilityAccess(db: TenantPrismaClient, actor: MaterialRequestActor, facilityId: string): Promise<void> {
    const facility = await db.facility.findFirst({
        where: { id: facilityId, companyId: actor.companyId, isActive: true, deletedAt: null },
        select: { id: true },
    });
    if (!facility) throw new MaterialRequestError(404, 'FACILITY_NOT_FOUND', 'Facility not found');
    if (isTenantAdmin(actor.role)) return;
    const assignment = await db.facilityAssignment.findFirst({
        where: { userId: actor.id, companyId: actor.companyId, facilityId },
        select: { id: true },
    });
    if (!assignment) throw new MaterialRequestError(403, 'FACILITY_FORBIDDEN', 'No access to this facility');
}

async function loadRequest(db: TenantPrismaClient, id: string, actor: MaterialRequestActor) {
    const request = await db.materialRequest.findFirst({
        where: { id, companyId: actor.companyId },
        include: {
            facility: { select: { id: true, name: true } },
            requestedBy: { select: { id: true, name: true, email: true } },
            approvedBy: { select: { id: true, name: true } },
            items: { include: { inventoryItem: { select: { id: true, name: true, unit: true, partNumber: true, currentStock: true, version: true } } } },
            purchaseOrder: { select: { id: true, poNumber: true, status: true } },
        },
    });
    if (!request) throw new MaterialRequestError(404, 'MATERIAL_REQUEST_NOT_FOUND', 'Material request not found');
    await assertFacilityAccess(db, actor, request.facilityId);
    assertCanReadMaterialRequest(actor, request);
    return request;
}

/** Applies after facility access so a same-facility non-owner gets no existence oracle. */
export function assertCanReadMaterialRequest(actor: MaterialRequestActor, request: { requestedById: string }): void {
    if (
        OWNER_SCOPED_ROLES.includes(actor.role)
        && request.requestedById !== actor.id
    ) {
        throw new MaterialRequestError(404, 'MATERIAL_REQUEST_NOT_FOUND', 'Material request not found');
    }
}

const legacyMutatorDisabled = (): never => {
    throw new MaterialRequestError(
        410,
        'PROCUREMENT_LEGACY_MUTATOR_DISABLED',
        'This legacy material-request mutation API is disabled; use the durable procurement workflow.',
    );
};

/** @deprecated Use createMaterialRequestDurable from procurementWorkflowService. */
export async function createMaterialRequest(_db: TenantPrismaClient, _input: unknown, _actor: MaterialRequestActor): Promise<never> {
    return legacyMutatorDisabled();
}

/** @deprecated Use submitMaterialRequestDurable from procurementWorkflowService. */
export async function submitMaterialRequest(_db: TenantPrismaClient, _id: string, _input: unknown, _actor: MaterialRequestActor): Promise<never> {
    return legacyMutatorDisabled();
}

/** @deprecated Use approveMaterialRequestDurable from procurementWorkflowService. */
export async function approveMaterialRequest(_db: TenantPrismaClient, _id: string, _input: unknown, _actor: MaterialRequestActor): Promise<never> {
    return legacyMutatorDisabled();
}

/** @deprecated Use rejectMaterialRequestDurable from procurementWorkflowService. */
export async function rejectMaterialRequest(_db: TenantPrismaClient, _id: string, _input: unknown, _actor: MaterialRequestActor): Promise<never> {
    return legacyMutatorDisabled();
}

/** @deprecated Use convertMaterialRequestDurable from procurementWorkflowService. */
export async function convertMaterialRequestToPurchaseOrder(_db: TenantPrismaClient, _id: string, _input: unknown, _actor: MaterialRequestActor): Promise<never> {
    return legacyMutatorDisabled();
}

export async function listMaterialRequests(
    db: TenantPrismaClient,
    actor: MaterialRequestActor,
    filters: { facilityId?: string; status?: MaterialRequestStatus } = {},
) {
    if (filters.facilityId) await assertFacilityAccess(db, actor, filters.facilityId);
    let facilityIds: string[] | undefined;
    if (!filters.facilityId && !isTenantAdmin(actor.role)) {
        const assignments = await db.facilityAssignment.findMany({
            where: { userId: actor.id, companyId: actor.companyId },
            select: { facilityId: true },
        });
        facilityIds = assignments.map((assignment) => assignment.facilityId);
    }
    return db.materialRequest.findMany({
        where: {
            companyId: actor.companyId,
            facility: { is: { isActive: true, deletedAt: null } },
            ...(filters.facilityId ? { facilityId: filters.facilityId } : facilityIds ? { facilityId: { in: facilityIds } } : {}),
            ...(filters.status ? { status: filters.status } : {}),
            ...(OWNER_SCOPED_ROLES.includes(actor.role) ? { requestedById: actor.id } : {}),
        },
        include: {
            facility: { select: { id: true, name: true } },
            requestedBy: { select: { id: true, name: true } },
            approvedBy: { select: { id: true, name: true } },
            items: { select: { id: true, inventoryItemId: true, quantity: true, itemNameSnapshot: true, unitSnapshot: true } },
            purchaseOrder: { select: { id: true, poNumber: true, status: true } },
        },
        orderBy: { createdAt: 'desc' },
    });
}

export async function getMaterialRequest(db: TenantPrismaClient, id: string, actor: MaterialRequestActor) {
    return loadRequest(db, id, actor);
}
