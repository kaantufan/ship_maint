/**
 * INTEGRATION TEST — Tenant Isolation Runtime Verification
 *
 * Bu, V6 mimarisinin EN KRİTİK güvenlik garantisidir.
 * `getTenantPrisma(companyId)` extension'ının her query türünde companyId filter'ını
 * doğru enjekte edip etmediğini test eder.
 *
 * Tenant isolation BREAKS olursa: cross-tenant data leak — ship-blocker.
 *
 * Coverage:
 *   - findMany / findFirst / findUnique / count / aggregate / groupBy
 *   - update / updateMany / delete / deleteMany
 *   - create / createMany (auto-inject companyId)
 *   - Soft-delete filter (deletedAt: null) on read paths
 *   - Cross-tenant findUnique post-check (returns null when leaks)
 *   - Update/delete pre-flight tenant ownership check
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

// ─── Hoisted prisma mock ──────────────────────────────────────────────
const { mockPrisma } = vi.hoisted(() => {
    const makeModelMock = () => ({
        findMany: vi.fn().mockResolvedValue([]),
        findFirst: vi.fn().mockResolvedValue(null),
        findUnique: vi.fn().mockResolvedValue(null),
        count: vi.fn().mockResolvedValue(0),
        aggregate: vi.fn().mockResolvedValue({}),
        groupBy: vi.fn().mockResolvedValue([]),
        update: vi.fn().mockResolvedValue({ id: 'x' }),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        delete: vi.fn().mockResolvedValue({ id: 'x' }),
        deleteMany: vi.fn().mockResolvedValue({ count: 1 }),
        create: vi.fn().mockResolvedValue({ id: 'x' }),
        createMany: vi.fn().mockResolvedValue({ count: 1 }),
    });

    const mockPrisma: any = {
        user: makeModelMock(),
        company: makeModelMock(),
        facility: makeModelMock(),
        workOrder: makeModelMock(),
        part: makeModelMock(),
        document: makeModelMock(),
        notification: makeModelMock(),
        auditLog: makeModelMock(),
        loginAttempt: makeModelMock(),
        purchaseOrder: makeModelMock(),
        purchaseOrderItem: makeModelMock(),
        documentEmbedding: makeModelMock(),
        ragConversation: makeModelMock(),
        sensorReading: makeModelMock(),
    };

    // Simulate Prisma's $extends API: returns a proxy that invokes the
    // extension's per-operation handler (which then calls the underlying mock).
    // This faithfully reproduces how getTenantPrisma's extension actually runs.
    mockPrisma.$extends = (config: any) => {
        const handlers = config?.query?.$allModels ?? {};
        const proxy: any = {};
        for (const modelName of Object.keys(mockPrisma)) {
            if (modelName === '$extends') continue;
            const baseModel = mockPrisma[modelName];
            if (typeof baseModel !== 'object' || baseModel === null) continue;

            // Capitalize first letter to match Prisma's "User" / "WorkOrder" model name
            const capitalized = modelName.charAt(0).toUpperCase() + modelName.slice(1);

            proxy[modelName] = new Proxy(
                {},
                {
                    get(_t, op: string) {
                        return async (args: any = {}) => {
                            const handler = handlers[op];
                            const queryFn = (a: any) => baseModel[op](a);
                            if (handler) {
                                return handler({ model: capitalized, args, query: queryFn });
                            }
                            return queryFn(args);
                        };
                    },
                }
            );
        }
        return proxy;
    };

    return { mockPrisma };
});

vi.mock('../../config/database', () => ({ prisma: mockPrisma }));

// Real implementation under test
import { getTenantPrisma } from '../../config/tenantPrisma';

const TENANT_A = 'company-A';
const TENANT_B = 'company-B';

describe('Tenant Isolation — Runtime Guarantee', () => {
    beforeEach(() => {
        // Reset all mocks
        for (const model of Object.values(mockPrisma)) {
            if (typeof model === 'object' && model !== null) {
                for (const fn of Object.values(model as any)) {
                    if (vi.isMockFunction(fn)) (fn as any).mockClear();
                }
            }
        }
    });

    // ─── findMany ────────────────────────────────────────────────────
    describe('TENANT-INT-01: findMany auto-scopes by companyId', () => {
        it('injects companyId into where clause for tenant-scoped models', async () => {
            const db = getTenantPrisma(TENANT_A);
            mockPrisma.workOrder.findMany.mockResolvedValueOnce([]);

            await db.workOrder.findMany({ where: { status: 'OPEN' } });

            expect(mockPrisma.workOrder.findMany).toHaveBeenCalledWith(
                expect.objectContaining({
                    where: expect.objectContaining({
                        status: 'OPEN',
                        companyId: TENANT_A,
                        deletedAt: null, // soft-delete filter for workOrder
                    }),
                })
            );
        });

        it('does NOT leak tenant B data when scoped to tenant A', async () => {
            const dbA = getTenantPrisma(TENANT_A);
            await dbA.workOrder.findMany({ where: { companyId: TENANT_B } as any });

            // The extension OVERWRITES caller's companyId with the scope's companyId
            const call = mockPrisma.workOrder.findMany.mock.calls[0][0];
            expect(call.where.companyId).toBe(TENANT_A);
            expect(call.where.companyId).not.toBe(TENANT_B);
        });

        it('applies deletedAt filter for soft-delete models on findMany', async () => {
            const db = getTenantPrisma(TENANT_A);
            await db.facility.findMany();

            expect(mockPrisma.facility.findMany).toHaveBeenCalledWith(
                expect.objectContaining({
                    where: expect.objectContaining({ deletedAt: null }),
                })
            );
        });
    });

    // ─── findFirst ───────────────────────────────────────────────────
    describe('TENANT-INT-02: findFirst auto-scopes by companyId', () => {
        it('injects companyId on findFirst', async () => {
            const db = getTenantPrisma(TENANT_A);
            await db.workOrder.findFirst({ where: { id: 'wo-1' } });

            expect(mockPrisma.workOrder.findFirst).toHaveBeenCalledWith(
                expect.objectContaining({
                    where: expect.objectContaining({
                        id: 'wo-1',
                        companyId: TENANT_A,
                    }),
                })
            );
        });
    });

    // ─── findUnique post-check (the dangerous one) ──────────────────
    describe('TENANT-INT-03: findUnique post-checks companyId (CRITICAL)', () => {
        it('returns null when record belongs to another tenant', async () => {
            const db = getTenantPrisma(TENANT_A);
            mockPrisma.workOrder.findUnique.mockResolvedValueOnce({
                id: 'wo-1',
                companyId: TENANT_B, // belongs to OTHER tenant
                title: 'Secret WO',
            });

            const result = await db.workOrder.findUnique({ where: { id: 'wo-1' } });

            expect(result).toBeNull();
        });

        it('returns the record when it belongs to current tenant', async () => {
            const db = getTenantPrisma(TENANT_A);
            mockPrisma.workOrder.findUnique.mockResolvedValueOnce({
                id: 'wo-1',
                companyId: TENANT_A,
                title: 'Own WO',
            });

            const result = await db.workOrder.findUnique({ where: { id: 'wo-1' } });

            expect(result).toMatchObject({ id: 'wo-1', title: 'Own WO' });
        });

        it('returns null for soft-deleted record even if companyId matches', async () => {
            const db = getTenantPrisma(TENANT_A);
            mockPrisma.workOrder.findUnique.mockResolvedValueOnce({
                id: 'wo-1',
                companyId: TENANT_A,
                deletedAt: new Date(),
            });

            const result = await db.workOrder.findUnique({ where: { id: 'wo-1' } });

            expect(result).toBeNull();
        });
    });

    // ─── update tenant ownership check ──────────────────────────────
    describe('TENANT-INT-04: update verifies tenant ownership before mutating', () => {
        it('throws when target record is in another tenant', async () => {
            const db = getTenantPrisma(TENANT_A);
            // Pre-flight findFirst returns null → not in our tenant
            mockPrisma.workOrder.findFirst.mockResolvedValueOnce(null);

            await expect(
                db.workOrder.update({
                    where: { id: 'wo-belongs-to-B' },
                    data: { status: 'COMPLETED' },
                })
            ).rejects.toThrow(/access denied|not found/i);

            // Importantly: actual update was NOT called
            expect(mockPrisma.workOrder.update).not.toHaveBeenCalled();
        });

        it('proceeds when target record is in current tenant', async () => {
            const db = getTenantPrisma(TENANT_A);
            mockPrisma.workOrder.findFirst.mockResolvedValueOnce({ id: 'wo-1' });

            await db.workOrder.update({
                where: { id: 'wo-1' },
                data: { status: 'COMPLETED' },
            });

            expect(mockPrisma.workOrder.update).toHaveBeenCalledTimes(1);
        });
    });

    // ─── delete tenant ownership check ──────────────────────────────
    describe('TENANT-INT-05: delete verifies tenant ownership before mutating', () => {
        it('throws when target record is in another tenant', async () => {
            const db = getTenantPrisma(TENANT_A);
            mockPrisma.part.findFirst.mockResolvedValueOnce(null);

            await expect(
                db.part.delete({ where: { id: 'part-of-B' } })
            ).rejects.toThrow(/access denied|not found/i);

            expect(mockPrisma.part.delete).not.toHaveBeenCalled();
        });
    });

    // ─── create / createMany auto-inject ────────────────────────────
    describe('TENANT-INT-06: create auto-injects companyId', () => {
        it('forces companyId on create', async () => {
            const db = getTenantPrisma(TENANT_A);
            await db.workOrder.create({
                data: { title: 'New WO', status: 'OPEN' } as any,
            });

            const call = mockPrisma.workOrder.create.mock.calls[0][0];
            expect(call.data.companyId).toBe(TENANT_A);
        });

        it('OVERWRITES caller-supplied companyId with scope companyId (anti-spoof)', async () => {
            const db = getTenantPrisma(TENANT_A);
            await db.workOrder.create({
                data: { title: 'X', companyId: TENANT_B } as any, // attempt to spoof
            });

            const call = mockPrisma.workOrder.create.mock.calls[0][0];
            expect(call.data.companyId).toBe(TENANT_A); // forced to our tenant
        });

        it('createMany forces companyId on every record', async () => {
            const db = getTenantPrisma(TENANT_A);
            await db.workOrder.createMany({
                data: [
                    { title: 'A' } as any,
                    { title: 'B', companyId: TENANT_B } as any, // spoof attempt
                ],
            });

            const call = mockPrisma.workOrder.createMany.mock.calls[0][0];
            expect(call.data[0].companyId).toBe(TENANT_A);
            expect(call.data[1].companyId).toBe(TENANT_A);
        });
    });

    // ─── count / aggregate / groupBy ────────────────────────────────
    describe('TENANT-INT-07: count, aggregate, groupBy auto-scope', () => {
        it('count injects companyId', async () => {
            const db = getTenantPrisma(TENANT_A);
            await db.workOrder.count({ where: { status: 'OPEN' } });

            expect(mockPrisma.workOrder.count).toHaveBeenCalledWith(
                expect.objectContaining({
                    where: expect.objectContaining({ companyId: TENANT_A }),
                })
            );
        });

        it('aggregate injects companyId', async () => {
            const db = getTenantPrisma(TENANT_A);
            await db.workOrder.aggregate({ _count: true } as any);

            expect(mockPrisma.workOrder.aggregate).toHaveBeenCalledWith(
                expect.objectContaining({
                    where: expect.objectContaining({ companyId: TENANT_A }),
                })
            );
        });

        it('groupBy injects companyId', async () => {
            const db = getTenantPrisma(TENANT_A);
            await db.workOrder.groupBy({ by: ['status'] } as any);

            expect(mockPrisma.workOrder.groupBy).toHaveBeenCalledWith(
                expect.objectContaining({
                    where: expect.objectContaining({ companyId: TENANT_A }),
                })
            );
        });
    });

    // ─── soft-delete bypass attempt ─────────────────────────────────
    describe('TENANT-INT-08: _includeDeleted escape hatch', () => {
        it('respects _includeDeleted=true to read soft-deleted records (still tenant-scoped)', async () => {
            const db = getTenantPrisma(TENANT_A);
            await db.workOrder.findMany({ where: { _includeDeleted: true } as any });

            const call = mockPrisma.workOrder.findMany.mock.calls[0][0];
            expect(call.where.companyId).toBe(TENANT_A); // still scoped
            expect(call.where).not.toHaveProperty('deletedAt'); // soft-delete filter removed
            expect(call.where).not.toHaveProperty('_includeDeleted'); // marker stripped
        });
    });

    // ─── known leak vectors ─────────────────────────────────────────
    describe('TENANT-INT-09: known potential leak vectors', () => {
        it('purchaseOrderItem is NOT in tenant scope (parent FK protection)', async () => {
            // purchaseOrderItem has no companyId — it's protected via parent PurchaseOrder
            // This test documents that fact. Guards against accidentally being added without parent join.
            const db = getTenantPrisma(TENANT_A);
            await db.purchaseOrderItem.findMany();

            const call = mockPrisma.purchaseOrderItem.findMany.mock.calls[0][0];
            // No companyId injected — by design. Caller MUST join purchaseOrder.
            expect(call?.where?.companyId).toBeUndefined();
        });

        it('loginAttempt is NOT auto-scoped (companyId nullable, by design)', async () => {
            const db = getTenantPrisma(TENANT_A);
            await db.loginAttempt.findMany();

            const call = mockPrisma.loginAttempt.findMany.mock.calls[0][0];
            expect(call?.where?.companyId).toBeUndefined();
        });
    });

    // ─── extension functional after multiple tenants ────────────────
    describe('TENANT-INT-10: scoped clients are independent', () => {
        it('two scoped clients with different tenants do not share state', async () => {
            const dbA = getTenantPrisma(TENANT_A);
            const dbB = getTenantPrisma(TENANT_B);

            await dbA.workOrder.findMany();
            await dbB.workOrder.findMany();

            const callA = mockPrisma.workOrder.findMany.mock.calls[0][0];
            const callB = mockPrisma.workOrder.findMany.mock.calls[1][0];
            expect(callA.where.companyId).toBe(TENANT_A);
            expect(callB.where.companyId).toBe(TENANT_B);
        });
    });
});
b = getTenantPrisma(TENANT_A);
            await db.purchaseOrderItem.findMany();

            const call = mockPrisma.purchaseOrderItem.findMany.mock.calls[0][0];
            // No companyId injected — by design. Caller MUST join purchaseOrder.
            expect(call?.where?.companyId).toBeUndefined();
        });

        it('loginAttempt is NOT auto-scoped (companyId nullable, by design)', async () => {
            const db = getTenantPrisma(TENANT_A);
            await db.loginAttempt.findMany();

            const call = mockPrisma.loginAttempt.findMany.mock.calls[0][0];
            expect(call?.where?.companyId).toBeUndefined();
        });
    });

    // ─── extension functional after multiple tenants ────────────────
    describe('TENANT-INT-10: scoped clients are independent', () => {
        it('two scoped clients with different tenants do not share state', async () => {
            const dbA = getTenantPrisma(TENANT_A);
            const dbB = getTenantPrisma(TENANT_B);

            await dbA.workOrder.findMany();
            await dbB.workOrder.findMany();

            const callA = mockPrisma.workOrder.findMany.mock.calls[0][0];
            const callB = mockPrisma.workOrder.findMany.mock.calls[1][0];
            expect(callA.where.companyId).toBe(TENANT_A);
            expect(callB.where.companyId).toBe(TENANT_B);
        });
    });
});
