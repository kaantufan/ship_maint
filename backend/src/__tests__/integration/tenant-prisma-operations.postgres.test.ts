import crypto from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { tenantNegativeConfigured } from './tenantNegativeGate';
import { bindPrisma, prisma } from './tenantNegativeDb';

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

        // LIVE-PATH SECURITY CHECK. Prisma batches findUnique/findUniqueOrThrow calls made in one tick
        // into a single query, keyed on model, argument field names and selection, not values. The
        // tenant client adds companyId/deletedAt beside the unique selector. If this test fails on a
        // real database, a tenant can receive another tenant's (or a deleted) row: a LIVE vulnerability.
        it('batched findUniqueOrThrow lookups in one tick keep each tenant and the soft-delete filter apart', async () => {
            const dbB = (await import('../../config/tenantPrisma')).getTenantPrisma(companyB);
            const deletedA = crypto.randomUUID();
            await prisma.facility.create({ data: { id: deletedA, companyId: companyA, name: `tn-batch-sd-${suffix}`, sector: 'MARITIME', deletedAt: new Date() } });
            try {
                const trio = () => [
                    dbA.facility.findUniqueOrThrow({ where: { id: facilityB } }).then(() => 'leak', () => 'rejected'),
                    dbB.facility.findUniqueOrThrow({ where: { id: facilityB } }).then((row) => row.id, () => 'missing'),
                    dbA.facility.findUniqueOrThrow({ where: { id: deletedA } }).then(() => 'leak', () => 'rejected'),
                ];
                const results = await Promise.all(Array.from({ length: 5 }, trio).flat());
                expect(results).toEqual(Array.from({ length: 5 }, () => ['rejected', facilityB, 'rejected']).flat());
            } finally {
                await prisma.facility.delete({ where: { id: deletedA } });
            }
        });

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
