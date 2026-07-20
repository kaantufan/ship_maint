import { beforeEach, describe, expect, it, vi } from 'vitest';
import { UserRole } from '@prisma/client';
import { createMockReq, createMockRes, createMockUser } from '../__tests__/helpers';

const mocks = vi.hoisted(() => ({
    authenticate: vi.fn((_req: unknown, _res: unknown, next: () => void) => next()),
    listPMThresholds: vi.fn(),
    createPMThreshold: vi.fn(),
    updatePMThreshold: vi.fn(),
    deletePMThreshold: vi.fn(),
    checkThresholds: vi.fn(),
    triggerPM: vi.fn(),
    checkAndTriggerPM: vi.fn(),
}));

vi.mock('../middleware', async () => {
    const { requireRole } = await import('../middleware/requireRole');
    return {
        authenticate: mocks.authenticate,
        requireRole,
    };
});

vi.mock('../config/logger', () => ({
    default: { error: vi.fn(), warn: vi.fn(), info: vi.fn() },
}));

vi.mock('../services/pmTriggerService', () => ({
    PMThresholdError: class PMThresholdError extends Error {
        status: number;
        code: string;

        constructor(status: number, code: string, message: string) {
            super(message);
            this.status = status;
            this.code = code;
        }
    },
    listPMThresholds: mocks.listPMThresholds,
    createPMThreshold: mocks.createPMThreshold,
    updatePMThreshold: mocks.updatePMThreshold,
    deletePMThreshold: mocks.deletePMThreshold,
    checkThresholds: mocks.checkThresholds,
    triggerPM: mocks.triggerPM,
    checkAndTriggerPM: mocks.checkAndTriggerPM,
}));

import router from './pmThresholds';

const PART_ID = '11111111-1111-4111-8111-111111111111';
const THRESHOLD_ID = '22222222-2222-4222-8222-222222222222';

function routeStack(method: string, path: string): Array<(...args: any[]) => unknown> {
    for (const layer of (router as any).stack) {
        if (layer.route?.path === path && layer.route.methods[method]) {
            return layer.route.stack.map((entry: any) => entry.handle);
        }
    }
    throw new Error(`Route ${method} ${path} not found`);
}

async function runRoute(method: string, path: string, req: any, res: any): Promise<void> {
    const stack = routeStack(method, path);

    const run = async (index: number): Promise<void> => {
        if (index >= stack.length) return;

        let downstream: Promise<void> | undefined;
        await stack[index](req, res, (error?: unknown) => {
            if (error) throw error;
            downstream = run(index + 1);
        });
        await downstream;
    };

    await run(0);
}

beforeEach(() => {
    vi.clearAllMocks();
    mocks.listPMThresholds.mockResolvedValue([]);
    mocks.createPMThreshold.mockResolvedValue({ id: THRESHOLD_ID });
    mocks.updatePMThreshold.mockResolvedValue({ id: THRESHOLD_ID });
    mocks.deletePMThreshold.mockResolvedValue({ id: THRESHOLD_ID, enabled: false });
    mocks.checkThresholds.mockResolvedValue([]);
    mocks.checkAndTriggerPM.mockResolvedValue({ breached: 0, triggered: [] });
});

describe('PM threshold authorization and validation', () => {
    it.each([UserRole.TECHNICIAN, UserRole.VIEWER, UserRole.REQUESTER])(
        'blocks %s from threshold configuration before payload handling',
        async (role) => {
            const req = createMockReq({
                user: createMockUser({ role }),
                body: {
                    partId: PART_ID,
                    name: 'Engine oil',
                    triggerValue: 5000,
                },
            });
            const res = createMockRes();

            await runRoute('post', '/', req, res);

            expect(res.statusCode).toBe(403);
            expect(res.body).toMatchObject({ error: { code: 'INSUFFICIENT_ROLE' } });
            expect(mocks.createPMThreshold).not.toHaveBeenCalled();
        },
    );

    it.each([UserRole.REQUESTER, UserRole.VIEWER])(
        'blocks %s before a PM check can create work orders',
        async (role) => {
            const req = createMockReq({
                user: createMockUser({ role }),
                body: { partId: PART_ID, currentReading: 5000 },
            });
            const res = createMockRes();

            await runRoute('post', '/check', req, res);

            expect(res.statusCode).toBe(403);
            expect(res.body).toMatchObject({ error: { code: 'INSUFFICIENT_ROLE' } });
            expect(mocks.checkAndTriggerPM).not.toHaveBeenCalled();
            expect(mocks.checkThresholds).not.toHaveBeenCalled();
            expect(mocks.triggerPM).not.toHaveBeenCalled();
        },
    );

    it('allows a scoped technician with WORK_ORDER_CREATE to check through one atomic service call', async () => {
        const user = createMockUser({
            role: UserRole.TECHNICIAN,
            rank: { permissions: ['WORK_ORDER_CREATE'] } as any,
        });
        const req = createMockReq({
            user,
            body: { partId: PART_ID, currentReading: 5000 },
        });
        const res = createMockRes();

        await runRoute('post', '/check', req, res);

        expect(res.statusCode).toBe(200);
        expect(mocks.checkAndTriggerPM).toHaveBeenCalledWith(user, PART_ID, 5000);
        expect(mocks.checkThresholds).not.toHaveBeenCalled();
        expect(mocks.triggerPM).not.toHaveBeenCalled();
    });

    it('blocks a technician without WORK_ORDER_CREATE using the structured error contract', async () => {
        const req = createMockReq({
            user: createMockUser({
                role: UserRole.TECHNICIAN,
                rank: { permissions: [] } as any,
            }),
            body: { partId: PART_ID, currentReading: 5000 },
        });
        const res = createMockRes();

        await runRoute('post', '/check', req, res);

        expect(res.statusCode).toBe(403);
        expect(res.body).toEqual({
            error: {
                code: 'INSUFFICIENT_PERMISSION',
                message: 'WORK_ORDER_CREATE permission is required',
            },
        });
        expect(mocks.checkAndTriggerPM).not.toHaveBeenCalled();
    });

    it('allows an ADMIN to trigger without a rank permission record', async () => {
        const user = createMockUser({ role: UserRole.ADMIN, rank: null });
        const req = createMockReq({
            user,
            body: { partId: PART_ID, currentReading: 5000 },
        });
        const res = createMockRes();

        await runRoute('post', '/check', req, res);

        expect(res.statusCode).toBe(200);
        expect(mocks.checkAndTriggerPM).toHaveBeenCalledWith(user, PART_ID, 5000);
    });

    it('rejects server-owned create fields before calling the service', async () => {
        const req = createMockReq({
            user: createMockUser({ role: UserRole.MANAGER }),
            body: {
                partId: PART_ID,
                name: 'Engine oil',
                triggerValue: 5000,
                enabled: false,
            },
        });
        const res = createMockRes();

        await runRoute('post', '/', req, res);

        expect(res.statusCode).toBe(400);
        expect(res.body).toMatchObject({ error: { code: 'VALIDATION_ERROR' } });
        expect(mocks.createPMThreshold).not.toHaveBeenCalled();
    });

    it('rejects non-finite readings before calling the service', async () => {
        const req = createMockReq({
            user: createMockUser({
                role: UserRole.TECHNICIAN,
                rank: { permissions: ['WORK_ORDER_CREATE'] } as any,
            }),
            body: { partId: PART_ID, currentReading: Number.POSITIVE_INFINITY },
        });
        const res = createMockRes();

        await runRoute('post', '/check', req, res);

        expect(res.statusCode).toBe(400);
        expect(res.body).toMatchObject({ error: { code: 'VALIDATION_ERROR' } });
        expect(mocks.checkAndTriggerPM).not.toHaveBeenCalled();
    });

    it('rejects malformed resource identifiers before update', async () => {
        const req = createMockReq({
            user: createMockUser({ role: UserRole.MANAGER }),
            params: { id: 'not-a-uuid' },
            body: { triggerValue: 2500 },
        });
        const res = createMockRes();

        await runRoute('put', '/:id', req, res);

        expect(res.statusCode).toBe(400);
        expect(res.body).toMatchObject({ error: { code: 'VALIDATION_ERROR' } });
        expect(mocks.updatePMThreshold).not.toHaveBeenCalled();
    });
});
