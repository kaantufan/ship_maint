import { Readable } from 'node:stream';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    disconnect: vi.fn().mockResolvedValue(undefined),
    getTenantDb: vi.fn(),
    refresh: vi.fn(),
    setReady: vi.fn(),
    disabled: vi.fn(),
    claim: vi.fn(),
    process: vi.fn(),
}));

vi.mock('../config/database', () => ({ prisma: { $disconnect: mocks.disconnect } }));
vi.mock('../config/tenantPrisma', () => ({ getTenantPrisma: mocks.getTenantDb }));
vi.mock('../services/sendgridDeliverabilityMonitor', () => ({
    runSendGridDeliverabilityMonitor: mocks.refresh,
    setSendGridMonitorReady: mocks.setReady,
    isSendGridInvitationSenderDisabled: mocks.disabled,
}));
vi.mock('../services/notificationOutboxService', () => ({
    claimCommissioningNotificationOutboxRow: mocks.claim,
    processNotificationOutboxRow: mocks.process,
}));

import {
    dispatchCommissioningOutbox,
    parseCommissioningDispatchInput,
    readBoundedStdin,
} from './dispatchCommissioningOutbox';

const SHA = 'a'.repeat(40);
const ENV = {
    NODE_ENV: 'production',
    CUTOVER_WRITE_MODE: 'blocked',
    CUTOVER_CONTROL_PLANE_COMMISSIONING: 'true',
} as NodeJS.ProcessEnv;

function input(phase: 'provision' | 'activate' = 'provision') {
    return {
        schemaVersion: 1 as const,
        expectedSha: SHA,
        phase,
        companyId: 'company-1',
        recipientEmail: 'commission.member@example.test',
    };
}

function dependencies(overrides: Record<string, unknown> = {}) {
    const calls: string[] = [];
    let nowIndex = 0;
    return {
        calls,
        value: {
            getTenantDb: (companyId: string) => {
                calls.push(`tenant:${companyId}`);
                return { name: 'tenant-db' };
            },
            refreshProviderMonitor: async () => { calls.push('monitor:refresh'); },
            setProviderMonitorReady: async (ready: boolean) => { calls.push(`monitor:${ready}`); },
            providerDisabled: async () => { calls.push('monitor:check'); return false; },
            claim: async () => {
                calls.push('claim');
                return {
                    id: 'outbox-1', companyId: 'company-1', recipientId: 'recipient-1',
                    invitationId: 'intent-1', eventType: 'TENANT_ACCESS_INVITATION', lockToken: 'lock-1',
                    dispatchToken: { opaque: true },
                };
            },
            process: async () => { calls.push('process'); return 'sent' as const; },
            now: () => new Date(`2026-08-11T10:00:0${nowIndex++}.987Z`),
            ...overrides,
        },
    };
}

describe('blocked-mode commissioning outbox dispatcher', () => {
    beforeEach(() => vi.clearAllMocks());

    it('accepts only the exact bounded stdin schema and phase map', () => {
        expect(parseCommissioningDispatchInput(JSON.stringify(input()))).toEqual(input());
        expect(parseCommissioningDispatchInput(JSON.stringify({
            schemaVersion: 1, expectedSha: SHA, phase: 'reset',
        }))).toEqual({ schemaVersion: 1, expectedSha: SHA, phase: 'reset' });

        for (const hostile of [
            '', '{', '[]', JSON.stringify({ ...input(), unknown: true }),
            JSON.stringify({ ...input(), phase: 'unknown' }),
            JSON.stringify({ ...input(), companyId: '../foreign' }),
            JSON.stringify({ ...input(), recipientEmail: 'UPPER@example.test' }),
            `{"schemaVersion":1,"schemaVersion":1,"expectedSha":"${SHA}","phase":"reset"}`,
            `{"schemaVersion":1,"\\u0073chemaVersion":1,"expectedSha":"${SHA}","phase":"reset"}`,
        ]) expect(() => parseCommissioningDispatchInput(hostile)).toThrow();
    });

    it('bounds streaming stdin before JSON parsing', async () => {
        await expect(readBoundedStdin(Readable.from(['x'.repeat(4097)]))).rejects.toThrow('SIZE');
        await expect(readBoundedStdin(Readable.from([JSON.stringify(input())])))
            .resolves.toBe(JSON.stringify(input()));
    });

    it.each([
        [{ NODE_ENV: 'development', CUTOVER_WRITE_MODE: 'blocked', CUTOVER_CONTROL_PLANE_COMMISSIONING: 'true' }, 'non-production'],
        [{ NODE_ENV: 'production', CUTOVER_WRITE_MODE: 'enabled', CUTOVER_CONTROL_PLANE_COMMISSIONING: 'true' }, 'writes enabled'],
        [{ NODE_ENV: 'production', CUTOVER_WRITE_MODE: 'blocked', CUTOVER_CONTROL_PLANE_COMMISSIONING: 'false' }, 'commissioning disabled'],
    ])('rejects %s before provider, DB, or SMTP work (%s)', async (env) => {
        const harness = dependencies();
        await expect(dispatchCommissioningOutbox(input(), harness.value, env as NodeJS.ProcessEnv))
            .rejects.toThrow('RUNTIME_FORBIDDEN');
        expect(harness.calls).toEqual([]);
    });

    it('refreshes the provider narrowly, claims once, sends once, and resets fail-closed', async () => {
        const harness = dependencies();
        const receipt = await dispatchCommissioningOutbox(input(), harness.value, ENV);
        expect(harness.calls).toEqual([
            'tenant:company-1', 'monitor:refresh', 'monitor:true', 'monitor:check',
            'claim', 'process', 'monitor:false',
        ]);
        expect(receipt).toMatchObject({
            schemaVersion: 1,
            kind: 'server-switch-commissioning-outbox-dispatch',
            expectedSha: SHA,
            phase: 'provision',
            status: 'sent',
            eventType: 'TENANT_ACCESS_INVITATION',
            recipientIdentitySha256: expect.stringMatching(/^[a-f0-9]{64}$/),
            outboxIdentitySha256: expect.stringMatching(/^[a-f0-9]{64}$/),
            intentIdentitySha256: expect.stringMatching(/^[a-f0-9]{64}$/),
            completedAt: '2026-08-11T10:00:01Z',
        });
        const serialized = JSON.stringify(receipt);
        expect(serialized).not.toContain('commission.member@example.test');
        expect(serialized).not.toContain('recipient-1');
        expect(serialized).not.toContain('outbox-1');
        expect(serialized).not.toContain('intent-1');
    });

    it('uses the password-reset event for activate and performs no dispatch for reset', async () => {
        const activate = dependencies({
            claim: async () => ({
                id: 'reset-outbox', recipientId: 'recipient-1', invitationId: 'reset-intent',
                dispatchToken: { opaque: true },
            }),
        });
        await expect(dispatchCommissioningOutbox(input('activate'), activate.value, ENV))
            .resolves.toMatchObject({ phase: 'activate', status: 'sent', eventType: 'SECURITY_PASSWORD_RESET' });

        const reset = dependencies();
        await expect(dispatchCommissioningOutbox({
            schemaVersion: 1, expectedSha: SHA, phase: 'reset',
        }, reset.value, ENV)).resolves.toMatchObject({
            phase: 'reset', status: 'not-required', eventType: null,
            completedAt: '2026-08-11T10:00:00Z',
        });
        expect(reset.calls).toEqual([]);
    });

    it.each([
        ['provider disabled', { providerDisabled: async () => true }],
        ['provider monitor failed', { refreshProviderMonitor: async () => { throw new Error('provider-secret'); } }],
        ['row missing or foreign', { claim: async () => { throw new Error('not-exact'); } }],
        ['provider rejected', { process: async () => 'retry' as const }],
        ['accepted finalization unknown', { process: async () => 'unknown' as const }],
    ])('fails %s, returns no receipt, and always closes monitor readiness', async (_name, override) => {
        const harness = dependencies(override);
        await expect(dispatchCommissioningOutbox(input(), harness.value, ENV)).rejects.toThrow();
        expect(harness.calls.at(-1)).toBe('monitor:false');
    });

    it('allows concurrent callers to process only the single successful exact claim', async () => {
        let claimed = false;
        let submissions = 0;
        const claim = async () => {
            if (claimed) throw new Error('not-exact');
            claimed = true;
            return {
                id: 'outbox-1', recipientId: 'recipient-1', invitationId: 'intent-1',
                dispatchToken: { opaque: true },
            };
        };
        const process = async () => { submissions += 1; return 'sent' as const; };
        const first = dependencies({ claim, process });
        const second = dependencies({ claim, process });
        const results = await Promise.allSettled([
            dispatchCommissioningOutbox(input(), first.value, ENV),
            dispatchCommissioningOutbox(input(), second.value, ENV),
        ]);
        expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
        expect(results.filter((result) => result.status === 'rejected')).toHaveLength(1);
        expect(submissions).toBe(1);
        expect(first.calls.at(-1)).toBe('monitor:false');
        expect(second.calls.at(-1)).toBe('monitor:false');
    });
});
