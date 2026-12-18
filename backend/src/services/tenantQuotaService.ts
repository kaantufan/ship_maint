import { Prisma } from '@prisma/client';
import { ACTIVE_EQUIPMENT_WHERE, OPERATION_USER_WHERE, planService } from './planService';
import type { EffectiveLimitDb } from './planService';

export type TenantQuotaResource = 'user' | 'facility' | 'equipment';

export interface TenantQuotaCheck {
    allowed: boolean;
    current: number;
    max: number;
}

export interface TenantStorageQuotaCheck {
    allowed: boolean;
    currentBytes: bigint;
    requestedBytes: bigint;
    maxBytes: bigint;
}

const BYTES_PER_MIB = 1024n * 1024n;
export const LEGACY_MAINTENANCE_PHOTO_RESERVATION_BYTES = 10n * BYTES_PER_MIB;
export const LEGACY_PENDING_STORAGE_RESERVATION_BYTES = 25n * BYTES_PER_MIB;
export const LEGACY_BRANDING_ASSET_RESERVATION_BYTES = 5n * BYTES_PER_MIB;

export interface QuotaBoundaryDb {
    $queryRaw(query: Prisma.Sql): Promise<unknown>;
}

interface UserQuotaDb extends QuotaBoundaryDb, EffectiveLimitDb {
    user: { count(args: Prisma.UserCountArgs): Promise<number> };
}

interface FacilityQuotaDb extends QuotaBoundaryDb, EffectiveLimitDb {
    facility: { count(args: Prisma.FacilityCountArgs): Promise<number> };
}

interface EquipmentQuotaDb extends QuotaBoundaryDb, EffectiveLimitDb {
    part: { count(args: Prisma.PartCountArgs): Promise<number> };
}

export interface StorageQuotaDb extends QuotaBoundaryDb, EffectiveLimitDb {
    document: {
        aggregate(args: { where: { companyId: string }; _sum: { fileSize: true } }): Promise<Prisma.GetDocumentAggregateType<{ _sum: { fileSize: true } }>>;
    };
    mobileAttachmentUpload: {
        aggregate(args: { where: Prisma.MobileAttachmentUploadWhereInput; _sum: { byteSize: true } }): Promise<Prisma.GetMobileAttachmentUploadAggregateType<{ _sum: { byteSize: true } }>>;
    };
    photo: {
        aggregate(args: { where: { companyId: string }; _sum: { fileSize: true } }): Promise<Prisma.GetPhotoAggregateType<{ _sum: { fileSize: true } }>>;
        count(args: Prisma.PhotoCountArgs): Promise<number>;
    };
    storageDeletionOutbox: {
        aggregate(args: { where: { companyId: string }; _sum: { byteSize: true } }): Promise<Prisma.GetStorageDeletionOutboxAggregateType<{ _sum: { byteSize: true } }>>;
        count(args: Prisma.StorageDeletionOutboxCountArgs): Promise<number>;
    };
    company: EffectiveLimitDb['company'] & {
        findFirst(args: Prisma.CompanyFindFirstArgs): Promise<{
            logoUrl: string | null;
            logoFileSize: bigint | null;
            faviconUrl: string | null;
            faviconFileSize: bigint | null;
            loginBgImage: string | null;
            loginBgImageFileSize: bigint | null;
            emailLogoUrl: string | null;
            emailLogoFileSize: bigint | null;
        } | null>;
    };
}

function quotaBytes(value: number | bigint | null | undefined): bigint {
    if (typeof value === 'bigint') return value > 0n ? value : 0n;
    const normalized = Number(value ?? 0);
    if (!Number.isSafeInteger(normalized) || normalized < 0) {
        throw new Error('STORAGE_QUOTA_MEASUREMENT_INVALID');
    }
    return BigInt(normalized);
}

function brandingBytes(
    objectKey: string | null | undefined,
    byteSize: number | bigint | null | undefined,
): bigint {
    if (!objectKey) return 0n;
    const measured = quotaBytes(byteSize);
    return measured > 0n ? measured : LEGACY_BRANDING_ASSET_RESERVATION_BYTES;
}

export async function lockTenantQuotaBoundary(tx: QuotaBoundaryDb, companyId: string): Promise<void> {
    await tx.$queryRaw(Prisma.sql`
        SELECT "id"
        FROM "companies"
        WHERE "id" = ${companyId}
        FOR UPDATE
    `);
}

/**
 * Serialize quota-increasing writes on the tenant row and re-check usage in
 * the caller's transaction. Middleware checks remain a fast UX guard, but
 * this is the authoritative commit-time invariant. `requested` is how many
 * records the write adds (bulk equipment import); users count operation roles only.
 */
export function lockAndCheckTenantQuota(
    tx: UserQuotaDb, companyId: string, resource: 'user', requested?: number,
): Promise<TenantQuotaCheck>;
export function lockAndCheckTenantQuota(
    tx: FacilityQuotaDb, companyId: string, resource: 'facility', requested?: number,
): Promise<TenantQuotaCheck>;
export function lockAndCheckTenantQuota(
    tx: EquipmentQuotaDb, companyId: string, resource: 'equipment', requested?: number,
): Promise<TenantQuotaCheck>;
export function lockAndCheckTenantQuota(
    tx: UserQuotaDb & FacilityQuotaDb & EquipmentQuotaDb, companyId: string, resource: TenantQuotaResource, requested?: number,
): Promise<TenantQuotaCheck>;
export async function lockAndCheckTenantQuota(
    tx: UserQuotaDb | FacilityQuotaDb | EquipmentQuotaDb,
    companyId: string,
    resource: TenantQuotaResource,
    requested = 1,
): Promise<TenantQuotaCheck> {
    if (!Number.isSafeInteger(requested) || requested < 1) throw new Error('INVALID_QUOTA_REQUEST');
    await lockTenantQuotaBoundary(tx, companyId);
    const limits = await planService.getEffectiveLimits(companyId, tx);
    let max: number;
    let current: number;
    if (resource === 'user') {
        max = limits.maxUsers;
        current = await (tx as UserQuotaDb).user.count({
            where: { companyId, ...OPERATION_USER_WHERE, deletedAt: null },
        });
    } else if (resource === 'equipment') {
        max = limits.maxEquipment;
        current = await (tx as EquipmentQuotaDb).part.count({
            where: { companyId, ...ACTIVE_EQUIPMENT_WHERE },
        });
    } else {
        max = limits.maxFacilities;
        current = await (tx as FacilityQuotaDb).facility.count({
            where: { companyId, isActive: true, deletedAt: null },
        });
    }
    return { allowed: current + requested <= max, current, max };
}

/**
 * Serialize all quota-increasing document and mobile attachment writes on the
 * tenant row. Mobile reservations remain counted until physical deletion is
 * confirmed, preventing retry/concurrency paths from oversubscribing storage.
 */
export async function lockAndCheckTenantStorageQuota(
    tx: StorageQuotaDb,
    companyId: string,
    requestedBytes: bigint,
): Promise<TenantStorageQuotaCheck> {
    if (!companyId || requestedBytes <= 0n) {
        throw new Error('INVALID_STORAGE_QUOTA_REQUEST');
    }
    await lockTenantQuotaBoundary(tx, companyId);
    const limits = await planService.getEffectiveLimits(companyId, tx);
    const [
        documents,
        mobileAttachments,
        maintenancePhotos,
        unknownLegacyPhotos,
        pendingStorage,
        unknownPendingStorage,
        brandingStorage,
    ] = await Promise.all([
        tx.document.aggregate({
            where: { companyId },
            _sum: { fileSize: true },
        }),
        tx.mobileAttachmentUpload.aggregate({
            where: { companyId, storageDeletedAt: null },
            _sum: { byteSize: true },
        }),
        tx.photo.aggregate({
            where: { companyId },
            _sum: { fileSize: true },
        }),
        tx.photo.count({
            where: { companyId, fileSize: 0n },
        }),
        tx.storageDeletionOutbox.aggregate({
            where: { companyId },
            _sum: { byteSize: true },
        }),
        tx.storageDeletionOutbox.count({
            where: { companyId, byteSize: null },
        }),
        tx.company.findFirst({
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
    ]);
    const currentBytes = quotaBytes(documents._sum.fileSize)
        + quotaBytes(mobileAttachments._sum.byteSize)
        + quotaBytes(maintenancePhotos._sum.fileSize)
        + BigInt(unknownLegacyPhotos) * LEGACY_MAINTENANCE_PHOTO_RESERVATION_BYTES
        + quotaBytes(pendingStorage._sum.byteSize)
        + BigInt(unknownPendingStorage) * LEGACY_PENDING_STORAGE_RESERVATION_BYTES
        + brandingBytes(brandingStorage?.logoUrl, brandingStorage?.logoFileSize)
        + brandingBytes(brandingStorage?.faviconUrl, brandingStorage?.faviconFileSize)
        + brandingBytes(brandingStorage?.loginBgImage, brandingStorage?.loginBgImageFileSize)
        + brandingBytes(brandingStorage?.emailLogoUrl, brandingStorage?.emailLogoFileSize);
    const maxBytes = BigInt(limits.maxStorageMB) * BYTES_PER_MIB;
    return {
        allowed: currentBytes + requestedBytes <= maxBytes,
        currentBytes,
        requestedBytes,
        maxBytes,
    };
}
