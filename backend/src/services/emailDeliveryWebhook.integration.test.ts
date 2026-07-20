import crypto from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ingestEmailDeliveryEvent } from './emailDeliveryWebhookService';
import { buildEmailDeliveryCorrelation, verifyEmailDeliveryCorrelation } from './emailDeliveryCorrelation';
import { buildEmailTransportMessageId } from '../config/email';

const integrationUrl = process.env.NERYTH_TASK5_INTEGRATION_DATABASE_URL;
const integrationDescribe = integrationUrl ? describe : describe.skip;

integrationDescribe('email delivery webhook PostgreSQL transaction contract (opt-in)', () => {
    let client: any;
    const suffix = crypto.randomUUID();
    const correlationSecret = 'task5-email-correlation-secret-at-least-32-bytes';
    const companyA = crypto.randomUUID();
    const companyB = crypto.randomUUID();
    const userA = crypto.randomUUID();
    const userB = crypto.randomUUID();
    const outboxA = crypto.randomUUID();
    const outboxB = crypto.randomUUID();
    const outboxInvalid = crypto.randomUUID();
    const outboxRollback = crypto.randomUUID();
    const outboxNotReady = crypto.randomUUID();
    const outboxConcurrentSame = crypto.randomUUID();
    const outboxConcurrentDifferent = crypto.randomUUID();
    const outboxLateComplaint = crypto.randomUUID();
    const outboxVerifyComplaint = crypto.randomUUID();
    const now = new Date();

    function payload(deliveryId: string, eventId: string, status = 'delivered', companyId = companyA) {
        return {
            version: 1,
            provider: 'provider_a',
            eventId,
            deliveryId: buildEmailDeliveryCorrelation(companyId, deliveryId, correlationSecret),
            status,
            occurredAt: new Date(now.getTime() - 1_000).toISOString(),
        };
    }

    function dependencies(companyId: string, outboxId: string, db = client) {
        return {
            resolveCorrelation: (token: string) => verifyEmailDeliveryCorrelation(token, correlationSecret),
            getTenantDb: (requestedCompanyId: string) => {
                if (requestedCompanyId !== companyId || !outboxId) throw new Error('unexpected tenant scope');
                return db;
            },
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
        await client.$executeRawUnsafe(
            `INSERT INTO "users" ("id","email","passwordHash","name","role","status","companyId","updatedAt")
             VALUES ($1,$2,'','Task 5 User A','TECHNICIAN','PENDING',$3,CURRENT_TIMESTAMP),
                    ($4,$5,'','Task 5 User B','TECHNICIAN','PENDING',$6,CURRENT_TIMESTAMP)`,
            userA, `task5-a-${suffix}@example.test`, companyA,
            userB, `task5-b-${suffix}@example.test`, companyB,
        );
        const insertOutbox = async (id: string, companyId: string, deliveryStatus = 'SMTP_ACCEPTED') => {
            const recipientId = companyId === companyA ? userA : userB;
            const transportMessageId = buildEmailTransportMessageId(
                buildEmailDeliveryCorrelation(companyId, id, correlationSecret),
            );
            await client.$executeRawUnsafe(`
                INSERT INTO "notification_outbox" (
                    "id","companyId","domainEventId","eventType","recipientId","recipientNameSnapshot",
                    "channel","actionUrl","title","message","status","availableAt","updatedAt",
                    "deliveryStatus","deliveryStatusAt","submittedAt","invitationId","invitationExpiresAt",
                    "submissionAttemptId","submissionStartedAt","transportMessageId"
                ) VALUES ($1,$2,$1,'TENANT_ACCESS_INVITATION',$4,'template:tenant-access-invitation',
                    'EMAIL','/verify-email','TENANT_ACCESS_INVITATION','TENANT_ACCESS_INVITATION','SENT',
                    CURRENT_TIMESTAMP,CURRENT_TIMESTAMP,$3::"NotificationDeliveryStatus",CURRENT_TIMESTAMP - INTERVAL '1 minute',
                    CURRENT_TIMESTAMP - INTERVAL '1 minute',$1,CURRENT_TIMESTAMP + INTERVAL '1 day',
                    $5,CURRENT_TIMESTAMP - INTERVAL '2 minutes',$6)
            `, id, companyId, deliveryStatus, recipientId, crypto.randomUUID(), transportMessageId);
        };
        await insertOutbox(outboxA, companyA);
        await insertOutbox(outboxB, companyB);
        await insertOutbox(outboxInvalid, companyA, 'PROVIDER_DELIVERED');
        await insertOutbox(outboxRollback, companyA);
        await insertOutbox(outboxNotReady, companyA, 'QUEUED');
        await insertOutbox(outboxConcurrentSame, companyA);
        await insertOutbox(outboxConcurrentDifferent, companyA);
        await insertOutbox(outboxLateComplaint, companyA);
        await insertOutbox(outboxVerifyComplaint, companyA);
        await client.$executeRawUnsafe(
            `UPDATE "notification_outbox"
                SET "status" = 'PROCESSING',
                    "lockExpiresAt" = CURRENT_TIMESTAMP + INTERVAL '1 minute',
                    "submittedAt" = NULL,
                    "updatedAt" = CURRENT_TIMESTAMP
              WHERE "id" = $1 AND "companyId" = $2`,
            outboxNotReady,
            companyA,
        );
    });

    afterAll(async () => {
        if (!client) return;
        await client.$executeRawUnsafe('DELETE FROM "email_delivery_events" WHERE "companyId" IN ($1,$2)', companyA, companyB);
        await client.$executeRawUnsafe('DELETE FROM "notification_outbox" WHERE "companyId" IN ($1,$2)', companyA, companyB);
        await client.$executeRawUnsafe('DELETE FROM "users" WHERE "companyId" IN ($1,$2)', companyA, companyB);
        await client.$executeRawUnsafe('DELETE FROM "companies" WHERE "id" IN ($1,$2)', companyA, companyB);
        await client.$disconnect();
    });

    it('dedupes within a tenant while the same provider event id works in another tenant', async () => {
        const eventId = `shared-${suffix}`;
        await expect(ingestEmailDeliveryEvent(payload(outboxA, eventId), dependencies(companyA, outboxA)))
            .resolves.toEqual({ duplicate: false });
        await expect(ingestEmailDeliveryEvent(payload(outboxA, eventId), dependencies(companyA, outboxA)))
            .resolves.toEqual({ duplicate: true });
        await expect(ingestEmailDeliveryEvent(payload(outboxB, eventId, 'delivered', companyB), dependencies(companyB, outboxB)))
            .resolves.toEqual({ duplicate: false });
        const rows = await client.emailDeliveryEvent.findMany({
            where: { companyId: { in: [companyA, companyB] }, provider: 'provider_a' },
        });
        const sharedEventRows = rows.filter((row: any) => row.outboxId === outboxA || row.outboxId === outboxB);
        expect(sharedEventRows).toHaveLength(2);
        expect(new Set(sharedEventRows.map((row: any) => row.companyId))).toEqual(new Set([companyA, companyB]));
        expect(new Set(sharedEventRows.map((row: any) => row.eventIdHash)).size).toBe(2);
    });

    it('returns uniform not-found when a valid token pairs one tenant with another tenant outbox', async () => {
        const before = await client.notificationOutbox.findFirst({ where: { id: outboxB, companyId: companyB } });
        const forgedScope = payload(outboxB, `foreign-scope-${suffix}`, 'delivered', companyA);
        await expect(ingestEmailDeliveryEvent(forgedScope, dependencies(companyA, outboxB)))
            .rejects.toMatchObject({ statusCode: 404, code: 'EMAIL_DELIVERY_NOT_FOUND' });
        const after = await client.notificationOutbox.findFirst({ where: { id: outboxB, companyId: companyB } });
        expect(after?.deliveryStatus).toBe(before?.deliveryStatus);
        expect(await client.emailDeliveryEvent.count({
            where: { companyId: companyA, outboxId: outboxB },
        })).toBe(0);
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
                $queryRaw: tx.$queryRaw.bind(tx),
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

    it('returns retryable not-ready for a real PROCESSING/unsubmitted row and persists no ledger', async () => {
        await expect(ingestEmailDeliveryEvent(
            payload(outboxNotReady, `not-ready-${suffix}`),
            dependencies(companyA, outboxNotReady),
        )).rejects.toMatchObject({ statusCode: 503, code: 'EMAIL_DELIVERY_NOT_READY' });
        expect(await client.emailDeliveryEvent.count({
            where: { companyId: companyA, outboxId: outboxNotReady },
        })).toBe(0);
    });

    function concurrentDb(afterLock?: () => Promise<void>) {
        return {
            emailDeliveryEvent: client.emailDeliveryEvent,
            $transaction: (run: any) => client.$transaction((tx: any) => run({
                $queryRaw: async (query: any) => {
                    const rows = await tx.$queryRaw(query);
                    if (afterLock) await afterLock();
                    return rows;
                },
                emailDeliveryEvent: tx.emailDeliveryEvent,
                user: tx.user,
                notificationOutbox: {
                    findFirst: tx.notificationOutbox.findFirst.bind(tx.notificationOutbox),
                    updateMany: tx.notificationOutbox.updateMany.bind(tx.notificationOutbox),
                },
            })),
        };
    }

    it('serializes concurrent identical events to one APPLIED mutation plus one duplicate', async () => {
        const db = concurrentDb();
        const input = payload(outboxConcurrentSame, `concurrent-same-${suffix}`);
        const results = await Promise.all([
            ingestEmailDeliveryEvent(input, dependencies(companyA, outboxConcurrentSame, db)),
            ingestEmailDeliveryEvent(input, dependencies(companyA, outboxConcurrentSame, db)),
        ]);
        expect(results.filter((result) => result.duplicate === false)).toHaveLength(1);
        expect(results.filter((result) => result.duplicate === true)).toHaveLength(1);
        const rows = await client.emailDeliveryEvent.findMany({
            where: { companyId: companyA, outboxId: outboxConcurrentSame },
        });
        expect(rows).toHaveLength(1);
        expect(rows[0].disposition).toBe('APPLIED');
        expect((await client.notificationOutbox.findFirst({ where: { id: outboxConcurrentSame } }))?.deliveryStatus)
            .toBe('PROVIDER_DELIVERED');
    });

    it('row-serializes delivered then complained so both valid events apply without partial state', async () => {
        let notifyLocked!: () => void;
        let releaseFirst!: () => void;
        const firstLocked = new Promise<void>((resolve) => { notifyLocked = resolve; });
        const holdFirst = new Promise<void>((resolve) => { releaseFirst = resolve; });
        const firstDb = concurrentDb(async () => {
            notifyLocked();
            await holdFirst;
        });
        const secondDb = concurrentDb();
        const older = payload(outboxConcurrentDifferent, `concurrent-different-a-${suffix}`, 'delivered');
        const newer = {
            ...payload(outboxConcurrentDifferent, `concurrent-different-b-${suffix}`, 'complained'),
            occurredAt: new Date(now.getTime() - 500).toISOString(),
        };
        const delivered = ingestEmailDeliveryEvent(
            older,
            dependencies(companyA, outboxConcurrentDifferent, firstDb),
        );
        await firstLocked;
        const complained = ingestEmailDeliveryEvent(
            newer,
            dependencies(companyA, outboxConcurrentDifferent, secondDb),
        );
        releaseFirst();
        await expect(Promise.all([delivered, complained])).resolves.toEqual([
            { duplicate: false },
            { duplicate: false },
        ]);
        const rows = await client.emailDeliveryEvent.findMany({
            where: { companyId: companyA, outboxId: outboxConcurrentDifferent },
            orderBy: { occurredAt: 'asc' },
        });
        expect(rows).toHaveLength(2);
        expect(rows.every((row: any) => row.disposition === 'APPLIED')).toBe(true);
        expect(rows.map((row: any) => row.normalizedStatus)).toEqual(['PROVIDER_DELIVERED', 'COMPLAINED']);
        const state = await client.notificationOutbox.findFirst({ where: { id: outboxConcurrentDifferent } });
        expect(state?.deliveryStatusAt?.toISOString()).toBe(rows[1].occurredAt.toISOString());
        expect(state?.deliveryStatus).toBe('COMPLAINED');
    });

    it('applies a delayed complaint after local expiry and persists recipient suppression', async () => {
        await client.user.updateMany({
            where: { id: userA, companyId: companyA },
            data: { emailDeliveryComplaintAt: null },
        });
        await client.notificationOutbox.updateMany({
            where: { id: outboxLateComplaint, companyId: companyA },
            data: {
                status: 'SENT',
                deliveryStatus: 'EXPIRED',
                deliveryStatusAt: now,
                submittedAt: new Date(now.getTime() - 60_000),
            },
        });

        await expect(ingestEmailDeliveryEvent(
            payload(outboxLateComplaint, `late-complaint-${suffix}`, 'complained'),
            dependencies(companyA, outboxLateComplaint),
        )).resolves.toEqual({ duplicate: false });

        expect((await client.user.findFirst({ where: { id: userA, companyId: companyA } }))
            ?.emailDeliveryComplaintAt?.toISOString()).toBe(new Date(now.getTime() - 1_000).toISOString());
        expect((await client.notificationOutbox.findFirst({
            where: { id: outboxLateComplaint, companyId: companyA },
        }))?.deliveryStatus).toBe('COMPLAINED');
    });

    it('never rewinds recipient complaint chronology when an older callback arrives later', async () => {
        await client.user.updateMany({
            where: { id: userA, companyId: companyA },
            data: { emailDeliveryComplaintAt: now },
        });
        await client.notificationOutbox.updateMany({
            where: { id: outboxLateComplaint, companyId: companyA },
            data: {
                status: 'SENT',
                deliveryStatus: 'SMTP_ACCEPTED',
                deliveryStatusAt: new Date(now.getTime() - 20_000),
                submittedAt: new Date(now.getTime() - 60_000),
            },
        });
        const olderComplaint = {
            ...payload(outboxLateComplaint, `older-complaint-${suffix}`, 'complained'),
            occurredAt: new Date(now.getTime() - 10_000).toISOString(),
        };

        await expect(ingestEmailDeliveryEvent(
            olderComplaint,
            dependencies(companyA, outboxLateComplaint),
        )).resolves.toEqual({ duplicate: false });

        expect((await client.user.findFirst({ where: { id: userA, companyId: companyA } }))
            ?.emailDeliveryComplaintAt?.toISOString()).toBe(now.toISOString());
    });

    it('uses user then outbox lock order for concurrent verification and complaint without deadlock', async () => {
        await client.user.updateMany({
            where: { id: userA, companyId: companyA },
            data: { emailDeliveryComplaintAt: null },
        });
        await client.notificationOutbox.updateMany({
            where: { id: outboxVerifyComplaint, companyId: companyA },
            data: {
                status: 'SENT',
                deliveryStatus: 'SMTP_ACCEPTED',
                deliveryStatusAt: new Date(now.getTime() - 60_000),
                submittedAt: new Date(now.getTime() - 60_000),
            },
        });

        let notifyUserLocked!: () => void;
        let releaseVerification!: () => void;
        let notifyCandidateRead!: () => void;
        const userLocked = new Promise<void>((resolve) => { notifyUserLocked = resolve; });
        const verificationMayContinue = new Promise<void>((resolve) => { releaseVerification = resolve; });
        const candidateRead = new Promise<void>((resolve) => { notifyCandidateRead = resolve; });

        const verification = client.$transaction(async (tx: any) => {
            await tx.$queryRawUnsafe(
                'SELECT "id" FROM "users" WHERE "id" = $1 AND "companyId" = $2 FOR UPDATE',
                userA,
                companyA,
            );
            notifyUserLocked();
            await verificationMayContinue;
            await tx.notificationOutbox.updateMany({
                where: { id: outboxVerifyComplaint, companyId: companyA },
                data: { deliveryStatus: 'CONFIRMED', deliveryStatusAt: now },
            });
        });
        await userLocked;

        const webhookDb = {
            emailDeliveryEvent: client.emailDeliveryEvent,
            $transaction: (run: any) => client.$transaction((tx: any) => run({
                $queryRaw: tx.$queryRaw.bind(tx),
                $executeRaw: tx.$executeRaw.bind(tx),
                emailDeliveryEvent: tx.emailDeliveryEvent,
                user: tx.user,
                notificationOutbox: {
                    findFirst: async (args: any) => {
                        const result = await tx.notificationOutbox.findFirst(args);
                        if (
                            args?.select?.recipientId === true
                            && args?.select?.eventType === true
                            && Object.keys(args.select).length === 2
                        ) {
                            notifyCandidateRead();
                        }
                        return result;
                    },
                    updateMany: tx.notificationOutbox.updateMany.bind(tx.notificationOutbox),
                },
            })),
        };
        const complaint = ingestEmailDeliveryEvent(
            payload(outboxVerifyComplaint, `verify-complaint-${suffix}`, 'complained'),
            dependencies(companyA, outboxVerifyComplaint, webhookDb),
        );
        await candidateRead;
        await new Promise((resolve) => setTimeout(resolve, 50));
        releaseVerification();

        await expect(Promise.race([
            Promise.all([verification, complaint]),
            new Promise((_, reject) => setTimeout(() => reject(new Error('lock-order timeout')), 5_000)),
        ])).resolves.toEqual([undefined, { duplicate: false }]);

        expect((await client.user.findFirst({ where: { id: userA, companyId: companyA } }))
            ?.emailDeliveryComplaintAt).toBeInstanceOf(Date);
        expect((await client.notificationOutbox.findFirst({
            where: { id: outboxVerifyComplaint, companyId: companyA },
        }))?.deliveryStatus).toBe('COMPLAINED');
    });
});
