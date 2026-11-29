import crypto from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { tenantNegativeConfigured } from './tenantNegativeGate';
import { bindPrisma, prisma } from './tenantNegativeDb';

// Count the SQL statements the app's client sends, so the batched-lookup tests can prove that
// Prisma really merged the calls. Lazy like the rest of the suite: built only when imported.
const sqlLog = vi.hoisted(() => ({ statements: 0 }));
vi.mock('../../config/database', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../../config/database')>();
    const { PrismaClient } = await import('@prisma/client');
    const counted = new PrismaClient({ log: [{ emit: 'event', level: 'query' }] });
    counted.$on('query', () => { sqlLog.statements += 1; });
    return { ...actual, prisma: counted };
});

/**
 * TEN-03 / TEN-10: every Prisma model operation exposed by the tenant extension
 * must either be scoped to the caller's company or be refused. Run against the
 * REAL extension and a real database (not a mock), with two synthetic tenants.
 */
if (!tenantNegativeConfigured) {
    describe('tenant extension operation coverage (postgres) configuration', () => {
        it('is skipped unless RUN_POSTGRES_INTEGRATION=1 and NERYTH_TENANT_NEGATIVE_DATABASE_URL are set', () => {
            expect(tenantNegativeConfigured).toBe(false);
        });
    });
} else {
    describe('tenant extension: every operation is tenant-safe', () => {
        const suffix = crypto.randomUUID().slice(0, 8);
        const companyA = crypto.randomUUID();
        const companyB = crypto.randomUUID();
        const facilityA = crypto.randomUUID();
        const facilityB = crypto.randomUUID();
        type TenantDb = ReturnType<typeof import('../../config/tenantPrisma').getTenantPrisma>;
        let dbA: TenantDb;
        // Scoped model reached only through the extension's generic operation list.
        const modelOps = (db: TenantDb) => db.facility;

        beforeAll(async () => {
            // Lazy: importing the app config needs env that an unconfigured run does not have.
            bindPrisma((await import('../../config/database')).prisma);
            dbA = (await import('../../config/tenantPrisma')).getTenantPrisma(companyA);
            await prisma.company.createMany({
                data: [companyA, companyB].map((id, i) => ({
                    id, name: `tn-ext-${i}-${suffix}`, subdomain: `tn-ext-${i}-${suffix}`, isActive: true, status: 'active',
                })),
            });
            await prisma.facility.createMany({
                data: [
                    { id: facilityA, companyId: companyA, name: `tn-A-${suffix}`, sector: 'MARITIME', isActive: true },
                    { id: facilityB, companyId: companyB, name: `tn-B-${suffix}`, sector: 'MARITIME', isActive: true },
                ],
            });
        }, 60_000);

        afterAll(async () => {
            await prisma.facility.deleteMany({ where: { id: { in: [facilityA, facilityB] } } });
            await prisma.company.deleteMany({ where: { id: { in: [companyA, companyB] } } });
            // The suite's counting client (see the vi.mock above) is the app client here.
            await prisma.$disconnect();
        });

        it('findFirstOrThrow does not return another tenant row', async () => {
            await expect(modelOps(dbA).findFirstOrThrow({ where: { id: facilityB } })).rejects.toThrow();
        });

        it('findUniqueOrThrow does not return another tenant row', async () => {
            await expect(modelOps(dbA).findUniqueOrThrow({ where: { id: facilityB } })).rejects.toThrow();
        });

        it('findFirstOrThrow / findUniqueOrThrow still return the caller own row', async () => {
            expect((await modelOps(dbA).findFirstOrThrow({ where: { id: facilityA } })).id).toBe(facilityA);
            expect((await modelOps(dbA).findUniqueOrThrow({ where: { id: facilityA } })).id).toBe(facilityA);
        });

        it('createManyAndReturn forces the caller companyId (cannot plant rows in another tenant)', async () => {
            const name = `tn-planted-${suffix}`;
            const rows = await modelOps(dbA).createManyAndReturn({
                data: [{ name, sector: 'MARITIME', companyId: companyB }],
            });
            expect(rows).toHaveLength(1);
            expect(rows[0].companyId).toBe(companyA);
            expect(await prisma.facility.count({ where: { name, companyId: companyB } })).toBe(0);
            await prisma.facility.deleteMany({ where: { name } });
        });

        it('findUnique by id never returns another tenant row (TEN-10)', async () => {
            expect(await modelOps(dbA).findUnique({ where: { id: facilityB } })).toBeNull();
            expect((await modelOps(dbA).findUnique({ where: { id: facilityA } }))?.id).toBe(facilityA);
        });

        it('OrThrow reads hide soft-deleted rows like their non-throwing siblings', async () => {
            const id = crypto.randomUUID();
            await prisma.facility.create({ data: { id, companyId: companyA, name: `tn-sd-${suffix}`, sector: 'MARITIME', deletedAt: new Date() } });
            await expect(modelOps(dbA).findFirstOrThrow({ where: { id } })).rejects.toThrow();
            await expect(modelOps(dbA).findUniqueOrThrow({ where: { id } })).rejects.toThrow();
            await prisma.facility.delete({ where: { id } });
        });

        // TEN-10 residual (not a tenant leak): the findUnique override reads through the base
        // client, so inside an interactive transaction it cannot see the transaction's own
        // uncommitted rows. Tenant scoping is unaffected. Delete `.fails` once findUnique is
        // moved onto Prisma's `query` callback (only after the batched-lookup test below passes).
        it.fails('findUnique inside an interactive transaction sees its own uncommitted write', async () => {
            const id = crypto.randomUUID();
            await dbA.$transaction(async (tx) => {
                await tx.facility.create({ data: { id, companyId: companyA, name: `tn-tx-${suffix}`, sector: 'MARITIME' } });
                const seen = await tx.facility.findUnique({ where: { id } });
                expect(seen?.id).toBe(id);
            });
            await prisma.facility.delete({ where: { id } });
        });

        // Five copies of one trio in a single Promise.all, so Prisma's per-tick batching of unique
        // lookups (keyed on model, argument field names and selection, not values) has to merge them.
        const ROUNDS = 5;
        // Query-log events are not ordered against results: let stragglers land before reading the counter.
        const settle = () => new Promise((resolve) => setTimeout(resolve, 100));
        async function inOneTick(trio: (deletedA: string) => Array<Promise<string>>) {
            const deletedA = crypto.randomUUID();
            await prisma.facility.create({ data: { id: deletedA, companyId: companyA, name: `tn-batch-sd-${suffix}-${deletedA.slice(0, 6)}`, sector: 'MARITIME', deletedAt: new Date() } });
            try {
                await settle();
                const before = sqlLog.statements;
                const results = await Promise.all(Array.from({ length: ROUNDS }, () => trio(deletedA)).flat());
                await settle();
                return { results, statements: sqlLog.statements - before, calls: ROUNDS * 3 };
            } finally {
                await prisma.facility.delete({ where: { id: deletedA } });
            }
        }
        const expected = () => Array.from({ length: ROUNDS }, () => ['rejected', facilityB, 'rejected']).flat();
        const tenantTrio = (deletedA: string) => {
            const dbB = tenantB();
            return [
                dbA.facility.findUniqueOrThrow({ where: { id: facilityB } }).then(() => 'leak', () => 'rejected'),
                dbB.facility.findUniqueOrThrow({ where: { id: facilityB } }).then((row) => row.id, () => 'missing'),
                dbA.facility.findUniqueOrThrow({ where: { id: deletedA } }).then(() => 'leak', () => 'rejected'),
            ];
        };
        // The exact statement a scoped findUnique would send, on the base client.
        const scopedFindUniqueTrio = (deletedA: string) => [
            prisma.facility.findUnique({ where: { id: facilityB, companyId: companyA, deletedAt: null } }).then((row) => (row ? 'leak' : 'rejected')),
            prisma.facility.findUnique({ where: { id: facilityB, companyId: companyB, deletedAt: null } }).then((row) => row?.id ?? 'missing'),
            prisma.facility.findUnique({ where: { id: deletedA, companyId: companyA, deletedAt: null } }).then((row) => (row ? 'leak' : 'rejected')),
        ];
        let tenantB: () => TenantDb;
        beforeAll(async () => {
            const { getTenantPrisma } = await import('../../config/tenantPrisma');
            tenantB = () => getTenantPrisma(companyB);
        });

        // LIVE-PATH SECURITY CHECK. The tenant client adds companyId/deletedAt beside the unique
        // selector of findUniqueOrThrow, which is how it runs in production today. If this test fails
        // on a real database, a tenant can receive another tenant's (or a deleted) row: a LIVE
        // vulnerability.
        it('LIVE PATH: batched findUniqueOrThrow lookups in one tick keep each tenant and the soft-delete filter apart', async () => {
            const run = await inOneTick(tenantTrio);
            expect(run.results).toEqual(expected());
        });

        // GATE for moving findUnique off the base-client findFirst path (see the shortcut comment in
        // config/tenantPrisma.ts): this must pass on a real database first.
        it('GATE for scoped findUnique: batched base-client findUnique with companyId and deletedAt beside the id keeps rows apart', async () => {
            const run = await inOneTick(scopedFindUniqueTrio);
            expect(run.results).toEqual(expected());
        });

        // Control for the check below: the counter must see every statement, so 15 awaited lookups count >= 15.
        it('the statement counter sees every statement of 15 sequential lookups', async () => {
            await settle();
            const before = sqlLog.statements;
            for (let i = 0; i < ROUNDS * 3; i += 1) await prisma.facility.findUnique({ where: { id: facilityA } });
            await settle();
            expect(sqlLog.statements - before).toBeGreaterThanOrEqual(ROUNDS * 3);
        });

        // Without this, the two tests above would pass trivially if Prisma sent one statement per call.
        // A failure here is not a leak; it means those tests did not exercise batching on this Prisma version.
        it.each([['findUniqueOrThrow on the tenant client', tenantTrio], ['findUnique on the base client', scopedFindUniqueTrio]] as const)(
            'the batched-lookup trio really goes out batched: %s',
            async (_label, trio) => {
                const run = await inOneTick(trio);
                expect(run.statements, `${run.statements} SQL statements for ${run.calls} lookups`).toBeLessThanOrEqual(ROUNDS);
            },
        );

        it('count, aggregate and groupBy leave soft-deleted rows out of the totals', async () => {
            const name = `tn-totals-${suffix}`;
            await prisma.facility.createMany({
                data: [
                    { id: crypto.randomUUID(), companyId: companyA, name, sector: 'MARITIME' },
                    { id: crypto.randomUUID(), companyId: companyA, name, sector: 'MARITIME', deletedAt: new Date() },
                    { id: crypto.randomUUID(), companyId: companyB, name, sector: 'MARITIME' },
                ],
            });
            expect(await dbA.facility.count({ where: { name } })).toBe(1);
            expect((await dbA.facility.aggregate({ where: { name }, _count: { _all: true } }))._count._all).toBe(1);
            const groups = await dbA.facility.groupBy({ by: ['sector'], where: { name }, _count: { _all: true } });
            expect(groups.map((g) => g._count._all)).toEqual([1]);
            await prisma.facility.deleteMany({ where: { name } });
        });
    });
}
