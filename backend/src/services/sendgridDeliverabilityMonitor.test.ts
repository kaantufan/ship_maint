import { describe, expect, it, vi } from 'vitest';
import {
    acknowledgeSendGridIncident,
    evaluateSendGridHealth,
    isSendGridInvitationSenderDisabled,
    isSendGridInvitationSenderDisabledForSubmission,
    recordSendGridImmediateSignal,
    recoverSendGridSender,
    runSendGridDailyEscalation,
    runSendGridDeliverabilityMonitor,
    SENDGRID_BACKUP_ROUTE_ROLE_ID,
    SENDGRID_MONITOR_MAX_STALENESS_MS,
    SENDGRID_MONITOR_WINDOWS_MS,
    SENDGRID_PRIMARY_ROUTE_ROLE_ID,
    SENDGRID_PROVIDER_STATE_ID,
} from './sendgridDeliverabilityMonitor';

const NOW = new Date('2026-07-20T12:00:00.000Z');

describe('SendGrid deliverability health evaluation', () => {
    it('observes all recognized transactional streams while invitation thresholds stay isolated', () => {
        const result = evaluateSendGridHealth(NOW, [
            { status: 'BOUNCED', eventType: 'SECURITY_PASSWORD_RESET', occurredAt: new Date(NOW.getTime() - 1) },
            { status: 'DROPPED', eventType: 'PURCHASE_ORDER_APPROVAL_REQUIRED', occurredAt: new Date(NOW.getTime() - 2) },
            { status: 'PROVIDER_DELIVERED', eventType: 'TENANT_ACCESS_INVITATION', occurredAt: new Date(NOW.getTime() - 3) },
        ]);

        expect(result.triggers).toEqual([]);
        expect(result.metrics).toMatchObject({
            transactionalEvents24h: 3,
            transactionalDelivered24h: 1,
            transactionalBounced24h: 1,
            transactionalDropped24h: 1,
            invitationEvents24h: 1,
            securityEvents24h: 1,
            procurementEvents24h: 1,
        });
    });
    it('uses exact half-open UTC windows and one frozen run time', () => {
        const result = evaluateSendGridHealth(NOW, [
            { status: 'BOUNCED', occurredAt: new Date(NOW.getTime() - SENDGRID_MONITOR_WINDOWS_MS.HOUR) },
            { status: 'BOUNCED', occurredAt: new Date(NOW.getTime() - SENDGRID_MONITOR_WINDOWS_MS.HOUR + 1) },
            { status: 'BOUNCED', occurredAt: new Date(NOW.getTime() - 1) },
            { status: 'BOUNCED', occurredAt: new Date(NOW.getTime()) },
        ]);

        expect(result.metrics.hardBounces1h).toBe(3);
        expect(result.triggers).toContain('HARD_BOUNCE_COUNT_1H');
        expect(result.windowEnd).toEqual(NOW);
    });

    it('uses max(processed, 1) when events exist with a zero processed denominator', () => {
        const empty = evaluateSendGridHealth(NOW, []);
        expect(empty.metrics.processed24h).toBe(0);
        expect(empty.metrics.bounceRate24h).toBe(0);
        expect(empty.metrics.deferredDroppedRate15m).toBe(0);
        expect(empty.triggers).toEqual([]);

        const bounceWithoutProcessed = evaluateSendGridHealth(NOW, [
            { status: 'BOUNCED', occurredAt: new Date(NOW.getTime() - 1) },
        ]);
        expect(bounceWithoutProcessed.metrics.processed24h).toBe(0);
        expect(bounceWithoutProcessed.metrics.bounceRate24h).toBe(1);
        expect(bounceWithoutProcessed.triggers).toContain('BOUNCE_RATE_24H');

        const deferredWithoutProcessed = evaluateSendGridHealth(NOW, [
            { status: 'DEFERRED', occurredAt: new Date(NOW.getTime() - 1) },
        ]);
        expect(deferredWithoutProcessed.metrics.processed15m).toBe(0);
        expect(deferredWithoutProcessed.metrics.deferredDroppedRate15m).toBe(1);
        expect(deferredWithoutProcessed.triggers).toContain('DEFERRED_DROPPED_RATE_15M');
    });

    it('does not trigger below thresholds and triggers every exact threshold', () => {
        const twoHardBounces = evaluateSendGridHealth(NOW, Array.from({ length: 2 }, (_, index) => ({
            status: 'BOUNCED' as const,
            occurredAt: new Date(NOW.getTime() - 1_000 - index),
        })));
        expect(twoHardBounces.triggers).not.toContain('HARD_BOUNCE_COUNT_1H');

        const hardBounces = evaluateSendGridHealth(NOW, Array.from({ length: 3 }, (_, index) => ({
            status: 'BOUNCED' as const,
            occurredAt: new Date(NOW.getTime() - 1_000 - index),
        })));
        expect(hardBounces.triggers).toContain('HARD_BOUNCE_COUNT_1H');

        const bounceRate = evaluateSendGridHealth(NOW, [
            ...Array.from({ length: 20 }, (_, index) => ({ status: 'SMTP_ACCEPTED' as const, occurredAt: new Date(NOW.getTime() - 2_000 - index) })),
            { status: 'BOUNCED' as const, occurredAt: new Date(NOW.getTime() - 1_000) },
        ]);
        expect(bounceRate.metrics.bounceRate24h).toBe(0.05);
        expect(bounceRate.triggers).toContain('BOUNCE_RATE_24H');

        const deferralRate = evaluateSendGridHealth(NOW, [
            ...Array.from({ length: 20 }, (_, index) => ({ status: 'SMTP_ACCEPTED' as const, occurredAt: new Date(NOW.getTime() - 2_000 - index) })),
            { status: 'DEFERRED' as const, occurredAt: new Date(NOW.getTime() - 1_000) },
        ]);
        expect(deferralRate.metrics.deferredDroppedRate15m).toBe(0.05);
        expect(deferralRate.triggers).toContain('DEFERRED_DROPPED_RATE_15M');
    });

    it('includes exact lower bounds and excludes exact upper bounds for every rate window', () => {
        const result = evaluateSendGridHealth(NOW, [
            { status: 'BOUNCED', occurredAt: new Date(NOW.getTime() - SENDGRID_MONITOR_WINDOWS_MS.DAY) },
            { status: 'SMTP_ACCEPTED', occurredAt: new Date(NOW.getTime() - SENDGRID_MONITOR_WINDOWS_MS.DAY) },
            { status: 'DEFERRED', occurredAt: new Date(NOW.getTime() - SENDGRID_MONITOR_WINDOWS_MS.FIFTEEN_MINUTES) },
            { status: 'SMTP_ACCEPTED', occurredAt: new Date(NOW.getTime() - SENDGRID_MONITOR_WINDOWS_MS.FIFTEEN_MINUTES) },
            { status: 'BOUNCED', occurredAt: NOW },
            { status: 'SMTP_ACCEPTED', occurredAt: NOW },
            { status: 'DROPPED', occurredAt: NOW },
        ]);

        expect(result.metrics.bounces24h).toBe(1);
        expect(result.metrics.processed24h).toBe(2);
        expect(result.metrics.deferredDropped15m).toBe(1);
        expect(result.metrics.processed15m).toBe(1);
    });
});

function durableHarness(events: Array<{ normalizedStatus: string; occurredAt: Date; outbox?: { eventType: string } }> = []) {
    let state: any = {
        id: SENDGRID_PROVIDER_STATE_ID,
        senderDisabled: false,
        monitorReady: true,
        activeIncidentId: null,
        lastMonitorAt: null,
        lastDailyEscalationAt: null,
    };
    let incident: any = null;
    const signals = new Map<string, any>();
    const tx = {
        $queryRaw: vi.fn().mockResolvedValue([{ id: SENDGRID_PROVIDER_STATE_ID }]),
        emailDeliveryEvent: { findMany: vi.fn().mockResolvedValue(events) },
        platformProviderState: {
            findUnique: vi.fn(async () => ({ ...state })),
            update: vi.fn(async ({ data }: any) => { state = { ...state, ...data }; return { ...state }; }),
        },
        platformProviderIncident: {
            findFirst: vi.fn(async () => incident ? { ...incident } : null),
            findUnique: vi.fn(async () => incident ? { ...incident } : null),
            create: vi.fn(async ({ data }: any) => {
                incident = { id: 'incident-1', ...data };
                return { ...incident };
            }),
            update: vi.fn(async ({ data }: any) => {
                incident = { ...incident, ...data };
                return { ...incident };
            }),
        },
        platformProviderSignal: {
            findUnique: vi.fn(async ({ where }: any) => {
                const key = where.stateId_signalType_eventIdentityHash;
                return signals.get(`${key.signalType}:${key.eventIdentityHash}`) ?? null;
            }),
            create: vi.fn(async ({ data }: any) => {
                signals.set(`${data.signalType}:${data.eventIdentityHash}`, data);
                return data;
            }),
        },
    };
    const db = {
        emailDeliveryEvent: tx.emailDeliveryEvent,
        platformProviderState: tx.platformProviderState,
        $transaction: vi.fn(async (run: any) => run(tx)),
    };
    return {
        db: db as any,
        tx,
        get state() { return state; },
        get incident() { return incident; },
        signals,
    };
}

describe('SendGrid durable provider incident lifecycle', () => {
    it('opens one routed P1, disables the sender, merges metrics, and deduplicates repeated runs', async () => {
        const h = durableHarness(Array.from({ length: 3 }, (_, index) => ({
            normalizedStatus: 'BOUNCED',
            occurredAt: new Date(NOW.getTime() - 1_000 - index),
            outbox: { eventType: 'TENANT_ACCESS_INVITATION' },
        })));
        await runSendGridDeliverabilityMonitor(NOW, h.db);
        expect(h.db.emailDeliveryEvent.findMany).toHaveBeenCalledWith({
            where: {
                provider: 'sendgrid',
                outbox: { eventType: { in: expect.arrayContaining([
                    'TENANT_ACCESS_INVITATION',
                    'SECURITY_PASSWORD_RESET',
                    'SECURITY_DEVICE_DELETION_CONFIRMATION',
                    'PURCHASE_ORDER_APPROVAL_REQUIRED',
                ]) } },
                occurredAt: {
                    gte: new Date(NOW.getTime() - SENDGRID_MONITOR_WINDOWS_MS.DAY),
                    lt: NOW,
                },
            },
            select: { normalizedStatus: true, occurredAt: true, outbox: { select: { eventType: true } } },
        });
        expect(h.tx.platformProviderIncident.create).toHaveBeenCalledOnce();
        expect(h.incident).toMatchObject({
            severity: 'P1',
            primaryRouteRoleId: SENDGRID_PRIMARY_ROUTE_ROLE_ID,
            backupRouteRoleId: SENDGRID_BACKUP_ROUTE_ROLE_ID,
            escalationStage: 1,
            triggerCodes: expect.arrayContaining(['HARD_BOUNCE_COUNT_1H', 'BOUNCE_RATE_24H']),
        });
        expect(h.state).toMatchObject({ senderDisabled: true, activeIncidentId: 'incident-1' });

        await recordSendGridImmediateSignal({
            signalType: 'SPAM_REPORT', eventIdentityHash: 'h'.repeat(43),
            occurredAt: new Date(NOW.getTime() - 500), receivedAt: NOW,
        }, h.db);
        expect(h.incident.metrics).toMatchObject({ hardBounces1h: 3, immediateSignalCount: 1 });
        await runSendGridDeliverabilityMonitor(new Date(NOW.getTime() + 1), h.db);
        expect(h.tx.platformProviderIncident.create).toHaveBeenCalledOnce();
        expect(h.incident.metrics).toMatchObject({ hardBounces1h: 3, immediateSignalCount: 1 });
    });

    it('enables only a healthy never-monitored bootstrap state', async () => {
        const bootstrap = durableHarness();
        (bootstrap.state as any).senderDisabled = true;
        (bootstrap.state as any).monitorReady = false;
        await runSendGridDeliverabilityMonitor(NOW, bootstrap.db);
        expect(bootstrap.state).toMatchObject({ senderDisabled: false, lastMonitorAt: NOW });

        const established = durableHarness();
        (established.state as any).senderDisabled = true;
        (established.state as any).lastMonitorAt = new Date(NOW.getTime() - 1);
        await runSendGridDeliverabilityMonitor(NOW, established.db);
        expect(established.state.senderDisabled).toBe(true);
    });

    it('deduplicates immediate signals by hash and stores only aggregate-safe fields', async () => {
        const h = durableHarness();
        const input = {
            signalType: 'MIXED_STREAM' as const,
            eventIdentityHash: 'm'.repeat(43),
            occurredAt: new Date(NOW.getTime() - 1),
            receivedAt: NOW,
        };
        await expect(recordSendGridImmediateSignal(input, h.db)).resolves.toMatchObject({ duplicate: false });
        await expect(recordSendGridImmediateSignal(input, h.db)).resolves.toMatchObject({ duplicate: true });
        expect(h.tx.platformProviderSignal.create).toHaveBeenCalledOnce();
        expect(h.tx.platformProviderSignal.create).toHaveBeenCalledWith({
            data: { stateId: SENDGRID_PROVIDER_STATE_ID, ...input },
        });
        expect(h.incident.metrics.immediateSignalCount).toBe(1);
    });

    it('acknowledges without enabling and requires a separate safe recovery operation', async () => {
        const h = durableHarness();
        await recordSendGridImmediateSignal({
            signalType: 'SPAM_REPORT', eventIdentityHash: 's'.repeat(43),
            occurredAt: new Date('2026-07-20T09:59:00.000Z'),
            receivedAt: new Date('2026-07-20T10:00:00.000Z'),
        }, h.db);
        await expect(recoverSendGridSender('incident-1', 'admin-1', new Date('2026-07-20T11:00:00.000Z'), h.db))
            .rejects.toMatchObject({ code: 'PROVIDER_INCIDENT_ACK_REQUIRED' });

        await acknowledgeSendGridIncident('incident-1', 'admin-1', new Date('2026-07-20T11:00:00.000Z'), h.db);
        expect(h.incident).toMatchObject({ status: 'ACKNOWLEDGED', acknowledgedBy: 'admin-1' });
        expect(h.state.senderDisabled).toBe(true);

        await recoverSendGridSender('incident-1', 'admin-2', new Date('2026-07-20T12:00:00.000Z'), h.db);
        expect(h.incident).toMatchObject({ status: 'RECOVERED', recoveredBy: 'admin-2' });
        expect(h.state).toMatchObject({ senderDisabled: false, activeIncidentId: null });
    });

    it('invalidates acknowledgement when a new immediate P1 signal arrives', async () => {
        const h = durableHarness();
        await recordSendGridImmediateSignal({
            signalType: 'SPAM_REPORT', eventIdentityHash: 'u'.repeat(43),
            occurredAt: new Date('2026-07-20T09:59:00.000Z'),
            receivedAt: new Date('2026-07-20T10:00:00.000Z'),
        }, h.db);
        await acknowledgeSendGridIncident(
            'incident-1',
            'admin-1',
            new Date('2026-07-20T11:00:00.000Z'),
            h.db,
        );

        await recordSendGridImmediateSignal({
            signalType: 'MIXED_STREAM', eventIdentityHash: 'v'.repeat(43),
            occurredAt: new Date('2026-07-20T11:29:00.000Z'),
            receivedAt: new Date('2026-07-20T11:30:00.000Z'),
        }, h.db);
        expect(h.incident).toMatchObject({
            status: 'ACTIVE',
            acknowledgedAt: null,
            acknowledgedBy: null,
            triggerCodes: expect.arrayContaining(['SPAM_REPORT', 'MIXED_STREAM']),
        });
        expect(h.state.senderDisabled).toBe(true);

        await expect(recoverSendGridSender(
            'incident-1',
            'admin-1',
            new Date('2026-07-20T12:00:00.000Z'),
            h.db,
        )).rejects.toMatchObject({ code: 'PROVIDER_INCIDENT_ACK_REQUIRED' });
        expect(h.state.senderDisabled).toBe(true);

        await acknowledgeSendGridIncident(
            'incident-1',
            'admin-2',
            new Date('2026-07-20T12:30:00.000Z'),
            h.db,
        );
        await recoverSendGridSender(
            'incident-1',
            'admin-2',
            new Date('2026-07-20T13:00:00.000Z'),
            h.db,
        );
        expect(h.state).toMatchObject({ senderDisabled: false, activeIncidentId: null });
    });

    it('rejects recovery when thresholds remain breached or a trigger races the operation', async () => {
        const breached = durableHarness([{ normalizedStatus: 'BOUNCED', occurredAt: new Date(NOW.getTime() - 1) }]);
        await recordSendGridImmediateSignal({
            signalType: 'SPAM_REPORT', eventIdentityHash: 'b'.repeat(43),
            occurredAt: new Date(NOW.getTime() - 10_000), receivedAt: new Date(NOW.getTime() - 5_000),
        }, breached.db);
        await acknowledgeSendGridIncident('incident-1', 'admin-1', new Date(NOW.getTime() - 1_000), breached.db);
        await expect(recoverSendGridSender('incident-1', 'admin-1', NOW, breached.db))
            .rejects.toMatchObject({ code: 'PROVIDER_RECOVERY_UNSAFE' });

        const raced = durableHarness();
        await recordSendGridImmediateSignal({
            signalType: 'SPAM_REPORT', eventIdentityHash: 'r'.repeat(43), occurredAt: NOW, receivedAt: NOW,
        }, raced.db);
        await acknowledgeSendGridIncident('incident-1', 'admin-1', NOW, raced.db);
        await expect(recoverSendGridSender('incident-1', 'admin-1', NOW, raced.db))
            .rejects.toMatchObject({ code: 'PROVIDER_RECOVERY_RACED' });
        expect(raced.state.senderDisabled).toBe(true);
    });

    it('durably escalates only an unacknowledged active incident on the daily job', async () => {
        const h = durableHarness();
        await recordSendGridImmediateSignal({
            signalType: 'MIXED_STREAM', eventIdentityHash: 'd'.repeat(43),
            occurredAt: new Date(NOW.getTime() - 1), receivedAt: NOW,
        }, h.db);
        await runSendGridDailyEscalation(new Date(NOW.getTime() + 1), h.db);
        expect(h.incident).toMatchObject({ escalationStage: 2, escalatedAt: new Date(NOW.getTime() + 1) });
        expect(h.state.lastDailyEscalationAt).toEqual(new Date(NOW.getTime() + 1));

        await acknowledgeSendGridIncident('incident-1', 'admin-1', new Date(NOW.getTime() + 2), h.db);
        const updateCount = h.tx.platformProviderIncident.update.mock.calls.length;
        await runSendGridDailyEscalation(new Date(NOW.getTime() + 3), h.db);
        expect(h.tx.platformProviderIncident.update).toHaveBeenCalledTimes(updateCount);
    });

    it('fails sender state closed for missing rows and database errors', async () => {
        await expect(isSendGridInvitationSenderDisabled({
            platformProviderState: { findUnique: vi.fn().mockResolvedValue(null) },
        } as any)).resolves.toBe(true);
        await expect(isSendGridInvitationSenderDisabled({
            platformProviderState: { findUnique: vi.fn().mockRejectedValue(new Error('db unavailable')) },
        } as any)).resolves.toBe(true);
        await expect(isSendGridInvitationSenderDisabled({
            platformProviderState: { findUnique: vi.fn().mockResolvedValue({
                senderDisabled: false, monitorReady: false, activeIncidentId: null, lastMonitorAt: new Date(),
            }) },
        } as any)).resolves.toBe(true);
        await expect(isSendGridInvitationSenderDisabled({
            platformProviderState: { findUnique: vi.fn().mockResolvedValue({
                senderDisabled: false,
                monitorReady: true,
                activeIncidentId: null,
                lastMonitorAt: new Date(Date.now() - SENDGRID_MONITOR_MAX_STALENESS_MS - 1),
            }) },
        } as any)).resolves.toBe(true);
        await expect(isSendGridInvitationSenderDisabled({
            platformProviderState: { findUnique: vi.fn().mockResolvedValue({
                senderDisabled: false, monitorReady: true, activeIncidentId: null, lastMonitorAt: new Date(),
            }) },
        } as any)).resolves.toBe(false);

        const submissionDb = { $queryRaw: vi.fn().mockResolvedValue([{
            senderDisabled: false, monitorReady: true, activeIncidentId: null, lastMonitorAt: NOW,
        }]) };
        await expect(isSendGridInvitationSenderDisabledForSubmission(submissionDb, NOW)).resolves.toBe(false);
        expect(submissionDb.$queryRaw.mock.calls[0][0].strings.join(' ')).toContain('FOR SHARE');
        await expect(isSendGridInvitationSenderDisabledForSubmission({
            $queryRaw: vi.fn().mockResolvedValue([]),
        })).resolves.toBe(true);
        await expect(isSendGridInvitationSenderDisabledForSubmission({
            $queryRaw: vi.fn().mockRejectedValue(new Error('db unavailable')),
        }, NOW)).resolves.toBe(true);
        await expect(isSendGridInvitationSenderDisabledForSubmission({
            $queryRaw: vi.fn().mockResolvedValue([{
                senderDisabled: false,
                monitorReady: true,
                activeIncidentId: null,
                lastMonitorAt: new Date(NOW.getTime() - SENDGRID_MONITOR_MAX_STALENESS_MS - 1),
            }]),
        }, NOW)).resolves.toBe(true);
    });

    it('rejects invalid frozen times at every async entrypoint', async () => {
        const invalid = new Date('invalid');
        const h = durableHarness();
        await expect(runSendGridDeliverabilityMonitor(invalid, h.db)).rejects.toThrow('SENDGRID_MONITOR_NOW_INVALID');
        await expect(runSendGridDailyEscalation(invalid, h.db)).rejects.toThrow('SENDGRID_MONITOR_NOW_INVALID');
        await expect(acknowledgeSendGridIncident('incident-1', 'admin-1', invalid, h.db)).rejects.toThrow('SENDGRID_MONITOR_NOW_INVALID');
        await expect(recoverSendGridSender('incident-1', 'admin-1', invalid, h.db)).rejects.toThrow('SENDGRID_MONITOR_NOW_INVALID');
    });
});
