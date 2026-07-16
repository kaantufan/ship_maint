import { beforeEach, describe, expect, it, vi } from 'vitest';

const { mockCreate, mockLogger } = vi.hoisted(() => ({
    mockCreate: vi.fn(),
    mockLogger: { debug: vi.fn(), error: vi.fn(), info: vi.fn(), warn: vi.fn() },
}));

vi.mock('../../config/tenantPrisma', () => ({
    getTenantPrisma: vi.fn(() => ({ aiCostLog: { create: mockCreate } })),
}));
vi.mock('../../config/logger', () => ({ default: mockLogger }));

import { AiCostPersistenceError, logAiCost, type LogAiCostInput } from './costTracker';

const input: LogAiCostInput = {
    companyId: 'company-1',
    userId: 'user-1',
    provider: 'openai',
    model: 'gpt-4o-mini',
    operation: 'chat',
    inputTokens: 100,
    outputTokens: 50,
    success: true,
};

describe('logAiCost persistence modes', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mockCreate.mockResolvedValue({ id: 'cost-1' });
    });

    it('keeps ordinary observability calls best-effort', async () => {
        mockCreate.mockRejectedValue(new Error('private database transport detail'));

        await expect(logAiCost(input)).resolves.toBeUndefined();

        expect(JSON.stringify(mockLogger.error.mock.calls)).not.toContain('private database transport detail');
    });

    it('propagates a content-free error in quota-critical strict mode', async () => {
        mockCreate.mockRejectedValue(new Error('ambiguous commit result from private host'));

        await expect(logAiCost(input, { strict: true })).rejects.toBeInstanceOf(AiCostPersistenceError);
        await expect(logAiCost(input, { strict: true })).rejects.toMatchObject({
            code: 'AI_COST_PERSISTENCE_FAILED',
            message: 'AI usage could not be persisted',
        });
        expect(JSON.stringify(mockLogger.error.mock.calls)).not.toContain('ambiguous commit result');
    });

    it('persists normally in strict mode when the database confirms success', async () => {
        await expect(logAiCost(input, { strict: true })).resolves.toBeUndefined();

        expect(mockCreate).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({
                companyId: 'company-1',
                totalTokens: 150,
                success: true,
            }),
        }));
    });
});
