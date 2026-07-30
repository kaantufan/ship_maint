import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    prisma: {
        user: { findUnique: vi.fn() },
        company: { findUnique: vi.fn() },
        facility: { findUnique: vi.fn() },
    },
    listActivity: vi.fn(),
}));

vi.mock('../config/database', () => ({ prisma: mocks.prisma }));
vi.mock('../middleware/adminAuthorization', () => ({
    requireAdminPermission: () => (
        _req: unknown,
        _res: unknown,
        next: () => void,
    ) => next(),
}));
vi.mock('../services/adminActivityService', () => ({
    listAdminActivity: mocks.listActivity,
}));

import router from './adminActivity';

function response() {
    return {
        statusCode: 200,
        body: undefined as unknown,
        status(code: number) {
            this.statusCode = code;
            return this;
        },
        json(body: unknown) {
            this.body = body;
            return this;
        },
    };
}

function request(overrides: Record<string, unknown> = {}) {
    return {
        query: {},
        adminUser: {
            id: 'admin-1',
            role: 'SUPER_ADMIN',
        },
        ...overrides,
    };
}

function handler() {
    const layer = (router as unknown as {
        stack: Array<{
            route?: {
                path: string;
                methods: Record<string, boolean>;
                stack: Array<{ handle: (...args: unknown[]) => unknown }>;
            };
        }>;
    }).stack.find((entry) => entry.route?.path === '/' && entry.route.methods.get);
    if (!layer?.route) throw new Error('GET / missing');
    return layer.route.stack.at(-1)!.handle;
}

async function call(req = request()) {
    const res = response();
    await handler()(req, res);
    return res;
}

describe('admin activity route branch coverage', () => {
    beforeEach(() => {
        vi.resetAllMocks();
        mocks.prisma.user.findUnique.mockResolvedValue({ companyId: 'company-1' });
        mocks.prisma.company.findUnique.mockResolvedValue({ id: 'company-1' });
        mocks.prisma.facility.findUnique.mockResolvedValue({ companyId: 'company-1' });
        mocks.listActivity.mockResolvedValue({ items: [], nextCursor: null });
    });

    it('projects all filters for a privileged platform admin', async () => {
        const query = {
            companyId: 'company-1',
            userId: 'user-1',
            facilityId: 'facility-1',
            eventCode: 'WORK_ORDER_COMPLETED',
            category: 'WORK_ORDER',
            startDate: '2026-07-01T00:00:00.000Z',
            endDate: '2026-07-30T00:00:00.000Z',
            cursor: 'cursor_value',
            pageSize: '25',
        };
        const res = await call(request({ query }));
        expect(res.body).toEqual({
            data: { items: [], nextCursor: null },
        });
        expect(mocks.listActivity).toHaveBeenCalledWith({
            companyId: 'company-1',
            userId: 'user-1',
            facilityId: 'facility-1',
            eventCode: 'WORK_ORDER_COMPLETED',
            category: 'WORK_ORDER',
            startDate: new Date('2026-07-01T00:00:00.000Z'),
            endDate: new Date('2026-07-30T00:00:00.000Z'),
            cursor: 'cursor_value',
            pageSize: 25,
        }, { privileged: true });
    });

    it('uses defaults and redacts support activity', async () => {
        await call(request({
            adminUser: { id: 'support-1', role: 'PLATFORM_SUPPORT' },
        }));
        expect(mocks.listActivity).toHaveBeenCalledWith({
            companyId: undefined,
            userId: undefined,
            facilityId: undefined,
            eventCode: undefined,
            category: undefined,
            startDate: undefined,
            endDate: undefined,
            cursor: undefined,
            pageSize: 50,
        }, { privileged: false });
    });

    it.each([
        [null],
        [{ companyId: 'company-2' }],
    ])('rejects a user outside the selected company: %s', async (user) => {
        mocks.prisma.user.findUnique.mockResolvedValueOnce(user);
        const res = await call(request({
            query: { companyId: 'company-1', userId: 'user-1' },
        }));
        expect(res.statusCode).toBe(400);
        expect(res.body).toEqual({
            error: {
                code: 'ACTIVITY_SCOPE_MISMATCH',
                message: 'The selected user does not belong to the selected company.',
            },
        });
        expect(mocks.listActivity).not.toHaveBeenCalled();
    });

    it('skips the user ownership query when either filter is absent', async () => {
        await call(request({ query: { userId: 'user-1' } }));
        await call(request({ query: { companyId: 'company-1' } }));
        expect(mocks.prisma.user.findUnique).not.toHaveBeenCalled();
    });

    it('rejects a missing company', async () => {
        mocks.prisma.company.findUnique.mockResolvedValueOnce(null);
        const res = await call(request({
            query: { companyId: 'company-1' },
        }));
        expect(res.statusCode).toBe(400);
        expect((res.body as { error: { code: string } }).error.code).toBe('COMPANY_NOT_FOUND');
    });

    it.each([
        [null, undefined],
        [{ companyId: 'company-2' }, 'company-1'],
    ])('rejects facility scope mismatch: %s', async (facility, companyId) => {
        mocks.prisma.facility.findUnique.mockResolvedValueOnce(facility);
        const res = await call(request({
            query: {
                facilityId: 'facility-1',
                ...(companyId ? { companyId } : {}),
            },
        }));
        expect(res.statusCode).toBe(400);
        expect((res.body as { error: { code: string } }).error.code).toBe(
            'ACTIVITY_SCOPE_MISMATCH',
        );
    });

    it('accepts a facility without an explicit company filter', async () => {
        mocks.prisma.facility.findUnique.mockResolvedValueOnce({
            companyId: 'company-2',
        });
        const res = await call(request({
            query: { facilityId: 'facility-1' },
        }));
        expect(res.statusCode).toBe(200);
        expect(mocks.listActivity).toHaveBeenCalled();
    });

    it('maps invalid cursors separately from internal failures', async () => {
        mocks.listActivity.mockRejectedValueOnce(new Error('INVALID_CURSOR'));
        let res = await call();
        expect(res.statusCode).toBe(400);
        expect(res.body).toEqual({
            error: {
                code: 'INVALID_CURSOR',
                message: 'Activity cursor is invalid.',
            },
        });

        mocks.listActivity.mockRejectedValueOnce(new Error('database down'));
        res = await call();
        expect(res.statusCode).toBe(500);
        expect((res.body as { error: { code: string } }).error.code).toBe(
            'ACTIVITY_QUERY_FAILED',
        );

        mocks.listActivity.mockRejectedValueOnce('opaque failure');
        res = await call();
        expect(res.statusCode).toBe(500);
    });
});
