import crypto from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ingestEmailDeliveryEvent } from './emailDeliveryWebhookService';

const integrationUrl = process.env.NERYTH_TASK5_INTEGRATION_DATABASE_URL;
const integrationDescribe = integrationUrl ? describe : describe.skip;

integrationDescribe('email delivery webhook PostgreSQL transaction contract (opt-in)', () => {
    let client: any;
    const suffix = crypto.randomUUID();
    const companyA = `task5-company-a-${suffix}`;
    const companyB = `task5-company-b-${suffix}`;
    const outboxA = `task5-outbox-a-${suffix}`;
    const outboxB = `task5-outbox-b-${suffix}`;
    const outboxInvalid = `task5-outbox-invalid-${suffix}`;
    const outboxRollback = `task5-outbox-rollback-${suffix}`;
    const now = new Date();

    function payload(deliveryId: string, eventId: string, status = 'delivered') {
        return {
            version: 1,
            provider: 'provider_a',
            eventId,
            deliveryId,
            status,
            occurredAt: new Date(now.getTime() - 1_000).toISOString(),
        };
    }

    function dependencies(companyId: string, outboxId: string, db = client) {
        return {
            resolveCorrelation: async () => ({ companyId, outboxId }),
            getTenantDb: () => db,
            now: () => now,
        };
    }

    beforeAll(async () => {
        const { PrismaClient } = await import('@prisma/client');
        client = new PrismaClient({ datasources: { db: { url: integrationUrl } } });
        await client.$executeRawUnsafe(
            'INSERT INTO "companies" ("id","name","subdomain","updatedAt") VALUES ($1,$2,$3,CURRENT_TIMESTAMP),($4,$5,$6,CURRENT_TIMESTAMP)',
            companyA, 'Task 5 A', `task5-a-${suffix}`, companyB, 'Task 5 B', `task5-b-${suffix}`,
        );
        const insertOutbox = async (id: string, companyId: string, deliveryStatus = 'SMTP_ACCEPTED') => {
            await client.$executeRawUnsafe(`
                INSERT INTO "notification_outbox" (
                    "id","companyId","domainEventId","eventType","recipientNameSnapshot",
                    "channel","actionUrl","title","message","status","availableAt","updatedAt",
                    "deliveryStatus","deliveryStatusAt","submittedAt","invitationId","invitationExpiresAt"
                ) VALUES ($1,$2,$1,'TENANT_ACCESS_INVITATION','template:tenant-access-invitation',
                    'EMAIL','/verify-email','TENANT_ACCESS_INVITATION','TENANT_ACCESS_INVITATION','SENT',
                    CURRENT_TIMESTAMP,CURRENT_TIMESTAMP,$3,CURRENT_TIMESTAMP - INTERVAL '1 minute',
                    CURRENT_TIMESTAMP - INTERVAL '1 minute',$1,CURRENT_TIMESTAMP + INTERVAL '1 day')
            `, id, companyId, deliveryStatus);
        };
        await insertOutbox(outboxA, companyA);
        await insertOutbox(outboxB, companyB);
        await insertOutbox(outboxInvalid, companyA, 'PROVIDER_DELIVERED');
        await insertOutbox(outboxRollback, companyA);
    });

    afterAll(async () => {
        if (!client) return;
        await client.$executeRawUnsafe('DELETE FROM "email_delivery_events" WHERE "companyId" IN ($1,$2)', companyA, companyB);
        await client.$executeRawUnsafe('DELETE FROM "notification_outbox" WHERE "companyId" IN ($1,$2)', companyA, companyB);
        await client.$executeRawUnsafe('DELETE FROM "companies" WHERE "id" IN ($1,$2)', companyA, companyB);
        await client.$disconnect();
    });

    it('dedupes within a tenant while the same provider event id works in another tenant', async () => {
        const eventId = `shared-${suffix}`;
        await expect(ingestEmailDeliveryEvent(payload(outboxA, eventId), dependencies(companyA, outboxA)))
            .resolves.toEqual({ duplicate: false });
        await expect(ingestEmailDeliveryEvent(payload(outboxA, eventId), dependencies(companyA, outboxA)))
            .resolves.toEqual({ duplicate: true });
        await expect(ingestEmailDeliveryEvent(payload(outboxB, eventId), dependencies(companyB, outboxB)))
            .resolves.toEqual({ duplicate: false });
        const rows = await client.emailDeliveryEvent.findMany({ where: { eventIdHash: { not: '' } } });
        expect(rows.filter((row: any) => [companyA, companyB].includes(row.companyId) && row.eventIdHash === rows.find((item: any) => item.companyId === companyA)?.eventIdHash)).toHaveLength(2);
    });

    it('durably records one rejected transition and dedupes its exact retry', async () => {
        const eventId = `invalid-${suffix}`;
        const input = payload(outboxInvalid, eventId, 'deferred');
        await expect(ingestEmailDeliveryEvent(input, dependencies(companyA, outboxInvalid)))
            .rejects.toMatchObject({ code: 'EMAIL_DELIVERY_TRANSITION_INVALID' });
        await expect(ingestEmailDeliveryEvent(input, dependencies(companyA, outboxInvalid)))
            .resolves.toEqual({ duplicate: true });
        const rows = await client.emailDeliveryEvent.findMany({
            where: { companyId: companyA, outboxId: outboxInvalid },
        });
        expect(rows).toHaveLength(1);
        expect(rows[0].disposition).toBe('REJECTED_TRANSITION');
    });

    it('rolls back an APPLIED ledger insert when the conditional state update loses', async () => {
        const transactionalDb = {
            emailDeliveryEvent: client.emailDeliveryEvent,
            $transaction: (run: any) => client.$transaction((tx: any) => run({
                emailDeliveryEvent: tx.emailDeliveryEvent,
                notificationOutbox: {
                    findFirst: tx.notificationOutbox.findFirst.bind(tx.notificationOutbox),
                    updateMany: async () => ({ count: 0 }),
                },
            })),
        };
        await expect(ingestEmailDeliveryEvent(
            payload(outboxRollback, `rollback-${suffix}`),
            dependencies(companyA, outboxRollback, transactionalDb),
        )).rejects.toMatchObject({ code: 'EMAIL_DELIVERY_TRANSITION_INVALID' });
        expect(await client.emailDeliveryEvent.count({
            where: { companyId: companyA, outboxId: outboxRollback },
        })).toBe(0);
        expect((await client.notificationOutbox.findFirst({ where: { id: outboxRollback } }))?.deliveryStatus)
            .toBe('SMTP_ACCEPTED');
    });
});
