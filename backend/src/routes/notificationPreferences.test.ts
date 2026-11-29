import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    getTenantPrisma: vi.fn(),
    logger: { error: vi.fn(), info: vi.fn() },
}));

vi.mock('../config/tenantPrisma', () => ({ getTenantPrisma: mocks.getTenantPrisma }));
vi.mock('../config/logger', () => ({ default: mocks.logger }));
vi.mock('../middleware/auth', () => ({
    authenticate: (_req: unknown, _res: unknown, next: () => void) => next(),
}));

import router from './notificationPreferences';

function handler(method: string, path: string) {
    const layer: any = (router as any).stack.find((entry: any) => entry.route?.path === path && entry.route.methods[method]);
    if (!layer) throw new Error(`Missing ${method.toUpperCase()} ${path}`);
    return layer.route.stack[layer.route.stack.length - 1].handle;
}

function response() {
    const res: any = { statusCode: 200, body: undefined };
    res.status = vi.fn((status: number) => { res.statusCode = status; return res; });
    res.json = vi.fn((body: unknown) => { res.body = body; return res; });
    return res;
}

const user = { id: 'user-1', companyId: 'company-1' };

describe('notification preference procurement event coverage', () => {
    let db: any;

    beforeEach(() => {
        vi.clearAllMocks();
        db = {
            notificationPreference: {
                findMany: vi.fn().mockResolvedValue([]),
                upsert: vi.fn().mockImplementation(async ({ create }: any) => ({ id: `${create.channel}-${create.type}`, ...create })),
            },
        };
        mocks.getTenantPrisma.mockReturnValue(db);
    });

    it('returns every new procurement notification type in the default set', async () => {
        const res = response();
        await handler('get', '/preferences')({ user }, res);

        expect(res.statusCode).toBe(200);
        expect(res.body.isDefault).toBe(true);
        const types = new Set(res.body.data.map((item: any) => item.type));
        expect(types).toEqual(new Set([
            'MATERIAL_REQUEST_SUBMITTED',
            'MATERIAL_REQUEST_APPROVED',
            'MATERIAL_REQUEST_REJECTED',
            'MATERIAL_REQUEST_REOPENED',
            'MATERIAL_REQUEST_CANCELLED',
            'MATERIAL_REQUEST_CONVERTED',
            'PURCHASE_ORDER_APPROVAL_REQUIRED',
            'PURCHASE_ORDER_APPROVED',
            'PURCHASE_ORDER_REJECTED',
            'PURCHASE_ORDER_REOPENED',
            'PURCHASE_ORDER_CANCELLED',
            'PURCHASE_ORDER_PARTIALLY_RECEIVED',
            'PURCHASE_ORDER_RECEIVED',
            'WO_ASSIGNED',
            'WO_COMPLETED',
            'SLA_WARNING',
            'SLA_BREACH',
            'CERTIFICATE_EXPIRING',
            'SURVEY_DUE',
            'LOW_STOCK',
            'MAINTENANCE_REMINDER',
            'COUNTER_THRESHOLD',
            'APPROVAL_REQUESTED',
        ]));
        expect(res.body.mandatorySecurityTypes).toEqual([
            'SECURITY_PASSWORD_RESET',
            'SECURITY_NEW_DEVICE_LOGIN',
            'SECURITY_DEVICE_DELETION_CONFIRMATION',
            'SECURITY_PASSWORD_CHANGED',
            'SECURITY_EMAIL_CHANGE_NEW',
            'SECURITY_EMAIL_CHANGE_OLD',
            'SECURITY_ACCOUNT_DEACTIVATED',
        ]);
    });

    it('upserts procurement preferences and preserves partial validation warnings', async () => {
        const res = response();
        await handler('put', '/preferences')({
            user,
            body: {
                preferences: [
                    { channel: 'IN_APP', type: 'PURCHASE_ORDER_APPROVED', enabled: true },
                    { channel: 'EMAIL', type: 'MATERIAL_REQUEST_REJECTED', enabled: false },
                    { channel: 'EMAIL', type: 'PURCHASE_ORDER_RECEIVED', enabled: 'yes' },
                ],
            },
        }, res);

        expect(res.statusCode).toBe(200);
        expect(res.body.data).toHaveLength(2);
        expect(res.body.warnings).toEqual(['enabled must be boolean for EMAIL/PURCHASE_ORDER_RECEIVED']);
        expect(db.notificationPreference.upsert).toHaveBeenCalledTimes(2);
        expect(db.notificationPreference.upsert).toHaveBeenCalledWith(expect.objectContaining({
            where: { userId_channel_type_companyId: {
                userId: 'user-1', channel: 'IN_APP', type: 'PURCHASE_ORDER_APPROVED', companyId: 'company-1',
            } },
        }));
    });

    it('excludes malformed preference entries instead of coercing their type fields', async () => {
        const res = response();
        await handler('put', '/preferences')({
            user,
            body: {
                preferences: [
                    { channel: 'IN_APP', type: 'WO_ASSIGNED', enabled: true },
                    { channel: 'EMAIL', type: { valueOf: () => 'WO_COMPLETED' }, enabled: false },
                    null,
                    42,
                ],
            },
        }, res);

        expect(res.statusCode).toBe(200);
        expect(res.body.data).toHaveLength(1);
        expect(res.body.warnings).toEqual([
            'Invalid preference entry',
            'Invalid preference entry',
            'Invalid preference entry',
        ]);
        expect(db.notificationPreference.upsert).toHaveBeenCalledTimes(1);
    });

    it('returns the canonical validation envelope when every preference is invalid', async () => {
        const res = response();
        await handler('put', '/preferences')({
            user,
            body: { preferences: [null, { channel: 'SMS', type: 'UNKNOWN', enabled: 'yes' }] },
        }, res);

        expect(res.statusCode).toBe(400);
        expect(res.body).toEqual({
            error: {
                code: 'INVALID_NOTIFICATION_PREFERENCES',
                message: 'All notification preferences are invalid',
                details: ['Invalid preference entry', 'Invalid channel: SMS'],
            },
        });
        expect(db.notificationPreference.upsert).not.toHaveBeenCalled();
    });

    it('rejects attempts to disable mandatory security delivery without persisting a preference', async () => {
        const res = response();
        await handler('put', '/preferences')({
            user,
            body: {
                preferences: [{
                    channel: 'EMAIL',
                    type: 'SECURITY_PASSWORD_CHANGED',
                    enabled: false,
                }],
            },
        }, res);

        expect(res.statusCode).toBe(400);
        expect(res.body).toEqual({
            error: {
                code: 'MANDATORY_SECURITY_NOTIFICATION',
                message: 'Mandatory security notifications cannot be disabled',
            },
        });
        expect(db.notificationPreference.upsert).not.toHaveBeenCalled();
    });
});
