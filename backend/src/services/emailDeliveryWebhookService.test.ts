import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
    EmailDeliveryEventDisposition,
    NotificationDeliveryStatus,
    NotificationOutboxChannel,
    NotificationOutboxStatus,
} from '@prisma/client';
import {
    ingestEmailDeliveryEvent,
    ingestProviderEmailDeliveryEvent,
    type EmailDeliveryWebhookDependencies,
} from './emailDeliveryWebhookService';
import { buildEmailTransportMessageId } from '../config/email';

const occurredAt = '2026-07-17T12:00:00.000Z';
const COMPANY_1 = '11111111-1111-4111-8111-111111111111';
const COMPANY_2 = '22222222-2222-4222-8222-222222222222';
const DELIVERY_TOKEN = `${'A'.repeat(43)}.${'B'.repeat(43)}`;

function payload(overrides: Record<string, unknown> = {}) {
    return {
        version: 1,
        provider: 'provider_a',
        eventId: 'event_1',
        deliveryId: DELIVERY_TOKEN,
        status: 'delivered',
        occurredAt,
        ...overrides,
    };
}

function harness(options: {
    current?: NotificationDeliveryStatus;
    currentAt?: Date;
    outboxStatus?: NotificationOutboxStatus;
    submittedAt?: Date | null;
    submissionStartedAt?: Date | null;
    existing?: any;
    updateCount?: number;
    companyId?: string;
    eventType?: string;
    transportMessageId?: string;
    createdAt?: Date;
    recipientId?: string | null;
} = {}) {
    const companyId = options.companyId ?? COMPANY_1;
    const committedEvents: any[] = [];
    let stagedEvents: any[] | null = null;
    const eventFind = vi.fn().mockResolvedValue(options.existing ?? null);
    const eventCreate = vi.fn().mockImplementation(async (args: any) => {
        stagedEvents?.push(args.data);
        return { id: 'stored_event_1' };
    });
    const outboxFind = vi.fn().mockResolvedValue({
        id: 'delivery_1',
        companyId,
        eventType: options.eventType ?? 'TENANT_ACCESS_INVITATION',
        recipientId: options.recipientId === undefined
            ? '33333333-3333-4333-8333-333333333333'
            : options.recipientId,
        deliveryStatus: options.current ?? NotificationDeliveryStatus.SMTP_ACCEPTED,
        deliveryStatusAt: options.currentAt ?? new Date('2026-07-17T11:00:00.000Z'),
        channel: NotificationOutboxChannel.EMAIL,
        status: options.outboxStatus ?? NotificationOutboxStatus.SENT,
        submittedAt: options.submittedAt === undefined
            ? new Date('2026-07-17T11:00:00.000Z')
            : options.submittedAt,
        submissionStartedAt: options.submissionStartedAt === undefined
            ? new Date('2026-07-17T10:59:00.000Z')
            : options.submissionStartedAt,
        submissionAttemptId: 'attempt-1',
        transportMessageId: options.transportMessageId ?? buildEmailTransportMessageId(DELIVERY_TOKEN),
        createdAt: options.createdAt ?? new Date('2026-07-17T10:00:00.000Z'),
    });
    const outboxUpdate = vi.fn().mockResolvedValue({ count: options.updateCount ?? 1 });
    const userUpdate = vi.fn().mockResolvedValue({ count: 1 });
    const tx = {
        $queryRaw: vi.fn().mockResolvedValue([{ id: 'delivery_1' }]),
        emailDeliveryEvent: { findFirst: eventFind, create: eventCreate },
        notificationOutbox: { findFirst: outboxFind, updateMany: outboxUpdate },
        user: { updateMany: userUpdate },
    };
    const tenantDb = {
        emailDeliveryEvent: { findFirst: eventFind },
        $transaction: vi.fn(async (run: any) => {
            const staged: any[] = [];
            stagedEvents = staged;
            try {
                const result = await run(tx);
                committedEvents.push(...staged);
                return result;
            } finally {
                stagedEvents = null;
            }
        }),
    };
    const deps = {
        resolveCorrelation: vi.fn().mockResolvedValue({ outboxId: 'delivery_1', companyId }),
        getTenantDb: vi.fn().mockReturnValue(tenantDb),
        now: vi.fn().mockReturnValue(new Date('2026-07-17T13:00:00.000Z')),
    };
    return { deps, tenantDb, tx, eventFind, eventCreate, outboxFind, outboxUpdate, userUpdate, committedEvents };
}

describe('email delivery webhook service', () => {
    beforeEach(() => vi.clearAllMocks());

    it('reserves SendGrid events for the native verified and serialized ingress', async () => {
        const h = harness();
        await expect(ingestEmailDeliveryEvent(payload({ provider: 'sendgrid' }), h.deps as any))
            .rejects.toMatchObject({ statusCode: 400, code: 'EMAIL_DELIVERY_PROVIDER_RESERVED' });
        expect(h.deps.resolveCorrelation).not.toHaveBeenCalled();
        expect(h.tenantDb.$transaction).not.toHaveBeenCalled();
    });

    it.each([
        ['delivered', NotificationDeliveryStatus.PROVIDER_DELIVERED],
        ['deferred', NotificationDeliveryStatus.DEFERRED],
        ['bounced', NotificationDeliveryStatus.BOUNCED],
        ['dropped', NotificationDeliveryStatus.DROPPED],
        ['complained', NotificationDeliveryStatus.COMPLAINED],
    ])('normalizes %s and mutates only the tenant-scoped delivery', async (status, normalized) => {
        const h = harness();
        const result = await ingestEmailDeliveryEvent(payload({ status }), h.deps as any);
        expect(result).toEqual({ duplicate: false });
        expect(h.deps.resolveCorrelation).toHaveBeenCalledWith(DELIVERY_TOKEN);
        expect(h.deps.getTenantDb).toHaveBeenCalledWith(COMPANY_1);
        expect(h.tx.$queryRaw).toHaveBeenCalledTimes(2);
        const lockSql = h.tx.$queryRaw.mock.calls.map(([query]: any[]) => query.strings.join(' '));
        expect(lockSql[0]).toContain('FROM "users"');
        expect(lockSql[1]).toContain('FROM "notification_outbox"');
        expect(h.outboxFind).toHaveBeenCalledWith(expect.objectContaining({
            where: {
                id: 'delivery_1', companyId: COMPANY_1,
                channel: NotificationOutboxChannel.EMAIL,
                eventType: 'TENANT_ACCESS_INVITATION',
            },
        }));
        expect(h.outboxUpdate).toHaveBeenLastCalledWith(expect.objectContaining({
            where: expect.objectContaining({
                id: 'delivery_1',
                companyId: COMPANY_1,
                deliveryStatus: NotificationDeliveryStatus.SMTP_ACCEPTED,
                channel: NotificationOutboxChannel.EMAIL,
                status: NotificationOutboxStatus.SENT,
            }),
            data: expect.objectContaining({
                status: NotificationOutboxStatus.SENT,
                deliveryStatus: normalized,
            }),
        }));
        expect(h.eventCreate).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({
                companyId: COMPANY_1,
                outboxId: 'delivery_1',
                normalizedStatus: normalized,
                payloadHash: expect.stringMatching(/^[a-f0-9]{64}$/),
                eventIdHash: expect.stringMatching(/^[a-f0-9]{64}$/),
                disposition: EmailDeliveryEventDisposition.APPLIED,
            }),
        }));
    });

    it('accepts a provider-asserted exact Message-ID and records processed as a same-level no-op ledger event', async () => {
        const transportMessageId = `<${DELIVERY_TOKEN}@invitation.example>`;
        const h = harness({ transportMessageId });
        const result = await ingestProviderEmailDeliveryEvent(payload({ status: 'processed' }), {
            transportMessageId,
            callbackHorizonMs: 180 * 24 * 60 * 60 * 1000,
        }, h.deps as any);
        expect(result).toEqual({ duplicate: false });
        expect(h.eventCreate).toHaveBeenCalledTimes(1);
        expect(h.outboxUpdate).not.toHaveBeenCalled();
    });

    it('holds the provider safety state shared lock through monitored event persistence', async () => {
        const transportMessageId = `<${DELIVERY_TOKEN}@invitation.example>`;
        const h = harness({ transportMessageId });
        await expect(ingestProviderEmailDeliveryEvent(payload({ status: 'processed' }), {
            transportMessageId,
            providerSafetyStateId: 'sendgrid:tenant-access-invitation',
        }, h.deps as any)).resolves.toEqual({ duplicate: false });

        const lockSql = h.tx.$queryRaw.mock.calls.map(([query]: any[]) => query.strings.join(' '));
        expect(lockSql).toHaveLength(3);
        expect(lockSql[0]).toContain('FROM "platform_provider_states"');
        expect(lockSql[0]).toContain('FOR SHARE');
        expect(lockSql[1]).toContain('FROM "users"');
        expect(lockSql[2]).toContain('FROM "notification_outbox"');
        expect(h.eventCreate).toHaveBeenCalledOnce();
        expect(h.tx.$queryRaw.mock.invocationCallOrder[0])
            .toBeLessThan(h.eventCreate.mock.invocationCallOrder[0]);
    });

    it('fails closed when the provider safety-state lock primitive is unavailable', async () => {
        const transportMessageId = `<${DELIVERY_TOKEN}@invitation.example>`;
        const h = harness({ transportMessageId });
        delete (h.tx as any).$queryRaw;

        await expect(ingestProviderEmailDeliveryEvent(payload({ status: 'processed' }), {
            transportMessageId,
            providerSafetyStateId: 'sendgrid:tenant-access-invitation',
        }, h.deps as any)).rejects.toMatchObject({
            statusCode: 503,
            code: 'EMAIL_PROVIDER_SAFETY_STATE_UNAVAILABLE',
            message: 'Email provider safety state is unavailable',
        });
        expect(h.eventCreate).not.toHaveBeenCalled();
    });

    it('fails closed when the provider safety-state row cannot be locked', async () => {
        const transportMessageId = `<${DELIVERY_TOKEN}@invitation.example>`;
        const h = harness({ transportMessageId });
        h.tx.$queryRaw.mockResolvedValueOnce([]);

        await expect(ingestProviderEmailDeliveryEvent(payload({ status: 'processed' }), {
            transportMessageId,
            providerSafetyStateId: 'sendgrid:tenant-access-invitation',
        }, h.deps as any)).rejects.toMatchObject({
            statusCode: 503,
            code: 'EMAIL_PROVIDER_SAFETY_STATE_UNAVAILABLE',
            message: 'Email provider safety state is unavailable',
        });
        expect(h.tx.$queryRaw).toHaveBeenCalledOnce();
        expect(h.eventCreate).not.toHaveBeenCalled();
    });

    it('resolves an ambiguous submission to SMTP_ACCEPTED on processed evidence', async () => {
        const transportMessageId = `<${DELIVERY_TOKEN}@invitation.example>`;
        const h = harness({
            transportMessageId,
            current: NotificationDeliveryStatus.SUBMISSION_UNKNOWN,
            outboxStatus: NotificationOutboxStatus.QUARANTINED,
            submittedAt: null,
        });
        await expect(ingestProviderEmailDeliveryEvent(payload({ status: 'processed' }), {
            transportMessageId,
        }, h.deps as any)).resolves.toEqual({ duplicate: false });
        expect(h.outboxUpdate).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({
                deliveryStatus: NotificationDeliveryStatus.SMTP_ACCEPTED,
                submittedAt: new Date(occurredAt),
            }),
        }));
    });

    it('rejects a provider Message-ID that is not byte-for-byte equal to the durable outbox value', async () => {
        const h = harness({ transportMessageId: `<${DELIVERY_TOKEN}@invitation.example>` });
        await expect(ingestProviderEmailDeliveryEvent(payload(), {
            transportMessageId: `<${DELIVERY_TOKEN}@other.example>`,
        }, h.deps as any)).rejects.toMatchObject({ statusCode: 404, code: 'EMAIL_DELIVERY_NOT_FOUND' });
    });

    it.each([
        ['submittedAt', { submittedAt: new Date('2026-01-01T00:00:00.000Z') }],
        ['submissionStartedAt', {
            submittedAt: null,
            submissionStartedAt: new Date('2026-01-01T00:00:00.000Z'),
            current: NotificationDeliveryStatus.SUBMISSION_UNKNOWN,
            outboxStatus: NotificationOutboxStatus.QUARANTINED,
        }],
        ['createdAt', {
            submittedAt: null,
            submissionStartedAt: null,
            createdAt: new Date('2026-01-01T00:00:00.000Z'),
            current: NotificationDeliveryStatus.SUBMISSION_UNKNOWN,
            outboxStatus: NotificationOutboxStatus.QUARANTINED,
        }],
    ])('accepts the exact 180-day horizon using %s as the callback basis', async (_label, basisOptions) => {
        const basis = new Date('2026-01-01T00:00:00.000Z');
        const transportMessageId = `<${DELIVERY_TOKEN}@invitation.example>`;
        const boundary = new Date(basis.getTime() + 180 * 24 * 60 * 60 * 1000);
        const accepted = harness({ transportMessageId, currentAt: basis, ...basisOptions });
        await expect(ingestProviderEmailDeliveryEvent(payload({ occurredAt: '2026-01-02T00:00:00.000Z' }), {
            transportMessageId, callbackHorizonMs: 180 * 24 * 60 * 60 * 1000,
        }, { ...accepted.deps, now: () => boundary } as any)).resolves.toEqual({ duplicate: false });
    });

    it('permanently rejects one second beyond the 180-day receive-time horizon', async () => {
        const basis = new Date('2026-01-01T00:00:00.000Z');
        const transportMessageId = `<${DELIVERY_TOKEN}@invitation.example>`;
        const rejected = harness({ transportMessageId, submittedAt: basis, currentAt: basis });
        const plusOne = new Date(basis.getTime() + 180 * 24 * 60 * 60 * 1000 + 1000);
        await expect(ingestProviderEmailDeliveryEvent(payload({ occurredAt: '2026-01-02T00:00:00.000Z' }), {
            transportMessageId, callbackHorizonMs: 180 * 24 * 60 * 60 * 1000,
        }, { ...rejected.deps, now: () => plusOne } as any)).resolves.toEqual({ duplicate: false, callbackRejected: true });
        expect(rejected.eventCreate).not.toHaveBeenCalled();
        expect(rejected.outboxUpdate).not.toHaveBeenCalled();
    });

    it('checks the callback horizon before accepting a duplicate invitation complaint', async () => {
        const basis = new Date('2026-01-01T00:00:00.000Z');
        const transportMessageId = `<${DELIVERY_TOKEN}@invitation.example>`;
        const first = harness({ transportMessageId, submittedAt: basis, currentAt: basis });
        await ingestProviderEmailDeliveryEvent(payload({
            status: 'complained',
            occurredAt: '2026-01-02T00:00:00.000Z',
        }), {
            transportMessageId,
        }, first.deps as never);
        const stored = first.eventCreate.mock.calls[0][0].data;
        const replay = harness({
            existing: stored,
            transportMessageId,
            submittedAt: basis,
            currentAt: basis,
        });
        const beyondHorizon = new Date(basis.getTime() + 180 * 24 * 60 * 60 * 1000 + 1000);

        await expect(ingestProviderEmailDeliveryEvent(payload({
            status: 'complained',
            occurredAt: '2026-01-02T00:00:00.000Z',
        }), {
            transportMessageId,
            callbackHorizonMs: 180 * 24 * 60 * 60 * 1000,
            receivedAt: beyondHorizon,
        }, replay.deps as never)).resolves.toEqual({ duplicate: false, callbackRejected: true });
        expect(replay.eventCreate).not.toHaveBeenCalled();
        expect(replay.outboxUpdate).not.toHaveBeenCalled();
        expect(replay.userUpdate).not.toHaveBeenCalled();
    });

    it('checks the durable Message-ID before accepting a duplicate invitation complaint', async () => {
        const transportMessageId = `<${DELIVERY_TOKEN}@invitation.example>`;
        const first = harness({ transportMessageId });
        await ingestProviderEmailDeliveryEvent(payload({ status: 'complained' }), {
            transportMessageId,
        }, first.deps as never);
        const stored = first.eventCreate.mock.calls[0][0].data;
        const replay = harness({ existing: stored, transportMessageId });

        await expect(ingestProviderEmailDeliveryEvent(payload({ status: 'complained' }), {
            transportMessageId: `<${DELIVERY_TOKEN}@other.example>`,
        }, replay.deps as never)).rejects.toMatchObject({
            statusCode: 404,
            code: 'EMAIL_DELIVERY_NOT_FOUND',
        });
        expect(replay.eventCreate).not.toHaveBeenCalled();
        expect(replay.outboxUpdate).not.toHaveBeenCalled();
        expect(replay.userUpdate).not.toHaveBeenCalled();
    });

    it('uses provider request ingress time instead of later database processing time at the horizon', async () => {
        const basis = new Date('2026-01-01T00:00:00.000Z');
        const boundary = new Date(basis.getTime() + 180 * 24 * 60 * 60 * 1000);
        const afterQueueWait = new Date(boundary.getTime() + 1000);
        const transportMessageId = `<${DELIVERY_TOKEN}@invitation.example>`;
        const h = harness({ transportMessageId, submittedAt: basis, currentAt: basis });

        await expect(ingestProviderEmailDeliveryEvent(payload({
            occurredAt: '2026-01-02T00:00:00.000Z',
        }), {
            transportMessageId,
            callbackHorizonMs: 180 * 24 * 60 * 60 * 1000,
            receivedAt: boundary,
        }, { ...h.deps, now: () => afterQueueWait } as any)).resolves.toEqual({ duplicate: false });
        expect(h.eventCreate).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({ receivedAt: boundary }),
        }));
    });

    it('rejects unknown fields before choosing tenant scope', async () => {
        const h = harness();
        await expect(ingestEmailDeliveryEvent(payload({ companyId: COMPANY_2 }), h.deps as any))
            .rejects.toMatchObject({ statusCode: 400, code: 'EMAIL_DELIVERY_PAYLOAD_INVALID' });
        expect(h.deps.resolveCorrelation).not.toHaveBeenCalled();
        expect(h.deps.getTenantDb).not.toHaveBeenCalled();
    });

    it.each([
        { provider: '../unsafe' },
        { eventId: 'a'.repeat(129) },
        { deliveryId: 'bad id' },
        { status: 'opened' },
        { occurredAt: 'not-a-date' },
        { version: 2 },
    ])('rejects malformed or unknown payload %#', async (override) => {
        const h = harness();
        await expect(ingestEmailDeliveryEvent(payload(override), h.deps as any))
            .rejects.toMatchObject({ statusCode: 400, code: 'EMAIL_DELIVERY_PAYLOAD_INVALID' });
    });

    it('rejects an unknown opaque delivery without revealing scope', async () => {
        const h = harness();
        h.deps.resolveCorrelation.mockResolvedValue(null);
        await expect(ingestEmailDeliveryEvent(payload(), h.deps as any))
            .rejects.toMatchObject({ statusCode: 404, code: 'EMAIL_DELIVERY_NOT_FOUND' });
        expect(h.deps.getTenantDb).not.toHaveBeenCalled();
        expect(h.outboxFind).not.toHaveBeenCalled();
    });

    it.each([
        NotificationDeliveryStatus.CONFIRMED,
        NotificationDeliveryStatus.EXPIRED,
        NotificationDeliveryStatus.COMPLAINED,
        NotificationDeliveryStatus.DROPPED,
    ])('protects terminal/regressive state %s', async (current) => {
        const h = harness({ current });
        await expect(ingestEmailDeliveryEvent(payload(), h.deps as any))
            .rejects.toMatchObject({ statusCode: 409, code: 'EMAIL_DELIVERY_TRANSITION_INVALID' });
        expect(h.eventCreate).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({ disposition: EmailDeliveryEventDisposition.REJECTED_TRANSITION }),
        }));
    });

    it('rejects an event older than the current delivery state', async () => {
        const h = harness({ currentAt: new Date('2026-07-17T13:00:00.000Z') });
        await expect(ingestEmailDeliveryEvent(payload(), h.deps as any))
            .rejects.toMatchObject({ statusCode: 409, code: 'EMAIL_DELIVERY_TRANSITION_INVALID' });
    });

    it('rejects provider event timestamps that are too far in the future', async () => {
        const h = harness();
        await expect(ingestEmailDeliveryEvent(payload({
            occurredAt: '2026-07-17T13:05:01.000Z',
        }), h.deps as any)).rejects.toMatchObject({
            statusCode: 400,
            code: 'EMAIL_DELIVERY_PAYLOAD_INVALID',
        });
        expect(h.deps.getTenantDb).not.toHaveBeenCalled();
    });

    it.each([
        { status: NotificationOutboxStatus.PROCESSING },
        { submittedAt: null },
        { channel: NotificationOutboxChannel.IN_APP },
        { deliveryStatus: NotificationDeliveryStatus.QUEUED },
    ])('rejects a callback before a real SMTP submission %# without a ledger row', async (override) => {
        const h = harness();
        h.outboxFind.mockResolvedValueOnce({
            recipientId: '33333333-3333-4333-8333-333333333333',
            eventType: 'TENANT_ACCESS_INVITATION',
        });
        h.outboxFind.mockResolvedValueOnce({
            id: 'delivery_1',
            companyId: COMPANY_1,
            eventType: 'TENANT_ACCESS_INVITATION',
            recipientId: '33333333-3333-4333-8333-333333333333',
            deliveryStatus: NotificationDeliveryStatus.SMTP_ACCEPTED,
            deliveryStatusAt: new Date('2026-07-17T11:00:00.000Z'),
            channel: NotificationOutboxChannel.EMAIL,
            status: NotificationOutboxStatus.SENT,
            submittedAt: new Date('2026-07-17T11:00:00.000Z'),
            submissionAttemptId: 'attempt-1',
            transportMessageId: buildEmailTransportMessageId(DELIVERY_TOKEN),
            ...override,
        });
        await expect(ingestEmailDeliveryEvent(payload(), h.deps as any))
            .rejects.toMatchObject({ statusCode: 503, code: 'EMAIL_DELIVERY_NOT_READY' });
        expect(h.eventCreate).not.toHaveBeenCalled();
        expect(h.outboxUpdate).not.toHaveBeenCalled();
    });

    describe('hard bounce suppression feed', () => {
        const withRecorder = (deps: object, recordHardBounce: EmailDeliveryWebhookDependencies['recordHardBounce']) => (
            { ...deps, recordHardBounce } as unknown as EmailDeliveryWebhookDependencies
        );

        it.each([['bounced', 'BOUNCED'], ['dropped', 'DROPPED']])('records the recipient address once a %s event is applied', async (status, reason) => {
            const h = harness();
            Object.assign(h.tx.user, { findFirst: vi.fn().mockResolvedValue({ email: 'gone@example.test' }) });
            const recordHardBounce = vi.fn().mockResolvedValue(undefined);

            await ingestEmailDeliveryEvent(payload({ status }), withRecorder(h.deps, recordHardBounce));

            expect(recordHardBounce).toHaveBeenCalledTimes(1);
            expect(recordHardBounce).toHaveBeenCalledWith('gone@example.test', reason);
        });

        it('prefers the outbox recipient snapshot over the user row', async () => {
            const h = harness();
            h.outboxFind.mockResolvedValue({ ...(await h.outboxFind()), recipientEmailSnapshot: 'snapshot@example.test' });
            Object.assign(h.tx.user, { findFirst: vi.fn().mockResolvedValue({ email: 'user@example.test' }) });
            const recordHardBounce = vi.fn().mockResolvedValue(undefined);

            await ingestEmailDeliveryEvent(payload({ status: 'bounced' }), withRecorder(h.deps, recordHardBounce));

            expect(recordHardBounce).toHaveBeenCalledWith('snapshot@example.test', 'BOUNCED');
        });

        it.each(['delivered', 'deferred', 'processed'])('never suppresses on a %s event (soft outcomes)', async (status) => {
            const h = harness();
            Object.assign(h.tx.user, { findFirst: vi.fn().mockResolvedValue({ email: 'fine@example.test' }) });
            const recordHardBounce = vi.fn().mockResolvedValue(undefined);

            await ingestEmailDeliveryEvent(payload({ status }), withRecorder(h.deps, recordHardBounce));

            expect(recordHardBounce).not.toHaveBeenCalled();
        });

        it('does not suppress when the transition is not applied', async () => {
            const h = harness({ updateCount: 0 });
            Object.assign(h.tx.user, { findFirst: vi.fn().mockResolvedValue({ email: 'gone@example.test' }) });
            const recordHardBounce = vi.fn().mockResolvedValue(undefined);

            await expect(ingestEmailDeliveryEvent(payload({ status: 'bounced' }), withRecorder(h.deps, recordHardBounce)))
                .rejects.toMatchObject({ code: 'EMAIL_DELIVERY_TRANSITION_INVALID' });

            expect(recordHardBounce).not.toHaveBeenCalled();
        });

        it('still acknowledges the event when the suppression write fails', async () => {
            const h = harness();
            Object.assign(h.tx.user, { findFirst: vi.fn().mockResolvedValue({ email: 'gone@example.test' }) });
            const recordHardBounce = vi.fn().mockRejectedValue(new Error('db down'));

            await expect(ingestEmailDeliveryEvent(payload({ status: 'bounced' }), withRecorder(h.deps, recordHardBounce)))
                .resolves.toEqual({ duplicate: false });
        });
    });

    it('accepts a bounded deferred retry and clears it on a terminal provider event', async () => {
        const h = harness();
        await ingestEmailDeliveryEvent(payload({
            status: 'deferred',
            retryAt: '2026-07-18T12:00:00.000Z',
        }), h.deps as any);
        expect(h.outboxUpdate).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({ providerNextRetryAt: new Date('2026-07-18T12:00:00.000Z') }),
        }));

        const terminal = harness();
        await ingestEmailDeliveryEvent(payload({ status: 'bounced' }), terminal.deps as any);
        expect(terminal.outboxUpdate).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({ providerNextRetryAt: null }),
        }));
    });

    it.each([
        [NotificationOutboxStatus.PROCESSING, NotificationDeliveryStatus.SUBMITTING],
        [NotificationOutboxStatus.QUARANTINED, NotificationDeliveryStatus.SUBMISSION_UNKNOWN],
    ])('reconciles authenticated ambiguous %s/%s once and keeps replay idempotent', async (outboxStatus, current) => {
        const h = harness({ current, outboxStatus, submittedAt: null });
        await expect(ingestEmailDeliveryEvent(payload({ status: 'delivered' }), h.deps as any))
            .resolves.toEqual({ duplicate: false });
        expect(h.outboxUpdate).toHaveBeenLastCalledWith(expect.objectContaining({
            where: expect.objectContaining({
                status: outboxStatus,
                deliveryStatus: current,
            }),
            data: expect.objectContaining({
                status: NotificationOutboxStatus.SENT,
                deliveryStatus: NotificationDeliveryStatus.PROVIDER_DELIVERED,
                submittedAt: new Date(occurredAt),
                lockExpiresAt: null,
                lockToken: null,
            }),
        }));
        const stored = h.eventCreate.mock.calls[0][0].data;
        const replay = harness({ existing: stored, current, outboxStatus, submittedAt: null });
        await expect(ingestEmailDeliveryEvent(payload({ status: 'delivered' }), replay.deps as any))
            .resolves.toEqual({ duplicate: true });
        expect(replay.outboxUpdate).not.toHaveBeenCalled();
    });

    it('accepts sequential delivered then complained events after ambiguous reconciliation', async () => {
        const ambiguous = harness({
            current: NotificationDeliveryStatus.SUBMISSION_UNKNOWN,
            outboxStatus: NotificationOutboxStatus.QUARANTINED,
            submittedAt: null,
        });
        await expect(ingestEmailDeliveryEvent(payload({ status: 'delivered' }), ambiguous.deps as any))
            .resolves.toEqual({ duplicate: false });
        expect(ambiguous.outboxUpdate).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({ submittedAt: new Date(occurredAt) }),
        }));

        const complained = harness({
            current: NotificationDeliveryStatus.PROVIDER_DELIVERED,
            currentAt: new Date(occurredAt),
            submittedAt: new Date(occurredAt),
        });
        await expect(ingestEmailDeliveryEvent(payload({
            eventId: 'event_2',
            status: 'complained',
            occurredAt: '2026-07-17T12:01:00.000Z',
        }), complained.deps as any)).resolves.toEqual({ duplicate: false });
        expect(complained.userUpdate).toHaveBeenCalledTimes(1);
    });

    it('reconciles an allowlisted generic procurement email with the same tenant and recipient locks', async () => {
        const h = harness({
            eventType: 'PURCHASE_ORDER_APPROVAL_REQUIRED',
            current: NotificationDeliveryStatus.SUBMISSION_UNKNOWN,
            outboxStatus: NotificationOutboxStatus.QUARANTINED,
            submittedAt: null,
        });
        await expect(ingestEmailDeliveryEvent(payload(), h.deps as any))
            .resolves.toEqual({ duplicate: false });
        expect(h.outboxUpdate).toHaveBeenLastCalledWith(expect.objectContaining({
            where: expect.objectContaining({
                eventType: 'PURCHASE_ORDER_APPROVAL_REQUIRED',
                companyId: COMPANY_1,
            }),
            data: expect.objectContaining({
                status: NotificationOutboxStatus.SENT,
                deliveryStatus: NotificationDeliveryStatus.PROVIDER_DELIVERED,
                submittedAt: new Date(occurredAt),
            }),
        }));
    });

    it('accepts canonical callbacks for typed security events', async () => {
        for (const eventType of [
            'SECURITY_PASSWORD_RESET',
            'SECURITY_NEW_DEVICE_LOGIN',
            'SECURITY_DEVICE_DELETION_CONFIRMATION',
        ]) {
            const h = harness({ eventType });
            await expect(ingestEmailDeliveryEvent(payload({ eventId: `event_${eventType}` }), h.deps as any))
                .resolves.toEqual({ duplicate: false });
            expect(h.outboxUpdate).toHaveBeenLastCalledWith(expect.objectContaining({
                where: expect.objectContaining({ companyId: COMPANY_1, eventType }),
            }));
        }
    });

    it.each([
        'TENANT_ACCESS_INVITATION',
        'SECURITY_PASSWORD_RESET',
        'SECURITY_DEVICE_DELETION_CONFIRMATION',
        'PURCHASE_ORDER_APPROVAL_REQUIRED',
    ])('reports the exact resolved %s family to native provider ingress', async (eventType) => {
        const transportMessageId = `<${DELIVERY_TOKEN}@invitation.example>`;
        const onResolvedOutboxEventType = vi.fn();
        const h = harness({ eventType, transportMessageId });

        await expect(ingestProviderEmailDeliveryEvent(payload(), {
            transportMessageId,
            allowedOutboxEventTypes: [
                'TENANT_ACCESS_INVITATION',
                'SECURITY_PASSWORD_RESET',
                'SECURITY_DEVICE_DELETION_CONFIRMATION',
                'PURCHASE_ORDER_APPROVAL_REQUIRED',
            ],
            onResolvedOutboxEventType,
        }, h.deps as never)).resolves.toEqual({ duplicate: false });
        expect(onResolvedOutboxEventType).toHaveBeenCalledOnce();
        expect(onResolvedOutboxEventType).toHaveBeenCalledWith(eventType);
    });

    it('keeps an invitation-only provider stream closed to security events', async () => {
        const transportMessageId = `<${DELIVERY_TOKEN}@invitation.example>`;
        const h = harness({ eventType: 'SECURITY_PASSWORD_RESET', transportMessageId });
        await expect(ingestProviderEmailDeliveryEvent(payload(), {
            transportMessageId,
            allowedOutboxEventTypes: ['TENANT_ACCESS_INVITATION'],
        }, h.deps as any)).rejects.toMatchObject({
            statusCode: 404,
            code: 'EMAIL_DELIVERY_NOT_FOUND',
        });
        expect(h.eventCreate).not.toHaveBeenCalled();
    });

    it('rejects an authenticated provider event outside the server-owned stream policy', async () => {
        const transportMessageId = `<${DELIVERY_TOKEN}@invitation.example>`;
        const h = harness({
            eventType: 'PURCHASE_ORDER_APPROVAL_REQUIRED',
            transportMessageId,
        });

        const onMixedStreamViolation = vi.fn().mockResolvedValue(undefined);
        await expect(ingestProviderEmailDeliveryEvent(payload(), {
            transportMessageId,
            allowedOutboxEventTypes: ['TENANT_ACCESS_INVITATION'],
            onMixedStreamViolation,
        }, h.deps as any)).rejects.toMatchObject({
            statusCode: 404,
            code: 'EMAIL_DELIVERY_NOT_FOUND',
        });
        expect(onMixedStreamViolation).toHaveBeenCalledOnce();
        expect(h.tx.$queryRaw).not.toHaveBeenCalled();
        expect(h.eventCreate).not.toHaveBeenCalled();
        expect(h.outboxUpdate).not.toHaveBeenCalled();
    });

    it('signals a mixed stream even when the disallowed outbox candidate has no recipient', async () => {
        const transportMessageId = `<${DELIVERY_TOKEN}@invitation.example>`;
        const h = harness({
            eventType: 'PURCHASE_ORDER_APPROVAL_REQUIRED',
            recipientId: null,
            transportMessageId,
        });
        const onMixedStreamViolation = vi.fn().mockResolvedValue(undefined);
        await expect(ingestProviderEmailDeliveryEvent(payload(), {
            transportMessageId,
            allowedOutboxEventTypes: ['TENANT_ACCESS_INVITATION'],
            onMixedStreamViolation,
        }, h.deps as any)).rejects.toMatchObject({
            statusCode: 404,
            code: 'EMAIL_DELIVERY_NOT_FOUND',
        });
        expect(onMixedStreamViolation).toHaveBeenCalledOnce();
        expect(h.eventCreate).not.toHaveBeenCalled();
    });

    it('rejects an unknown generic email event before writing the provider ledger', async () => {
        const h = harness({ eventType: 'UNKNOWN_EMAIL_EVENT' });
        await expect(ingestEmailDeliveryEvent(payload(), h.deps as any))
            .rejects.toMatchObject({ statusCode: 404, code: 'EMAIL_DELIVERY_NOT_FOUND' });
        expect(h.eventCreate).not.toHaveBeenCalled();
        expect(h.outboxUpdate).not.toHaveBeenCalled();
    });

    it('durably suppresses the recipient and cancels only unsent sibling invitations after a complaint', async () => {
        const h = harness({ current: NotificationDeliveryStatus.PROVIDER_DELIVERED });
        await ingestEmailDeliveryEvent(payload({ status: 'complained' }), h.deps as any);
        expect(h.userUpdate).toHaveBeenCalledWith({
            where: {
                id: expect.any(String),
                companyId: COMPANY_1,
                OR: [
                    { emailDeliveryComplaintAt: null },
                    { emailDeliveryComplaintAt: { lt: new Date(occurredAt) } },
                ],
            },
            data: { emailDeliveryComplaintAt: new Date(occurredAt) },
        });
        expect(h.outboxUpdate).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({
                companyId: COMPANY_1,
                status: { in: [
                    NotificationOutboxStatus.PENDING,
                    NotificationOutboxStatus.PROCESSING,
                    NotificationOutboxStatus.QUARANTINED,
                ] },
                id: { not: 'delivery_1' },
            }),
            data: expect.objectContaining({
                status: NotificationOutboxStatus.DEAD_LETTER,
                deliveryStatus: NotificationDeliveryStatus.DROPPED,
                deliveryStatusAt: new Date('2026-07-17T13:00:00.000Z'),
                processedAt: new Date('2026-07-17T13:00:00.000Z'),
                lockExpiresAt: null,
                lockToken: null,
                lastError: 'EMAIL_COMPLAINT_SUPPRESSED',
            }),
        }));
    });

    it.each([
        '2026-07-17T11:59:59.000Z',
        '2026-07-25T12:00:00.000Z',
    ])('rejects an unbounded deferred retry timestamp %s', async (retryAt) => {
        const h = harness();
        await expect(ingestEmailDeliveryEvent(payload({ status: 'deferred', retryAt }), h.deps as any))
            .rejects.toMatchObject({ statusCode: 400, code: 'EMAIL_DELIVERY_PAYLOAD_INVALID' });
    });

    it('returns duplicate for the same provider event and normalized content', async () => {
        const h = harness();
        await ingestEmailDeliveryEvent(payload(), h.deps as any);
        const stored = h.eventCreate.mock.calls[0][0].data;
        const replay = harness({ existing: stored });
        const result = await ingestEmailDeliveryEvent(payload(), replay.deps as any);
        expect(result).toEqual({ duplicate: true });
        expect(replay.outboxUpdate).not.toHaveBeenCalled();
        expect(replay.eventCreate).not.toHaveBeenCalled();
    });

    it('allows the same provider event identifier independently in two tenants', async () => {
        const companyA = harness();
        const companyB = harness({ companyId: COMPANY_2 });
        companyB.deps.resolveCorrelation.mockResolvedValue({ outboxId: 'delivery_1', companyId: COMPANY_2 });
        companyB.outboxFind.mockResolvedValue({
            id: 'delivery_1', companyId: COMPANY_2, eventType: 'TENANT_ACCESS_INVITATION',
            recipientId: '44444444-4444-4444-8444-444444444444',
            deliveryStatus: NotificationDeliveryStatus.SMTP_ACCEPTED,
            deliveryStatusAt: new Date('2026-07-17T11:00:00.000Z'),
            channel: NotificationOutboxChannel.EMAIL, status: NotificationOutboxStatus.SENT,
            submittedAt: new Date('2026-07-17T11:00:00.000Z'),
            submissionAttemptId: 'attempt-1',
            transportMessageId: buildEmailTransportMessageId(DELIVERY_TOKEN),
        });

        await expect(ingestEmailDeliveryEvent(payload(), companyA.deps as any)).resolves.toEqual({ duplicate: false });
        await expect(ingestEmailDeliveryEvent(payload(), companyB.deps as any)).resolves.toEqual({ duplicate: false });
        expect(companyA.committedEvents[0].eventIdHash).not.toBe(companyB.committedEvents[0].eventIdHash);
        expect(companyA.committedEvents[0].companyId).toBe(COMPANY_1);
        expect(companyB.committedEvents[0].companyId).toBe(COMPANY_2);
    });

    it('rejects the same provider event id with different normalized content', async () => {
        const h = harness({ existing: {
            provider: 'provider_a',
            eventIdHash: 'different-event-hash',
            outboxId: 'delivery_1',
            normalizedStatus: NotificationDeliveryStatus.BOUNCED,
            occurredAt: new Date(occurredAt),
            retryAt: null,
            payloadHash: 'different',
        } });
        await expect(ingestEmailDeliveryEvent(payload(), h.deps as any))
            .rejects.toMatchObject({ statusCode: 409, code: 'EMAIL_DELIVERY_EVENT_CONFLICT' });
    });

    it('recovers a concurrent duplicate unique race as idempotent', async () => {
        const first = harness();
        await ingestEmailDeliveryEvent(payload(), first.deps as any);
        const stored = first.eventCreate.mock.calls[0][0].data;

        const raced = harness();
        raced.eventCreate.mockRejectedValue(Object.assign(new Error('unique'), { code: 'P2002' }));
        raced.eventFind.mockResolvedValueOnce(null).mockResolvedValueOnce(stored);
        await expect(ingestEmailDeliveryEvent(payload(), raced.deps as any))
            .resolves.toEqual({ duplicate: true });
    });

    it('rolls back/rejects when a concurrent state update wins', async () => {
        const h = harness({ updateCount: 0 });
        await expect(ingestEmailDeliveryEvent(payload(), h.deps as any))
            .rejects.toMatchObject({ statusCode: 409, code: 'EMAIL_DELIVERY_TRANSITION_INVALID' });
        expect(h.committedEvents).toEqual([]);
        expect(h.outboxUpdate).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({
                channel: NotificationOutboxChannel.EMAIL,
                status: NotificationOutboxStatus.SENT,
            }),
        }));
    });

    it('persists only the normalized allowlist, never raw payload, headers, email, body, token, or provider response', async () => {
        const h = harness();
        await ingestEmailDeliveryEvent(payload(), h.deps as any);
        const data = h.eventCreate.mock.calls[0][0].data;
        expect(Object.keys(data).sort()).toEqual([
            'companyId', 'disposition', 'eventIdHash', 'normalizedStatus', 'occurredAt',
            'outboxId', 'payloadHash', 'provider', 'receivedAt', 'retryAt',
        ].sort());
        expect(JSON.stringify(data)).not.toContain('event_1');
        expect(JSON.stringify(data)).not.toContain('@');
        expect(JSON.stringify(data)).not.toContain('token');
        expect(JSON.stringify(data)).not.toContain('message');
    });
});
