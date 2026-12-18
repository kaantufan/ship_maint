import { beforeEach, describe, expect, it, vi } from 'vitest';

const { mockPrisma, mockPlanService } = vi.hoisted(() => ({
    mockPrisma: {
        $queryRaw: vi.fn(),
        $transaction: vi.fn(),
        company: { findUnique: vi.fn(), findFirst: vi.fn() },
        subscription: { findFirst: vi.fn() },
        subscriptionEvent: { count: vi.fn(), create: vi.fn() },
        user: { count: vi.fn() },
        aiUsageQuota: { findFirst: vi.fn() },
        facility: { count: vi.fn() },
        system: { count: vi.fn() },
        part: { count: vi.fn() },
        document: { aggregate: vi.fn() },
        mobileAttachmentUpload: { aggregate: vi.fn() },
        photo: { aggregate: vi.fn(), count: vi.fn() },
        storageDeletionOutbox: { aggregate: vi.fn(), count: vi.fn() },
        usageMeteringBucket: { aggregate: vi.fn(), groupBy: vi.fn() },
        subscriptionUsageSnapshot: { upsert: vi.fn() },
    },
    mockPlanService: { getEffectiveLimits: vi.fn() },
}));

vi.mock('../config/database', () => ({ prisma: mockPrisma }));
vi.mock('./planService', async (importOriginal) => {
    const { ACTIVE_EQUIPMENT_WHERE, OPERATION_USER_WHERE } = await importOriginal<typeof import('./planService')>();
    return { ACTIVE_EQUIPMENT_WHERE, OPERATION_USER_WHERE, planService: mockPlanService };
});

import {
    SubscriptionEntitlementError,
    assertEntitlement,
    consumeAiAssistEntitlement,
    measureSubscriptionUsage,
} from './subscriptionUsageService';

describe('subscriptionUsageService', () => {
    const measuredAt = new Date('2026-08-23T14:15:16.000Z');

    beforeEach(() => {
        vi.clearAllMocks();
        mockPrisma.$queryRaw.mockResolvedValue([{ id: 'company-1' }]);
        mockPrisma.$transaction.mockImplementation(async (callback: (tx: typeof mockPrisma) => unknown) => callback(mockPrisma));
        mockPrisma.company.findUnique.mockResolvedValue({ id: 'company-1' });
        mockPrisma.company.findFirst.mockResolvedValue({
            logoUrl: null,
            logoFileSize: null,
            faviconUrl: null,
            faviconFileSize: null,
            loginBgImage: null,
            loginBgImageFileSize: null,
            emailLogoUrl: null,
            emailLogoFileSize: null,
        });
        mockPrisma.subscription.findFirst.mockResolvedValue({
            id: 'subscription-1',
            companyId: 'company-1',
            planCode: 'evaluation',
            status: 'TRIALING',
        });
        mockPrisma.user.count.mockResolvedValue(2);
        mockPrisma.aiUsageQuota.findFirst.mockResolvedValue(null);
        mockPrisma.facility.count.mockResolvedValue(1);
        mockPrisma.system.count.mockResolvedValue(8);
        mockPrisma.part.count.mockResolvedValue(40);
        mockPrisma.document.aggregate.mockResolvedValue({ _sum: { fileSize: 1024 } });
        mockPrisma.mobileAttachmentUpload.aggregate.mockResolvedValue({ _sum: { byteSize: 2048n } });
        mockPrisma.photo.aggregate.mockResolvedValue({ _sum: { fileSize: 4096n } });
        mockPrisma.photo.count.mockResolvedValue(0);
        mockPrisma.storageDeletionOutbox.aggregate.mockResolvedValue({ _sum: { byteSize: 0n } });
        mockPrisma.storageDeletionOutbox.count.mockResolvedValue(0);
        mockPrisma.subscriptionEvent.count.mockResolvedValue(7);
        mockPrisma.subscriptionEvent.create.mockResolvedValue({ id: 'event-1' });
        mockPrisma.usageMeteringBucket.aggregate.mockResolvedValue({
            _sum: { requestCount: 42 },
            _max: { bucketStart: new Date('2026-08-23T14:00:00.000Z') },
        });
        mockPrisma.usageMeteringBucket.groupBy.mockResolvedValue([
            { userId: 'user-1' },
            { userId: 'user-2' },
        ]);
        mockPrisma.subscriptionUsageSnapshot.upsert.mockImplementation(({ create }: { create: Record<string, unknown> }) => create);
        mockPlanService.getEffectiveLimits.mockResolvedValue({
            plan: 'evaluation',
            maxUsers: 2,
            maxFacilities: 1,
            maxEquipment: 50,
            maxStorageMB: 250,
            aiAssistsPerMonth: 20,
            features: {},
            status: 'trial',
        });
    });

    it('measures only the requested tenant and upserts one UTC daily snapshot', async () => {
        const result = await measureSubscriptionUsage('company-1', measuredAt);
        const rollingStart = new Date('2026-07-24T14:15:16.000Z');
        const day = new Date('2026-08-23T00:00:00.000Z');

        expect(mockPrisma.subscription.findFirst).toHaveBeenCalledWith({
            where: { companyId: 'company-1' },
            select: { id: true, planCode: true, status: true },
        });
        // Seats are operation users only; the AI pool does not count users at all.
        expect(mockPrisma.user.count).toHaveBeenCalledTimes(1);
        expect(mockPrisma.user.count).toHaveBeenCalledWith({
            where: {
                companyId: 'company-1', isActive: true, role: { in: ['ADMIN', 'MANAGER', 'TECHNICIAN'] }, deletedAt: null,
            },
        });
        // Parts under a deleted system or facility cannot be reached, so they do not count.
        expect(mockPrisma.part.count).toHaveBeenCalledWith({
            where: { companyId: 'company-1', deletedAt: null, system: { deletedAt: null, facility: { deletedAt: null } } },
        });
        expect(mockPrisma.facility.count).toHaveBeenCalledWith({
            where: { companyId: 'company-1', isActive: true, deletedAt: null },
        });
        expect(mockPrisma.system.count).toHaveBeenCalledWith({
            where: { companyId: 'company-1', deletedAt: null },
        });
        expect(mockPrisma.document.aggregate).toHaveBeenCalledWith({
            where: { companyId: 'company-1' },
            _sum: { fileSize: true },
        });
        expect(mockPrisma.mobileAttachmentUpload.aggregate).toHaveBeenCalledWith({
            where: { companyId: 'company-1', storageDeletedAt: null },
            _sum: { byteSize: true },
        });
        expect(mockPrisma.photo.aggregate).toHaveBeenCalledWith({
            where: { companyId: 'company-1' },
            _sum: { fileSize: true },
        });
        expect(mockPrisma.storageDeletionOutbox.aggregate).toHaveBeenCalledWith({
            where: { companyId: 'company-1' },
            _sum: { byteSize: true },
        });
        expect(mockPrisma.subscriptionEvent.count).toHaveBeenCalledWith({
            where: {
                companyId: 'company-1',
                type: 'AI_ASSIST_CONSUMED',
                occurredAt: { gte: rollingStart, lte: measuredAt },
            },
        });
        expect(mockPrisma.usageMeteringBucket.aggregate).toHaveBeenCalledWith({
            where: {
                companyId: 'company-1',
                bucketStart: { gte: rollingStart, lte: measuredAt },
            },
            _sum: { requestCount: true },
            _max: { bucketStart: true },
        });
        expect(mockPrisma.usageMeteringBucket.groupBy).toHaveBeenCalledWith({
            by: ['userId'],
            where: {
                companyId: 'company-1',
                userId: { not: null },
                bucketStart: { gte: rollingStart, lte: measuredAt },
            },
        });
        expect(mockPrisma.subscriptionUsageSnapshot.upsert).toHaveBeenCalledWith({
            where: { companyId_day: { companyId: 'company-1', day } },
            create: expect.objectContaining({
                companyId: 'company-1',
                subscriptionId: 'subscription-1',
                day,
                activeUsers: 2,
                facilities: 1,
                systems: 8,
                protectedStorageBytes: 7168n,
                aiAssistsRollingMonth: 7,
                apiRequestsRollingMonth: 42,
                distinctActiveUsersRollingMonth: 2,
                lastActivityAt: new Date('2026-08-23T14:00:00.000Z'),
                measuredAt,
            }),
            update: expect.objectContaining({
                companyId: 'company-1',
                subscriptionId: 'subscription-1',
                measuredAt,
            }),
        });
        expect(result).toEqual({
            companyId: 'company-1',
            subscriptionId: 'subscription-1',
            day: '2026-08-23',
            planCode: 'evaluation',
            status: 'TRIALING',
            usage: {
                activeUsers: 2,
                facilities: 1,
                systems: 8,
                equipment: 40,
                protectedStorageBytes: '7168',
                aiAssistsRollingMonth: 7,
                apiRequestsRollingMonth: 42,
                distinctActiveUsersRollingMonth: 2,
                lastActivityAt: '2026-08-23T14:00:00.000Z',
            },
            limits: {
                maxUsers: 2,
                maxFacilities: 1,
                maxEquipment: 50,
                maxStorageBytes: String(250 * 1024 * 1024),
                maxAiAssists: 20,
            },
            percentages: {
                users: 100,
                facilities: 100,
                equipment: 80,
                storage: 0,
                ai: 35,
            },
            measuredAt: '2026-08-23T14:15:16.000Z',
        });
    });

    it('fails instead of reading usage when the tenant has no subscription', async () => {
        mockPrisma.subscription.findFirst.mockResolvedValue(null);

        await expect(measureSubscriptionUsage('company-1', measuredAt)).rejects.toThrow(
            'SUBSCRIPTION_NOT_FOUND',
        );
        expect(mockPrisma.user.count).not.toHaveBeenCalled();
        expect(mockPrisma.subscriptionUsageSnapshot.upsert).not.toHaveBeenCalled();
    });

    it('reports legacy and pending storage reservations until provider acknowledgement', async () => {
        const mib = 1024n * 1024n;
        mockPrisma.document.aggregate.mockResolvedValue({ _sum: { fileSize: 0n } });
        mockPrisma.mobileAttachmentUpload.aggregate.mockResolvedValue({ _sum: { byteSize: 0n } });
        mockPrisma.photo.aggregate.mockResolvedValue({ _sum: { fileSize: 0n } });
        mockPrisma.photo.count.mockResolvedValue(1);
        mockPrisma.storageDeletionOutbox.aggregate.mockResolvedValue({
            _sum: { byteSize: 5n * mib },
        });
        mockPrisma.storageDeletionOutbox.count.mockResolvedValue(1);

        const result = await measureSubscriptionUsage('company-1', measuredAt);

        expect(result.usage.protectedStorageBytes).toBe(String(40n * mib));
    });

    it('includes live measured and legacy branding bytes', async () => {
        const mib = 1024n * 1024n;
        mockPrisma.document.aggregate.mockResolvedValue({ _sum: { fileSize: 0n } });
        mockPrisma.mobileAttachmentUpload.aggregate.mockResolvedValue({ _sum: { byteSize: 0n } });
        mockPrisma.photo.aggregate.mockResolvedValue({ _sum: { fileSize: 0n } });
        mockPrisma.company.findFirst.mockResolvedValue({
            logoUrl: 'company-1/branding/logo.png',
            logoFileSize: 2n * mib,
            faviconUrl: 'company-1/branding/favicon.ico',
            faviconFileSize: 0n,
            loginBgImage: null,
            loginBgImageFileSize: null,
            emailLogoUrl: null,
            emailLogoFileSize: null,
        });

        const result = await measureSubscriptionUsage('company-1', measuredAt);

        expect(result.usage.protectedStorageBytes).toBe(String(7n * mib));
    });

    it.each([
        { publicName: 'Free', planCode: 'free', maxUsers: 3, maxFacilities: 1, maxStorageMB: 250, aiAssistsPerMonth: 20 },
        { publicName: 'Pilot', planCode: 'evaluation', maxUsers: 25, maxFacilities: 999, maxStorageMB: 51200, aiAssistsPerMonth: 1500 },
        { publicName: 'Starter', planCode: 'basic', maxUsers: 8, maxFacilities: 999, maxStorageMB: 10240, aiAssistsPerMonth: 400 },
        { publicName: 'Professional', planCode: 'pro', maxUsers: 25, maxFacilities: 999, maxStorageMB: 51200, aiAssistsPerMonth: 1500 },
    ])('enforces the exact $publicName entitlement boundaries', async ({
        planCode,
        maxUsers,
        maxFacilities,
        maxStorageMB,
        aiAssistsPerMonth,
    }) => {
        const maxStorageBytes = BigInt(maxStorageMB) * 1024n * 1024n;
        mockPrisma.subscription.findFirst.mockResolvedValue({
            id: 'subscription-1',
            companyId: 'company-1',
            planCode,
            status: planCode === 'evaluation' ? 'TRIALING' : 'ACTIVE',
        });
        mockPlanService.getEffectiveLimits.mockResolvedValue({
            plan: planCode,
            maxUsers,
            maxFacilities,
            maxEquipment: 100,
            maxStorageMB,
            aiAssistsPerMonth,
            features: {},
            status: planCode === 'evaluation' ? 'trial' : 'active',
        });
        mockPrisma.user.count.mockResolvedValue(maxUsers - 1);
        mockPrisma.facility.count.mockResolvedValue(maxFacilities - 1);
        mockPrisma.document.aggregate.mockResolvedValue({
            _sum: { fileSize: maxStorageBytes - 1n },
        });
        mockPrisma.mobileAttachmentUpload.aggregate.mockResolvedValue({ _sum: { byteSize: 0n } });
        mockPrisma.photo.aggregate.mockResolvedValue({ _sum: { fileSize: 0n } });
        mockPrisma.storageDeletionOutbox.aggregate.mockResolvedValue({ _sum: { byteSize: 0n } });

        await expect(assertEntitlement('company-1', { resource: 'user' }, measuredAt))
            .resolves.toMatchObject({ allowed: true, current: maxUsers - 1, max: maxUsers, requested: 1 });
        await expect(assertEntitlement('company-1', { resource: 'user', amount: 2 }, measuredAt))
            .rejects.toMatchObject({ resource: 'user', current: maxUsers - 1, max: maxUsers, requested: 2 });

        await expect(assertEntitlement('company-1', { resource: 'facility' }, measuredAt))
            .resolves.toMatchObject({ allowed: true, current: maxFacilities - 1, max: maxFacilities, requested: 1 });
        await expect(assertEntitlement('company-1', { resource: 'facility', amount: 2 }, measuredAt))
            .rejects.toMatchObject({ resource: 'facility', current: maxFacilities - 1, max: maxFacilities, requested: 2 });

        await expect(assertEntitlement('company-1', { resource: 'storage', amount: 1 }, measuredAt))
            .resolves.toMatchObject({
                allowed: true,
                current: Number(maxStorageBytes - 1n),
                max: Number(maxStorageBytes),
                requested: 1,
            });
        await expect(assertEntitlement('company-1', { resource: 'storage', amount: 2 }, measuredAt))
            .rejects.toMatchObject({
                resource: 'storage',
                current: Number(maxStorageBytes - 1n),
                max: Number(maxStorageBytes),
                requested: 2,
            });

        // The workspace pool is fixed per plan, whatever the user count.
        const maxAiAssists = aiAssistsPerMonth;
        mockPrisma.subscriptionEvent.count.mockResolvedValue(maxAiAssists - 1);
        await expect(assertEntitlement('company-1', { resource: 'ai' }, measuredAt))
            .resolves.toMatchObject({ allowed: true, current: maxAiAssists - 1, max: maxAiAssists });
        mockPrisma.subscriptionEvent.count.mockResolvedValue(maxAiAssists);
        await expect(assertEntitlement('company-1', { resource: 'ai' }, measuredAt))
            .rejects.toMatchObject({ resource: 'ai', current: maxAiAssists, max: maxAiAssists });
    });

    it('enforces evaluation users, facilities, storage, and AI assist limits', async () => {
        await expect(assertEntitlement('company-1', { resource: 'user' }, measuredAt)).rejects.toMatchObject({
            code: 'SUBSCRIPTION_LIMIT_REACHED',
            resource: 'user',
            current: 2,
            max: 2,
        });
        await expect(assertEntitlement('company-1', { resource: 'facility' }, measuredAt)).rejects.toMatchObject({
            resource: 'facility',
            current: 1,
            max: 1,
        });

        mockPrisma.user.count.mockResolvedValue(1);
        mockPrisma.facility.count.mockResolvedValue(0);
        mockPrisma.document.aggregate.mockResolvedValue({ _sum: { fileSize: 250 * 1024 * 1024 } });
        mockPrisma.mobileAttachmentUpload.aggregate.mockResolvedValue({ _sum: { byteSize: 0n } });
        mockPrisma.photo.aggregate.mockResolvedValue({ _sum: { fileSize: 0n } });
        await expect(assertEntitlement('company-1', { resource: 'storage', amount: 1 }, measuredAt)).rejects.toMatchObject({
            resource: 'storage',
            current: 250 * 1024 * 1024,
            max: 250 * 1024 * 1024,
        });

        mockPrisma.document.aggregate.mockResolvedValue({ _sum: { fileSize: 0 } });
        mockPrisma.subscriptionEvent.count.mockResolvedValue(20);
        await expect(assertEntitlement('company-1', { resource: 'ai' }, measuredAt)).rejects.toMatchObject({
            resource: 'ai',
            current: 20,
            max: 20,
        });
    });

    it('serializes and durably consumes the final evaluation AI-assist slot', async () => {
        mockPrisma.subscriptionEvent.count.mockResolvedValue(19);

        await expect(consumeAiAssistEntitlement(
            'company-1',
            'user-1',
            measuredAt,
        )).resolves.toMatchObject({ allowed: true, current: 19, max: 20 });

        expect(mockPrisma.$queryRaw).toHaveBeenCalled();
        expect(mockPrisma.subscriptionEvent.create).toHaveBeenCalledWith({
            data: expect.objectContaining({
                companyId: 'company-1',
                subscriptionId: 'subscription-1',
                type: 'AI_ASSIST_CONSUMED',
                actorId: 'user-1',
                reasonCode: 'AI_ASSIST_CONSUMED',
                occurredAt: measuredAt,
            }),
        });
    });

    it('keeps the enterprise pool fixed however many users are active and rejects at the pool', async () => {
        mockPrisma.subscription.findFirst.mockResolvedValue({
            id: 'subscription-1',
            companyId: 'company-1',
            planCode: 'enterprise',
            status: 'ACTIVE',
            trialEndsAt: null,
        });
        mockPrisma.user.count.mockResolvedValue(300);
        mockPlanService.getEffectiveLimits.mockResolvedValue({
            plan: 'enterprise',
            maxUsers: 999,
            maxFacilities: 999,
            maxEquipment: 100000,
            maxStorageMB: 102400,
            aiAssistsPerMonth: 5000,
            features: {},
            status: 'active',
        });

        mockPrisma.subscriptionEvent.count.mockResolvedValue(4999);
        await expect(consumeAiAssistEntitlement('company-1', 'user-1', measuredAt))
            .resolves.toMatchObject({ allowed: true, current: 4999, max: 5000, requested: 1 });
        expect(mockPrisma.subscriptionEvent.create).toHaveBeenCalledTimes(1);

        mockPrisma.subscriptionEvent.count.mockResolvedValue(5000);
        await expect(consumeAiAssistEntitlement('company-1', 'user-1', measuredAt))
            .rejects.toMatchObject({ resource: 'ai', current: 5000, max: 5000 });
        expect(mockPrisma.subscriptionEvent.create).toHaveBeenCalledTimes(1);
        expect(mockPrisma.user.count).not.toHaveBeenCalled();
    });

    it('applies the admin pool override and company cap to the workspace pool', async () => {
        mockPrisma.aiUsageQuota.findFirst.mockResolvedValue({ aiAssistsMonthlyPool: 100, aiAssistsCompanyCap: null });
        mockPrisma.subscriptionEvent.count.mockResolvedValue(99);
        await expect(consumeAiAssistEntitlement('company-1', 'user-1', measuredAt))
            .resolves.toMatchObject({ allowed: true, max: 100 });

        mockPrisma.aiUsageQuota.findFirst.mockResolvedValue({ aiAssistsMonthlyPool: 100, aiAssistsCompanyCap: 60 });

        mockPrisma.subscriptionEvent.count.mockResolvedValue(59);
        await expect(consumeAiAssistEntitlement('company-1', 'user-1', measuredAt))
            .resolves.toMatchObject({ allowed: true, max: 60 });
        expect(mockPrisma.aiUsageQuota.findFirst).toHaveBeenCalledWith(expect.objectContaining({
            where: { companyId: 'company-1', userId: null },
        }));

        mockPrisma.subscriptionEvent.count.mockResolvedValue(60);
        await expect(consumeAiAssistEntitlement('company-1', 'user-1', measuredAt))
            .rejects.toMatchObject({ resource: 'ai', current: 60, max: 60 });
    });

    it('rejects an expired evaluation and never records an AI assist', async () => {
        mockPrisma.subscription.findFirst.mockResolvedValue({
            id: 'subscription-1',
            companyId: 'company-1',
            planCode: 'evaluation',
            status: 'TRIALING',
            trialEndsAt: new Date('2026-08-23T14:15:15.000Z'),
        });

        await expect(consumeAiAssistEntitlement(
            'company-1',
            'user-1',
            measuredAt,
        )).rejects.toMatchObject({ code: 'SUBSCRIPTION_INACTIVE' });
        expect(mockPrisma.subscriptionEvent.create).not.toHaveBeenCalled();
    });

    it('allows an entitlement when the requested increment remains within the limit', async () => {
        mockPrisma.user.count.mockResolvedValue(1);

        await expect(assertEntitlement('company-1', { resource: 'user' }, measuredAt)).resolves.toEqual({
            allowed: true,
            resource: 'user',
            current: 1,
            max: 2,
            requested: 1,
        });
    });

    it('exports a typed entitlement error without leaking tenant data in its message', () => {
        const error = new SubscriptionEntitlementError('ai', 25, 25, 1);
        expect(error.message).toBe('SUBSCRIPTION_LIMIT_REACHED');
        expect(error.code).toBe('SUBSCRIPTION_LIMIT_REACHED');
    });
});
