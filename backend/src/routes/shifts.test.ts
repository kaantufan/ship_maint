import { beforeEach, describe, expect, it, vi } from 'vitest';
import { UserRole } from '@prisma/client';
import type { Request, Response } from 'express';
import type { HandoverReplay } from '../services/shiftHandoverService';

const mocks = vi.hoisted(() => ({
    getTenantPrisma: vi.fn(),
    listShifts: vi.fn(),
    createShift: vi.fn(),
    transitionShift: vi.fn(),
    createHandover: vi.fn(),
    acknowledgeHandover: vi.fn(),
}));

type TestMiddleware = (req: Partial<Request>, res: Partial<Response>, next: (error?: unknown) => void) => void;
type ShiftActor = {
    id: string;
    companyId: string;
    role: UserRole;
};
type ShiftQuery = Record<string, string | string[] | number | undefined>;
type ShiftRequest = Partial<Pick<Request, 'body' | 'params'>> & { query?: ShiftQuery; user: ShiftActor };
type ShiftResponse = {
    status: ReturnType<typeof vi.fn>;
    json: ReturnType<typeof vi.fn>;
};
type ShiftRouteHandler = (req: ShiftRequest, res: ShiftResponse) => Promise<void> | void;
type ShiftRouteLayer = {
    route?: {
        path: string;
        methods: Record<string, boolean>;
        stack: Array<{ handle: ShiftRouteHandler }>;
    };
};

vi.mock('../config/tenantPrisma', () => ({ getTenantPrisma: mocks.getTenantPrisma }));
vi.mock('../middleware/auth', () => ({
    authenticate: ((_req, _res, next) => next()) as TestMiddleware,
}));
vi.mock('../middleware', () => ({
    authenticate: ((_req, _res, next) => next()) as TestMiddleware,
    requireRole: () => ((_req, _res, next) => next()) as TestMiddleware,
}));
vi.mock('../services/shiftHandoverService', () => ({
    listShifts: mocks.listShifts,
    createShift: mocks.createShift,
    transitionShift: mocks.transitionShift,
    createHandover: mocks.createHandover,
    acknowledgeHandover: mocks.acknowledgeHandover,
}));

import router from './shifts';

function handler(method: string, path: string): ShiftRouteHandler {
    const expressRouter = router as unknown as { stack: ShiftRouteLayer[] };
    for (const layer of expressRouter.stack) {
        if (layer.route && layer.route.path === path && layer.route.methods[method]) {
            return layer.route.stack[layer.route.stack.length - 1].handle;
        }
    }
    throw new Error(`Route ${method.toUpperCase()} ${path} not found`);
}

function response(): ShiftResponse {
    return {
        status: vi.fn().mockReturnThis(),
        json: vi.fn().mockReturnThis(),
    };
}

function expectPublicHandoverShape(value: unknown): void {
    expect(value).not.toHaveProperty('requestFingerprint');
    expect(value).not.toHaveProperty('acknowledgementRequestFingerprint');
    expect(value).not.toHaveProperty('idempotencyKey');
    expect(value).not.toHaveProperty('acknowledgementIdempotencyKey');
}

const actor = {
    id: 'user-1',
    companyId: 'company-1',
    role: UserRole.MANAGER,
};

beforeEach(() => {
    vi.clearAllMocks();
    mocks.getTenantPrisma.mockReturnValue({});
    mocks.listShifts.mockResolvedValue([]);
    mocks.createShift.mockResolvedValue({ id: 'shift-1' });
    mocks.transitionShift.mockResolvedValue({ id: 'shift-1', status: 'ACTIVE', version: 2 });
    mocks.createHandover.mockResolvedValue({ id: 'handover-1', openWorkOrderIds: ['wo-1'] });
    mocks.acknowledgeHandover.mockResolvedValue({ id: 'handover-1', acknowledgedById: actor.id });
});

describe('shift route contract', () => {
    it('normalizes optional list filters and reports both typed and internal failures', async () => {
        const filtered = response();
        await handler('get', '/')({
            user: actor,
            query: { facilityId: ['not-a-string'], from: '2026-08-12T00:00:00Z', to: 42 },
        }, filtered);
        expect(mocks.listShifts).toHaveBeenCalledWith(expect.anything(), actor, { from: '2026-08-12T00:00:00Z' });

        mocks.listShifts.mockRejectedValueOnce({ statusCode: 409, code: 'SHIFT_CONFLICT', message: 'Shift conflict' });
        const typed = response();
        await handler('get', '/')({ user: actor, query: {} }, typed);
        expect(typed.status).toHaveBeenCalledWith(409);
        expect(typed.json).toHaveBeenCalledWith({ success: false, error: { code: 'SHIFT_CONFLICT', message: 'Shift conflict' } });

        mocks.listShifts.mockRejectedValueOnce(new Error('database unavailable'));
        const internal = response();
        await handler('get', '/')({ user: actor, query: {} }, internal);
        expect(internal.status).toHaveBeenCalledWith(500);
        expect(internal.json).toHaveBeenCalledWith({ success: false, error: { code: 'INTERNAL_ERROR', message: 'Failed to process shift handover' } });
    });
    it('passes the authenticated company into the tenant Prisma boundary', async () => {
        const res = response();
        await handler('get', '/')({ user: actor, query: { facilityId: 'facility-1' } }, res);
        expect(mocks.getTenantPrisma).toHaveBeenCalledWith(actor.companyId);
        expect(mocks.listShifts).toHaveBeenCalledWith(expect.anything(), actor, { facilityId: 'facility-1' });
        expect(res.json).toHaveBeenCalledWith({ success: true, data: [] });
    });

    it('does not accept client actor or open-work-order fields on create/handover', async () => {
        const createRes = response();
        await handler('post', '/')({
            user: actor,
            body: {
                facilityId: 'facility-1',
                startsAt: '2026-11-01T00:00:00-04:00',
                endsAt: '2026-11-01T08:00:00-05:00',
                timezone: 'America/New_York',
                companyId: 'foreign-company',
                createdById: 'forged-user',
            },
        }, createRes);
        expect(mocks.createShift).toHaveBeenCalledWith(expect.anything(), expect.not.objectContaining({
            companyId: expect.anything(),
            createdById: expect.anything(),
        }), actor);

        const handoverRes = response();
        await handler('post', '/:id/handover')({
            user: actor,
            params: { id: 'shift-1' },
            body: {
                expectedVersion: 1,
                idempotencyKey: 'key-1',
                openWorkOrderIds: ['foreign-work-order'],
                outgoingUserId: 'forged-user',
            },
        }, handoverRes);
        expect(mocks.createHandover).toHaveBeenCalledWith(expect.anything(), 'shift-1', expect.not.objectContaining({
            outgoingUserId: expect.anything(),
        }), actor);
    });

    it('uses the expected-version CAS action for status updates', async () => {
        const res = response();
        await handler('patch', '/:id/status')({
            user: actor,
            params: { id: 'shift-1' },
            body: { status: 'ACTIVE', expectedVersion: 1 },
        }, res);
        expect(mocks.transitionShift).toHaveBeenCalledWith(expect.anything(), 'shift-1', {
            status: 'ACTIVE',
            expectedVersion: 1,
        }, actor);
        expect(res.json).toHaveBeenCalledWith({
            success: true,
            data: { id: 'shift-1', status: 'ACTIVE', version: 2 },
        });
    });

    it('routes acknowledgement through the handover service and actor identity', async () => {
        const res = response();
        await handler('post', '/handovers/:handoverId/acknowledge')({
            user: { ...actor, id: 'incoming-1', role: UserRole.TECHNICIAN },
            params: { handoverId: 'handover-1' },
            body: { expectedVersion: 1, idempotencyKey: 'ack-1' },
        }, res);
        expect(mocks.acknowledgeHandover).toHaveBeenCalledWith(expect.anything(), 'handover-1', {
            expectedVersion: 1,
            idempotencyKey: 'ack-1',
        }, expect.objectContaining({ id: 'incoming-1' }));
    });

    it('serializes only the public handover shape on first execution and replay', async () => {
        const first: HandoverReplay = {
            id: 'handover-1',
            companyId: actor.companyId,
            facilityId: 'facility-1',
            shiftId: 'shift-1',
            revision: 1,
            version: 1,
            outgoingUserId: actor.id,
            incomingUserId: 'incoming-1',
            openWorkOrderIds: ['wo-1'],
            criticalNote: null,
            acknowledgedAt: null,
            acknowledgedById: null,
            createdAt: new Date('2026-08-13T08:00:00.000Z'),
            updatedAt: new Date('2026-08-13T08:00:00.000Z'),
            replayed: false,
        };
        mocks.createHandover.mockResolvedValueOnce(first);
        const firstResponse = response();
        await handler('post', '/:id/handover')({
            user: actor,
            params: { id: 'shift-1' },
            body: {
                incomingUserId: 'incoming-1',
                expectedVersion: 1,
                idempotencyKey: 'handover-key',
            },
        }, firstResponse);
        const firstPayload = firstResponse.json.mock.calls[0][0].data;
        expect(firstPayload).toMatchObject({ id: 'handover-1', replayed: false });
        expectPublicHandoverShape(firstPayload);

        mocks.createHandover.mockResolvedValueOnce({ ...first, replayed: true });
        const replayResponse = response();
        await handler('post', '/:id/handover')({
            user: actor,
            params: { id: 'shift-1' },
            body: {
                incomingUserId: 'incoming-1',
                expectedVersion: 1,
                idempotencyKey: 'handover-key',
            },
        }, replayResponse);
        const replayPayload = replayResponse.json.mock.calls[0][0].data;
        expect(replayPayload).toMatchObject({ id: 'handover-1', replayed: true });
        expectPublicHandoverShape(replayPayload);
    });

    it.each([
        ['post', '/', 'createShift'],
        ['patch', '/:id/status', 'transitionShift'],
        ['post', '/:id/handover', 'createHandover'],
        ['post', '/handovers/:handoverId/acknowledge', 'acknowledgeHandover'],
    ] as const)('maps %s %s service failures through the shared error contract', async (method, path, mockName) => {
        mocks[mockName].mockRejectedValueOnce({ statusCode: 422, code: 'SHIFT_INVALID', message: 'Invalid shift' });
        const res = response();
        await handler(method, path)({
            user: actor,
            params: { id: 'shift-1', handoverId: 'handover-1' },
            body: {},
        }, res);
        expect(res.status).toHaveBeenCalledWith(422);
        expect(res.json).toHaveBeenCalledWith({ success: false, error: { code: 'SHIFT_INVALID', message: 'Invalid shift' } });
    });
});
