import crypto from 'node:crypto';
import {
    Prisma,
    SubscriptionActorType,
    SubscriptionEventType,
    SubscriptionStatus,
} from '@prisma/client';
import { prisma } from '../config/database';
import { ACTIVE_EQUIPMENT_WHERE, OPERATION_USER_WHERE, planService } from './planService';
import { AI_ASSIST_ROLLING_MONTH_MS as ROLLING_MONTH_MS, resolveAiAssistAllowance } from './aiAssistAllowanceService';
import {
    LEGACY_MAINTENANCE_PHOTO_RESERVATION_BYTES,
    LEGACY_PENDING_STORAGE_RESERVATION_BYTES,
    LEGACY_BRANDING_ASSET_RESERVATION_BYTES,
} from './tenantQuotaService';

const BYTES_PER_MIB = 1024 * 1024;

type SubscriptionUsageDb = Prisma.TransactionClient | typeof prisma;

export interface SubscriptionUsage {
    companyId: string;
    subscriptionId: string;
    day: Date;
    planCode: string;
    subscriptionStatus: SubscriptionStatus;
    /** Active operation users (ADMIN, MANAGER, TECHNICIAN): the seats a package counts. */
    activeUsers: number;
    facilities: number;
    systems: number;
    /** Equipment (Part) records. */
    equipment: number;
    protectedStorageBytes: bigint;
    aiAssistsRollingMonth: number;
    apiRequestsRollingMonth: number;
    distinctActiveUsersRollingMonth: number;
    lastActivityAt: Date | null;
    measuredAt: Date;
}

export type SubscriptionEntitlementRequest =
    | { resource: 'user'; amount?: number }
    | { resource: 'facility'; amount?: number }
    | { resource: 'storage'; amount?: number }
    | { resource: 'ai'; amount?: number };

export class SubscriptionEntitlementError extends Error {
    readonly code = 'SUBSCRIPTION_LIMIT_REACHED';

    constructor(
        public readonly resource: SubscriptionEntitlementRequest['resource'],
        public readonly current: number,
        public readonly max: number,
        public readonly requested: number,
    ) {
        super('SUBSCRIPTION_LIMIT_REACHED');
        this.name = 'SubscriptionEntitlementError';
    }
}

export class SubscriptionInactiveError extends Error {
    readonly code = 'SUBSCRIPTION_INACTIVE';

    constructor() {
        super('SUBSCRIPTION_INACTIVE');
        this.name = 'SubscriptionInactiveError';
    }
}

function utcDay(value: Date): Date {
    return new Date(Date.UTC(value.getUTCFullYear(), value.getUTCMonth(), value.getUTCDate()));
}

function nonNegativeNumber(value: number | bigint | null | undefined): number {
    const numberValue = typeof value === 'bigint' ? Number(value) : Number(value ?? 0);
    return Number.isFinite(numberValue) && numberValue > 0 ? numberValue : 0;
}

function nonNegativeBigInt(value: number | bigint | null | undefined): bigint {
    if (typeof value === 'bigint') return value > 0n ? value : 0n;
    const numberValue = nonNegativeNumber(value);
    return BigInt(Math.trunc(numberValue));
}

function brandingUsageBytes(
    objectKey: string | null | undefined,
    byteSize: number | bigint | null | undefined,
): bigint {
    if (!objectKey) return 0n;
    const measured = nonNegativeBigInt(byteSize);
    return measured > 0n ? measured : LEGACY_BRANDING_ASSET_RESERVATION_BYTES;
}

function percentage(current: number, max: number | null): number | null {
    if (max === null || max <= 0) return null;
    return Math.round((current / max) * 1000) / 10;
}

async function collectSubscriptionUsage(
    companyId: string,
    measuredAt: Date,
    db: SubscriptionUsageDb,
): Promise<SubscriptionUsage> {
    const subscription = await db.subscription.findFirst({
        where: { companyId },
        select: { id: true, planCode: true, status: true },
    });
    if (!subscription) throw new Error('SUBSCRIPTION_NOT_FOUND');

    const rollingStart = new Date(measuredAt.getTime() - ROLLING_MONTH_MS);
    const rollingRange = { gte: rollingStart, lte: measuredAt };
    const [
        activeUsers,
        facilities,
        systems,
        equipment,
        documentStorage,
        mobileStorage,
        maintenancePhotoStorage,
        unknownLegacyPhotos,
        pendingStorage,
        unknownPendingStorage,
        brandingStorage,
        aiAssistsRollingMonth,
        requestActivity,
        activeUserGroups,
    ] = await Promise.all([
        db.user.count({ where: { companyId, ...OPERATION_USER_WHERE, deletedAt: null } }),
        db.facility.count({ where: { companyId, isActive: true, deletedAt: null } }),
        db.system.count({ where: { companyId, deletedAt: null } }),
        db.part.count({ where: { companyId, ...ACTIVE_EQUIPMENT_WHERE } }),
        db.document.aggregate({
            where: { companyId },
            _sum: { fileSize: true },
        }),
        db.mobileAttachmentUpload.aggregate({
            where: {
                companyId,
                storageDeletedAt: null,
            },
            _sum: { byteSize: true },
        }),
        db.photo.aggregate({
            where: { companyId },
            _sum: { fileSize: true },
        }),
        db.photo.count({
            where: { companyId, fileSize: 0n },
        }),
        db.storageDeletionOutbox.aggregate({
            where: { companyId },
            _sum: { byteSize: true },
        }),
        db.storageDeletionOutbox.count({
            where: { companyId, byteSize: null },
        }),
        db.company.findFirst({
            where: { id: companyId },
            select: {
                logoUrl: true,
                logoFileSize: true,
                faviconUrl: true,
                faviconFileSize: true,
                loginBgImage: true,
                loginBgImageFileSize: true,
                emailLogoUrl: true,
                emailLogoFileSize: true,
            },
        }),
        db.subscriptionEvent.count({
            where: {
                companyId,
                type: SubscriptionEventType.AI_ASSIST_CONSUMED,
                occurredAt: rollingRange,
            },
        }),
        db.usageMeteringBucket.aggregate({
            where: { companyId, bucketStart: rollingRange },
            _sum: { requestCount: true },
            _max: { bucketStart: true },
        }),
        db.usageMeteringBucket.groupBy({
            by: ['userId'],
            where: {
                companyId,
                userId: { not: null },
                bucketStart: rollingRange,
            },
        }),
    ]);

    return {
        companyId,
        subscriptionId: subscription.id,
        day: utcDay(measuredAt),
        planCode: subscription.planCode,
        subscriptionStatus: subscription.status,
        activeUsers,
        facilities,
        systems,
        equipment,
        protectedStorageBytes: nonNegativeBigInt(documentStorage._sum.fileSize)
            + nonNegativeBigInt(mobileStorage._sum.byteSize)
            + nonNegativeBigInt(maintenancePhotoStorage._sum.fileSize)
            + BigInt(unknownLegacyPhotos) * LEGACY_MAINTENANCE_PHOTO_RESERVATION_BYTES
            + nonNegativeBigInt(pendingStorage._sum.byteSize)
            + BigInt(unknownPendingStorage) * LEGACY_PENDING_STORAGE_RESERVATION_BYTES
            + brandingUsageBytes(brandingStorage?.logoUrl, brandingStorage?.logoFileSize)
            + brandingUsageBytes(brandingStorage?.faviconUrl, brandingStorage?.faviconFileSize)
            + brandingUsageBytes(brandingStorage?.loginBgImage, brandingStorage?.loginBgImageFileSize)
            + brandingUsageBytes(brandingStorage?.emailLogoUrl, brandingStorage?.emailLogoFileSize),
        aiAssistsRollingMonth,
        apiRequestsRollingMonth: nonNegativeNumber(requestActivity._sum.requestCount),
        distinctActiveUsersRollingMonth: activeUserGroups.length,
        lastActivityAt: requestActivity._max.bucketStart ?? null,
        measuredAt,
    };
}

/** Recompute and idempotently persist the tenant's current UTC-day sample. */
export async function measureSubscriptionUsage(
    companyId: string,
    measuredAt = new Date(),
    db: SubscriptionUsageDb = prisma,
) {
    const [usage, limits] = await Promise.all([
        collectSubscriptionUsage(companyId, measuredAt, db),
        planService.getEffectiveLimits(companyId, db),
    ]);
    const aiAllowance = await resolveAiAssistAllowance(companyId, limits.aiAssistsPerMonth, db);
    const maxAiAssists = aiAllowance.allowance;
    const data = {
        companyId: usage.companyId,
        subscriptionId: usage.subscriptionId,
        day: usage.day,
        planCode: usage.planCode,
        subscriptionStatus: usage.subscriptionStatus,
        activeUsers: usage.activeUsers,
        facilities: usage.facilities,
        systems: usage.systems,
        protectedStorageBytes: usage.protectedStorageBytes,
        aiAssistsRollingMonth: usage.aiAssistsRollingMonth,
        apiRequestsRollingMonth: usage.apiRequestsRollingMonth,
        distinctActiveUsersRollingMonth: usage.distinctActiveUsersRollingMonth,
        lastActivityAt: usage.lastActivityAt,
        measuredAt: usage.measuredAt,
    };
    await db.subscriptionUsageSnapshot.upsert({
        where: { companyId_day: { companyId, day: usage.day } },
        // Keep the tenant key explicit at the upsert boundary. Besides being
        // clearer during review, this is enforced by the repository's
        // tenant-scope scanner rather than inferred through an alias.
        create: { ...data, companyId: usage.companyId },
        update: data,
    });
    const protectedStorageBytes = Number(usage.protectedStorageBytes);
    const maxStorageBytes = limits.maxStorageMB * BYTES_PER_MIB;
    return {
        companyId: usage.companyId,
        subscriptionId: usage.subscriptionId,
        day: usage.day.toISOString().slice(0, 10),
        planCode: usage.planCode,
        status: usage.subscriptionStatus,
        usage: {
            activeUsers: usage.activeUsers,
            facilities: usage.facilities,
            systems: usage.systems,
            equipment: usage.equipment,
            protectedStorageBytes: usage.protectedStorageBytes.toString(),
            aiAssistsRollingMonth: usage.aiAssistsRollingMonth,
            apiRequestsRollingMonth: usage.apiRequestsRollingMonth,
            distinctActiveUsersRollingMonth: usage.distinctActiveUsersRollingMonth,
            lastActivityAt: usage.lastActivityAt?.toISOString() ?? null,
        },
        limits: {
            maxUsers: limits.maxUsers,
            maxFacilities: limits.maxFacilities,
            maxEquipment: limits.maxEquipment,
            maxStorageBytes: String(maxStorageBytes),
            maxAiAssists,
        },
        percentages: {
            users: percentage(usage.activeUsers, limits.maxUsers),
            facilities: percentage(usage.facilities, limits.maxFacilities),
            equipment: percentage(usage.equipment, limits.maxEquipment),
            storage: percentage(protectedStorageBytes, maxStorageBytes),
            ai: percentage(usage.aiAssistsRollingMonth, maxAiAssists),
        },
        measuredAt: usage.measuredAt.toISOString(),
    };
}

/**
 * Fail-closed entitlement assertion. This reads current tenant data but does
 * not write a usage snapshot, so it adds no per-request metering write.
 */
export async function assertEntitlement(
    companyId: string,
    request: SubscriptionEntitlementRequest,
    measuredAt = new Date(),
    db: SubscriptionUsageDb = prisma,
) {
    const requested = request.amount ?? 1;
    if (!Number.isInteger(requested) || requested <= 0) {
        throw new Error('INVALID_ENTITLEMENT_AMOUNT');
    }
    const [limits, usage] = await Promise.all([
        planService.getEffectiveLimits(companyId, db),
        collectSubscriptionUsage(companyId, measuredAt, db),
    ]);

    let current: number;
    let max: number | null;
    if (request.resource === 'user') {
        current = usage.activeUsers;
        max = limits.maxUsers;
    } else if (request.resource === 'facility') {
        current = usage.facilities;
        max = limits.maxFacilities;
    } else if (request.resource === 'storage') {
        current = Number(usage.protectedStorageBytes);
        max = limits.maxStorageMB * BYTES_PER_MIB;
    } else {
        current = usage.aiAssistsRollingMonth;
        max = (await resolveAiAssistAllowance(companyId, limits.aiAssistsPerMonth, db)).allowance;
    }

    if (max !== null && current + requested > max) {
        throw new SubscriptionEntitlementError(request.resource, current, max, requested);
    }
    return { allowed: true as const, resource: request.resource, current, max, requested };
}

/**
 * Atomically consume one AI-assist attempt. The tenant row lock makes the
 * rolling-month ceiling exact across users and application replicas. Attempts
 * are consumed before the paid provider call, so crashes fail conservatively
 * instead of permitting unmetered provider spend.
 */
export async function consumeAiAssistEntitlement(
    companyId: string,
    userId: string,
    occurredAt = new Date(),
    db: typeof prisma = prisma,
) {
    if (!companyId || !userId || !Number.isFinite(occurredAt.getTime())) {
        throw new Error('INVALID_AI_ASSIST_CONSUMPTION');
    }
    const rollingStart = new Date(occurredAt.getTime() - ROLLING_MONTH_MS);
    const dedupeKey = `ai-assist:${userId}:${crypto.randomUUID()}`;
    return db.$transaction(async (tx) => {
        await tx.$queryRaw(Prisma.sql`
            SELECT "id"
            FROM "companies"
            WHERE "id" = ${companyId}
            FOR UPDATE
        `);
        const [limits, subscription] = await Promise.all([
            planService.getEffectiveLimits(companyId, tx),
            tx.subscription.findFirst({
                where: { companyId },
                select: {
                    id: true,
                    companyId: true,
                    planCode: true,
                    status: true,
                    trialEndsAt: true,
                },
            }),
        ]);
        if (!subscription) throw new SubscriptionInactiveError();
        const activeStatus = subscription.status === SubscriptionStatus.TRIALING
            || subscription.status === SubscriptionStatus.ACTIVE;
        const trialExpired = subscription.status === SubscriptionStatus.TRIALING
            && subscription.trialEndsAt instanceof Date
            && subscription.trialEndsAt <= occurredAt;
        if (!activeStatus || trialExpired) throw new SubscriptionInactiveError();
        const current = await tx.subscriptionEvent.count({
            where: {
                companyId,
                subscriptionId: subscription.id,
                type: SubscriptionEventType.AI_ASSIST_CONSUMED,
                occurredAt: { gte: rollingStart, lte: occurredAt },
            },
        });
        const { allowance } = await resolveAiAssistAllowance(companyId, limits.aiAssistsPerMonth, tx);
        if (current >= allowance) {
            throw new SubscriptionEntitlementError('ai', current, allowance, 1);
        }
        await tx.subscriptionEvent.create({
            data: {
                companyId,
                subscriptionId: subscription.id,
                type: SubscriptionEventType.AI_ASSIST_CONSUMED,
                fromStatus: subscription.status,
                toStatus: subscription.status,
                actorType: SubscriptionActorType.USER,
                actorId: userId,
                reasonCode: 'AI_ASSIST_CONSUMED',
                metadata: { planCode: subscription.planCode },
                dedupeKey,
                occurredAt,
            },
        });
        return {
            allowed: true as const,
            resource: 'ai' as const,
            current,
            max: allowance,
            requested: 1,
        };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
}
