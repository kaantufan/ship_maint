import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    aiCostLog: {
        findMany: vi.fn(),
        groupBy: vi.fn(),
    },
    company: {
        findMany: vi.fn(),
        findUnique: vi.fn(),
    },
    user: {
        findMany: vi.fn(),
        findFirst: vi.fn(),
    },
    aiUsageQuota: {
        findMany: vi.fn(),
        findFirst: vi.fn(),
        update: vi.fn(),
        create: vi.fn(),
        delete: vi.fn(),
    },
}));

vi.mock('../config/database', () => ({
    prisma: {
        aiCostLog: mocks.aiCostLog,
        company: mocks.company,
        user: mocks.user,
        aiUsageQuota: mocks.aiUsageQuota,
    },
}));

import {
    deleteAiQuota,
    getAiUsageOverview,
    listAiQuotas,
    saveAiQuota,
} from './aiUsageAnalyticsService';

function group(overrides: Record<string, unknown> = {}) {
    return {
        companyId: 'company-1',
        userId: 'user-1',
        provider: 'openai',
        model: 'gpt-test',
        operation: 'chat',
        _count: { _all: 2 },
        _sum: { totalTokens: 100, costUsd: 0.25 },
        ...overrides,
    };
}

function database() {
    return {
        company: {
            findUnique: vi.fn().mockResolvedValue({ id: 'company-1' }),
        },
        user: {
            findFirst: vi.fn().mockResolvedValue({ id: 'user-1' }),
        },
        aiUsageQuota: {
            findFirst: vi.fn().mockResolvedValue(null),
            update: vi.fn().mockResolvedValue({ id: 'quota-1' }),
            create: vi.fn().mockResolvedValue({ id: 'quota-1' }),
            delete: vi.fn().mockResolvedValue({ id: 'quota-1' }),
        },
    };
}

describe('AI usage analytics', () => {
    beforeEach(() => {
        vi.resetAllMocks();
        mocks.aiCostLog.findMany.mockResolvedValue([]);
        mocks.aiCostLog.groupBy.mockResolvedValue([]);
        mocks.company.findMany.mockResolvedValue([]);
        mocks.company.findUnique.mockResolvedValue({ id: 'company-1' });
        mocks.user.findMany.mockResolvedValue([]);
        mocks.user.findFirst.mockResolvedValue({ id: 'user-1' });
        mocks.aiUsageQuota.findMany.mockResolvedValue([]);
        mocks.aiUsageQuota.findFirst.mockResolvedValue(null);
        mocks.aiUsageQuota.update.mockResolvedValue({ id: 'quota-1' });
        mocks.aiUsageQuota.create.mockResolvedValue({ id: 'quota-1' });
        mocks.aiUsageQuota.delete.mockResolvedValue({ id: 'quota-1' });
    });

    it('returns an empty 30-day overview without enrichment queries', async () => {
        vi.spyOn(Date, 'now').mockReturnValue(
            new Date('2026-07-30T12:00:00.000Z').getTime(),
        );
        const result = await getAiUsageOverview();

        expect(result.totals).toEqual({
            calls: 0,
            tokens: 0,
            costUsd: 0,
            successRate: 0,
            avgDurationMs: 0,
        });
        expect(result.companies).toEqual([]);
        expect(result.users).toEqual([]);
        expect(result.models).toEqual([]);
        expect(mocks.company.findMany).not.toHaveBeenCalled();
        expect(mocks.user.findMany).not.toHaveBeenCalled();
        expect(result.range.lte.getTime() - result.range.gte.getTime()).toBe(
            30 * 24 * 60 * 60 * 1000,
        );
    });

    it('aggregates explicit-range usage with known and unknown tenant identities', async () => {
        const startDate = new Date('2026-07-01T00:00:00.000Z');
        const endDate = new Date('2026-07-30T00:00:00.000Z');
        mocks.aiCostLog.findMany.mockResolvedValueOnce([
            { totalTokens: 100, costUsd: '0.1234567', success: true, durationMs: 1000 },
            { totalTokens: 50, costUsd: 0.2, success: false, durationMs: null },
            { totalTokens: 25, costUsd: 0, success: true, durationMs: 0 },
        ]);
        mocks.aiCostLog.groupBy
            .mockResolvedValueOnce([
                group(),
                group({
                    companyId: 'company-unknown',
                    _sum: { totalTokens: null, costUsd: null },
                }),
            ])
            .mockResolvedValueOnce([
                group(),
                group({ companyId: 'company-2', userId: 'user-1' }),
                group({ userId: null }),
            ])
            .mockResolvedValueOnce([
                group(),
                group({
                    provider: 'anthropic',
                    model: 'claude-test',
                    operation: 'summary',
                    _sum: { totalTokens: null, costUsd: null },
                }),
            ]);
        mocks.company.findMany.mockResolvedValueOnce([
            { id: 'company-1', name: 'Neryth Fleet' },
        ]);
        mocks.user.findMany.mockResolvedValueOnce([
            {
                id: 'user-1',
                name: 'Ada Engineer',
                email: 'ada@example.test',
                companyId: 'company-1',
            },
        ]);

        const result = await getAiUsageOverview({
            companyId: 'company-1',
            userId: 'user-1',
            startDate,
            endDate,
        });

        expect(result.range).toEqual({ gte: startDate, lte: endDate });
        expect(result.totals).toEqual({
            calls: 3,
            tokens: 175,
            costUsd: 0.323457,
            successRate: 2 / 3,
            avgDurationMs: 500,
        });
        expect(result.companies).toEqual([
            expect.objectContaining({
                company: { id: 'company-1', name: 'Neryth Fleet' },
                calls: 2,
                tokens: 100,
                costUsd: 0.25,
            }),
            expect.objectContaining({
                company: { id: 'company-unknown', name: 'Unknown company' },
                tokens: 0,
                costUsd: 0,
            }),
        ]);
        expect(result.users).toEqual([
            expect.objectContaining({
                user: expect.objectContaining({
                    name: 'Ada Engineer',
                    companyId: 'company-1',
                }),
            }),
            expect.objectContaining({
                user: {
                    id: 'user-1',
                    name: 'Unknown user',
                    email: '',
                    companyId: 'company-2',
                },
                company: { id: 'company-2', name: 'Unknown company' },
            }),
            expect.objectContaining({ user: null }),
        ]);
        expect(result.models[1]).toEqual(expect.objectContaining({
            provider: 'anthropic',
            tokens: 0,
            costUsd: 0,
        }));
        expect(mocks.user.findMany).toHaveBeenCalledWith({
            where: { id: { in: ['user-1', 'user-1'] } },
            select: {
                id: true,
                name: true,
                email: true,
                companyId: true,
            },
        });
    });

    it('redacts support user identity even when an enrichment row exists', async () => {
        mocks.aiCostLog.groupBy
            .mockResolvedValueOnce([group()])
            .mockResolvedValueOnce([group()])
            .mockResolvedValueOnce([]);
        mocks.company.findMany.mockResolvedValueOnce([
            { id: 'company-1', name: 'Neryth Fleet' },
        ]);
        mocks.user.findMany.mockResolvedValueOnce([
            { id: 'user-1', companyId: 'company-1' },
        ]);

        const result = await getAiUsageOverview({ supportSafe: true });

        expect(result.users[0].user).toEqual({
            id: 'user-1',
            name: 'User',
            email: '',
            companyId: 'company-1',
        });
        expect(mocks.user.findMany).toHaveBeenCalledWith(expect.objectContaining({
            select: { id: true, companyId: true },
        }));
    });

    it('lists all quotas or one company quota set', async () => {
        await listAiQuotas();
        expect(mocks.aiUsageQuota.findMany).toHaveBeenNthCalledWith(1, {
            where: undefined,
            orderBy: { createdAt: 'desc' },
        });

        await listAiQuotas('company-1');
        expect(mocks.aiUsageQuota.findMany).toHaveBeenNthCalledWith(2, {
            where: { companyId: 'company-1' },
            orderBy: { createdAt: 'desc' },
        });
    });

    it.each([
        [{ companyId: 'company-1' }, 'QUOTA_LIMIT_REQUIRED'],
        [{ companyId: 'company-1', monthlyTokenLimit: 0 }, 'QUOTA_LIMIT_REQUIRED'],
        [{ companyId: 'company-1', monthlyTokenLimit: 1.5, monthlyCostLimitUsd: 1 }, 'INVALID_TOKEN_LIMIT'],
        [{ companyId: 'company-1', monthlyTokenLimit: -1, monthlyCostLimitUsd: 1 }, 'INVALID_TOKEN_LIMIT'],
        [{ companyId: 'company-1', monthlyTokenLimit: 1, monthlyCostLimitUsd: Number.POSITIVE_INFINITY }, 'INVALID_COST_LIMIT'],
        [{ companyId: 'company-1', monthlyTokenLimit: 1, monthlyCostLimitUsd: -1 }, 'INVALID_COST_LIMIT'],
    ])('rejects invalid quota input %s with %s', async (input, code) => {
        await expect(saveAiQuota(input)).rejects.toThrow(code);
        expect(mocks.company.findUnique).not.toHaveBeenCalled();
    });

    it('rejects unknown companies and cross-company users', async () => {
        mocks.company.findUnique.mockResolvedValueOnce(null);
        await expect(saveAiQuota({
            companyId: 'missing',
            monthlyTokenLimit: 100,
        })).rejects.toThrow('COMPANY_NOT_FOUND');

        mocks.user.findFirst.mockResolvedValueOnce(null);
        await expect(saveAiQuota({
            companyId: 'company-1',
            userId: 'user-2',
            monthlyCostLimitUsd: 10,
        })).rejects.toThrow('USER_SCOPE_MISMATCH');
        expect(mocks.user.findFirst).toHaveBeenCalledWith({
            where: { id: 'user-2', companyId: 'company-1' },
            select: { id: true },
        });
    });

    it('creates company quotas with secure defaults and explicit flags', async () => {
        await saveAiQuota({
            companyId: 'company-1',
            monthlyTokenLimit: 1000,
        });
        expect(mocks.aiUsageQuota.create).toHaveBeenNthCalledWith(1, {
            data: {
                companyId: 'company-1',
                userId: undefined,
                monthlyTokenLimit: 1000,
                monthlyCostLimitUsd: undefined,
                hardStop: true,
                enabled: true,
                createdByAdminId: undefined,
            },
        });

        await saveAiQuota({
            companyId: 'company-1',
            monthlyCostLimitUsd: 25,
            hardStop: false,
            enabled: false,
            createdByAdminId: 'admin-1',
        });
        expect(mocks.aiUsageQuota.create).toHaveBeenNthCalledWith(2, {
            data: expect.objectContaining({
                monthlyCostLimitUsd: 25,
                hardStop: false,
                enabled: false,
                createdByAdminId: 'admin-1',
            }),
        });
    });

    it('updates an existing user-scoped quota through the supplied transaction', async () => {
        const db = database();
        db.aiUsageQuota.findFirst.mockResolvedValueOnce({ id: 'quota-1' });
        const result = await saveAiQuota({
            companyId: 'company-1',
            userId: 'user-1',
            monthlyTokenLimit: 500,
        }, db as never);

        expect(result).toEqual({ id: 'quota-1' });
        expect(db.aiUsageQuota.update).toHaveBeenCalledWith({
            where: { id: 'quota-1', companyId: 'company-1' },
            data: {
                monthlyTokenLimit: 500,
                monthlyCostLimitUsd: undefined,
                hardStop: true,
                enabled: true,
                createdByAdminId: undefined,
            },
        });
        expect(db.aiUsageQuota.create).not.toHaveBeenCalled();
    });

    it('deletes quotas with a compound tenant boundary', async () => {
        const db = database();
        await deleteAiQuota('quota-1', 'company-1', db as never);
        expect(db.aiUsageQuota.delete).toHaveBeenCalledWith({
            where: { id: 'quota-1', companyId: 'company-1' },
        });
    });
});
