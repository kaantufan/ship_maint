import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ConflictError } from '../utils/errors';

const mocks = vi.hoisted(() => ({
    acknowledge: vi.fn(),
    recover: vi.fn(),
    getState: vi.fn(),
}));

vi.mock('../services/sendgridDeliverabilityMonitor', () => ({
    acknowledgeSendGridIncident: mocks.acknowledge,
    recoverSendGridSender: mocks.recover,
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
        mocks.acknowledge.mockResolvedValue(undefined);
        mocks.recover.mockResolvedValue(undefined);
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

    it('denies non-security admins and requires a fresh passkey step-up', () => {
        const handlers = stack('post', '/sendgrid-invitation/:incidentId/recover');
        const denied = response();
        const next = vi.fn();
        handlers[0]({ adminUser: { role: 'PLATFORM_ADMIN' } } as any, denied, next);
        expect(next).not.toHaveBeenCalled();
        expect(denied.status).toHaveBeenCalledWith(403);

        handlers[0]({ adminUser: { role: 'SUPER_ADMIN' } } as any, response(), next);
        expect(next).toHaveBeenCalledOnce();

        const stale = response();
        const stepUpNext = vi.fn();
        handlers[1]({
            adminUser: { role: 'SUPER_ADMIN' }, adminSessionId: 'session-1',
            adminAuthLevel: 'PASSWORD_TOTP', adminStepUpAt: null,
        } as any, stale, stepUpNext);
        expect(stepUpNext).not.toHaveBeenCalled();
        expect(stale.status).toHaveBeenCalledWith(403);

        handlers[1]({
            adminUser: { role: 'SUPER_ADMIN' }, adminSessionId: 'session-1',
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
        expect(mocks.acknowledge).toHaveBeenCalledWith(req.params.incidentId, 'admin-1');
        expect(mocks.recover).not.toHaveBeenCalled();
        expect(ackRes.status).toHaveBeenCalledWith(204);

        const recoverRes = response();
        await recover(req, recoverRes);
        expect(mocks.recover).toHaveBeenCalledWith(req.params.incidentId, 'admin-1');
        expect(recoverRes.status).toHaveBeenCalledWith(204);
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
