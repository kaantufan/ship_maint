import { beforeEach, describe, expect, it, vi } from 'vitest';
import { UserRole } from '@prisma/client';
import { createMockReq, createMockRes, createMockUser } from '../__tests__/helpers';

const mocks = vi.hoisted(() => ({
    authenticate: vi.fn((_req: unknown, _res: unknown, next: () => void) => next()),
    loggerError: vi.fn(),
    PMThresholdError: class PMThresholdError extends Error {
        status: number;
        code: string;

        constructor(status: number, code: string, message: string) {
            super(message);
            this.status = status;
            this.code = code;
        }
    },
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
    default: { error: mocks.loggerError, warn: vi.fn(), info: vi.fn() },
}));

vi.mock('../services/pmTriggerService', () => ({
    PMThresholdError: mocks.PMThresholdError,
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
const FACILITY_ID = '33333333-3333-4333-8333-333333333333';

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

    it('re-evaluates a live role demotion before each configuration request', async () => {
        const user = createMockUser({ role: UserRole.MANAGER });
        const body = { partId: PART_ID, name: 'Engine oil', triggerValue: 5000 };

        await runRoute('post', '/', createMockReq({ user, body }), createMockRes());
        expect(mocks.createPMThreshold).toHaveBeenCalledTimes(1);

        user.role = UserRole.TECHNICIAN;
        const deniedRes = createMockRes();
        await runRoute('post', '/', createMockReq({ user, body }), deniedRes);

        expect(deniedRes.statusCode).toBe(403);
        expect(deniedRes.body).toMatchObject({ error: { code: 'INSUFFICIENT_ROLE' } });
        expect(mocks.createPMThreshold).toHaveBeenCalledTimes(1);
    });

    it('re-evaluates a live rank permission revocation before each PM check', async () => {
        const user = createMockUser({
            role: UserRole.TECHNICIAN,
            rank: { permissions: ['WORK_ORDER_CREATE'] } as any,
        });
        const body = { partId: PART_ID, currentReading: 5000 };

        await runRoute('post', '/check', createMockReq({ user, body }), createMockRes());
        expect(mocks.checkAndTriggerPM).toHaveBeenCalledTimes(1);

        user.rank!.permissions = [];
        const deniedRes = createMockRes();
        await runRoute('post', '/check', createMockReq({ user, body }), deniedRes);

        expect(deniedRes.statusCode).toBe(403);
        expect(deniedRes.body).toMatchObject({ error: { code: 'INSUFFICIENT_PERMISSION' } });
        expect(mocks.checkAndTriggerPM).toHaveBeenCalledTimes(1);
    });

    it('fails closed when the work-order permission guard receives no user', () => {
        const permissionGuard = routeStack('post', '/check')[2];
        const res = createMockRes();
        const next = vi.fn();

        permissionGuard(createMockReq(), res, next);

        expect(res.statusCode).toBe(401);
        expect(res.body).toEqual({
            error: { code: 'NOT_AUTHENTICATED', message: 'Authentication required' },
        });
        expect(next).not.toHaveBeenCalled();
    });
});

describe('PM threshold route contracts', () => {
    it('lists thresholds with the complete tenant actor and optional part scope', async () => {
        const user = createMockUser({
            id: 'technician-a',
            companyId: 'tenant-a',
            role: UserRole.TECHNICIAN,
        });
        const thresholds = [{ id: THRESHOLD_ID, partId: PART_ID }];
        mocks.listPMThresholds.mockResolvedValueOnce(thresholds);
        const res = createMockRes();

        await runRoute('get', '/', createMockReq({ user, query: { partId: PART_ID } }), res);

        expect(mocks.listPMThresholds).toHaveBeenCalledWith(user, PART_ID);
        expect(res.body).toEqual({ success: true, data: thresholds });
    });

    it('rejects an invalid list part scope before service access', async () => {
        const res = createMockRes();

        await runRoute('get', '/', createMockReq({
            user: createMockUser({ role: UserRole.TECHNICIAN }),
            query: { partId: 'foreign-or-malformed' },
        }), res);

        expect(res.statusCode).toBe(400);
        expect(res.body).toEqual({
            error: { code: 'VALIDATION_ERROR', message: 'Invalid PM threshold query' },
            details: ['partId must be a valid UUID'],
        });
        expect(mocks.listPMThresholds).not.toHaveBeenCalled();
    });

    it('normalizes a scoped service denial to the canonical error contract', async () => {
        mocks.listPMThresholds.mockRejectedValueOnce(
            new mocks.PMThresholdError(403, 'PM_ACCESS_DENIED', 'PM threshold access denied'),
        );
        const res = createMockRes();

        await runRoute('get', '/', createMockReq({
            user: createMockUser({ role: UserRole.TECHNICIAN }),
        }), res);

        expect(res.statusCode).toBe(403);
        expect(res.body).toEqual({
            error: { code: 'PM_ACCESS_DENIED', message: 'PM threshold access denied' },
        });
        expect(mocks.loggerError).not.toHaveBeenCalled();
    });

    it('logs and normalizes an unexpected list failure without exposing the exception', async () => {
        const failure = new Error('database credentials leaked here');
        mocks.listPMThresholds.mockRejectedValueOnce(failure);
        const res = createMockRes();

        await runRoute('get', '/', createMockReq({ user: createMockUser() }), res);

        expect(res.statusCode).toBe(500);
        expect(res.body).toEqual({
            error: { code: 'PM_THRESHOLD_LIST_FAILED', message: 'Failed to fetch PM thresholds' },
        });
        expect(JSON.stringify(res.body)).not.toContain(failure.message);
        expect(mocks.loggerError).toHaveBeenCalledWith('Failed to fetch PM thresholds', { error: failure });
    });

    it('creates a threshold with trimmed values and preserves tenant/facility assertions', async () => {
        const user = createMockUser({
            id: 'manager-a',
            companyId: 'tenant-a',
            role: UserRole.MANAGER,
        });
        const created = { id: THRESHOLD_ID, facilityId: FACILITY_ID };
        mocks.createPMThreshold.mockResolvedValueOnce(created);
        const res = createMockRes();

        await runRoute('post', '/', createMockReq({
            user,
            body: {
                partId: PART_ID,
                facilityId: FACILITY_ID,
                name: '  Engine oil  ',
                triggerValue: 5000,
                unit: '  hours  ',
            },
        }), res);

        expect(mocks.createPMThreshold).toHaveBeenCalledWith(user, {
            partId: PART_ID,
            facilityId: FACILITY_ID,
            name: 'Engine oil',
            triggerValue: 5000,
            unit: 'hours',
        });
        expect(res.statusCode).toBe(201);
        expect(res.body).toEqual({ success: true, data: created });
    });

    it('reports every invalid create field and never delegates partial input', async () => {
        const res = createMockRes();

        await runRoute('post', '/', createMockReq({
            user: createMockUser({ role: UserRole.MANAGER }),
            body: {
                partId: 'invalid',
                facilityId: 'invalid',
                name: '   ',
                triggerValue: 1_000_000_000_001,
                unit: 'x'.repeat(33),
                companyId: 'foreign-tenant',
            },
        }), res);

        expect(res.statusCode).toBe(400);
        expect(res.body.details).toEqual(expect.arrayContaining([
            'companyId',
            'partId must be a valid UUID',
            'facilityId must be a valid UUID',
            'name must be a non-empty string up to 255 characters',
            'triggerValue must be a finite number greater than 0 and at most 1000000000000',
            'unit must be a non-empty string up to 32 characters',
        ]));
        expect(mocks.createPMThreshold).not.toHaveBeenCalled();
    });

    it('rejects a non-object create payload', async () => {
        const res = createMockRes();

        await runRoute('post', '/', createMockReq({
            user: createMockUser({ role: UserRole.MANAGER }),
            body: [],
        }), res);

        expect(res.statusCode).toBe(400);
        expect(res.body.details).toEqual(['body must be a JSON object']);
        expect(mocks.createPMThreshold).not.toHaveBeenCalled();
    });

    it('returns a facility mismatch from the create service unchanged', async () => {
        mocks.createPMThreshold.mockRejectedValueOnce(
            new mocks.PMThresholdError(
                400,
                'PM_FACILITY_MISMATCH',
                'facilityId must match the facility that owns the part',
            ),
        );
        const res = createMockRes();

        await runRoute('post', '/', createMockReq({
            user: createMockUser({ role: UserRole.MANAGER, companyId: 'tenant-a' }),
            body: {
                partId: PART_ID,
                facilityId: FACILITY_ID,
                name: 'Engine oil',
                triggerValue: 5000,
            },
        }), res);

        expect(res.statusCode).toBe(400);
        expect(res.body).toEqual({
            error: {
                code: 'PM_FACILITY_MISMATCH',
                message: 'facilityId must match the facility that owns the part',
            },
        });
    });

    it('updates every supported field with normalized values', async () => {
        const user = createMockUser({ role: UserRole.MANAGER, companyId: 'tenant-a' });
        const updated = { id: THRESHOLD_ID, triggerValue: 2500 };
        mocks.updatePMThreshold.mockResolvedValueOnce(updated);
        const res = createMockRes();

        await runRoute('put', '/:id', createMockReq({
            user,
            params: { id: THRESHOLD_ID },
            body: {
                facilityId: FACILITY_ID,
                name: '  Oil pressure  ',
                triggerValue: 2500,
                unit: '  psi  ',
            },
        }), res);

        expect(mocks.updatePMThreshold).toHaveBeenCalledWith(user, THRESHOLD_ID, {
            facilityId: FACILITY_ID,
            name: 'Oil pressure',
            triggerValue: 2500,
            unit: 'psi',
        });
        expect(res.body).toEqual({ success: true, data: updated });
    });

    it.each([
        { body: null, expected: ['body must be a JSON object'] },
        { body: {}, expected: ['at least one update field is required'] },
        {
            body: {
                facilityId: 'invalid',
                name: '',
                triggerValue: 0,
                unit: 'x'.repeat(33),
                partId: PART_ID,
            },
            expected: [
                'partId',
                'facilityId must be a valid UUID',
                'name must be a non-empty string up to 255 characters',
                'triggerValue must be a finite number greater than 0 and at most 1000000000000',
                'unit must be a non-empty string up to 32 characters',
            ],
        },
    ])('rejects invalid update payload %#', async ({ body, expected }) => {
        const res = createMockRes();

        await runRoute('put', '/:id', createMockReq({
            user: createMockUser({ role: UserRole.MANAGER }),
            params: { id: THRESHOLD_ID },
            body,
        }), res);

        expect(res.statusCode).toBe(400);
        expect(res.body.details).toEqual(expect.arrayContaining(expected));
        expect(mocks.updatePMThreshold).not.toHaveBeenCalled();
    });

    it('returns a scoped update service error unchanged', async () => {
        mocks.updatePMThreshold.mockRejectedValueOnce(
            new mocks.PMThresholdError(404, 'PM_THRESHOLD_NOT_FOUND', 'PM threshold not found'),
        );
        const res = createMockRes();

        await runRoute('put', '/:id', createMockReq({
            user: createMockUser({ role: UserRole.MANAGER }),
            params: { id: THRESHOLD_ID },
            body: { triggerValue: 2500 },
        }), res);

        expect(res.statusCode).toBe(404);
        expect(res.body).toEqual({
            error: { code: 'PM_THRESHOLD_NOT_FOUND', message: 'PM threshold not found' },
        });
    });

    it('rejects an invalid delete id before service access', async () => {
        const res = createMockRes();

        await runRoute('delete', '/:id', createMockReq({
            user: createMockUser({ role: UserRole.MANAGER }),
            params: { id: 'invalid' },
        }), res);

        expect(res.statusCode).toBe(400);
        expect(res.body).toMatchObject({ error: { code: 'VALIDATION_ERROR' } });
        expect(mocks.deletePMThreshold).not.toHaveBeenCalled();
    });

    it('soft-disables a threshold through the scoped actor service contract', async () => {
        const user = createMockUser({ role: UserRole.MANAGER, companyId: 'tenant-a' });
        const disabled = { id: THRESHOLD_ID, enabled: false };
        mocks.deletePMThreshold.mockResolvedValueOnce(disabled);
        const res = createMockRes();

        await runRoute('delete', '/:id', createMockReq({
            user,
            params: { id: THRESHOLD_ID },
        }), res);

        expect(mocks.deletePMThreshold).toHaveBeenCalledWith(user, THRESHOLD_ID);
        expect(res.body).toEqual({ success: true, data: disabled });
    });

    it('normalizes an unexpected delete failure', async () => {
        mocks.deletePMThreshold.mockRejectedValueOnce(new Error('write failed'));
        const res = createMockRes();

        await runRoute('delete', '/:id', createMockReq({
            user: createMockUser({ role: UserRole.MANAGER }),
            params: { id: THRESHOLD_ID },
        }), res);

        expect(res.statusCode).toBe(500);
        expect(res.body).toEqual({
            error: { code: 'PM_THRESHOLD_DELETE_FAILED', message: 'Failed to disable PM threshold' },
        });
    });

    it.each([
        { body: null, expected: ['body must be a JSON object'] },
        {
            body: { partId: 'invalid', currentReading: -1, companyId: 'foreign-tenant' },
            expected: [
                'companyId',
                'partId must be a valid UUID',
                'currentReading must be a finite non-negative number at most 1000000000000',
            ],
        },
    ])('rejects invalid PM check payload %#', async ({ body, expected }) => {
        const res = createMockRes();

        await runRoute('post', '/check', createMockReq({
            user: createMockUser({
                role: UserRole.TECHNICIAN,
                rank: { permissions: ['WORK_ORDER_CREATE'] } as any,
            }),
            body,
        }), res);

        expect(res.statusCode).toBe(400);
        expect(res.body.details).toEqual(expect.arrayContaining(expected));
        expect(mocks.checkAndTriggerPM).not.toHaveBeenCalled();
    });

    it('normalizes an unexpected PM check failure', async () => {
        mocks.checkAndTriggerPM.mockRejectedValueOnce(new Error('trigger transaction failed'));
        const res = createMockRes();

        await runRoute('post', '/check', createMockReq({
            user: createMockUser({ role: UserRole.SUPER_ADMIN, rank: null }),
            body: { partId: PART_ID, currentReading: 0 },
        }), res);

        expect(res.statusCode).toBe(500);
        expect(res.body).toEqual({
            error: { code: 'PM_THRESHOLD_CHECK_FAILED', message: 'Failed to check PM thresholds' },
        });
    });
});
