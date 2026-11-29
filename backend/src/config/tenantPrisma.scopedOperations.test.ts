import { beforeEach, describe, expect, it, vi } from 'vitest';

type Row = Record<string, unknown>;
type Params = {
    model: string;
    operation?: string;
    args: Record<string, unknown>;
    query: (args: Record<string, unknown>) => unknown;
};
type Handler = (params: Params) => Promise<unknown>;
type ExtensionConfig = { query: { $allModels: Record<string, Handler> } };

const { extendsMock } = vi.hoisted(() => ({ extendsMock: vi.fn((config: ExtensionConfig) => config) }));
vi.mock('./database', () => ({ prisma: { $extends: extendsMock } }));

import { getTenantPrisma } from './tenantPrisma';

const TENANT = 'tenant-a';
const FOREIGN = 'tenant-b';

const OWN_ROW: Row = { id: 'wo-own', companyId: TENANT, deletedAt: null, title: 'own' };
const FOREIGN_ROW: Row = { id: 'wo-foreign', companyId: FOREIGN, deletedAt: null, title: 'foreign' };
const DELETED_ROW: Row = { id: 'wo-deleted', companyId: TENANT, deletedAt: new Date('2026-01-01'), title: 'deleted' };
const STORE: Row[] = [OWN_ROW, FOREIGN_ROW, DELETED_ROW];

/**
 * Minimal stand-in for the database: every `where` key must be a scalar equality, so a leaked
 * `_includeDeleted` sentinel or an operator object the extension should not produce fails loudly.
 */
function fakeQuery(args: Record<string, unknown>): Row | null {
    const where = (args.where ?? {}) as Row;
    for (const [key, value] of Object.entries(where)) {
        if (key.startsWith('_')) throw new Error(`internal key ${key} reached the database`);
        if (value !== null && typeof value === 'object' && !(value instanceof Date)) {
            throw new Error(`unexpected operator object for ${key}`);
        }
    }
    return STORE.find((row) => Object.entries(where).every(([key, value]) => row[key] === value)) ?? null;
}

const notFound = () => Object.assign(new Error('No record found'), { code: 'P2025' });
const throwingQuery = (args: Record<string, unknown>) => {
    const row = fakeQuery(args);
    if (!row) throw notFound();
    return row;
};

describe('tenant extension scoped operations', () => {
    let handlers: Record<string, Handler>;

    beforeEach(() => {
        getTenantPrisma(TENANT);
        // The mocked `$extends` hands back the extension config it received.
        handlers = extendsMock.mock.calls.at(-1)![0].query.$allModels;
    });

    describe.each(['findFirstOrThrow', 'findFirst'] as const)('%s', (operation) => {
        const run = (model: string, args: Record<string, unknown>, query = vi.fn(fakeQuery)) =>
            handlers[operation]({ model, args, query }).then((result) => ({ result, query }));

        it('adds the tenant and the soft-delete filter on a soft-deletable model', async () => {
            const { query } = await run('WorkOrder', { where: { id: 'wo-own' }, select: { id: true } });
            expect(query).toHaveBeenCalledWith({
                where: { id: 'wo-own', companyId: TENANT, deletedAt: null },
                select: { id: true },
            });
        });

        it('scopes a call without any where', async () => {
            const { query } = await run('WorkOrder', {});
            expect(query).toHaveBeenCalledWith({ where: { companyId: TENANT, deletedAt: null } });
        });

        it('only adds the tenant on a model without soft delete', async () => {
            const { query } = await run('Rank', { where: { id: 'r1' } });
            expect(query).toHaveBeenCalledWith({ where: { id: 'r1', companyId: TENANT } });
        });

        it('leaves a model outside the tenant allow-list untouched', async () => {
            const { query } = await run('Company', { where: { id: 'c1' } });
            expect(query).toHaveBeenCalledWith({ where: { id: 'c1' } });
        });

        it('overrides a caller-supplied foreign companyId so another tenant row is not reachable', async () => {
            const { query, result } = await run('WorkOrder', { where: { id: 'wo-foreign', companyId: FOREIGN } });
            expect(query.mock.calls[0][0].where).toEqual({ id: 'wo-foreign', companyId: TENANT, deletedAt: null });
            expect(result).toBeNull();
        });

        it('hides soft-deleted rows by default but returns them with _includeDeleted, stripping the sentinel', async () => {
            const hidden = await run('WorkOrder', { where: { id: 'wo-deleted' } });
            expect(hidden.result).toBeNull();

            const shown = await run('WorkOrder', { where: { id: 'wo-deleted', _includeDeleted: true } });
            expect(shown.result).toBe(DELETED_ROW);
            expect(shown.query.mock.calls[0][0].where).toEqual({ id: 'wo-deleted', companyId: TENANT });
        });
    });

    describe('findFirstOrThrow not-found behaviour', () => {
        it('propagates the not-found error for a row of another tenant', async () => {
            await expect(
                handlers.findFirstOrThrow({ model: 'WorkOrder', args: { where: { id: 'wo-foreign' } }, query: throwingQuery }),
            ).rejects.toMatchObject({ code: 'P2025' });
        });

        it('returns an own row', async () => {
            await expect(
                handlers.findFirstOrThrow({ model: 'WorkOrder', args: { where: { id: 'wo-own' } }, query: throwingQuery }),
            ).resolves.toBe(OWN_ROW);
        });
    });

    describe('findUniqueOrThrow', () => {
        const run = (model: string, args: Record<string, unknown>) =>
            handlers.findUniqueOrThrow({ model, args, query: throwingQuery });

        it('returns a row of the own tenant', async () => {
            await expect(run('WorkOrder', { where: { id: 'wo-own' } })).resolves.toBe(OWN_ROW);
        });

        it('throws not-found for a row owned by another tenant', async () => {
            await expect(run('WorkOrder', { where: { id: 'wo-foreign' } })).rejects.toMatchObject({ code: 'P2025' });
        });

        it('cannot be pointed at another tenant by passing that tenant companyId', async () => {
            await expect(run('WorkOrder', { where: { id: 'wo-foreign', companyId: FOREIGN } }))
                .rejects.toMatchObject({ code: 'P2025' });
        });

        it('throws not-found for a soft-deleted row of the own tenant', async () => {
            await expect(run('WorkOrder', { where: { id: 'wo-deleted' } })).rejects.toMatchObject({ code: 'P2025' });
        });

        it('adds the tenant and soft-delete filter next to the unique field and keeps other args', async () => {
            const query = vi.fn(throwingQuery);
            await handlers.findUniqueOrThrow({
                model: 'WorkOrder',
                args: { where: { id: 'wo-own' }, select: { id: true } },
                query,
            });
            expect(query).toHaveBeenCalledWith({
                where: { id: 'wo-own', companyId: TENANT, deletedAt: null },
                select: { id: true },
            });
        });

        it('does not add a soft-delete filter on a model without soft delete', async () => {
            const query = vi.fn((args: Record<string, unknown>) => args);
            await handlers.findUniqueOrThrow({ model: 'Rank', args: { where: { id: 'r1' } }, query });
            expect(query).toHaveBeenCalledWith({ where: { id: 'r1', companyId: TENANT } });
        });

        it('passes a model outside the tenant allow-list through unchanged', async () => {
            const query = vi.fn((args: Record<string, unknown>) => args);
            await handlers.findUniqueOrThrow({ model: 'Company', args: { where: { id: 'c1' } }, query });
            expect(query).toHaveBeenCalledWith({ where: { id: 'c1' } });
        });
    });

    describe.each(['count', 'aggregate', 'groupBy'] as const)('%s totals', (operation) => {
        it('add the tenant and hide soft-deleted rows like the list reads', async () => {
            const query = vi.fn((args: Record<string, unknown>) => args);
            await handlers[operation]({ model: 'WorkOrder', args: { where: { status: 'OPEN' }, _count: true }, query });
            expect(query).toHaveBeenCalledWith({ where: { status: 'OPEN', companyId: TENANT, deletedAt: null }, _count: true });
        });

        it('honour the _includeDeleted escape hatch without passing it to the database', async () => {
            const query = vi.fn((args: Record<string, unknown>) => args);
            await handlers[operation]({ model: 'WorkOrder', args: { where: { _includeDeleted: true } }, query });
            expect(query).toHaveBeenCalledWith({ where: { companyId: TENANT } });
        });

        it('only add the tenant on a model without soft delete', async () => {
            const query = vi.fn((args: Record<string, unknown>) => args);
            await handlers[operation]({ model: 'Subscription', args: {}, query });
            expect(query).toHaveBeenCalledWith({ where: { companyId: TENANT } });
        });
    });

    describe('createManyAndReturn', () => {
        it('stamps every row with the tenant and overrides a caller-supplied foreign companyId', async () => {
            const query = vi.fn((args: Record<string, unknown>) => args);
            await handlers.createManyAndReturn({
                model: 'Rank',
                args: { data: [{ name: 'one' }, { name: 'two', companyId: FOREIGN }], skipDuplicates: true },
                query,
            });
            expect(query).toHaveBeenCalledWith({
                data: [
                    { name: 'one', companyId: TENANT },
                    { name: 'two', companyId: TENANT },
                ],
                skipDuplicates: true,
            });
        });

        it('stamps a single-object data payload', async () => {
            const query = vi.fn((args: Record<string, unknown>) => args);
            await handlers.createManyAndReturn({
                model: 'Rank',
                args: { data: { name: 'solo', companyId: FOREIGN } },
                query,
            });
            expect(query).toHaveBeenCalledWith({ data: { name: 'solo', companyId: TENANT } });
        });

        it('leaves data of a model outside the tenant allow-list untouched', async () => {
            const query = vi.fn((args: Record<string, unknown>) => args);
            await handlers.createManyAndReturn({ model: 'Company', args: { data: [{ name: 'x' }] }, query });
            expect(query).toHaveBeenCalledWith({ data: [{ name: 'x' }] });
        });
    });

    describe('fail-closed $allOperations default', () => {
        // Operations the extension has a dedicated handler for (the application uses findFirst/findUnique/
        // create/update/... of these); every one of them must reach the query untouched by the guard.
        const handled = [
            'findUnique', 'findUniqueOrThrow', 'findFirst', 'findFirstOrThrow', 'findMany',
            'create', 'createMany', 'createManyAndReturn', 'update', 'updateMany',
            'upsert', 'delete', 'deleteMany', 'count', 'aggregate', 'groupBy',
        ];

        it.each(handled)('does not refuse %s on a tenant-scoped model', async (operation) => {
            expect(handlers).toHaveProperty(operation);
            const query = vi.fn().mockResolvedValue('ok');
            await expect(
                handlers.$allOperations({ model: 'WorkOrder', operation, args: { marker: operation }, query }),
            ).resolves.toBe('ok');
            expect(query).toHaveBeenCalledWith({ marker: operation });
        });

        it.each(['updateManyAndReturn', 'someFutureOperation'])(
            'refuses %s on a tenant-scoped model with a descriptive error and never runs it',
            async (operation) => {
                const query = vi.fn();
                await expect(
                    handlers.$allOperations({ model: 'PMThreshold', operation, args: {}, query }),
                ).rejects.toThrow(
                    `Cross-tenant guard: pMThreshold.${operation} is not supported by the tenant client`,
                );
                expect(query).not.toHaveBeenCalled();
            },
        );

        it('does not refuse an unknown operation on a model outside the tenant allow-list', async () => {
            const query = vi.fn().mockResolvedValue('ok');
            await expect(
                handlers.$allOperations({ model: 'Company', operation: 'updateManyAndReturn', args: { a: 1 }, query }),
            ).resolves.toBe('ok');
            expect(query).toHaveBeenCalledWith({ a: 1 });
        });
    });
});
