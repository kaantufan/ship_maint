import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
    acknowledgeSendGridIncident,
    recordSendGridImmediateSignal,
    recoverSendGridSender,
    SENDGRID_PROVIDER_STATE_ID,
} from './sendgridDeliverabilityMonitor';

// Opt-in only: point this at a disposable PostgreSQL database migrated for the
// current worktree. The suite resets only the platform SendGrid monitoring rows.
const integrationUrl = process.env.NERYTH_SENDGRID_MONITOR_TEST_DATABASE_URL;
const integrationDescribe = integrationUrl ? describe : describe.skip;

integrationDescribe('SendGrid provider incident PostgreSQL contract (opt-in)', () => {
    let client: any;
    let secondClient: any;

    async function resetProviderState(): Promise<void> {
        // @neryth/raw-sql-scope -- platform/provider-wide disposable test state
        await client.$executeRawUnsafe(
            'UPDATE "platform_provider_states" SET "activeIncidentId" = NULL, "senderDisabled" = false, "monitorReady" = true, "lastMonitorAt" = CURRENT_TIMESTAMP, "lastDailyEscalationAt" = NULL WHERE "id" = $1',
            SENDGRID_PROVIDER_STATE_ID,
        );
        await client.platformProviderSignal.deleteMany({ where: { stateId: SENDGRID_PROVIDER_STATE_ID } });
        await client.platformProviderIncident.deleteMany({ where: { stateId: SENDGRID_PROVIDER_STATE_ID } });
    }

    beforeAll(async () => {
        const { PrismaClient } = await import('@prisma/client');
        client = new PrismaClient({ datasources: { db: { url: integrationUrl } } });
        secondClient = new PrismaClient({ datasources: { db: { url: integrationUrl } } });
        const state = await client.platformProviderState.findUnique({ where: { id: SENDGRID_PROVIDER_STATE_ID } });
        if (!state) throw new Error('Disposable database is missing the SendGrid monitoring migration');
        await resetProviderState();
    });

    afterAll(async () => {
        if (!client) return;
        await resetProviderState();
        await Promise.all([client.$disconnect(), secondClient.$disconnect()]);
    });

    it('applies the forward schema, deduplicates concurrent signals, and separates ACK from recovery', async () => {
        // @neryth/raw-sql-scope -- platform schema assertion in disposable test
        const columns = await client.$queryRawUnsafe(
            `SELECT "column_name" FROM "information_schema"."columns"
              WHERE "table_schema" = 'public' AND "table_name" = 'platform_provider_states'`,
        ) as Array<{ column_name: string }>;
        const columnNames = new Set(columns.map((row: { column_name: string }) => row.column_name));
        for (const expected of ['senderDisabled', 'monitorReady', 'activeIncidentId', 'lastMonitorAt', 'lastDailyEscalationAt']) {
            expect(columnNames.has(expected)).toBe(true);
        }

        const receivedAt = new Date(Date.now() - 5_000);
        const signal = {
            signalType: 'SPAM_REPORT' as const,
            eventIdentityHash: 'p'.repeat(43),
            occurredAt: new Date(receivedAt.getTime() - 1_000),
            receivedAt,
        };
        const results = await Promise.all([
            recordSendGridImmediateSignal(signal, client),
            recordSendGridImmediateSignal(signal, secondClient),
        ]);
        expect(results.filter((result) => result.duplicate)).toHaveLength(1);
        expect(await client.platformProviderSignal.count({ where: { stateId: SENDGRID_PROVIDER_STATE_ID } })).toBe(1);
        expect(await client.platformProviderIncident.count({ where: { stateId: SENDGRID_PROVIDER_STATE_ID } })).toBe(1);

        const state = await client.platformProviderState.findUnique({
            where: { id: SENDGRID_PROVIDER_STATE_ID }, include: { activeIncident: true },
        });
        expect(state).toMatchObject({ senderDisabled: true, activeIncidentId: expect.any(String) });
        await acknowledgeSendGridIncident(state.activeIncidentId, 'admin-real-pg-ack', new Date(), client);
        expect(await client.platformProviderState.findUnique({ where: { id: SENDGRID_PROVIDER_STATE_ID } }))
            .toMatchObject({ senderDisabled: true, activeIncidentId: state.activeIncidentId });

        await recoverSendGridSender(state.activeIncidentId, 'admin-real-pg-recover', new Date(), client);
        expect(await client.platformProviderState.findUnique({ where: { id: SENDGRID_PROVIDER_STATE_ID } }))
            .toMatchObject({ senderDisabled: false, activeIncidentId: null });
    });

    it('serializes the final submission FOR SHARE gate against incident FOR UPDATE', async () => {
        let releaseShare!: () => void;
        const shareHeld = new Promise<void>((resolve) => { releaseShare = resolve; });
        let shareAcquired!: () => void;
        const acquired = new Promise<void>((resolve) => { shareAcquired = resolve; });

        const sharedTransaction = client.$transaction(async (tx: any) => {
            // @neryth/raw-sql-scope -- platform/provider-wide lock contract
            await tx.$queryRawUnsafe(
                'SELECT "id" FROM "platform_provider_states" WHERE "id" = $1 FOR SHARE',
                SENDGRID_PROVIDER_STATE_ID,
            );
            shareAcquired();
            await shareHeld;
        }, { timeout: 10_000 });
        await acquired;

        let writerSettled = false;
        const writer = recordSendGridImmediateSignal({
            signalType: 'MIXED_STREAM', eventIdentityHash: 'q'.repeat(43),
            occurredAt: new Date(), receivedAt: new Date(),
        }, secondClient).finally(() => { writerSettled = true; });
        await new Promise((resolve) => setTimeout(resolve, 100));
        expect(writerSettled).toBe(false);

        releaseShare();
        await sharedTransaction;
        await expect(writer).resolves.toMatchObject({ duplicate: false });
    });
});
