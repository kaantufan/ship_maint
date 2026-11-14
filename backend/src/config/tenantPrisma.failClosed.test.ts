import { describe, expect, it, vi } from 'vitest';

type ExtensionConfig = {
    query: {
        $allModels: Record<string, (params: {
            model: string;
            operation: string;
            args: unknown;
            query: (args: unknown) => unknown;
        }) => Promise<unknown>>;
    };
};
const { extendsMock } = vi.hoisted(() => ({ extendsMock: vi.fn((config: ExtensionConfig) => config) }));
vi.mock('./database', () => ({ prisma: { $extends: extendsMock } }));

import { getTenantPrisma } from './tenantPrisma';

describe('tenant extension fail-closed default (TEN-03)', () => {
    getTenantPrisma('tenant-1');
    // The mocked `$extends` hands back the extension config it received.
    const allModels = extendsMock.mock.calls.at(-1)![0].query.$allModels;

    it('refuses an operation the extension does not know on a tenant-scoped model', async () => {
        const query = vi.fn();
        await expect(
            allModels.$allOperations({ model: 'WorkOrder', operation: 'updateManyAndReturn', args: {}, query }),
        ).rejects.toThrow(/Cross-tenant guard: workOrder\.updateManyAndReturn/);
        expect(query).not.toHaveBeenCalled();
    });

    it('lets handled operations continue down the chain on tenant-scoped models', async () => {
        const query = vi.fn().mockResolvedValue('ok');
        await expect(
            allModels.$allOperations({ model: 'WorkOrder', operation: 'findFirstOrThrow', args: { x: 1 }, query }),
        ).resolves.toBe('ok');
    });

    it('passes unknown operations through on models outside the tenant allow-list', async () => {
        const query = vi.fn().mockResolvedValue('ok');
        await expect(
            allModels.$allOperations({ model: 'Company', operation: 'anything', args: { a: 1 }, query }),
        ).resolves.toBe('ok');
        expect(query).toHaveBeenCalledWith({ a: 1 });
    });

    it('has explicit handlers for every Prisma 5.22 model operation that PostgreSQL exposes', () => {
        for (const op of [
            'findUnique', 'findUniqueOrThrow', 'findFirst', 'findFirstOrThrow', 'findMany',
            'create', 'createMany', 'createManyAndReturn', 'update', 'updateMany',
            'upsert', 'delete', 'deleteMany', 'count', 'aggregate', 'groupBy',
        ]) {
            expect(allModels, op).toHaveProperty(op);
        }
    });
});
