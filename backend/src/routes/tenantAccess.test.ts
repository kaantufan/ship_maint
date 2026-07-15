import { beforeEach, describe, expect, it, vi } from 'vitest';
import { UserRole, UserStatus } from '@prisma/client';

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
});
