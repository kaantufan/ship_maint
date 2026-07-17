import { beforeEach, describe, expect, it, vi } from 'vitest';
import { UserRole, UserStatus } from '@prisma/client';
import { HttpError } from '../utils/errors';

const {
    getTenantPrisma,
    createTenantAccess,
    changeTenantAccessRole,
    changeTenantAccessState,
    changeTenantAccessFacilities,
    changeTenantOperationalRank,
    resetTenantAccessPassword,
    resendTenantAccessConfirmation,
    listTenantAccess,
    getTenantAccessUser,
} = vi.hoisted(() => ({
    getTenantPrisma: vi.fn(),
    createTenantAccess: vi.fn(),
    changeTenantAccessRole: vi.fn(),
    changeTenantAccessState: vi.fn(),
    changeTenantAccessFacilities: vi.fn(),
    changeTenantOperationalRank: vi.fn(),
    resetTenantAccessPassword: vi.fn(),
    resendTenantAccessConfirmation: vi.fn(),
    listTenantAccess: vi.fn(),
    getTenantAccessUser: vi.fn(),
}));

vi.mock('../config/tenantPrisma', () => ({ getTenantPrisma }));
vi.mock('../middleware/auth', () => ({
    authenticate: (_req: any, _res: any, next: any) => next(),
}));
vi.mock('../config/logger', () => ({ default: { error: vi.fn() } }));
vi.mock('../services/tenantAccessService', () => ({
    TENANT_ASSIGNABLE_ROLES: [
        UserRole.ADMIN,
        UserRole.MANAGER,
        UserRole.TECHNICIAN,
        UserRole.VIEWER,
        UserRole.REQUESTER,
    ],
    createTenantAccess,
    changeTenantAccessRole,
    changeTenantAccessState,
    changeTenantAccessFacilities,
    changeTenantOperationalRank,
    resetTenantAccessPassword,
    resendTenantAccessConfirmation,
    listTenantAccess,
    getTenantAccessUser,
    requireExactTenantAdmin: (_req: any, _res: any, next: any) => next(),
    findLegacyTenantAccessFields: (body: Record<string, unknown>) => Object.keys(body)
        .filter((key) => ['role', 'rankId', 'password', 'delete', 'restore'].includes(key)),
}));

import router from './tenantAccess';

function handler(method: string, path: string): any {
    for (const layer of (router as any).stack) {
        if (layer.route && layer.route.path === path && layer.route.methods[method]) {
            return layer.route.stack[layer.route.stack.length - 1].handle;
        }
    }
    throw new Error(`Route ${method} ${path} not found`);
}

function handlers(method: string, path: string): any[] {
    for (const layer of (router as any).stack) {
        if (layer.route && layer.route.path === path && layer.route.methods[method]) {
            return layer.route.stack.map((entry: any) => entry.handle);
        }
    }
    throw new Error(`Route ${method} ${path} not found`);
}

async function runRoute(method: string, path: string, req: any, res: any): Promise<void> {
    const chain = handlers(method, path);
    const dispatch = async (index: number): Promise<void> => {
        if (index >= chain.length) return;
        await new Promise<void>((resolve, reject) => {
            let nextCalled = false;
            const next = (error?: unknown) => {
                if (nextCalled) return;
                nextCalled = true;
                if (error) reject(error);
                else dispatch(index + 1).then(resolve, reject);
            };
            Promise.resolve(chain[index](req, res, next)).then(() => {
                if (!nextCalled) resolve();
            }, reject);
        });
    };
    await dispatch(0);
}

function response() {
    return {
        status: vi.fn().mockReturnThis(),
        json: vi.fn().mockReturnThis(),
    } as any;
}

const reqUser = {
    id: 'admin-1',
    companyId: 'company-1',
    name: 'Admin',
    email: 'admin@example.com',
    role: UserRole.ADMIN,
};

const TARGET_ID = '11111111-1111-4111-8111-111111111111';
const FACILITY_ID = '22222222-2222-4222-8222-222222222222';
const VERSION = '2026-07-14T10:00:00.000Z';

beforeEach(() => {
    vi.clearAllMocks();
    getTenantPrisma.mockReturnValue({});
    listTenantAccess.mockResolvedValue([]);
    getTenantAccessUser.mockResolvedValue({ id: 'target-1' });
});
describe('tenant access route contract', () => {
    it.each([
        ['post', '/', { name: 'x', email: 'not-email' }],
        ['post', '/', { name: 'Valid User', email: 'valid@example.com', facilityIds: [FACILITY_ID, FACILITY_ID] }],
        ['post', '/', { name: 'Valid User', email: 'valid@example.com', unknown: true }],
        ['patch', '/:id/role', { expectedVersion: VERSION, accessRole: 'SUPER_ADMIN' }],
        ['patch', '/:id/state', { expectedVersion: VERSION, action: 'APPROVE', status: UserStatus.APPROVED }],
        ['patch', '/:id/facilities', { expectedVersion: VERSION, facilityIds: [FACILITY_ID, FACILITY_ID] }],
        ['patch', '/:id/operational-rank', { expectedVersion: VERSION }],
        ['post', '/:id/reset-password', { expectedVersion: 'v1' }],
        ['post', '/:id/resend-confirmation', { expectedVersion: VERSION, extra: true }],
    ] as const)('rejects hostile %s %s input before any service side effect', async (method, path, body) => {
        const res = response();
        await runRoute(method, path, {
            user: reqUser,
            params: path.includes(':id') ? { id: TARGET_ID } : {},
            body,
        }, res);

        expect(res.status).toHaveBeenCalledWith(400);
        expect(res.json).toHaveBeenCalledWith({
            success: false,
            error: { code: 'VALIDATION_ERROR', message: 'Request validation failed' },
        });
        expect(createTenantAccess).not.toHaveBeenCalled();
        expect(changeTenantAccessRole).not.toHaveBeenCalled();
        expect(changeTenantAccessState).not.toHaveBeenCalled();
        expect(changeTenantAccessFacilities).not.toHaveBeenCalled();
        expect(changeTenantOperationalRank).not.toHaveBeenCalled();
        expect(resetTenantAccessPassword).not.toHaveBeenCalled();
        expect(resendTenantAccessConfirmation).not.toHaveBeenCalled();
    });

    it('accepts an explicit null operational rank clear and consumes the validated version', async () => {
        changeTenantOperationalRank.mockResolvedValue({ id: TARGET_ID, operationalRankId: null });
        const res = response();
        await runRoute('patch', '/:id/operational-rank', {
            user: reqUser,
            params: { id: TARGET_ID },
            body: { expectedVersion: VERSION, operationalRankId: null },
        }, res);

        expect(changeTenantOperationalRank).toHaveBeenCalledWith(
            expect.anything(),
            expect.objectContaining({ companyId: 'company-1' }),
            TARGET_ID,
            VERSION,
            null,
        );
        expect(res.json).toHaveBeenCalledWith({
            success: true,
            data: { id: TARGET_ID, operationalRankId: null },
        });
    });

    it('rejects a mixed legacy role payload before calling the service', async () => {
        const res = response();
        await handler('post', '/')({
            user: reqUser,
            body: { name: 'New User', email: 'new@example.com', role: UserRole.ADMIN },
        } as any, res);

        expect(res.status).toHaveBeenCalledWith(400);
        expect(res.json).toHaveBeenCalledWith(expect.objectContaining({
            error: { code: 'FIELD_MOVED_TO_TENANT_ACCESS', message: expect.any(String) },
        }));
        expect(createTenantAccess).not.toHaveBeenCalled();
    });

    it('requires expectedVersion and never accepts role fields on the state endpoint', async () => {
        const res = response();
        await handler('patch', '/:id/state')({
            user: reqUser,
            params: { id: 'target-1' },
            body: { status: UserStatus.APPROVED, role: UserRole.ADMIN },
        } as any, res);

        expect(res.status).toHaveBeenCalledWith(400);
        expect(changeTenantAccessState).not.toHaveBeenCalled();
    });

    it('passes role mutation through the server-side access service', async () => {
        const data = { id: 'target-1', accessRole: UserRole.MANAGER };
        changeTenantAccessRole.mockResolvedValue(data);
        const res = response();
        await handler('patch', '/:id/role')({
            user: reqUser,
            params: { id: 'target-1' },
            body: { expectedVersion: '2026-07-14T10:00:00.000Z', accessRole: UserRole.MANAGER },
        } as any, res);

        expect(changeTenantAccessRole).toHaveBeenCalledWith(
            expect.anything(),
            expect.objectContaining({ id: 'admin-1', role: UserRole.ADMIN }),
            'target-1',
            '2026-07-14T10:00:00.000Z',
            UserRole.MANAGER,
        );
        expect(res.json).toHaveBeenCalledWith({ success: true, data });
    });

    it('covers every tenant-access mutation route with the server-side actor and version', async () => {
        listTenantAccess.mockResolvedValue([{ id: 'target-1' }]);
        getTenantAccessUser.mockResolvedValue({ id: 'target-1', accessRole: UserRole.TECHNICIAN });
        createTenantAccess.mockResolvedValue({ id: 'created-1' });
        changeTenantAccessState.mockResolvedValue({ id: 'target-1', status: UserStatus.PENDING });
        changeTenantAccessFacilities.mockResolvedValue({ id: 'target-1', facilityIds: ['facility-1'] });
        changeTenantOperationalRank.mockResolvedValue({ id: 'target-1', operationalRankId: 'rank-1' });
        resetTenantAccessPassword.mockResolvedValue({ id: 'target-1' });
        resendTenantAccessConfirmation.mockResolvedValue({ id: 'target-1' });

        const listRes = response();
        await handler('get', '/')({ user: reqUser, body: {}, params: {} } as any, listRes);
        expect(listRes.json).toHaveBeenCalledWith({ success: true, data: [{ id: 'target-1' }] });

        const getRes = response();
        await handler('get', '/:id')({ user: reqUser, body: {}, params: { id: 'target-1' } } as any, getRes);
        expect(getTenantAccessUser).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ companyId: 'company-1' }), 'target-1');

        const createRes = response();
        await handler('post', '/')({ user: reqUser, body: {
            name: 'New User', email: 'new@example.com', accessRole: UserRole.TECHNICIAN,
            operationalRankId: 'rank-1', facilityIds: ['facility-1'], partIds: ['part-1'],
        } } as any, createRes);
        expect(createRes.status).toHaveBeenCalledWith(201);
        expect(createTenantAccess).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ id: 'admin-1' }), expect.objectContaining({ email: 'new@example.com' }));

        const stateRes = response();
        await handler('patch', '/:id/state')({ user: reqUser, params: { id: 'target-1' }, body: {
            expectedVersion: 'v1', action: 'APPROVE',
        } } as any, stateRes);
        expect(changeTenantAccessState).toHaveBeenCalledWith(expect.anything(), expect.anything(), 'target-1', 'v1', expect.objectContaining({ action: 'APPROVE' }));

        const facilitiesRes = response();
        await handler('patch', '/:id/facilities')({ user: reqUser, params: { id: 'target-1' }, body: { expectedVersion: 'v2', facilityIds: ['facility-1'] } } as any, facilitiesRes);
        expect(changeTenantAccessFacilities).toHaveBeenCalledWith(expect.anything(), expect.anything(), 'target-1', 'v2', ['facility-1']);

        const rankRes = response();
        await handler('patch', '/:id/operational-rank')({ user: reqUser, params: { id: 'target-1' }, body: { expectedVersion: 'v3', operationalRankId: null } } as any, rankRes);
        expect(changeTenantOperationalRank).toHaveBeenCalledWith(expect.anything(), expect.anything(), 'target-1', 'v3', null);

        const resetRes = response();
        await handler('post', '/:id/reset-password')({ user: reqUser, params: { id: 'target-1' }, body: { expectedVersion: 'v4' } } as any, resetRes);
        expect(resetTenantAccessPassword).toHaveBeenCalledWith(expect.anything(), expect.anything(), 'target-1', 'v4');

        const resendRes = response();
        await handler('post', '/:id/resend-confirmation')({ user: reqUser, params: { id: 'target-1' }, body: { expectedVersion: 'v5' } } as any, resendRes);
        expect(resendTenantAccessConfirmation).toHaveBeenCalledWith(expect.anything(), expect.anything(), 'target-1', 'v5');
    });

    it('rejects malformed bodies, target ids, versions, and operational ranks before services', async () => {
        const cases: Array<[string, string, any, string]> = [
            ['post', '/', [], 'INVALID_ACCESS_PAYLOAD'],
            ['get', '/:id', {}, 'INVALID_TARGET_ID'],
            ['patch', '/:id/role', { expectedVersion: 'v1', role: UserRole.ADMIN }, 'FIELD_MOVED_TO_TENANT_ACCESS'],
            ['patch', '/:id/facilities', { expectedVersion: 'v1', facilityIds: [], unsupported: true }, 'INVALID_ACCESS_PAYLOAD'],
            ['patch', '/:id/operational-rank', { expectedVersion: 'v1', operationalRankId: 7 }, 'INVALID_OPERATIONAL_RANK'],
        ];
        for (const [method, path, body, code] of cases) {
            const res = response();
            const params = path === '/:id' ? {} : path.includes('/:id/') ? { id: 'target-1' } : {};
            await handler(method, path)({ user: reqUser, params, body } as any, res);
            expect(res.status).toHaveBeenCalledWith(400);
            expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ error: expect.objectContaining({ code }) }));
        }
        const missingVersion = response();
        await handler('post', '/:id/reset-password')({ user: reqUser, params: { id: 'target-1' }, body: {} } as any, missingVersion);
        expect(missingVersion.status).toHaveBeenCalledWith(400);
        expect(resetTenantAccessPassword).not.toHaveBeenCalled();
    });

    it('keeps route errors in the stable HttpError/500 envelopes', async () => {
        changeTenantAccessRole.mockRejectedValueOnce(new HttpError(409, 'STALE_VERSION', 'reload'));
        const typed = response();
        await handler('patch', '/:id/role')({ user: reqUser, params: { id: 'target-1' }, body: { expectedVersion: 'v1', accessRole: UserRole.MANAGER } } as any, typed);
        expect(typed.status).toHaveBeenCalledWith(409);
        expect(typed.json).toHaveBeenCalledWith(expect.objectContaining({ error: { code: 'STALE_VERSION', message: 'reload' } }));

        listTenantAccess.mockRejectedValueOnce(new Error('database unavailable'));
        const failed = response();
        await handler('get', '/')({ user: reqUser, body: {}, params: {} } as any, failed);
        expect(failed.status).toHaveBeenCalledWith(500);
        expect(failed.json).toHaveBeenCalledWith(expect.objectContaining({ error: { code: 'TENANT_ACCESS_LIST_FAILED', message: 'Failed to list tenant access' } }));
    });
});
