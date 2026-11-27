import { MaintenanceStatus, UserRole } from '@prisma/client';
import type { CertificateStatus } from '@prisma/client';
import type { TenantPrismaClient } from '../config/tenantPrisma';

export type FacilityScopeUser = {
    id: string;
    companyId: string;
    role: UserRole;
};

/** Runtime-only authorization context for inventory analytics readers. */
export type InventoryReaderScope = {
    companyId: string;
    /** `null` means every active, mapped facility in this tenant. */
    facilityIds: string[] | null;
};

export type MaintenanceParentMode = 'read' | 'write';

export type AuthorizedMaintenanceRecord = {
    id: string;
    status: MaintenanceStatus;
    performedById: string | null;
    facilityId: string;
};

export type AuthorizedWorkOrderParent = {
    id: string;
    assignedToId: string | null;
    facilityId: string;
};

export type AuthorizedCertificateParent = {
    id: string;
    facilityId: string;
    /** Renewed certificates are immutable history, like `updateCertificate` enforces. */
    immutable: boolean;
};

export const isCertificateImmutable = (certificate: {
    status: CertificateStatus;
    renewedCertificate?: { id: string } | null;
}): boolean => certificate.status === 'RENEWED' || Boolean(certificate.renewedCertificate);

export type DocumentFacilityLinks = {
    facilityId?: string | null;
    systemId?: string | null;
    partId?: string | null;
    maintenanceRecordId?: string | null;
    workOrderId?: string | null;
    certificateId?: string | null;
    system?: { facilityId?: string | null } | null;
    part?: { system?: { facilityId?: string | null } | null } | null;
    maintenanceRecord?: {
        part?: { system?: { facilityId?: string | null } | null } | null;
    } | null;
    workOrder?: {
        facilityId?: string | null;
        system?: { facilityId?: string | null } | null;
        part?: { system?: { facilityId?: string | null } | null } | null;
    } | null;
    certificate?: { facilityId?: string | null } | null;
};

export type DocumentFacilityScope =
    | { kind: 'facility'; facilityId: string }
    | { kind: 'organization-wide'; facilityId: null }
    | { kind: 'invalid'; facilityId: null };

/**
 * Canonical parent graph required to authorize a Document. Keep callers on this
 * include so a missing relation can never be mistaken for an organization-wide
 * document merely because a handler forgot to load one of the supported parents.
 */
export const DOCUMENT_FACILITY_INCLUDE = {
    system: { select: { id: true, name: true, facilityId: true } },
    part: {
        select: {
            id: true,
            name: true,
            systemId: true,
            system: { select: { facilityId: true } },
        },
    },
    maintenanceRecord: {
        select: {
            id: true,
            status: true,
            performedById: true,
            part: { select: { system: { select: { facilityId: true } } } },
        },
    },
    workOrder: {
        select: {
            id: true,
            assignedToId: true,
            facilityId: true,
        },
    },
    certificate: {
        select: {
            id: true,
            facilityId: true,
            status: true,
            renewedCertificate: { select: { id: true } },
        },
    },
} as const;

const isPresentId = (value: string | null | undefined): value is string =>
    typeof value === 'string' && value.length > 0;

function uniqueFacility(values: Array<string | null | undefined>): string | null {
    const ids = [...new Set(values.filter(isPresentId))];
    return ids.length === 1 ? ids[0] : null;
}

/**
 * Resolve every populated parent, not just the first one. Any missing relation
 * or cross-facility disagreement is corrupt/ambiguous authorization state and
 * therefore fails closed.
 */
export function resolveDocumentFacilityScope(
    document: DocumentFacilityLinks
): DocumentFacilityScope {
    const resolvedLinks: Array<{ linked: boolean; facilityId: string | null }> = [];

    if (document.facilityId !== null && document.facilityId !== undefined) {
        resolvedLinks.push({
            linked: true,
            facilityId: isPresentId(document.facilityId) ? document.facilityId : null,
        });
    }

    const systemLinked = isPresentId(document.systemId) || Boolean(document.system);
    if (systemLinked) {
        resolvedLinks.push({
            linked: true,
            facilityId: isPresentId(document.system?.facilityId)
                ? document.system.facilityId
                : null,
        });
    }

    const partLinked = isPresentId(document.partId) || Boolean(document.part);
    if (partLinked) {
        resolvedLinks.push({
            linked: true,
            facilityId: isPresentId(document.part?.system?.facilityId)
                ? document.part.system.facilityId
                : null,
        });
    }

    const maintenanceLinked = isPresentId(document.maintenanceRecordId)
        || Boolean(document.maintenanceRecord);
    if (maintenanceLinked) {
        resolvedLinks.push({
            linked: true,
            facilityId: isPresentId(document.maintenanceRecord?.part?.system?.facilityId)
                ? document.maintenanceRecord.part.system.facilityId
                : null,
        });
    }

    const workOrderLinked = isPresentId(document.workOrderId) || Boolean(document.workOrder);
    if (workOrderLinked) {
        resolvedLinks.push({
            linked: true,
            // WorkOrder.facilityId is the authorization parent. If that FK was
            // cleared, do not infer a facility from optional secondary links.
            facilityId: isPresentId(document.workOrder?.facilityId)
                ? document.workOrder.facilityId
                : null,
        });
    }

    const certificateLinked = isPresentId(document.certificateId) || Boolean(document.certificate);
    if (certificateLinked) {
        resolvedLinks.push({
            linked: true,
            facilityId: isPresentId(document.certificate?.facilityId)
                ? document.certificate.facilityId
                : null,
        });
    }

    if (resolvedLinks.length === 0) {
        return { kind: 'organization-wide', facilityId: null };
    }
    if (resolvedLinks.some(({ linked, facilityId }) => linked && !facilityId)) {
        return { kind: 'invalid', facilityId: null };
    }

    const facilityId = uniqueFacility(resolvedLinks.map((link) => link.facilityId));
    return facilityId
        ? { kind: 'facility', facilityId }
        : { kind: 'invalid', facilityId: null };
}

export async function assertDocumentFacilityAccess(
    db: TenantPrismaClient,
    user: FacilityScopeUser,
    document: DocumentFacilityLinks
): Promise<string | null> {
    const scope = resolveDocumentFacilityScope(document);
    if (scope.kind === 'invalid') {
        throw new FacilityScopeError(
            403,
            'DOCUMENT_SCOPE_INVALID',
            'Document facility scope could not be verified'
        );
    }
    if (scope.kind === 'organization-wide') return null;

    await assertEntityFacilityAccess(db, user, scope.facilityId);
    return scope.facilityId;
}

export class FacilityScopeError extends Error {
    readonly status: number;
    readonly statusCode: number;
    readonly code: string;

    constructor(status: number, code: string, message: string) {
        super(message);
        this.name = 'FacilityScopeError';
        this.status = status;
        this.statusCode = status;
        this.code = code;
        Object.setPrototypeOf(this, new.target.prototype);
    }
}

/** Parse an optional query selector without allowing arrays, objects, or blanks into Prisma. */
export function parseOptionalFacilitySelector(value: unknown): string | undefined {
    if (value === undefined) return undefined;
    if (typeof value !== 'string' || value.trim().length === 0) {
        throw new FacilityScopeError(
            400,
            'INVALID_FACILITY_SELECTOR',
            'facilityId must be a non-empty scalar string'
        );
    }
    return value.trim();
}

export const isTenantAdmin = (role: UserRole): boolean =>
    role === UserRole.ADMIN || role === UserRole.SUPER_ADMIN;

/** Stable cache partition that changes whenever effective facility access changes. */
export function facilityScopeFingerprint(facilityIds: string[] | null): string {
    if (facilityIds === null) return 'tenant-wide';

    const sortedIds = [...new Set(facilityIds)].sort();
    return sortedIds.length > 0
        ? `facilities:${sortedIds.join(',')}`
        : 'facilities:none';
}

/**
 * Resolve the operational facilities visible to the actor.
 *
 * `null` deliberately means tenant-wide access for ADMIN/SUPER_ADMIN. Every
 * other role is deny-by-default and only receives active, non-deleted facility
 * assignments. The tenant Prisma client supplies the company boundary.
 */
export async function getAccessibleFacilityIds(
    db: TenantPrismaClient,
    user: FacilityScopeUser
): Promise<string[] | null> {
    if (isTenantAdmin(user.role)) return null;

    const assignments = await db.facilityAssignment.findMany({
        where: {
            userId: user.id,
            facility: { deletedAt: null, isActive: true },
        },
        select: { facilityId: true },
    });

    return [...new Set(assignments.map(({ facilityId }) => facilityId))];
}

/**
 * Resolve inventory visibility from the current actor and current assignments.
 * This object is deliberately never persisted in report filters or queue data.
 */
export async function resolveInventoryReaderScope(
    db: TenantPrismaClient,
    user: FacilityScopeUser,
    selectedFacilityId?: string
): Promise<InventoryReaderScope> {
    const accessibleIds = await getAccessibleFacilityIds(db, user);

    if (selectedFacilityId) {
        await assertEntityFacilityAccess(db, user, selectedFacilityId, accessibleIds);
        return { companyId: user.companyId, facilityIds: [selectedFacilityId] };
    }

    return { companyId: user.companyId, facilityIds: accessibleIds };
}

/** Verify an explicit facility selector without ever trusting a client UUID. */
export async function assertEntityFacilityAccess(
    db: TenantPrismaClient,
    user: FacilityScopeUser,
    facilityId: string | null | undefined,
    resolvedFacilityIds?: string[] | null
): Promise<void> {
    // An object (e.g. { not: 'x' }) from a body or extended query is a filter, not an id.
    if (!facilityId || typeof facilityId !== 'string') {
        throw new FacilityScopeError(
            403,
            'FACILITY_ACCESS_DENIED',
            'You do not have access to this facility'
        );
    }

    const accessibleIds = resolvedFacilityIds === undefined
        ? await getAccessibleFacilityIds(db, user)
        : resolvedFacilityIds;
    if (accessibleIds === null) {
        const facility = await db.facility.findFirst({
            where: { id: facilityId, deletedAt: null, isActive: true },
            select: { id: true },
        });
        if (facility) return;
    } else if (accessibleIds.includes(facilityId)) {
        return;
    }

    throw new FacilityScopeError(
        403,
        'FACILITY_ACCESS_DENIED',
        'You do not have access to this facility'
    );
}

/**
 * Resolve a maintenance record and its authorization parent in one scoped
 * predicate. A caller cannot distinguish an unknown UUID from a record in
 * another tenant or facility.
 */
export async function resolveMaintenanceParent(
    db: TenantPrismaClient,
    user: FacilityScopeUser,
    maintenanceRecordId: string,
    _mode: MaintenanceParentMode
): Promise<AuthorizedMaintenanceRecord> {
    const accessibleIds = await getAccessibleFacilityIds(db, user);
    const facilityPredicate = accessibleIds === null
        ? { deletedAt: null, isActive: true }
        : { id: { in: accessibleIds }, deletedAt: null, isActive: true };

    const parent = await db.maintenanceRecord.findFirst({
        where: {
            id: maintenanceRecordId,
            part: {
                deletedAt: null,
                system: {
                    deletedAt: null,
                    facility: facilityPredicate,
                },
            },
        },
        select: {
            id: true,
            status: true,
            performedById: true,
            part: { select: { system: { select: { facilityId: true } } } },
        },
    });

    if (!parent) {
        throw new FacilityScopeError(
            404,
            'MAINTENANCE_NOT_FOUND',
            'Maintenance record not found'
        );
    }

    return {
        id: parent.id,
        status: parent.status,
        performedById: parent.performedById,
        facilityId: parent.part.system.facilityId,
    };
}

/** Resolve a non-deleted work order inside the actor's active facility scope. */
export async function resolveWorkOrderParent(
    db: TenantPrismaClient,
    user: FacilityScopeUser,
    workOrderId: string
): Promise<AuthorizedWorkOrderParent> {
    const accessibleIds = await getAccessibleFacilityIds(db, user);
    const facilityPredicate = accessibleIds === null
        ? { deletedAt: null, isActive: true }
        : { id: { in: accessibleIds }, deletedAt: null, isActive: true };

    const parent = await db.workOrder.findFirst({
        where: {
            id: workOrderId,
            deletedAt: null,
            facility: facilityPredicate,
        },
        select: {
            id: true,
            assignedToId: true,
            facilityId: true,
        },
    });

    if (!parent?.facilityId) {
        throw new FacilityScopeError(
            404,
            'WORK_ORDER_NOT_FOUND',
            'Work order not found'
        );
    }

    return {
        id: parent.id,
        assignedToId: parent.assignedToId,
        facilityId: parent.facilityId,
    };
}

/**
 * Resolve a certificate inside the actor's tenant. An unknown or cross-tenant id
 * is a 404; a certificate whose facility the actor cannot access is a 403, like
 * the certificate routes themselves.
 */
export async function resolveCertificateParent(
    db: TenantPrismaClient,
    user: FacilityScopeUser,
    certificateId: string
): Promise<AuthorizedCertificateParent> {
    const parent = await db.certificate.findFirst({
        where: { id: certificateId },
        select: {
            id: true,
            facilityId: true,
            status: true,
            renewedCertificate: { select: { id: true } },
        },
    });

    if (!parent?.facilityId) {
        throw new FacilityScopeError(
            404,
            'CERTIFICATE_NOT_FOUND',
            'Certificate not found'
        );
    }

    await assertEntityFacilityAccess(db, user, parent.facilityId);
    return { id: parent.id, facilityId: parent.facilityId, immutable: isCertificateImmutable(parent) };
}
