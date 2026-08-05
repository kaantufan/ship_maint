import { UserRole } from '@prisma/client';
import type {
    MobileAssetSearchQuery,
    MobileContextualQrRequest,
    MobileDeepLinkAuthorizationRequest,
    MobileFieldListQuery,
    MobileFieldRequestCreate,
    MobileInboxQuery,
    MobileRealtimeSubscription,
    MobileWorkOrderCommand,
} from '@neryth/shared/mobile';

import { getTenantPrisma } from '../config/tenantPrisma';
import {
    BusinessRuleError,
    createWorkOrder,
    OptimisticLockError,
    updateWaitingReason,
} from './workOrderService';
import { reviewMaintenanceRecord } from './maintenanceService';
import { MobileApiError, type MobileAuthContext } from './mobileAuthService';
import {
    buildUserAuthorizationVersion,
    USER_AUTHORIZATION_STATE_SELECT,
} from '../utils/userAuthorizationVersion';
import {
    assertMobileAssetReadRole,
    assertMobileMutationRole,
    assertMobileWorkReadRole,
    MOBILE_FIELD_CAPABILITIES,
    mobileRequestScope,
    mobileWorkOrderScope,
    requireMobileCapability,
    resolveMobileFieldFacility,
} from './mobileFieldAccessService';

const TENANT_ADMIN_ROLES = new Set<UserRole>([UserRole.SUPER_ADMIN, UserRole.ADMIN]);
const OPERATIONAL_ROLES = new Set<UserRole>([UserRole.SUPER_ADMIN, UserRole.ADMIN, UserRole.MANAGER]);
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

type DomainDependencies = {
    tenantDb: (companyId: string) => any;
    now?: () => Date;
    createWorkOrderCommand?: typeof createWorkOrder;
    updateWaitingCommand?: typeof updateWaitingReason;
    reviewMaintenanceCommand?: typeof reviewMaintenanceRecord;
};

function asIso(value: unknown): string | null {
    if (value instanceof Date && Number.isFinite(value.getTime())) return value.toISOString();
    if (typeof value === 'string' && Number.isFinite(Date.parse(value))) return new Date(value).toISOString();
    return null;
}

function publicRequest(row: any) {
    return {
        id: row.id,
        title: row.title,
        description: row.description ?? null,
        priority: row.priority,
        status: row.status,
        assetId: row.partId ?? null,
        assetName: row.part?.name ?? row.partNameSnapshot ?? null,
        version: row.version ?? 1,
        createdAt: asIso(row.createdAt),
        updatedAt: asIso(row.updatedAt),
    };
}

function requestMatches(row: any, input: MobileFieldRequestCreate, principalId: string): boolean {
    return row.facilityId === input.facilityId
        && row.createdById === principalId
        && row.title === input.title
        && row.description === input.description
        && row.priority === input.priority
        && row.partId === input.assetId;
}

function canSeeCosts(role: UserRole): boolean {
    return role === UserRole.SUPER_ADMIN || role === UserRole.ADMIN || role === UserRole.MANAGER;
}

function publicWorkOrder(row: any, role: UserRole) {
    const projected: Record<string, unknown> = {
        id: row.id,
        workOrderNumber: row.workOrderNumber,
        title: row.title,
        description: row.description ?? null,
        type: row.type,
        priority: row.priority,
        status: row.status,
        version: row.version,
        dueDate: asIso(row.dueDate),
        updatedAt: asIso(row.updatedAt),
        waitReasonCode: row.waitReasonCode ?? null,
        waitReasonNote: row.waitReasonNote ?? null,
        waitingSince: asIso(row.waitingSince),
        facility: row.facility ? { id: row.facility.id, name: row.facility.name } : null,
        asset: row.part ? {
            id: row.part.id,
            name: row.part.name,
            partNumber: row.part.partNumber ?? null,
            metered: row.part.runningHoursEnabled === true,
            meterReading: row.part.runningHoursEnabled === true ? row.part.currentRunningHours : null,
            expectedVersion: row.part.runningHoursEnabled === true ? row.part.version : null,
        } : null,
        checklistItems: (row.checklist ?? []).map((item: {
            id: string;
            description: string;
            isCompleted: boolean;
            sortOrder: number;
        }) => ({
            id: item.id,
            description: item.description,
            isCompleted: item.isCompleted,
            sortOrder: item.sortOrder,
        })),
        comments: (row.comments ?? []).slice(0, 50).map((comment: any) => ({
            id: comment.id,
            content: comment.content,
            authorName: comment.userNameSnapshot ?? null,
            createdAt: asIso(comment.createdAt),
        })),
        approval: row.maintenanceRecord ? {
            recordId: row.maintenanceRecord.id,
            status: row.maintenanceRecord.status,
            reviewComment: row.maintenanceRecord.reviewComment ?? null,
        } : null,
    };
    if (role !== UserRole.REQUESTER) {
        projected.assignee = row.assignedToId
            ? { id: row.assignedToId, name: row.assignedToNameSnapshot ?? null }
            : null;
    }
    if (canSeeCosts(role)) {
        projected.costs = {
            labor: row.laborCost ?? 0,
            parts: row.partsSubtotal ?? 0,
            other: row.otherCost ?? 0,
            total: row.totalCost ?? 0,
        };
    }
    return projected;
}

function mapDomainError(error: unknown): never {
    if (error instanceof MobileApiError) throw error;
    if (error instanceof OptimisticLockError) {
        throw new MobileApiError(409, 'MOBILE_VERSION_CONFLICT', error.message);
    }
    if (error instanceof BusinessRuleError) {
        const notFound = error.message.toLowerCase().includes('not found');
        const forbidden = error.message.toLowerCase().includes('approval rights');
        throw new MobileApiError(
            notFound ? 404 : forbidden ? 403 : 409,
            notFound ? 'MOBILE_RECORD_NOT_FOUND' : forbidden ? 'MOBILE_APPROVAL_FORBIDDEN' : 'MOBILE_COMMAND_REJECTED',
            error.message,
        );
    }
    throw error;
}

function recoveryActions(status: string): string[] {
    if (status === 'RETRYABLE') return ['RETRY', 'DEFER'];
    if (status === 'CONFLICT' || status === 'REJECTED') return ['CORRECT', 'OMIT'];
    if (status === 'QUARANTINED') return ['DEFER', 'OMIT'];
    return [];
}

function assertWorkProjectionSize(row: { checklist?: unknown[] | null }): void {
    if ((row.checklist?.length ?? 0) > 500) {
        throw new MobileApiError(
            409,
            'MOBILE_WORK_PROJECTION_TOO_LARGE',
            'Assigned work has more checklist items than the mobile projection can safely carry',
        );
    }
}

export function createMobileFieldOperationsService(dependencies: DomainDependencies) {
    const now = dependencies.now ?? (() => new Date());
    const createWorkOrderCommand = dependencies.createWorkOrderCommand ?? createWorkOrder;
    const updateWaitingCommand = dependencies.updateWaitingCommand ?? updateWaitingReason;
    const reviewMaintenanceCommand = dependencies.reviewMaintenanceCommand ?? reviewMaintenanceRecord;

    async function createRequest(auth: MobileAuthContext, input: MobileFieldRequestCreate) {
        assertMobileMutationRole(auth);
        const db = dependencies.tenantDb(auth.user.companyId);
        const facility = await resolveMobileFieldFacility(db, auth, input.facilityId);
        if (auth.user.role !== UserRole.REQUESTER) {
            requireMobileCapability(facility, MOBILE_FIELD_CAPABILITIES.WORK_WRITE);
        }
        if (input.assetId) {
            const asset = await db.part.findFirst({
                where: { id: input.assetId, deletedAt: null, system: { facilityId: facility.id, deletedAt: null } },
                select: { id: true },
            });
            if (!asset) throw new MobileApiError(404, 'MOBILE_ASSET_NOT_FOUND', 'Asset not found');
        }

        const existing = await db.workOrder.findFirst({
            where: { id: input.requestId },
            select: {
                id: true, facilityId: true, createdById: true, title: true, description: true,
                priority: true, partId: true, status: true, version: true, createdAt: true, updatedAt: true,
                partNameSnapshot: true,
            },
        });
        if (existing) {
            if (!requestMatches(existing, input, auth.user.id)) {
                throw new MobileApiError(409, 'IDEMPOTENCY_MISMATCH', 'Request ID was already used for a different request');
            }
            return publicRequest(existing);
        }

        try {
            const created = await createWorkOrderCommand(db, {
                id: input.requestId,
                type: 'CORRECTIVE',
                priority: input.priority,
                title: input.title,
                description: input.description,
                facilityId: input.facilityId,
                partId: input.assetId ?? undefined,
            }, auth.user);
            return publicRequest(created);
        } catch (error) {
            if ((error as { code?: string })?.code === 'P2002') {
                const raced = await db.workOrder.findFirst({
                    where: { id: input.requestId },
                    select: {
                        id: true, facilityId: true, createdById: true, title: true, description: true,
                        priority: true, partId: true, status: true, version: true, createdAt: true, updatedAt: true,
                        partNameSnapshot: true,
                    },
                });
                if (raced && requestMatches(raced, input, auth.user.id)) return publicRequest(raced);
                throw new MobileApiError(409, 'MOBILE_REQUEST_ID_CONFLICT', 'Request could not be created with this request ID');
            }
            return mapDomainError(error);
        }
    }

    async function listRequests(auth: MobileAuthContext, query: MobileFieldListQuery) {
        const db = dependencies.tenantDb(auth.user.companyId);
        await resolveMobileFieldFacility(db, auth, query.facilityId);
        const rows = await db.workOrder.findMany({
            where: mobileRequestScope(auth, query.facilityId),
            select: {
                id: true, title: true, description: true, priority: true, status: true,
                partId: true, partNameSnapshot: true, version: true, createdAt: true, updatedAt: true,
            },
            orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }],
            take: query.limit,
        });
        return { requests: rows.map(publicRequest) };
    }

    async function getRequest(auth: MobileAuthContext, facilityId: string, requestId: string) {
        const db = dependencies.tenantDb(auth.user.companyId);
        await resolveMobileFieldFacility(db, auth, facilityId);
        const row = await db.workOrder.findFirst({
            where: mobileRequestScope(auth, facilityId, requestId),
            select: {
                id: true, title: true, description: true, priority: true, status: true,
                partId: true, partNameSnapshot: true, version: true, createdAt: true, updatedAt: true,
            },
        });
        if (!row) throw new MobileApiError(404, 'MOBILE_REQUEST_NOT_FOUND', 'Request not found');
        return publicRequest(row);
    }

    async function searchAssets(auth: MobileAuthContext, query: MobileAssetSearchQuery) {
        assertMobileAssetReadRole(auth);
        const db = dependencies.tenantDb(auth.user.companyId);
        const facility = await resolveMobileFieldFacility(db, auth, query.facilityId);
        requireMobileCapability(facility, MOBILE_FIELD_CAPABILITIES.ASSET_READ);
        const rows = await db.part.findMany({
            where: {
                deletedAt: null,
                system: { facilityId: query.facilityId, deletedAt: null },
                ...(query.query ? {
                    OR: [
                        { name: { contains: query.query, mode: 'insensitive' } },
                        { partNumber: { contains: query.query, mode: 'insensitive' } },
                    ],
                } : {}),
            },
            select: {
                id: true, name: true, partNumber: true, criticality: true,
                runningHoursEnabled: true, currentRunningHours: true, version: true,
                updatedAt: true, system: { select: { id: true, name: true } },
            },
            orderBy: [{ name: 'asc' }, { id: 'asc' }],
            take: query.limit,
        });
        return { assets: rows.map((row: any) => ({ ...row, updatedAt: asIso(row.updatedAt) })) };
    }

    async function getAsset(auth: MobileAuthContext, facilityId: string, assetId: string) {
        assertMobileAssetReadRole(auth);
        const db = dependencies.tenantDb(auth.user.companyId);
        const facility = await resolveMobileFieldFacility(db, auth, facilityId);
        requireMobileCapability(facility, MOBILE_FIELD_CAPABILITIES.ASSET_READ);
        const row = await db.part.findFirst({
            where: { id: assetId, deletedAt: null, system: { facilityId, deletedAt: null } },
            select: {
                id: true, name: true, partNumber: true, description: true, criticality: true,
                runningHoursEnabled: true, currentRunningHours: true, version: true,
                lastMaintenanceDate: true, nextMaintenanceDate: true, updatedAt: true,
                system: { select: { id: true, name: true } },
            },
        });
        if (!row) throw new MobileApiError(404, 'MOBILE_ASSET_NOT_FOUND', 'Asset not found');
        return {
            ...row,
            lastMaintenanceDate: asIso(row.lastMaintenanceDate),
            nextMaintenanceDate: asIso(row.nextMaintenanceDate),
            updatedAt: asIso(row.updatedAt),
        };
    }

    async function authorizeQr(auth: MobileAuthContext, input: MobileContextualQrRequest) {
        assertMobileAssetReadRole(auth);
        const db = dependencies.tenantDb(auth.user.companyId);
        await resolveMobileFieldFacility(db, auth, input.facilityId);
        let parsed: URL;
        try {
            parsed = new URL(input.qrValue, 'https://mobile.invalid');
        } catch {
            throw new MobileApiError(400, 'MOBILE_QR_INVALID', 'QR value is invalid');
        }
        if (parsed.search || parsed.hash) throw new MobileApiError(400, 'MOBILE_QR_INVALID', 'QR value is invalid');
        const match = parsed.pathname.match(/^\/scan\/(facility|system|part)\/([0-9a-f-]+)$/i);
        if (!match || !UUID_PATTERN.test(match[2])) throw new MobileApiError(400, 'MOBILE_QR_INVALID', 'QR value is invalid');
        const [, entityType, entityId] = match;
        let record: any;
        if (entityType === 'facility') {
            record = entityId === input.facilityId
                ? await db.facility.findFirst({ where: { id: entityId, isActive: true, deletedAt: null }, select: { id: true, name: true } })
                : null;
        } else if (entityType === 'system') {
            record = await db.system.findFirst({ where: { id: entityId, facilityId: input.facilityId, deletedAt: null }, select: { id: true, name: true } });
        } else {
            record = await db.part.findFirst({ where: { id: entityId, deletedAt: null, system: { facilityId: input.facilityId, deletedAt: null } }, select: { id: true, name: true } });
        }
        if (!record) throw new MobileApiError(404, 'MOBILE_QR_RECORD_NOT_FOUND', 'QR record not found');
        const target = entityType === 'part' ? 'ASSET' : entityType.toUpperCase();
        return { target, recordId: record.id, displayName: record.name, authorized: true };
    }

    async function loadWorkOrder(auth: MobileAuthContext, facilityId: string, workOrderId: string) {
        assertMobileWorkReadRole(auth);
        const db = dependencies.tenantDb(auth.user.companyId);
        const facility = await resolveMobileFieldFacility(db, auth, facilityId);
        requireMobileCapability(facility, MOBILE_FIELD_CAPABILITIES.WORK_READ);
        const row = await db.workOrder.findFirst({
            where: mobileWorkOrderScope(auth, facilityId, workOrderId),
            include: {
                facility: { select: { id: true, name: true } },
                part: { select: { id: true, name: true, partNumber: true, runningHoursEnabled: true, currentRunningHours: true, version: true } },
                checklist: { select: { id: true, description: true, isCompleted: true, sortOrder: true }, orderBy: { sortOrder: 'asc' }, take: 501 },
                comments: { select: { id: true, content: true, userNameSnapshot: true, createdAt: true }, orderBy: { createdAt: 'desc' }, take: 50 },
                maintenanceRecord: { select: { id: true, status: true, reviewComment: true } },
            },
        });
        if (!row) throw new MobileApiError(404, 'MOBILE_WORK_ORDER_NOT_FOUND', 'Work order not found');
        return { db, facility, row };
    }

    async function getWorkOrder(auth: MobileAuthContext, facilityId: string, workOrderId: string) {
        const loaded = await loadWorkOrder(auth, facilityId, workOrderId);
        assertWorkProjectionSize(loaded.row);
        const timer = await loaded.db.timeEntry.findFirst({
            where: { workOrderId, userId: auth.user.id, endTime: null },
            select: { id: true, startTime: true },
            orderBy: { startTime: 'desc' },
        });
        const inventoryItems = loaded.facility.capabilities[MOBILE_FIELD_CAPABILITIES.INVENTORY_READ]
            ? await loaded.db.inventoryItem.findMany({
                where: { facilityId, deletedAt: null },
                select: { id: true, name: true, partNumber: true, unit: true, currentStock: true, version: true },
                orderBy: { name: 'asc' },
                take: 200,
            })
            : [];
        return {
            workOrder: publicWorkOrder(loaded.row, auth.user.role),
            timer: timer ? { id: timer.id, startedAt: asIso(timer.startTime) } : null,
            inventoryItems: inventoryItems.map((item: any) => ({ ...item, currentStock: String(item.currentStock) })),
        };
    }

    async function commandWorkOrder(auth: MobileAuthContext, workOrderId: string, command: MobileWorkOrderCommand) {
        assertMobileMutationRole(auth);
        const loaded = await loadWorkOrder(auth, command.facilityId, workOrderId);
        requireMobileCapability(loaded.facility, MOBILE_FIELD_CAPABILITIES.WORK_WRITE);
        assertWorkProjectionSize(loaded.row);
        if (loaded.row.version !== command.expectedVersion) {
            throw new MobileApiError(409, 'MOBILE_VERSION_CONFLICT', 'Work order changed before the command was submitted');
        }
        try {
            if (command.command === 'DEFER' || command.command === 'RESUME') {
                const updated = await updateWaitingCommand(loaded.db, workOrderId, {
                    waitReasonCode: command.command === 'DEFER' ? command.reasonCode : null,
                    waitReasonNote: command.command === 'DEFER' ? command.note : null,
                    expectedVersion: command.expectedVersion,
                }, auth.user);
                return { workOrder: publicWorkOrder(updated, auth.user.role) };
            }
            if (!OPERATIONAL_ROLES.has(auth.user.role)) {
                throw new MobileApiError(403, 'MOBILE_APPROVAL_FORBIDDEN', 'Manager approval is required');
            }
            if (!loaded.row.maintenanceRecord?.id) {
                throw new MobileApiError(409, 'MOBILE_APPROVAL_NOT_READY', 'Work completion is not ready for review');
            }
            const record = await reviewMaintenanceCommand(loaded.db, loaded.row.maintenanceRecord.id, {
                status: command.command === 'APPROVE' ? 'APPROVED' : 'REJECTED',
                reviewComment: command.reviewComment,
            }, auth.user, {
                workOrderId: loaded.row.id,
                expectedVersion: command.expectedVersion,
                expectedAssignedToId: loaded.row.assignedToId ?? null,
                expectedStatus: loaded.row.status,
            });
            return { review: { recordId: record.id, status: record.status, reviewedAt: now().toISOString() } };
        } catch (error) {
            return mapDomainError(error);
        }
    }

    async function getInbox(auth: MobileAuthContext, query: MobileInboxQuery) {
        const db = dependencies.tenantDb(auth.user.companyId);
        const facility = await resolveMobileFieldFacility(db, auth, query.facilityId);
        requireMobileCapability(facility, MOBILE_FIELD_CAPABILITIES.WORK_READ);
        const visibility = auth.user.role === UserRole.REQUESTER
            ? { createdById: auth.user.id }
            : auth.user.role === UserRole.TECHNICIAN
                ? { assignedToId: auth.user.id }
                : {};
        const work = await db.workOrder.findMany({
            where: { facilityId: query.facilityId, deletedAt: null, status: { notIn: ['CANCELLED'] }, ...visibility },
            select: { id: true, title: true, status: true, priority: true, updatedAt: true },
            orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }],
            take: query.limit,
        });
        const syncAttention = await db.mobileSyncOperation.findMany({
            where: {
                facilityId: query.facilityId,
                userId: auth.user.id,
                status: { in: ['RETRYABLE', 'CONFLICT', 'REJECTED', 'QUARANTINED'] },
            },
            select: { id: true, opId: true, entityType: true, entityId: true, status: true, errorCode: true, updatedAt: true },
            orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }],
            take: query.limit,
        });
        return {
            items: [
                ...work.map((row: any) => ({
                    kind: auth.user.role === UserRole.REQUESTER ? 'OWN_REQUEST' : 'WORK_ORDER',
                    recordId: row.id,
                    title: row.title,
                    state: row.status,
                    priority: row.priority,
                    updatedAt: asIso(row.updatedAt),
                    allowedActions: auth.user.role === UserRole.VIEWER ? [] : ['OPEN'],
                })),
                ...syncAttention.map((row: any) => ({
                    kind: 'SYNC_ATTENTION',
                    recordId: row.opId,
                    entityType: row.entityType,
                    entityId: row.entityId,
                    state: row.status,
                    errorCode: row.errorCode ?? null,
                    updatedAt: asIso(row.updatedAt),
                    allowedActions: auth.user.role === UserRole.VIEWER ? [] : recoveryActions(row.status),
                })),
            ].slice(0, query.limit),
        };
    }

    async function getOperationalProjection(auth: MobileAuthContext, query: MobileFieldListQuery) {
        if (!TENANT_ADMIN_ROLES.has(auth.user.role)) {
            throw new MobileApiError(403, 'MOBILE_OPERATIONAL_VIEW_FORBIDDEN', 'Administrator field-operation access is required');
        }
        const db = dependencies.tenantDb(auth.user.companyId);
        await resolveMobileFieldFacility(db, auth, query.facilityId);
        const [workByStatus, pendingApprovals, syncAttention, lowStock] = await Promise.all([
            db.workOrder.groupBy({
                by: ['status'],
                where: { facilityId: query.facilityId, deletedAt: null },
                _count: { _all: true },
            }),
            db.maintenanceRecord.count({
                where: { status: 'PENDING', part: { system: { facilityId: query.facilityId, deletedAt: null } } },
            }),
            db.mobileSyncOperation.count({
                where: { facilityId: query.facilityId, status: { in: ['RETRYABLE', 'CONFLICT', 'REJECTED', 'QUARANTINED'] } },
            }),
            db.inventoryItem.count({
                where: { facilityId: query.facilityId, deletedAt: null, currentStock: { lte: 0 } },
            }),
        ]);
        return {
            facilityId: query.facilityId,
            workByStatus: Object.fromEntries(workByStatus.map((entry: any) => [entry.status, entry._count._all])),
            pendingApprovals,
            syncAttention,
            outOfStockItems: lowStock,
            generatedAt: now().toISOString(),
        };
    }

    async function authorizeDeepLink(auth: MobileAuthContext, input: MobileDeepLinkAuthorizationRequest) {
        if (input.target === 'INBOX') {
            const db = dependencies.tenantDb(auth.user.companyId);
            await resolveMobileFieldFacility(db, auth, input.facilityId);
            return { authorized: true, path: `/inbox?facilityId=${encodeURIComponent(input.facilityId)}` };
        }
        if (input.target === 'WORK_ORDER') {
            await getWorkOrder(auth, input.facilityId, input.recordId!);
            return { authorized: true, path: `/work/${input.recordId}` };
        }
        if (input.target === 'REQUEST') {
            await getRequest(auth, input.facilityId, input.recordId!);
            return { authorized: true, path: `/requests/${input.recordId}` };
        }
        await getAsset(auth, input.facilityId, input.recordId!);
        return { authorized: true, path: `/assets/${input.recordId}` };
    }

    async function assertRealtimeEnabled(auth: MobileAuthContext): Promise<void> {
        const db = dependencies.tenantDb(auth.user.companyId);
        const [company, device, user] = await Promise.all([
            db.company.findFirst({ where: { id: auth.user.companyId }, select: { id: true, features: true } }),
            db.mobileDevice.findFirst({
                where: {
                    id: auth.device.id,
                    userId: auth.user.id,
                    sessionId: auth.device.sessionId,
                    isActive: true,
                    revokedAt: null,
                    refreshExpiresAt: { gt: now() },
                },
                select: { id: true, authzFingerprint: true },
            }),
            db.user.findFirst({ where: { id: auth.user.id }, select: USER_AUTHORIZATION_STATE_SELECT }),
        ]);
        const features = company?.features && typeof company.features === 'object' && !Array.isArray(company.features)
            ? company.features as Record<string, unknown>
            : {};
        if (!company || features.mobileAccessDisabled === true || features.mobileRealtimeDisabled === true) {
            throw new MobileApiError(503, 'MOBILE_REALTIME_DISABLED', 'Mobile realtime is temporarily disabled');
        }
        if (!device || !user) throw new MobileApiError(401, 'MOBILE_DEVICE_NOT_AUTHORIZED', 'Mobile device session is not authorized');
        const currentFingerprint = buildUserAuthorizationVersion(user as any);
        if (currentFingerprint !== auth.authzFingerprint || device.authzFingerprint !== currentFingerprint) {
            throw new MobileApiError(401, 'MOBILE_AUTHORIZATION_CHANGED', 'Authorization changed; sign in again');
        }
    }

    async function authorizeRealtimeSubscription(auth: MobileAuthContext, subscription: MobileRealtimeSubscription) {
        await assertRealtimeEnabled(auth);
        const db = dependencies.tenantDb(auth.user.companyId);
        await resolveMobileFieldFacility(db, auth, subscription.facilityId);
        if (subscription.topic === 'WORK_ORDER') {
            await loadWorkOrder(auth, subscription.facilityId, subscription.recordId!);
        }
        const room = subscription.topic === 'INBOX'
            ? `mobile:${auth.user.companyId}:${subscription.facilityId}:inbox:${auth.user.id}`
            : `mobile:${auth.user.companyId}:${subscription.facilityId}:work:${subscription.recordId}`;
        return { room };
    }

    return {
        createRequest,
        listRequests,
        getRequest,
        searchAssets,
        getAsset,
        authorizeQr,
        getWorkOrder,
        commandWorkOrder,
        getInbox,
        getOperationalProjection,
        authorizeDeepLink,
        assertRealtimeEnabled,
        authorizeRealtimeSubscription,
    };
}

export const mobileFieldOperationsService = createMobileFieldOperationsService({ tenantDb: getTenantPrisma });
