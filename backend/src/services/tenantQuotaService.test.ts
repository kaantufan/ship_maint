import { describe, expect, it, vi } from 'vitest';
import {
    lockAndCheckTenantQuota,
    lockAndCheckTenantStorageQuota,
} from './tenantQuotaService';

function quotaHarness(input: {
    maxUsers?: number;
    maxFacilities?: number;
    maxEquipment?: number;
    users?: number;
    facilities?: number;
    parts?: number;
    documentBytes?: bigint;
    mobileBytes?: bigint;
    photoBytes?: bigint;
    unknownPhotoCount?: number;
    pendingStorageBytes?: bigint;
    unknownPendingStorageCount?: number;
    branding?: {
        logoUrl?: string | null;
        logoFileSize?: bigint | null;
        faviconUrl?: string | null;
        faviconFileSize?: bigint | null;
        loginBgImage?: string | null;
        loginBgImageFileSize?: bigint | null;
        emailLogoUrl?: string | null;
        emailLogoFileSize?: bigint | null;
    };
    maxStorageMB?: number;
}) {
    let users = input.users ?? 0;
    let facilities = input.facilities ?? 0;
    const parts = input.parts ?? 0;
    let lockTail: Promise<void> = Promise.resolve();

    async function transaction<T>(callback: (tx: any) => Promise<T>): Promise<T> {
        const predecessor = lockTail;
        let release!: () => void;
        lockTail = new Promise<void>((resolve) => { release = resolve; });
        const tx = {
            $queryRaw: vi.fn(async () => predecessor),
            company: {
                // Free is the plan with a site limit, so the facility override applies.
                findUnique: vi.fn().mockResolvedValue({
                    plan: 'free',
                    maxUsers: input.maxUsers ?? 30,
                    maxFacilities: input.maxFacilities ?? 10,
                    maxEquipment: input.maxEquipment ?? null,
                    maxStorageMB: input.maxStorageMB ?? null,
                    features: {},
                    status: 'trial',
                }),
                findFirst: vi.fn().mockResolvedValue({
                    logoUrl: input.branding?.logoUrl ?? null,
                    logoFileSize: input.branding?.logoFileSize ?? null,
                    faviconUrl: input.branding?.faviconUrl ?? null,
                    faviconFileSize: input.branding?.faviconFileSize ?? null,
                    loginBgImage: input.branding?.loginBgImage ?? null,
                    loginBgImageFileSize: input.branding?.loginBgImageFileSize ?? null,
                    emailLogoUrl: input.branding?.emailLogoUrl ?? null,
                    emailLogoFileSize: input.branding?.emailLogoFileSize ?? null,
                }),
            },
            user: { count: vi.fn(async () => users) },
            facility: { count: vi.fn(async () => facilities) },
            part: { count: vi.fn(async () => parts) },
            document: {
                aggregate: vi.fn().mockResolvedValue({
                    _sum: { fileSize: input.documentBytes ?? 0n },
                }),
            },
            mobileAttachmentUpload: {
                aggregate: vi.fn().mockResolvedValue({
                    _sum: { byteSize: input.mobileBytes ?? 0n },
                }),
            },
            photo: {
                aggregate: vi.fn().mockResolvedValue({
                    _sum: { fileSize: input.photoBytes ?? 0n },
                }),
                count: vi.fn().mockResolvedValue(input.unknownPhotoCount ?? 0),
            },
            storageDeletionOutbox: {
                aggregate: vi.fn().mockResolvedValue({
                    _sum: { byteSize: input.pendingStorageBytes ?? 0n },
                }),
                count: vi.fn().mockResolvedValue(input.unknownPendingStorageCount ?? 0),
            },
        };
        try {
            return await callback(tx);
        } finally {
            release();
        }
    }

    return {
        transaction,
        incrementUser: () => { users += 1; },
        incrementFacility: () => { facilities += 1; },
        usage: () => ({ users, facilities }),
    };
}

describe('lockAndCheckTenantQuota', () => {
    it('serializes two facility creates competing for the last plan slot', async () => {
        const harness = quotaHarness({ facilities: 9, maxFacilities: 10 });
        const create = () => harness.transaction(async (tx) => {
            const quota = await lockAndCheckTenantQuota(tx, 'company-1', 'facility');
            if (quota.allowed) harness.incrementFacility();
            return quota.allowed;
        });

        const results = await Promise.all([create(), create()]);

        expect(results.sort()).toEqual([false, true]);
        expect(harness.usage().facilities).toBe(10);
    });

    it('serializes a fresh create and restore competing for the last user slot', async () => {
        const harness = quotaHarness({ users: 29, maxUsers: 30 });
        const activate = () => harness.transaction(async (tx) => {
            const quota = await lockAndCheckTenantQuota(tx, 'company-1', 'user');
            if (quota.allowed) harness.incrementUser();
            return quota.allowed;
        });

        const [freshCreate, restore] = await Promise.all([activate(), activate()]);

        expect([freshCreate, restore].filter(Boolean)).toHaveLength(1);
        expect(harness.usage().users).toBe(30);
    });

    it('counts only active non-deleted operation users inside the locked transaction', async () => {
        const harness = quotaHarness({ users: 0, facilities: 0 });

        await harness.transaction(async (tx) => {
            await lockAndCheckTenantQuota(tx, 'company-1', 'user');
            expect(tx.$queryRaw).toHaveBeenCalledTimes(1);
            expect(tx.user.count).toHaveBeenCalledWith({
                where: {
                    companyId: 'company-1',
                    isActive: true,
                    role: { in: ['ADMIN', 'MANAGER', 'TECHNICIAN'] },
                    deletedAt: null,
                },
            });
        });
    });

    it('counts only active non-deleted facilities', async () => {
        const harness = quotaHarness({ facilities: 0 });

        await harness.transaction(async (tx) => {
            await lockAndCheckTenantQuota(tx, 'company-1', 'facility');
            expect(tx.facility.count).toHaveBeenCalledWith({
                where: { companyId: 'company-1', isActive: true, deletedAt: null },
            });
        });
    });

    it('counts non-deleted parts against the equipment limit, including the requested batch', async () => {
        const harness = quotaHarness({ parts: 95, maxEquipment: 100 });

        await harness.transaction(async (tx) => {
            await expect(lockAndCheckTenantQuota(tx, 'company-1', 'equipment', 6))
                .resolves.toEqual({ allowed: false, current: 95, max: 100 });
            await expect(lockAndCheckTenantQuota(tx, 'company-1', 'equipment', 5))
                .resolves.toEqual({ allowed: true, current: 95, max: 100 });
            expect(tx.part.count).toHaveBeenCalledWith({
                where: { companyId: 'company-1', deletedAt: null, system: { deletedAt: null, facility: { deletedAt: null } } },
            });
        });
    });

    it('uses the plan equipment default when the company has no override', async () => {
        const harness = quotaHarness({ parts: 100 });

        await harness.transaction(async (tx) => {
            // Free plan: 100 equipment records.
            await expect(lockAndCheckTenantQuota(tx, 'company-1', 'equipment'))
                .resolves.toEqual({ allowed: false, current: 100, max: 100 });
        });
    });

    it.each([0, -1, 1.5])('rejects an invalid requested amount (%s) before locking', async (requested) => {
        const harness = quotaHarness({});

        await harness.transaction(async (tx) => {
            await expect(lockAndCheckTenantQuota(tx, 'company-1', 'equipment', requested))
                .rejects.toThrow('INVALID_QUOTA_REQUEST');
            expect(tx.$queryRaw).not.toHaveBeenCalled();
        });
    });

    it('uses the evaluation plan limits without changing legacy plans', async () => {
        const harness = quotaHarness({ users: 2, facilities: 1, maxUsers: 2, maxFacilities: 1 });

        await harness.transaction(async (tx) => {
            tx.company.findUnique.mockResolvedValue({
                plan: 'evaluation',
                maxUsers: 2,
                maxFacilities: 1,
                features: {},
                status: 'trial',
            });
            await expect(lockAndCheckTenantQuota(tx, 'company-1', 'user')).resolves.toEqual({
                allowed: false,
                current: 2,
                max: 2,
            });
        });
    });

    it('serializes and rejects storage that would exceed the plan allowance', async () => {
        const mib = 1024n * 1024n;
        const harness = quotaHarness({
            documentBytes: 240n * mib,
            mobileBytes: 5n * mib,
            photoBytes: 2n * mib,
            maxStorageMB: 250,
        });

        await harness.transaction(async (tx) => {
            await expect(lockAndCheckTenantStorageQuota(
                tx,
                'company-1',
                4n * mib,
            )).resolves.toEqual({
                allowed: false,
                currentBytes: 247n * mib,
                requestedBytes: 4n * mib,
                maxBytes: 250n * mib,
            });
            expect(tx.document.aggregate).toHaveBeenCalledWith({
                where: { companyId: 'company-1' },
                _sum: { fileSize: true },
            });
            expect(tx.mobileAttachmentUpload.aggregate).toHaveBeenCalledWith({
                where: { companyId: 'company-1', storageDeletedAt: null },
                _sum: { byteSize: true },
            });
            expect(tx.photo.aggregate).toHaveBeenCalledWith({
                where: { companyId: 'company-1' },
                _sum: { fileSize: true },
            });
        });
    });

    it('fails before querying usage when requested storage bytes are invalid', async () => {
        const harness = quotaHarness({ maxStorageMB: 250 });
        await harness.transaction(async (tx) => {
            await expect(lockAndCheckTenantStorageQuota(tx, 'company-1', -1n))
                .rejects.toThrow('INVALID_STORAGE_QUOTA_REQUEST');
            expect(tx.document.aggregate).not.toHaveBeenCalled();
        });
    });

    it('keeps legacy photos and provider-pending objects reserved fail-closed', async () => {
        const mib = 1024n * 1024n;
        const harness = quotaHarness({
            unknownPhotoCount: 1,
            pendingStorageBytes: 214n * mib,
            unknownPendingStorageCount: 1,
            maxStorageMB: 250,
        });

        await harness.transaction(async (tx) => {
            await expect(lockAndCheckTenantStorageQuota(
                tx,
                'company-1',
                2n * mib,
            )).resolves.toEqual({
                allowed: false,
                currentBytes: 249n * mib,
                requestedBytes: 2n * mib,
                maxBytes: 250n * mib,
            });
            expect(tx.photo.count).toHaveBeenCalledWith({
                where: { companyId: 'company-1', fileSize: 0n },
            });
            expect(tx.storageDeletionOutbox.aggregate).toHaveBeenCalledWith({
                where: { companyId: 'company-1' },
                _sum: { byteSize: true },
            });
            expect(tx.storageDeletionOutbox.count).toHaveBeenCalledWith({
                where: { companyId: 'company-1', byteSize: null },
            });
        });
    });

    it('counts measured and legacy branding assets in protected storage', async () => {
        const mib = 1024n * 1024n;
        const harness = quotaHarness({
            maxStorageMB: 250,
            branding: {
                logoUrl: 'company-1/branding/logo.png',
                logoFileSize: 2n * mib,
                faviconUrl: 'company-1/branding/favicon.ico',
                faviconFileSize: 0n,
            },
        });

        await harness.transaction(async (tx) => {
            await expect(lockAndCheckTenantStorageQuota(
                tx,
                'company-1',
                244n * mib,
            )).resolves.toEqual({
                allowed: false,
                currentBytes: 7n * mib,
                requestedBytes: 244n * mib,
                maxBytes: 250n * mib,
            });
        });
    });
});
