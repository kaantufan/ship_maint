import { UserRole } from '@prisma/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { createMobileRealtimeRegistry, type MobileRealtimeServer, type MobileRealtimeSocket } from './mobileRealtime';
import { type MobileAuthContext } from '../services/mobileAuthService';
import { createMobileTokenService } from '../services/mobileTokenService';

function principal(overrides: Partial<MobileAuthContext> = {}): MobileAuthContext {
    const value: MobileAuthContext = {
        accessToken: 'mobile-access-token',
        authzFingerprint: 'authz-v1',
        claims: {
            type: 'mobile_access',
            clientType: 'MOBILE',
            companyId: 'company-1',
            userId: 'user-1',
            email: 'crew@example.test',
            role: UserRole.TECHNICIAN,
            deviceId: 'device-1',
            deviceSessionId: 'session-1',
            authzVersion: 'authz-v1',
            authzWireVersion: 1,
            iat: 0,
            exp: Math.floor(Date.now() / 1_000) + 900,
        },
        device: { id: 'device-1', sessionId: 'session-1', userId: 'user-1', companyId: 'company-1', platform: 'IOS' },
        user: { id: 'user-1', companyId: 'company-1', email: 'crew@example.test', name: 'Crew', role: UserRole.TECHNICIAN, rank: null },
        ...overrides,
    };
    return value;
}

function harness() {
    type Middleware = (socket: MobileRealtimeSocket, next: (error?: Error) => void) => void | Promise<void>;
    type ConnectionHandler = (socket: MobileRealtimeSocket) => void | Promise<void>;
    const middleware: Middleware[] = [];
    const handlers = new Map<string, ConnectionHandler>();
    const namespace = {
        use: vi.fn((fn: Middleware) => middleware.push(fn)),
        on: vi.fn((event: string, fn: ConnectionHandler) => handlers.set(event, fn)),
        to: vi.fn(() => ({ emit: vi.fn() })),
    };
    const io: MobileRealtimeServer = { of: vi.fn(() => namespace) };
    const verifyAccessToken = vi.fn((token: string) => ({
        ...principal().claims,
        companyId: token.startsWith('c') ? 'company-2' : 'company-1',
        userId: token.startsWith('c') ? 'user-2' : 'user-1',
        deviceId: token.startsWith('b') || token.startsWith('c') ? 'device-2' : 'device-1',
        deviceSessionId: token.startsWith('b') || token.startsWith('c') ? 'session-2' : 'session-1',
    }));
    const authService = {
        tokenService: { ...createMobileTokenService('mobile-realtime-test-secret-at-least-32-bytes'), verifyAccessToken },
        authenticate: vi.fn().mockImplementation(async (token: string) => {
            if (token.startsWith('c')) {
                return principal({
                    device: { ...principal().device, id: 'device-2', sessionId: 'session-2', userId: 'user-2', companyId: 'company-2' },
                    user: { ...principal().user, id: 'user-2', companyId: 'company-2' },
                });
            }
            if (token.startsWith('b')) {
                return principal({
                    device: { ...principal().device, id: 'device-2', sessionId: 'session-2' },
                });
            }
            return principal();
        }),
    };
    const fieldService = {
        assertRealtimeEnabled: vi.fn().mockResolvedValue(undefined),
        authorizeRealtimeSubscription: vi.fn().mockResolvedValue({ room: 'mobile:company-1:facility-1:work:record-1' }),
    };
    const registry = createMobileRealtimeRegistry({ authService, fieldService });
    registry.register(io);
    return { middleware, handlers, namespace, authService, fieldService, registry, verifyAccessToken };
}

function socket(overrides: Record<string, unknown> = {}) {
    const handlers = new Map<string, Function>();
    const value = {
        id: crypto.randomUUID(),
        connected: true,
        conn: { transport: { name: 'websocket' } },
        handshake: { auth: { accessToken: 'a'.repeat(64) }, address: '127.0.0.1' },
        data: {},
        rooms: new Set<string>(),
        on: vi.fn((event: string, fn: Function) => handlers.set(event, fn)),
        emit: vi.fn(),
        join: vi.fn((room: string) => value.rooms.add(room)),
        leave: vi.fn((room: string) => value.rooms.delete(room)),
        disconnect: vi.fn(() => { value.connected = false; }),
        handlers,
        ...overrides,
    };
    return value;
}

async function authenticate(h: ReturnType<typeof harness>, value: ReturnType<typeof socket>) {
    const next = vi.fn();
    await h.middleware[0](value, next);
    return next;
}

describe('mobile realtime namespace', () => {
    beforeEach(() => vi.clearAllMocks());

    it('binds only to /mobile and rejects polling before authentication I/O', async () => {
        const h = harness();
        expect(h.namespace).toBeDefined();
        const candidate = socket({ conn: { transport: { name: 'polling' } } });
        const next = await authenticate(h, candidate);
        expect(next).toHaveBeenCalledWith(expect.objectContaining({ message: 'MOBILE_WEBSOCKET_REQUIRED' }));
        expect(h.authService.authenticate).not.toHaveBeenCalled();
    });

    it('requires a MOBILE access token bound to an active device', async () => {
        const h = harness();
        h.authService.authenticate.mockRejectedValueOnce(new Error('revoked'));
        const next = await authenticate(h, socket());
        expect(next).toHaveBeenCalledWith(expect.objectContaining({ message: 'MOBILE_REALTIME_UNAUTHORIZED' }));
    });

    it('rejects when signed claims and the authenticated database session do not match', async () => {
        const h = harness();
        h.authService.authenticate.mockResolvedValueOnce(principal({
            device: { ...principal().device, id: 'foreign-device' },
        }));
        const next = await authenticate(h, socket());
        expect(next).toHaveBeenCalledWith(expect.objectContaining({ message: 'MOBILE_REALTIME_UNAUTHORIZED' }));
        expect(h.fieldService.assertRealtimeEnabled).not.toHaveBeenCalled();
    });

    it('refreshes auth only for the same principal, device and session', async () => {
        const h = harness();
        const candidate = socket();
        expect(await authenticate(h, candidate)).toHaveBeenCalledWith();
        await h.handlers.get('connection')!(candidate);
        const refresh = candidate.handlers.get('auth:refresh')!;
        h.authService.authenticate.mockResolvedValueOnce(principal({
            device: { ...principal().device, id: 'foreign-device' },
        }));
        const ack = vi.fn();
        await refresh({ accessToken: 'b'.repeat(64) }, ack);
        expect(ack).toHaveBeenCalledWith(expect.objectContaining({
            error: { code: 'MOBILE_REALTIME_REAUTH_MISMATCH', message: expect.any(String) },
        }));
        expect(candidate.disconnect).toHaveBeenCalledWith(true);
    });

    it('revalidates authorization before joining a bounded authorized room', async () => {
        const h = harness();
        const candidate = socket();
        await authenticate(h, candidate);
        await h.handlers.get('connection')!(candidate);
        const subscribe = candidate.handlers.get('subscribe')!;
        const ack = vi.fn();
        await subscribe({ facilityId: '33333333-3333-4333-8333-333333333333', topic: 'WORK_ORDER', recordId: '55555555-5555-4555-8555-555555555555' }, ack);
        expect(h.fieldService.authorizeRealtimeSubscription).toHaveBeenCalledWith(expect.objectContaining({
            device: expect.objectContaining({ id: 'device-1' }),
        }), expect.any(Object));
        expect(candidate.join).toHaveBeenCalledWith('mobile:company-1:facility-1:work:record-1');
    });

    it('removes a stale work-order room when refresh detects reassignment', async () => {
        const h = harness();
        const candidate = socket();
        await authenticate(h, candidate);
        await h.handlers.get('connection')!(candidate);
        const subscription = {
            facilityId: '33333333-3333-4333-8333-333333333333',
            topic: 'WORK_ORDER',
            recordId: '55555555-5555-4555-8555-555555555555',
        };
        await candidate.handlers.get('subscribe')!(subscription, vi.fn());
        h.fieldService.authorizeRealtimeSubscription.mockRejectedValueOnce(new Error('reassigned'));

        const ack = vi.fn();
        await candidate.handlers.get('auth:refresh')!({ accessToken: 'a'.repeat(64) }, ack);

        expect(ack).toHaveBeenCalledWith(expect.objectContaining({ ok: true }));
        expect(candidate.leave).toHaveBeenCalledWith('mobile:company-1:facility-1:work:record-1');
        const result = await h.registry.publish('mobile:company-1:facility-1:work:record-1', {
            protocolVersion: 2,
            eventId: '77777777-7777-4777-8777-777777777777',
            eventType: 'RECORD_CHANGED',
        });
        expect(result).toEqual({ delivered: 0, removed: 0 });
        expect(candidate.emit).not.toHaveBeenCalledWith('mobile:event', expect.anything());
    });

    it('disconnects on refresh when the realtime kill switch changes', async () => {
        const h = harness();
        const candidate = socket();
        await authenticate(h, candidate);
        await h.handlers.get('connection')!(candidate);
        h.fieldService.assertRealtimeEnabled.mockRejectedValueOnce(new Error('kill switch'));

        await candidate.handlers.get('auth:refresh')!({ accessToken: 'a'.repeat(64) }, vi.fn());

        expect(candidate.emit).toHaveBeenCalledWith('auth:revoked', { reason: 'authorization-changed' });
        expect(candidate.disconnect).toHaveBeenCalledWith(true);
    });

    it('fails closed and removes a stale room before direct record-room publish', async () => {
        const h = harness();
        const candidate = socket();
        await authenticate(h, candidate);
        await h.handlers.get('connection')!(candidate);
        await candidate.handlers.get('subscribe')!({
            facilityId: '33333333-3333-4333-8333-333333333333',
            topic: 'WORK_ORDER',
            recordId: '55555555-5555-4555-8555-555555555555',
        }, vi.fn());
        h.fieldService.authorizeRealtimeSubscription.mockRejectedValueOnce(new Error('authorization changed'));

        const result = await h.registry.publish('mobile:company-1:facility-1:work:record-1', {
            protocolVersion: 2,
            eventId: '77777777-7777-4777-8777-777777777777',
            eventType: 'RECORD_CHANGED',
        });

        expect(result).toEqual({ delivered: 0, removed: 1 });
        expect(candidate.leave).toHaveBeenCalledWith('mobile:company-1:facility-1:work:record-1');
        expect(candidate.emit).not.toHaveBeenCalledWith('mobile:event', expect.anything());
        expect(h.namespace.to).not.toHaveBeenCalled();
    });

    it('reauthorizes each local subscriber immediately before direct publish', async () => {
        const h = harness();
        const candidate = socket();
        await authenticate(h, candidate);
        await h.handlers.get('connection')!(candidate);
        await candidate.handlers.get('subscribe')!({
            facilityId: '33333333-3333-4333-8333-333333333333',
            topic: 'WORK_ORDER',
            recordId: '55555555-5555-4555-8555-555555555555',
        }, vi.fn());

        const payload = {
            protocolVersion: 2 as const,
            eventId: '77777777-7777-4777-8777-777777777777',
            eventType: 'RECORD_CHANGED' as const,
        };
        const result = await h.registry.publish('mobile:company-1:facility-1:work:record-1', payload);

        expect(result).toEqual({ delivered: 1, removed: 0 });
        expect(h.fieldService.authorizeRealtimeSubscription).toHaveBeenCalledTimes(2);
        expect(candidate.emit).toHaveBeenCalledWith('mobile:event', payload);
        expect(h.namespace.to).not.toHaveBeenCalled();
    });

    it('bounds reconnect storms before database authentication', async () => {
        const h = harness();
        for (let index = 0; index < 21; index += 1) {
            await authenticate(h, socket({ id: `storm-${index}` }));
        }
        expect(h.authService.authenticate.mock.calls.length).toBeLessThan(21);
    });

    it('throttles one abusive device without sharing its budget with another device or tenant behind the same NAT', async () => {
        const h = harness();
        for (let index = 0; index < 21; index += 1) {
            await authenticate(h, socket({
                id: `bad-device-${index}`,
                handshake: { auth: { accessToken: 'a'.repeat(64) }, address: '10.0.0.1' },
            }));
        }
        const callsAfterBadDevice = h.authService.authenticate.mock.calls.length;

        const secondDevice = socket({
            handshake: { auth: { accessToken: 'b'.repeat(64) }, address: '10.0.0.1' },
        });
        expect(await authenticate(h, secondDevice)).toHaveBeenCalledWith();
        const secondTenant = socket({
            handshake: { auth: { accessToken: 'c'.repeat(64) }, address: '10.0.0.1' },
        });
        expect(await authenticate(h, secondTenant)).toHaveBeenCalledWith();
        expect(h.authService.authenticate).toHaveBeenCalledTimes(callsAfterBadDevice + 2);
    });

    it('disconnects only the locally registered tenant/principal/device sockets on revocation', async () => {
        const h = harness();
        const candidate = socket();
        await authenticate(h, candidate);
        await h.handlers.get('connection')!(candidate);
        await candidate.handlers.get('subscribe')!({
            facilityId: '33333333-3333-4333-8333-333333333333',
            topic: 'WORK_ORDER',
            recordId: '55555555-5555-4555-8555-555555555555',
        }, vi.fn());
        expect(h.registry.disconnectDevice('other-company', 'user-1', 'device-1', 'revoked')).toBe(0);
        expect(h.registry.disconnectDevice('company-1', 'user-1', 'device-1', 'revoked')).toBe(1);
        expect(candidate.emit).toHaveBeenCalledWith('auth:revoked', { reason: 'revoked' });
        expect(candidate.disconnect).toHaveBeenCalledWith(true);
        await expect(h.registry.publish('mobile:company-1:facility-1:work:record-1', {
            protocolVersion: 2,
            eventId: '77777777-7777-4777-8777-777777777777',
            eventType: 'RECORD_CHANGED',
        })).resolves.toEqual({ delivered: 0, removed: 0 });
        expect(candidate.emit).not.toHaveBeenCalledWith('mobile:event', expect.anything());
    });

    it('disconnects every local device session for only the deleted tenant principal', async () => {
        const h = harness();
        const first = socket();
        await authenticate(h, first);
        await h.handlers.get('connection')!(first);

        const second = socket({ handshake: { auth: { accessToken: 'b'.repeat(64) }, address: '127.0.0.1' } });
        await authenticate(h, second);
        await h.handlers.get('connection')!(second);

        expect(h.registry.disconnectPrincipal('other-company', 'user-1', 'account-deleted')).toBe(0);
        expect(h.registry.disconnectPrincipal('company-1', 'user-1', 'account-deleted')).toBe(2);
        expect(first.disconnect).toHaveBeenCalledWith(true);
        expect(second.disconnect).toHaveBeenCalledWith(true);
    });
});
