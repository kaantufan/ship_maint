import { Prisma } from '@prisma/client';
import { planService } from './planService';

export type TenantQuotaResource = 'user' | 'facility';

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

export async function lockTenantQuotaBoundary(tx: any, companyId: string): Promise<void> {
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
 * this is the authoritative commit-time invariant.
 */
export async function lockAndCheckTenantQuota(
    tx: any,
    companyId: string,
    resource: TenantQuotaResource,
): Promise<TenantQuotaCheck> {
    await lockTenantQuotaBoundary(tx, companyId);
    const limits = await planService.getEffectiveLimits(companyId, tx);
    if (resource === 'user') {
        const max = limits.maxUsers;
        const current = await tx.user.count({
            where: { companyId, isActive: true, deletedAt: null },
        });
        return { allowed: current < max, current, max };
    }

    const max = limits.maxFacilities;
    const current = await tx.facility.count({
        where: { companyId, isActive: true, deletedAt: null },
    });
    return { allowed: current < max, current, max };
}

/**
 * Serialize all quota-increasing document and mobile attachment writes on the
 * tenant row. Mobile reservations remain counted until physical deletion is
 * confirmed, preventing retry/concurrency paths from oversubscribing storage.
 */
export async function lockAndCheckTenantStorageQuota(
    tx: any,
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
