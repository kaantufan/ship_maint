import { describe, expect, it, vi } from 'vitest';
import { MobilePushPayloadSchema } from '@neryth/shared/mobile';

import logger from '../config/logger';
import { createMobileDeliveryNotifier, notifyMobileRecordChanged } from './mobileDeliveryNotifier';

vi.mock('../config/logger', () => ({
    default: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

const defaults = vi.hoisted(() => ({
    getTenantPrisma: vi.fn(),
    publishMobileRealtimeEvent: vi.fn(),
    dispatch: vi.fn(),
    readiness: { apns: false, fcm: true },
}));
vi.mock('../config/tenantPrisma', () => ({ getTenantPrisma: defaults.getTenantPrisma }));
vi.mock('../socket/mobileRealtime', () => ({ publishMobileRealtimeEvent: defaults.publishMobileRealtimeEvent }));
vi.mock('./mobilePushService', () => ({
    mobilePushService: { dispatch: defaults.dispatch },
    mobilePushProviderReadiness: defaults.readiness,
}));

const COMPANY = '11111111-1111-4111-8111-111111111111';
const FACILITY = '22222222-2222-4222-8222-222222222222';
const WORK_ORDER = '33333333-3333-4333-8333-333333333333';
const USER = '44444444-4444-4444-8444-444444444444';
const OTHER = '55555555-5555-4555-8555-555555555555';
const EVENT = '66666666-6666-4666-8666-666666666666';

type Role = 'TECHNICIAN' | 'MANAGER' | 'REQUESTER' | 'VIEWER' | 'ADMIN';

function setup(options: { role?: Role; assignments?: string[]; features?: object; visible?: boolean; user?: boolean } = {}) {
    const role = options.role ?? 'TECHNICIAN';
    const workOrderFindFirst = vi.fn().mockResolvedValue(options.visible === false ? null : { id: WORK_ORDER });
    const db = {
        user: {
            findFirst: vi.fn().mockResolvedValue(options.user === false ? null : {
                id: USER, companyId: COMPANY, role, rank: null,
            }),
            findMany: vi.fn().mockResolvedValue([{ id: USER }, { id: OTHER }]),
        },
        company: { findFirst: vi.fn().mockResolvedValue({ id: COMPANY, features: options.features ?? {} }) },
        facilityAssignment: {
            findMany: vi.fn().mockResolvedValue((options.assignments ?? [FACILITY]).map((facilityId) => ({ facilityId }))),
        },
        facility: {
            findFirst: vi.fn().mockResolvedValue({ id: FACILITY, name: 'Hidden', sector: 'MARITIME', slaEnabled: false }),
        },
        workOrder: { findFirst: workOrderFindFirst },
    };
    const publish = vi.fn().mockResolvedValue({ delivered: 1, removed: 0 });
    const push = vi.fn().mockResolvedValue({ eventId: EVENT, deliveries: [] });
    const pushConfigured = vi.fn().mockResolvedValue(true);
    const tenantDb = vi.fn().mockReturnValue(db);
    const notifier = createMobileDeliveryNotifier({
        tenantDb: tenantDb as never, publish, push, pushConfigured, newEventId: () => EVENT,
    });
    return { notifier, db, publish, push, pushConfigured, tenantDb };
}

const change = { companyId: COMPANY, facilityId: FACILITY, workOrderId: WORK_ORDER, userIds: [USER] };

describe('mobile delivery notifier', () => {
    it('publishes to the recipient inbox room and pushes one opaque, schema-valid payload', async () => {
        const { notifier, publish, push, tenantDb } = setup();
        await notifier.notifyRecordChanged(change);

        const payload = {
            protocolVersion: 2,
            eventId: EVENT,
            eventType: 'RECORD_CHANGED',
            deepLinkHint: { target: 'WORK_ORDER', recordId: WORK_ORDER },
        };
        expect(MobilePushPayloadSchema.safeParse(payload).success).toBe(true);
        expect(tenantDb).toHaveBeenCalledWith(COMPANY);
        expect(publish).toHaveBeenCalledWith(`mobile:${COMPANY}:${FACILITY}:inbox:${USER}`, payload);
        expect(push).toHaveBeenCalledWith(COMPANY, USER, payload);
    });

    it('sends only the opaque contract keys, never titles, names or facility data', async () => {
        const { notifier, push } = setup();
        await notifier.notifyRecordChanged(change);
        const sent = push.mock.calls[0]![2] as Record<string, unknown>;
        expect(Object.keys(sent).sort()).toEqual(['deepLinkHint', 'eventId', 'eventType', 'protocolVersion']);
        expect(JSON.stringify(sent)).not.toContain('Hidden');
    });

    it('gives a REQUESTER only a REQUEST hint for their own record', async () => {
        const { notifier, push, db } = setup({ role: 'REQUESTER' });
        await notifier.notifyRecordChanged(change);
        expect(db.workOrder.findFirst).toHaveBeenCalledWith(expect.objectContaining({
            where: { id: WORK_ORDER, facilityId: FACILITY, createdById: USER, deletedAt: null },
        }));
        expect(push.mock.calls[0]![2].deepLinkHint).toEqual({ target: 'REQUEST', recordId: WORK_ORDER });
    });

    it('scopes a TECHNICIAN to assigned work orders', async () => {
        const { notifier, db } = setup({ role: 'TECHNICIAN' });
        await notifier.notifyRecordChanged(change);
        expect(db.workOrder.findFirst).toHaveBeenCalledWith(expect.objectContaining({
            where: { id: WORK_ORDER, facilityId: FACILITY, deletedAt: null, assignedToId: USER },
        }));
    });

    it('delivers nothing when the entity is not visible to the recipient', async () => {
        const { notifier, publish, push } = setup({ visible: false });
        await notifier.notifyRecordChanged(change);
        expect(publish).not.toHaveBeenCalled();
        expect(push).not.toHaveBeenCalled();
    });

    it('delivers nothing outside the recipient facility assignment', async () => {
        const { notifier, publish, push } = setup({ assignments: [OTHER] });
        await expect(notifier.notifyRecordChanged(change)).resolves.toBeUndefined();
        expect(publish).not.toHaveBeenCalled();
        expect(push).not.toHaveBeenCalled();
    });

    it('honours the tenant mobile kill switch and inactive users', async () => {
        const disabled = setup({ features: { mobileAccessDisabled: true } });
        await disabled.notifier.notifyRecordChanged(change);
        expect(disabled.publish).not.toHaveBeenCalled();
        const missing = setup({ user: false });
        await missing.notifier.notifyRecordChanged(change);
        expect(missing.publish).not.toHaveBeenCalled();
    });

    it('skips the actor, duplicates, empty ids and entities without a facility', async () => {
        const { notifier, tenantDb, publish } = setup();
        await notifier.notifyRecordChanged({ ...change, userIds: [USER, USER, null, undefined], actorId: USER });
        await notifier.notifyRecordChanged({ ...change, facilityId: null });
        expect(tenantDb).not.toHaveBeenCalled();
        expect(publish).not.toHaveBeenCalled();
    });

    it('is a facility-level refresh without a hint when no work order is given', async () => {
        const { notifier, push, db } = setup();
        await notifier.notifyRecordChanged({ ...change, workOrderId: undefined });
        expect(db.workOrder.findFirst).not.toHaveBeenCalled();
        expect(push.mock.calls[0]![2]).toEqual({ protocolVersion: 2, eventId: EVENT, eventType: 'RECORD_CHANGED' });
    });

    it('addresses facility managers and tenant admins for a new request, still gating each one', async () => {
        const { notifier, db, publish } = setup({ role: 'MANAGER' });
        await notifier.notifyRecordChanged({ ...change, userIds: [], includeFacilityReviewers: true, actorId: OTHER });
        expect(db.user.findMany).toHaveBeenCalledWith(expect.objectContaining({
            where: {
                companyId: COMPANY,
                isActive: true,
                deletedAt: null,
                OR: [
                    { role: { in: ['ADMIN', 'SUPER_ADMIN'] } },
                    { role: 'MANAGER', facilityAssignments: { some: { facilityId: FACILITY } } },
                ],
            },
            take: 20,
        }));
        // OTHER is the actor; USER passes the live facility and visibility checks.
        expect(publish).toHaveBeenCalledTimes(1);
        expect(publish).toHaveBeenCalledWith(`mobile:${COMPANY}:${FACILITY}:inbox:${USER}`, expect.objectContaining({
            deepLinkHint: { target: 'WORK_ORDER', recordId: WORK_ORDER },
        }));

        const unassigned = setup({ role: 'MANAGER', assignments: [OTHER] });
        await unassigned.notifier.notifyRecordChanged({ ...change, userIds: [], includeFacilityReviewers: true });
        expect(unassigned.publish).not.toHaveBeenCalled();
    });

    it('does not look up reviewers unless asked', async () => {
        const { notifier, db } = setup();
        await notifier.notifyRecordChanged(change);
        expect(db.user.findMany).not.toHaveBeenCalled();
    });

    it('is a safe no-op for push when no provider is configured, and still publishes realtime', async () => {
        const { notifier, publish, push, pushConfigured } = setup();
        pushConfigured.mockResolvedValue(false);
        await notifier.notifyRecordChanged(change);
        expect(publish).toHaveBeenCalledTimes(1);
        expect(push).not.toHaveBeenCalled();
    });

    it('never rejects when realtime, push or the database fail', async () => {
        const failing = setup();
        failing.publish.mockRejectedValue(new Error('socket down'));
        failing.push.mockRejectedValue(Object.assign(new Error('503'), { code: 'MOBILE_PUSH_DELIVERY_DISABLED' }));
        await expect(failing.notifier.notifyRecordChanged(change)).resolves.toBeUndefined();
        expect(failing.publish).toHaveBeenCalled();
        expect(failing.push).toHaveBeenCalled();

        const dbDown = setup();
        dbDown.db.user.findFirst.mockRejectedValue(new Error('db down'));
        await expect(dbDown.notifier.notifyRecordChanged(change)).resolves.toBeUndefined();
    });

    it('logs and swallows a failed reviewer lookup', async () => {
        const { notifier, db, publish } = setup();
        db.user.findMany.mockRejectedValue(Object.assign(new Error('db down'), { code: 'P1001' }));
        await expect(notifier.notifyRecordChanged({ ...change, includeFacilityReviewers: true })).resolves.toBeUndefined();
        expect(publish).not.toHaveBeenCalled();
        expect(logger.warn).toHaveBeenCalledWith('Mobile delivery failed', { companyId: COMPANY, code: 'P1001' });
    });

    it('wires the default notifier to tenant Prisma, realtime and the configured push provider', async () => {
        const { db } = setup();
        defaults.getTenantPrisma.mockReturnValue(db);
        defaults.publishMobileRealtimeEvent.mockResolvedValue({ delivered: 1, removed: 0 });
        defaults.dispatch.mockResolvedValue({ deliveries: [] });

        notifyMobileRecordChanged(change);

        await vi.waitFor(() => expect(defaults.dispatch).toHaveBeenCalledTimes(1));
        expect(defaults.getTenantPrisma).toHaveBeenCalledWith(COMPANY);
        expect(defaults.publishMobileRealtimeEvent).toHaveBeenCalledWith(
            `mobile:${COMPANY}:${FACILITY}:inbox:${USER}`,
            expect.objectContaining({ eventType: 'RECORD_CHANGED' }),
        );
        expect(defaults.dispatch).toHaveBeenCalledWith(COMPANY, USER, expect.objectContaining({ eventType: 'RECORD_CHANGED' }));
    });
});
