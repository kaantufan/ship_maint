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
    reconcileTenantAccessInvitation,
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
    reconcileTenantAccessInvitation: vi.fn(),
    listTenantAccess: vi.fn(),
    getTenantAccessUser: vi.fn(),
}));

vi.mock('../config/tenantPrisma', () => ({ getTenantPrisma }));
vi.mock('../middleware/auth', () => ({
    authenticate: (_req: any, _res: any, next: any) => next(),
}));
vi.mock('../config/logger', () => ({ default: { error: vi.fn() } }));
vi.mock('../services/tenantAccessService', () => ({
    createTenantAccess,
    changeTenantAccessRole,
    changeTenantAccessState,
    changeTenantAccessFacilities,
    changeTenantOperationalRank,
    resetTenantAccessPassword,
    resendTenantAccessConfirmation,
    reconcileTenantAccessInvitation,
    listTenantAccess,
    getTenantAccessUser,
    requireExactTenantAdmin: (_req: any, _res: any, next: any) => next(),
    findLegacyTenantAccessFields: (body: Record<string, unknown>) => Object.keys(body)
        .filter((key) => ['role', 'rankId', 'password', 'delete', 'restore', 'status', 'isActive'].includes(key)),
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

beforeEach(() => {
    vi.clearAllMocks();
    getTenantPrisma.mockReturnValue({});
    listTenantAccess.mockResolvedValue([]);
    getTenantAccessUser.mockResolvedValue({ id: 'target-1' });
});
describe('tenant access route contract', () => {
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

    it('answers 400 EMAIL_UNDELIVERABLE with the reason when the service rejects the address', async () => {
        createTenantAccess.mockRejectedValue(new HttpError(
            400,
            'EMAIL_UNDELIVERABLE',
            'This email address cannot receive mail. Check it and try again.',
            { reason: 'DOMAIN_NOT_FOUND' },
        ));
        const res = response();
        await handler('post', '/')({
            user: reqUser,
            body: { name: 'New User', email: 'new@nowhere.example' },
        }, res);

        expect(res.status).toHaveBeenCalledWith(400);
        expect(res.json).toHaveBeenCalledWith({
            success: false,
            error: {
                code: 'EMAIL_UNDELIVERABLE',
                message: 'This email address cannot receive mail. Check it and try again.',
            },
            details: { reason: 'DOMAIN_NOT_FOUND' },
        });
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

    it('rejects raw and mixed lifecycle fields before the named-action service', async () => {
        for (const body of [
            { expectedVersion: 'v1', status: UserStatus.APPROVED },
            { expectedVersion: 'v1', isActive: true },
            { expectedVersion: 'v1', action: 'APPROVE', status: UserStatus.PENDING },
        ]) {
            const res = response();
            await handler('patch', '/:id/state')({
                user: reqUser,
                params: { id: 'target-1' },
                body,
            } as any, res);
            expect(res.status).toHaveBeenCalledWith(400);
        }
        expect(changeTenantAccessState).not.toHaveBeenCalled();
    });

    it('only claims invitation delivery when the service actually queued one', async () => {
        changeTenantAccessState.mockResolvedValue({
            data: { id: 'target-1', status: UserStatus.APPROVED },
            invitationQueued: false,
        });
        const res = response();
        await handler('patch', '/:id/state')({
            user: reqUser,
            params: { id: 'target-1' },
            body: { expectedVersion: 'v1', action: 'RESTORE' },
        } as any, res);

        expect(res.json).toHaveBeenCalledWith({
            success: true,
            data: { id: 'target-1', status: UserStatus.APPROVED },
        });

        changeTenantAccessState.mockResolvedValueOnce({
            data: { id: 'target-1', status: UserStatus.PENDING },
            invitationQueued: true,
        });
        const pendingRestore = response();
        await handler('patch', '/:id/state')({
            user: reqUser,
            params: { id: 'target-1' },
            body: { expectedVersion: 'v2', action: 'RESTORE' },
        } as any, pendingRestore);
        expect(pendingRestore.json).toHaveBeenCalledWith({
            success: true,
            message: 'Invitation queued',
            data: { id: 'target-1', status: UserStatus.PENDING },
        });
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
        changeTenantAccessState.mockResolvedValue({
            data: { id: 'target-1', status: UserStatus.PENDING },
            invitationQueued: true,
        });
        changeTenantAccessFacilities.mockResolvedValue({ id: 'target-1', facilityIds: ['facility-1'] });
        changeTenantOperationalRank.mockResolvedValue({ id: 'target-1', operationalRankId: 'rank-1' });
        resetTenantAccessPassword.mockResolvedValue({ id: 'target-1' });
        resendTenantAccessConfirmation.mockResolvedValue({ id: 'target-1' });
        reconcileTenantAccessInvitation.mockResolvedValue({ id: 'target-1' });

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
        expect(createRes.json).toHaveBeenCalledWith({
            success: true,
            message: 'Invitation queued',
            data: { id: 'created-1' },
        });
        expect(createTenantAccess).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ id: 'admin-1' }), expect.objectContaining({ email: 'new@example.com' }));

        const stateRes = response();
        await handler('patch', '/:id/state')({ user: reqUser, params: { id: 'target-1' }, body: {
            expectedVersion: 'v1', action: 'APPROVE',
        } } as any, stateRes);
        expect(changeTenantAccessState).toHaveBeenCalledWith(expect.anything(), expect.anything(), 'target-1', 'v1', expect.objectContaining({ action: 'APPROVE' }));
        expect(stateRes.json).toHaveBeenCalledWith(expect.objectContaining({ message: 'Invitation queued' }));

        const facilitiesRes = response();
        await handler('patch', '/:id/facilities')({ user: reqUser, params: { id: 'target-1' }, body: { expectedVersion: 'v2', facilityIds: ['facility-1'] } } as any, facilitiesRes);
        expect(changeTenantAccessFacilities).toHaveBeenCalledWith(expect.anything(), expect.anything(), 'target-1', 'v2', ['facility-1']);
        expect(facilitiesRes.json).toHaveBeenCalledWith({
            success: true,
            data: { id: 'target-1', facilityIds: ['facility-1'] },
        });

        const rankRes = response();
        await handler('patch', '/:id/operational-rank')({ user: reqUser, params: { id: 'target-1' }, body: { expectedVersion: 'v3', operationalRankId: null } } as any, rankRes);
        expect(changeTenantOperationalRank).toHaveBeenCalledWith(expect.anything(), expect.anything(), 'target-1', 'v3', null);

        const resetRes = response();
        await handler('post', '/:id/reset-password')({ user: reqUser, params: { id: 'target-1' }, body: { expectedVersion: 'v4' } } as any, resetRes);
        expect(resetTenantAccessPassword).toHaveBeenCalledWith(expect.anything(), expect.anything(), 'target-1', 'v4');

        const reconciliationRes = response();
        await handler('post', '/:id/invitation-reconciliation')({
            user: reqUser,
            params: { id: 'target-1' },
            body: {
                outboxId: 'outbox-1',
                expectedVersion: 'v5',
                expectedOutboxVersion: '2026-07-19T10:00:00.000Z',
                decision: 'RETRY_APPROVED',
                reasonCode: 'PROVIDER_CONFIRMED_NOT_ACCEPTED',
            },
        } as any, reconciliationRes);
        expect(reconcileTenantAccessInvitation).toHaveBeenCalledWith(
            expect.anything(),
            expect.objectContaining({ role: UserRole.ADMIN, companyId: 'company-1' }),
            'target-1',
            {
                outboxId: 'outbox-1',
                expectedVersion: 'v5',
                expectedOutboxVersion: '2026-07-19T10:00:00.000Z',
                decision: 'RETRY_APPROVED',
                reasonCode: 'PROVIDER_CONFIRMED_NOT_ACCEPTED',
            },
        );
        expect(reconciliationRes.json).toHaveBeenCalledWith({ success: true, data: { id: 'target-1' } });

        const resendRes = response();
        await handler('post', '/:id/resend-confirmation')({ user: reqUser, params: { id: 'target-1' }, body: { expectedVersion: 'v5' } } as any, resendRes);
        expect(resendTenantAccessConfirmation).toHaveBeenCalledWith(expect.anything(), expect.anything(), 'target-1', 'v5');
        expect(resendRes.json).toHaveBeenCalledWith({
            success: true,
            message: 'Invitation queued',
            data: { id: 'target-1' },
        });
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

    it('returns cooldown retryAt without provider or invitation secrets', async () => {
        resendTenantAccessConfirmation.mockRejectedValueOnce(new HttpError(
            409,
            'INVITATION_RESEND_COOLDOWN',
            'Invitation resend is temporarily unavailable',
            { retryAt: '2026-07-17T11:00:00.000Z' },
        ));
        const res = response();
        await handler('post', '/:id/resend-confirmation')({
            user: reqUser,
            params: { id: 'target-1' },
            body: { expectedVersion: 'v1' },
        } as any, res);
        expect(res.status).toHaveBeenCalledWith(409);
        const body = res.json.mock.calls[0][0];
        expect(body).toEqual(expect.objectContaining({
            error: expect.objectContaining({
                code: 'INVITATION_RESEND_COOLDOWN',
            }),
            details: { retryAt: '2026-07-17T11:00:00.000Z' },
        }));
        expect(JSON.stringify(body)).not.toMatch(/providerMessageId|emailVerificationToken|payload|headers|body|lastError/);
    });
});
