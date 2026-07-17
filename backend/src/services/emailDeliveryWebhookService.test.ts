import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
    EmailDeliveryEventDisposition,
    NotificationDeliveryStatus,
    NotificationOutboxChannel,
    NotificationOutboxStatus,
} from '@prisma/client';
import { ingestEmailDeliveryEvent } from './emailDeliveryWebhookService';

const occurredAt = '2026-07-17T12:00:00.000Z';

function payload(overrides: Record<string, unknown> = {}) {
    return {
        version: 1,
        provider: 'provider_a',
        eventId: 'event_1',
        deliveryId: 'delivery_1',
        status: 'delivered',
        occurredAt,
        ...overrides,
    };
}

function harness(options: {
    current?: NotificationDeliveryStatus;
    currentAt?: Date;
    existing?: any;
    updateCount?: number;
} = {}) {
    const committedEvents: any[] = [];
    let stagedEvents: any[] | null = null;
    const eventFind = vi.fn().mockResolvedValue(options.existing ?? null);
    const eventCreate = vi.fn().mockImplementation(async (args: any) => {
        stagedEvents?.push(args.data);
        return { id: 'stored_event_1' };
    });
    const outboxFind = vi.fn().mockResolvedValue({
        id: 'delivery_1',
        companyId: 'company_1',
        eventType: 'TENANT_ACCESS_INVITATION',
        deliveryStatus: options.current ?? NotificationDeliveryStatus.SMTP_ACCEPTED,
        deliveryStatusAt: options.currentAt ?? new Date('2026-07-17T11:00:00.000Z'),
        channel: NotificationOutboxChannel.EMAIL,
        status: NotificationOutboxStatus.SENT,
        submittedAt: new Date('2026-07-17T11:00:00.000Z'),
    });
    const outboxUpdate = vi.fn().mockResolvedValue({ count: options.updateCount ?? 1 });
    const tx = {
        $queryRaw: vi.fn().mockResolvedValue([{ id: 'delivery_1' }]),
        emailDeliveryEvent: { findFirst: eventFind, create: eventCreate },
        notificationOutbox: { findFirst: outboxFind, updateMany: outboxUpdate },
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
        resolveCorrelation: vi.fn().mockResolvedValue({ outboxId: 'delivery_1', companyId: 'company_1' }),
        getTenantDb: vi.fn().mockReturnValue(tenantDb),
        now: vi.fn().mockReturnValue(new Date('2026-07-17T13:00:00.000Z')),
    };
    return { deps, tenantDb, tx, eventFind, eventCreate, outboxFind, outboxUpdate, committedEvents };
}

describe('email delivery webhook service', () => {
    beforeEach(() => vi.clearAllMocks());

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
        expect(h.deps.resolveCorrelation).toHaveBeenCalledWith('delivery_1');
        expect(h.deps.getTenantDb).toHaveBeenCalledWith('company_1');
        expect(h.tx.$queryRaw).toHaveBeenCalledOnce();
        expect(h.outboxFind).toHaveBeenCalledWith(expect.objectContaining({
            where: {
                id: 'delivery_1', companyId: 'company_1',
                channel: NotificationOutboxChannel.EMAIL,
                eventType: 'TENANT_ACCESS_INVITATION',
            },
        }));
        expect(h.outboxUpdate).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({
                id: 'delivery_1',
                companyId: 'company_1',
                deliveryStatus: NotificationDeliveryStatus.SMTP_ACCEPTED,
                channel: NotificationOutboxChannel.EMAIL,
                status: NotificationOutboxStatus.SENT,
                submittedAt: { not: null },
            }),
            data: expect.objectContaining({ deliveryStatus: normalized }),
        }));
        expect(h.eventCreate).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({
                companyId: 'company_1',
                outboxId: 'delivery_1',
                normalizedStatus: normalized,
                payloadHash: expect.stringMatching(/^[a-f0-9]{64}$/),
                eventIdHash: expect.stringMatching(/^[a-f0-9]{64}$/),
                disposition: EmailDeliveryEventDisposition.APPLIED,
            }),
        }));
    });

    it('rejects unknown fields so provider data cannot choose tenant scope', async () => {
        const h = harness();
        await expect(ingestEmailDeliveryEvent(payload({ companyId: 'company_2' }), h.deps as any))
            .rejects.toMatchObject({ statusCode: 400, code: 'EMAIL_DELIVERY_PAYLOAD_INVALID' });
        expect(h.deps.resolveCorrelation).not.toHaveBeenCalled();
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
        expect(h.deps.resolveCorrelation).not.toHaveBeenCalled();
    });

    it.each([
        { status: NotificationOutboxStatus.PROCESSING },
        { submittedAt: null },
        { channel: NotificationOutboxChannel.IN_APP },
        { deliveryStatus: NotificationDeliveryStatus.QUEUED },
    ])('rejects a callback before a real SMTP submission %# without a ledger row', async (override) => {
        const h = harness();
        h.outboxFind.mockResolvedValueOnce({
            id: 'delivery_1',
            companyId: 'company_1',
            eventType: 'TENANT_ACCESS_INVITATION',
            deliveryStatus: NotificationDeliveryStatus.SMTP_ACCEPTED,
            deliveryStatusAt: new Date('2026-07-17T11:00:00.000Z'),
            channel: NotificationOutboxChannel.EMAIL,
            status: NotificationOutboxStatus.SENT,
            submittedAt: new Date('2026-07-17T11:00:00.000Z'),
            ...override,
        });
        await expect(ingestEmailDeliveryEvent(payload(), h.deps as any))
            .rejects.toMatchObject({ statusCode: 503, code: 'EMAIL_DELIVERY_NOT_READY' });
        expect(h.eventCreate).not.toHaveBeenCalled();
        expect(h.outboxUpdate).not.toHaveBeenCalled();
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
        const companyB = harness();
        companyB.deps.resolveCorrelation.mockResolvedValue({ outboxId: 'delivery_1', companyId: 'company_2' });
        companyB.outboxFind.mockResolvedValue({
            id: 'delivery_1', companyId: 'company_2', eventType: 'TENANT_ACCESS_INVITATION',
            deliveryStatus: NotificationDeliveryStatus.SMTP_ACCEPTED,
            deliveryStatusAt: new Date('2026-07-17T11:00:00.000Z'),
            channel: NotificationOutboxChannel.EMAIL, status: NotificationOutboxStatus.SENT,
            submittedAt: new Date('2026-07-17T11:00:00.000Z'),
        });

        await expect(ingestEmailDeliveryEvent(payload(), companyA.deps as any)).resolves.toEqual({ duplicate: false });
        await expect(ingestEmailDeliveryEvent(payload(), companyB.deps as any)).resolves.toEqual({ duplicate: false });
        expect(companyA.committedEvents[0].eventIdHash).toBe(companyB.committedEvents[0].eventIdHash);
        expect(companyA.committedEvents[0].companyId).toBe('company_1');
        expect(companyB.committedEvents[0].companyId).toBe('company_2');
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
                submittedAt: { not: null },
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
