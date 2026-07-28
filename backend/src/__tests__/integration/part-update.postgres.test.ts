import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PrismaClient } from '@prisma/client';
import { updatePartWithVersion } from '../../routes/parts';

// Opt in only with a URL produced by an isolated disposable pgvector:pg16
// container. This suite never falls back to DATABASE_URL.
const integrationUrl = process.env.NERYTH_PART_UPDATE_TEST_DATABASE_URL;
const integrationDescribe = integrationUrl ? describe : describe.skip;

integrationDescribe('part update CAS against disposable PostgreSQL', () => {
    let db: PrismaClient;
    const companyId = randomUUID();
    const facilityId = randomUUID();
    const systemId = randomUUID();
    const partId = randomUUID();

    beforeAll(async () => {
        db = new PrismaClient({ datasources: { db: { url: integrationUrl! } } });
        await db.company.create({
            data: {
                id: companyId,
                name: 'Part update CAS tenant',
                subdomain: `part-cas-${randomUUID()}`,
            },
        });
        await db.facility.create({
            data: { id: facilityId, companyId, name: 'Part update CAS facility' },
        });
        await db.system.create({
            data: { id: systemId, companyId, facilityId, name: 'Part update CAS system' },
        });
        await db.part.create({
            data: { id: partId, companyId, systemId, name: 'Original part' },
        });
    });

    afterAll(async () => {
        await db?.company.delete({ where: { id: companyId } }).catch(() => undefined);
        await db?.$disconnect();
    });

    it('persists one edit at version 2 and rejects the competing version-1 edit', async () => {
        const attempts = await Promise.all([
            updatePartWithVersion(db, partId, companyId, 1, { name: 'First edit' }),
            updatePartWithVersion(db, partId, companyId, 1, { name: 'Second edit' }),
        ]);

        expect(attempts.filter((attempt) => attempt.outcome === 'updated')).toHaveLength(1);
        expect(attempts.filter((attempt) => attempt.outcome === 'conflict')).toHaveLength(1);
        const persisted = await db.part.findUniqueOrThrow({ where: { id: partId } });
        expect(persisted.version).toBe(2);
        expect(['First edit', 'Second edit']).toContain(persisted.name);
    });
});
