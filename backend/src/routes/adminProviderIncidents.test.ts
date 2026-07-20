import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ConflictError } from '../utils/errors';

const mocks = vi.hoisted(() => ({
    acknowledge: vi.fn(),
    recover: vi.fn(),
    getState: vi.fn(),
    auditCreate: vi.fn(),
    transaction: vi.fn(),
}));

vi.mock('../config/database', () => ({
    prisma: {
        adminAuditLog: { create: mocks.auditCreate },
        $transaction: mocks.transaction,
    },
}));

vi.mock('../services/sendgridDeliverabilityMonitor', () => ({
    acknowledgeSendGridIncidentInTransaction: mocks.acknowledge,
    recoverSendGridSenderInTransaction: mocks.recover,
    getSendGridProviderState: mocks.getState,
}));

import router from './adminProviderIncidents';

function stack(method: string, path: string): any[] {
    const layer = (router as any).stack.find((entry: any) => entry.route?.path === path && entry.route.methods[method]);
    if (!layer) throw new Error(`Missing ${method} ${path}`);
    return layer.route.stack.map((entry: any) => entry.handle);
}

function response() {
    return {
        status: vi.fn().mockReturnThis(),
        json: vi.fn().mockReturnThis(),
        send: vi.fn().mockReturnThis(),
    } as any;
}

describe('admin provider incident operations', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mocks.getState.mockResolvedValue({ senderDisabled: true, activeIncident: { id: 'incident-1' } });
        mocks.acknowledge.mockResolvedValue({
            changed: true,
            before: { incidentStatus: 'ACTIVE', senderDisabled: true },
            after: { incidentStatus: 'ACKNOWLEDGED', senderDisabled: true },
        });
        mocks.recover.mockResolvedValue({
            changed: true,
            before: { incidentStatus: 'ACKNOWLEDGED', senderDisabled: true },
            after: { incidentStatus: 'RECOVERED', senderDisabled: false },
        });
        mocks.auditCreate.mockResolvedValue({ id: 'audit-1' });
        mocks.transaction.mockImplementation(async (callback: Function) => callback({
            adminAuditLog: { create: mocks.auditCreate },
        }));
    });

    it('requires security permission and step-up on both state-changing operations', () => {
        for (const path of [
            '/sendgrid-invitation/:incidentId/acknowledge',
            '/sendgrid-invitation/:incidentId/recover',
        ]) {
            const handlers = stack('post', path);
            expect(handlers).toHaveLength(4);
            expect(handlers[0].name).toBe('');
            expect(handlers[1].name).toBe('');
        }
    });

    it('denies non-security admins and requires a fresh passkey step-up', async () => {
        const handlers = stack('post', '/sendgrid-invitation/:incidentId/recover');
        const denied = response();
        const next = vi.fn();
        await handlers[0]({
            adminUser: { id: 'admin-2', role: 'PLATFORM_ADMIN' },
            get: vi.fn(),
        } as any, denied, next);
        expect(next).not.toHaveBeenCalled();
        expect(denied.status).toHaveBeenCalledWith(403);
        expect(mocks.auditCreate).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({
                action: 'SENDGRID_SENDER_RECOVER',
                result: { outcome: 'denied', code: 'ADMIN_PERMISSION_DENIED' },
            }),
        }));

        await handlers[0]({ adminUser: { id: 'admin-1', role: 'SUPER_ADMIN' } } as any, response(), next);
        expect(next).toHaveBeenCalledOnce();

        const stale = response();
        const stepUpNext = vi.fn();
        await handlers[1]({
            adminUser: { id: 'admin-1', role: 'SUPER_ADMIN' }, adminSessionId: 'session-1',
            adminAuthLevel: 'PASSWORD_TOTP', adminStepUpAt: null,
            get: vi.fn(),
        } as any, stale, stepUpNext);
        expect(stepUpNext).not.toHaveBeenCalled();
        expect(stale.status).toHaveBeenCalledWith(403);

        await handlers[1]({
            adminUser: { id: 'admin-1', role: 'SUPER_ADMIN' }, adminSessionId: 'session-1',
            adminAuthLevel: 'PASSWORD_WEBAUTHN', adminStepUpAt: new Date(),
        } as any, response(), stepUpNext);
        expect(stepUpNext).toHaveBeenCalledOnce();
    });

    it('keeps acknowledgement and recovery as separate explicit service calls', async () => {
        const acknowledge = stack('post', '/sendgrid-invitation/:incidentId/acknowledge').at(-1)!;
        const recover = stack('post', '/sendgrid-invitation/:incidentId/recover').at(-1)!;
        const req = { params: { incidentId: '11111111-1111-4111-8111-111111111111' }, adminUser: { id: 'admin-1' } } as any;

        const ackRes = response();
        await acknowledge(req, ackRes);
        expect(mocks.acknowledge).toHaveBeenCalledWith(
            req.params.incidentId,
            'admin-1',
            expect.objectContaining({ adminAuditLog: expect.any(Object) }),
        );
        expect(mocks.recover).not.toHaveBeenCalled();
        expect(ackRes.status).toHaveBeenCalledWith(204);
        expect(mocks.auditCreate).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({
                action: 'SENDGRID_INCIDENT_ACKNOWLEDGE',
                result: { outcome: 'success', code: 'OK', changed: true },
                beforeAfter: {
                    before: { incidentStatus: 'ACTIVE', senderDisabled: true },
                    after: { incidentStatus: 'ACKNOWLEDGED', senderDisabled: true },
                },
            }),
        }));

        const recoverRes = response();
        await recover(req, recoverRes);
        expect(mocks.recover).toHaveBeenCalledWith(
            req.params.incidentId,
            'admin-1',
            expect.objectContaining({ adminAuditLog: expect.any(Object) }),
        );
        expect(recoverRes.status).toHaveBeenCalledWith(204);
    });

    it('does not commit provider acknowledgement when its success audit cannot be persisted', async () => {
        let committed = false;
        const tx = { adminAuditLog: { create: vi.fn().mockRejectedValue(new Error('audit unavailable')) } };
        mocks.transaction.mockImplementationOnce(async (callback: Function) => {
            const result = await callback(tx);
            committed = true;
            return result;
        });
        const acknowledge = stack('post', '/sendgrid-invitation/:incidentId/acknowledge').at(-1)!;
        const res = response();

        await acknowledge({
            method: 'POST',
            originalUrl: '/api/admin/provider-incidents/sendgrid-invitation/11111111-1111-4111-8111-111111111111/acknowledge',
            params: { incidentId: '11111111-1111-4111-8111-111111111111' },
            adminUser: { id: 'admin-1', email: 'admin@neryth.com', role: 'SUPER_ADMIN' },
            get: vi.fn().mockReturnValue(undefined),
        } as any, res);

        expect(mocks.acknowledge).toHaveBeenCalled();
        expect(tx.adminAuditLog.create).toHaveBeenCalledOnce();
        expect(committed).toBe(false);
        expect(res.status).toHaveBeenCalledWith(500);
    });

    it('does not commit sender recovery when its success audit cannot be persisted', async () => {
        let committed = false;
        const tx = { adminAuditLog: { create: vi.fn().mockRejectedValue(new Error('audit unavailable')) } };
        mocks.transaction.mockImplementationOnce(async (callback: Function) => {
            const result = await callback(tx);
            committed = true;
            return result;
        });
        const recover = stack('post', '/sendgrid-invitation/:incidentId/recover').at(-1)!;
        const res = response();

        await recover({
            method: 'POST',
            originalUrl: '/api/admin/provider-incidents/sendgrid-invitation/11111111-1111-4111-8111-111111111111/recover',
            params: { incidentId: '11111111-1111-4111-8111-111111111111' },
            adminUser: { id: 'admin-1', email: 'admin@neryth.com', role: 'SUPER_ADMIN' },
            get: vi.fn().mockReturnValue(undefined),
        } as any, res);

        expect(mocks.recover).toHaveBeenCalled();
        expect(tx.adminAuditLog.create).toHaveBeenCalledOnce();
        expect(committed).toBe(false);
        expect(res.status).toHaveBeenCalledWith(500);
    });

    it('returns provider state to security readers and fails closed when state is unavailable', async () => {
        const get = stack('get', '/sendgrid-invitation').at(-1)!;
        const ok = response();
        await get({} as any, ok);
        expect(ok.json).toHaveBeenCalledWith({
            data: { senderDisabled: true, activeIncident: { id: 'incident-1' } },
        });

        mocks.getState.mockResolvedValueOnce(null);
        const missing = response();
        await get({} as any, missing);
        expect(missing.status).toHaveBeenCalledWith(503);
        expect(missing.json).toHaveBeenCalledWith({
            error: { code: 'PROVIDER_STATE_UNAVAILABLE', message: 'Provider safety state is unavailable.' },
        });

        mocks.getState.mockRejectedValueOnce(new Error('monitor unavailable'));
        const failed = response();
        await get({} as any, failed);
        expect(failed.status).toHaveBeenCalledWith(503);
        expect(failed.json).toHaveBeenCalledWith({
            error: { code: 'PROVIDER_STATE_UNAVAILABLE', message: 'Provider safety state is unavailable.' },
        });
    });

    it('rejects a malformed incident id before invoking provider operations', async () => {
        const handlers = stack('post', '/sendgrid-invitation/:incidentId/acknowledge');
        const req = { params: { incidentId: 'not-a-uuid' }, adminUser: { id: 'admin-1' } } as any;
        const res = response();
        const next = vi.fn();

        await handlers[2](req, res, next);
        expect(next).toHaveBeenCalledOnce();
        await handlers[3](req, res);

        expect(res.status).toHaveBeenCalledWith(400);
        expect(res.json).toHaveBeenCalledWith({
            error: {
                code: 'PROVIDER_INCIDENT_REQUEST_INVALID',
                message: 'Provider incident request is invalid.',
            },
        });
        expect(mocks.acknowledge).not.toHaveBeenCalled();
    });

    it('returns a generic safe error when an acknowledgement operation fails unexpectedly', async () => {
        mocks.acknowledge.mockRejectedValueOnce(new Error('provider secret must not escape'));
        const acknowledge = stack('post', '/sendgrid-invitation/:incidentId/acknowledge').at(-1)!;
        const res = response();

        await acknowledge({
            params: { incidentId: '11111111-1111-4111-8111-111111111111' },
            adminUser: { id: 'admin-1' },
        } as any, res);

        expect(res.status).toHaveBeenCalledWith(500);
        expect(res.json).toHaveBeenCalledWith({
            error: {
                code: 'PROVIDER_INCIDENT_OPERATION_FAILED',
                message: 'Provider incident operation failed.',
            },
        });
        expect(JSON.stringify(res.json.mock.calls)).not.toContain('provider secret');
    });

    it('preserves the structured conflict contract for unsafe recovery', async () => {
        mocks.recover.mockRejectedValue(new ConflictError(
            'Provider health thresholds are still breached',
            'PROVIDER_RECOVERY_UNSAFE',
        ));
        const recover = stack('post', '/sendgrid-invitation/:incidentId/recover').at(-1)!;
        const res = response();
        await recover({
            params: { incidentId: '11111111-1111-4111-8111-111111111111' },
            adminUser: { id: 'admin-1' },
        } as any, res);
        expect(res.status).toHaveBeenCalledWith(409);
        expect(res.json).toHaveBeenCalledWith({
            error: {
                code: 'PROVIDER_RECOVERY_UNSAFE',
                message: 'Provider health thresholds are still breached',
            },
        });
    });
});
