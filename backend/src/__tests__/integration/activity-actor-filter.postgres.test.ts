import crypto from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PrismaClient } from '@prisma/client';
import { ACTOR_ACTIVITY_WHERE } from '../../config/activityEventRegistry';
import { ownerPasswordChoiceProof } from '../../services/subscriptionLifecycleService';

// Opt-in only, like the other PostgreSQL contracts: needs a disposable database with migrations applied.
const integrationUrl = process.env.NERYTH_AUTH_EMAIL_LIFECYCLE_DATABASE_URL;
const integrationDescribe = integrationUrl ? describe : describe.skip;

integrationDescribe('failed sign-ins are not user activity (PostgreSQL, opt-in)', () => {
    let client: PrismaClient;
    const companyId = crypto.randomUUID();
    const userId = crypto.randomUUID();

    beforeAll(async () => {
        client = new PrismaClient({ datasources: { db: { url: integrationUrl } } });
        await client.$executeRawUnsafe(
            'INSERT INTO "companies" ("id","name","subdomain","status","isActive","updatedAt") VALUES ($1,$2,$3,\'active\',true,CURRENT_TIMESTAMP)',
            companyId, 'Activity filter test company', `activity-filter-${companyId}`,
        );
        await client.$executeRawUnsafe(
            `INSERT INTO "users" ("id","email","passwordHash","name","role","status","isActive","companyId","updatedAt")
             VALUES ($1,$2,'unused','Activity User','ADMIN','APPROVED',true,$3,CURRENT_TIMESTAMP)`,
            userId, `activity+${companyId}@example.test`, companyId,
        );
        for (const outcome of [null, 'SUCCESS', 'FAILURE']) {
            await client.activityLog.create({
                data: { companyId, userId, action: 'LOGIN', entityType: 'User', description: 'USER_LOGIN', eventCode: 'USER_LOGIN', outcome },
            });
        }
    });

    afterAll(async () => {
        await client.$executeRawUnsafe('DELETE FROM "activity_logs" WHERE "companyId" = $1', companyId);
        await client.$executeRawUnsafe('DELETE FROM "users" WHERE "companyId" = $1', companyId);
        await client.$executeRawUnsafe('DELETE FROM "companies" WHERE "id" = $1', companyId);
        await client.$disconnect();
    });

    it('keeps legacy NULL-outcome rows and drops only the failure', async () => {
        const rows = await client.activityLog.findMany({ where: { companyId, AND: [ACTOR_ACTIVITY_WHERE] }, select: { outcome: true } });
        expect(rows.map((row) => row.outcome).sort()).toEqual(['SUCCESS', null].sort());
    });

    it('matches the raw SQL filter used for daily and monthly active users', async () => {
        const [row] = await client.$queryRaw<Array<{ count: bigint }>>`
            SELECT COUNT(*) AS count FROM activity_logs
            WHERE "companyId" = ${companyId} AND "outcome" IS DISTINCT FROM 'FAILURE'
        `;
        expect(Number(row.count)).toBe(2);
    });

    it('Y-1: a signed-in password change is not proof; only the initial-setup flow is (JSON path on PostgreSQL)', async () => {
        const owner = { companyId, userId };
        const proofRow = (metadata: Record<string, string | boolean>) => client.activityLog.create({
            data: { companyId, userId, action: 'UPDATE', entityType: 'User', entityId: userId, description: 'PASSWORD_CHANGED', eventCode: 'PASSWORD_CHANGED', outcome: 'SUCCESS', metadata },
        });
        await proofRow({ isGodSession: false });
        await expect(ownerPasswordChoiceProof(client, owner)).resolves.toBeNull();
        await proofRow({ flow: 'initial-setup' });
        await expect(ownerPasswordChoiceProof(client, owner)).resolves.toBe('initial-setup');
    });
});
