import { UserRole } from '@prisma/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
    createMobileRealtimeRegistry,
    disconnectMobileDeviceSockets,
    disconnectMobilePrincipalSockets,
    publishMobileRealtimeEvent,
    registerMobileRealtimeNamespace,
    type MobileRealtimeServer,
    type MobileRealtimeSocket,
} from './mobileRealtime';
import { type MobileAuthContext } from '../services/mobileAuthService';
import { createMobileTokenService } from '../services/mobileTokenService';

function principal(overrides: Partial<MobileAuthContext> = {}): MobileAuthContext {
    const value: MobileAuthContext = {
        accessToken: 'mobile-access-token',
        authzFingerprint: 'a'.repeat(64),
        contractVersion: 2,
        accountAccess: {
            state: 'ACTIVE', mode: 'FULL',
            dates: { trialStartedAt: null, trialEndsAt: null, readOnlyEndsAt: null },
            support: { email: null, url: null }, checkoutEnabled: false,
        },
        accountAccessRevision: 'b'.repeat(64),
        claims: {
            type: 'mobile_access',
            clientType: 'MOBILE',
            companyId: 'company-1',
            userId: 'user-1',
            email: 'crew@example.test',
            role: UserRole.TECHNICIAN,
            deviceId: 'device-1',
            deviceSessionId: 'session-1',
            authzVersion: 'a'.repeat(64),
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

function harness(options: { now?: () => number } = {}) {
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
        assertRealtimeEnabled: vi.fn().mockImplementation(async (auth: MobileAuthContext) => auth),
        authorizeRealtimeSubscription: vi.fn().mockResolvedValue({ room: 'mobile:company-1:facility-1:work:record-1' }),
    };
    const registry = createMobileRealtimeRegistry({ authService, fieldService, now: options.now });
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

    it('keeps exported namespace and revocation adapters scoped to the singleton mobile registry', async () => {
        const use = vi.fn();
        const on = vi.fn();
        const io = { of: vi.fn(() => ({ use, on })) };
        registerMobileRealtimeNamespace(io as unknown as Parameters<typeof registerMobileRealtimeNamespace>[0]);
        expect(io.of).toHaveBeenCalledWith('/mobile');
        expect(use).toHaveBeenCalledOnce();
        expect(on).toHaveBeenCalledWith('connection', expect.any(Function));
        expect(disconnectMobileDeviceSockets('company-1', 'user-1', 'device-1', 'DEVICE_REVOKED')).toBe(0);
        expect(disconnectMobilePrincipalSockets('company-1', 'user-1', 'deleted')).toBe(0);
        await expect(publishMobileRealtimeEvent('mobile:empty', {
            protocolVersion: 2,
            eventId: '77777777-7777-4777-8777-777777777777',
            eventType: 'RECORD_CHANGED',
        })).resolves.toEqual({ delivered: 0, removed: 0 });
    });

    it('requires a MOBILE access token bound to an active device', async () => {
        const h = harness();
        h.authService.authenticate.mockRejectedValueOnce(new Error('revoked'));
        const next = await authenticate(h, socket());
        expect(next).toHaveBeenCalledWith(expect.objectContaining({ message: 'MOBILE_REALTIME_UNAUTHORIZED' }));
    });

    it('rejects malformed or unverifiable handshake credentials before database authentication', async () => {
        const h = harness();
        const malformed = socket({ handshake: { auth: { accessToken: 'short' }, address: '127.0.0.1' } });
        expect(await authenticate(h, malformed)).toHaveBeenCalledWith(expect.objectContaining({ message: 'MOBILE_REALTIME_UNAUTHORIZED' }));
        expect(h.authService.authenticate).not.toHaveBeenCalled();

        h.verifyAccessToken.mockImplementationOnce(() => { throw new Error('bad signature'); });
        expect(await authenticate(h, socket())).toHaveBeenCalledWith(expect.objectContaining({ message: 'MOBILE_REALTIME_UNAUTHORIZED' }));
        expect(h.authService.authenticate).not.toHaveBeenCalled();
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

    it('disconnects a connection that bypasses authenticated namespace middleware', async () => {
        const h = harness();
        const candidate = socket();
        await h.handlers.get('connection')!(candidate);
        expect(candidate.disconnect).toHaveBeenCalledWith(true);
        expect(candidate.handlers.size).toBe(0);
    });

    it('accepts a same-session refresh and replaces only the safe stored principal', async () => {
        const h = harness();
        const candidate = socket();
        await authenticate(h, candidate);
        await h.handlers.get('connection')!(candidate);
        const refreshed = principal({
            claims: { ...principal().claims, exp: Math.floor(Date.now() / 1_000) + 1_800 },
            authzFingerprint: 'authz-v2',
        });
        h.authService.authenticate.mockResolvedValueOnce(refreshed);
        const ack = vi.fn();

        await candidate.handlers.get('auth:refresh')!({ accessToken: 'a'.repeat(64) }, ack);

        expect(ack).toHaveBeenCalledWith({ ok: true, expiresAt: new Date(refreshed.claims.exp * 1_000).toISOString() });
        expect((candidate.data as Record<string, unknown>).mobileAuth).toMatchObject({ accessToken: '', authzFingerprint: 'authz-v2' });
        expect(candidate.disconnect).not.toHaveBeenCalled();
    });

    it('preserves account access at handshake and replaces it on refresh without retaining either token', async () => {
        const h = harness();
        const candidate = socket();

        expect(await authenticate(h, candidate)).toHaveBeenCalledWith();
        expect((candidate.data as Record<string, unknown>).mobileAuth).toMatchObject({
            accessToken: '',
            contractVersion: 2,
            accountAccess: { state: 'ACTIVE', mode: 'FULL' },
            accountAccessRevision: 'b'.repeat(64),
        });
        const handshakeStored = JSON.stringify((candidate.data as Record<string, unknown>).mobileAuth);
        expect(handshakeStored).not.toContain('mobile-access-token');

        await h.handlers.get('connection')!(candidate);
        const refreshed = principal({
            accessToken: 'rotated-mobile-access-token',
            claims: { ...principal().claims, exp: Math.floor(Date.now() / 1_000) + 1_800 },
            accountAccess: {
                state: 'READ_ONLY_GRACE', mode: 'READ_ONLY',
                dates: { trialStartedAt: null, trialEndsAt: null, readOnlyEndsAt: '2026-08-27T00:00:00.000Z' },
                support: { email: null, url: null }, checkoutEnabled: false,
            },
            accountAccessRevision: 'c'.repeat(64),
        });
        h.authService.authenticate.mockResolvedValueOnce(refreshed);
        const ack = vi.fn();

        await candidate.handlers.get('auth:refresh')!({ accessToken: 'a'.repeat(64) }, ack);

        expect(ack).toHaveBeenCalledWith({
            ok: true,
            expiresAt: new Date(refreshed.claims.exp * 1_000).toISOString(),
        });
        expect((candidate.data as Record<string, unknown>).mobileAuth).toMatchObject({
            accessToken: '',
            contractVersion: 2,
            accountAccess: { state: 'READ_ONLY_GRACE', mode: 'READ_ONLY' },
            accountAccessRevision: 'c'.repeat(64),
        });
        const stored = JSON.stringify((candidate.data as Record<string, unknown>).mobileAuth);
        expect(stored).not.toContain('mobile-access-token');
        expect(stored).not.toContain('rotated-mobile-access-token');
        expect(candidate.disconnect).not.toHaveBeenCalled();
    });

    it('publishes the refreshed read-only principal atomically before room reauthorization', async () => {
        const h = harness();
        const candidate = socket();
        await authenticate(h, candidate);
        await h.handlers.get('connection')!(candidate);
        await candidate.handlers.get('subscribe')!({
            facilityId: '33333333-3333-4333-8333-333333333333',
            topic: 'WORK_ORDER',
            recordId: '55555555-5555-4555-8555-555555555555',
        }, vi.fn());
        const refreshed = principal({
            accountAccess: {
                state: 'READ_ONLY_GRACE', mode: 'READ_ONLY',
                dates: { trialStartedAt: null, trialEndsAt: null, readOnlyEndsAt: '2026-08-27T00:00:00.000Z' },
                support: { email: null, url: null }, checkoutEnabled: false,
            },
            accountAccessRevision: 'c'.repeat(64),
        });
        h.authService.authenticate.mockResolvedValueOnce(refreshed);
        h.fieldService.authorizeRealtimeSubscription.mockImplementationOnce(async (authorization) => {
            expect((candidate.data as Record<string, unknown>).mobileAuth).toMatchObject({
                accessToken: '',
                contractVersion: 2,
                accountAccess: { mode: 'READ_ONLY' },
                accountAccessRevision: 'c'.repeat(64),
            });
            expect(authorization).toMatchObject({
                accessToken: '',
                accountAccess: { mode: 'READ_ONLY' },
                accountAccessRevision: 'c'.repeat(64),
            });
            return { room: 'mobile:company-1:facility-1:work:record-1' };
        });

        const ack = vi.fn();
        await candidate.handlers.get('auth:refresh')!({ accessToken: 'a'.repeat(64) }, ack);

        expect(ack).toHaveBeenCalledWith(expect.objectContaining({ ok: true }));
        expect(candidate.disconnect).not.toHaveBeenCalled();
    });

    it('allows read-only read subscriptions but disconnects blocked contexts at handshake and refresh', async () => {
        const readOnlyHarness = harness();
        const readOnlySocket = socket();
        readOnlyHarness.authService.authenticate.mockResolvedValueOnce(principal({
            accountAccess: {
                state: 'READ_ONLY_GRACE', mode: 'READ_ONLY',
                dates: { trialStartedAt: null, trialEndsAt: null, readOnlyEndsAt: '2026-08-27T00:00:00.000Z' },
                support: { email: null, url: null }, checkoutEnabled: false,
            },
        }));
        expect(await authenticate(readOnlyHarness, readOnlySocket)).toHaveBeenCalledWith();
        await readOnlyHarness.handlers.get('connection')!(readOnlySocket);
        await readOnlySocket.handlers.get('subscribe')!({
            facilityId: '33333333-3333-4333-8333-333333333333', topic: 'INBOX',
        }, vi.fn());
        expect(readOnlyHarness.fieldService.authorizeRealtimeSubscription).toHaveBeenCalledWith(
            expect.objectContaining({ accountAccess: expect.objectContaining({ mode: 'READ_ONLY' }) }),
            expect.any(Object),
        );

        const blockedHarness = harness();
        blockedHarness.authService.authenticate.mockResolvedValueOnce(principal({
            accountAccess: {
                state: 'SUSPENDED', mode: 'BLOCKED',
                dates: { trialStartedAt: null, trialEndsAt: null, readOnlyEndsAt: null },
                support: { email: null, url: null }, checkoutEnabled: false,
            },
        }));
        expect(await authenticate(blockedHarness, socket())).toHaveBeenCalledWith(
            expect.objectContaining({ message: 'MOBILE_REALTIME_UNAUTHORIZED' }),
        );

        const refreshHarness = harness();
        const refreshSocket = socket();
        await authenticate(refreshHarness, refreshSocket);
        await refreshHarness.handlers.get('connection')!(refreshSocket);
        refreshHarness.authService.authenticate.mockResolvedValueOnce(principal({
            accountAccess: {
                state: 'SUSPENDED', mode: 'BLOCKED',
                dates: { trialStartedAt: null, trialEndsAt: null, readOnlyEndsAt: null },
                support: { email: null, url: null }, checkoutEnabled: false,
            },
        }));
        const refreshAck = vi.fn();
        await refreshSocket.handlers.get('auth:refresh')!({ accessToken: 'a'.repeat(64) }, refreshAck);
        expect(refreshAck).toHaveBeenCalledWith(expect.objectContaining({
            error: { code: 'MOBILE_REALTIME_UNAUTHORIZED', message: expect.any(String) },
        }));
        expect(refreshSocket.disconnect).toHaveBeenCalledWith(true);
        expect((refreshSocket.data as Record<string, unknown>).mobileAuth).toMatchObject({
            accountAccess: { mode: 'FULL' },
        });
    });

    it('returns canonical validation errors for malformed refresh and subscriptions', async () => {
        const h = harness();
        const candidate = socket();
        await authenticate(h, candidate);
        await h.handlers.get('connection')!(candidate);

        const refreshAck = vi.fn();
        await candidate.handlers.get('auth:refresh')!({ accessToken: 'short' }, refreshAck);
        expect(refreshAck).toHaveBeenCalledWith(expect.objectContaining({
            error: { code: 'MOBILE_REALTIME_REAUTH_INVALID', message: expect.any(String) },
        }));

        const subscribeAck = vi.fn();
        await candidate.handlers.get('subscribe')!({ topic: 'INVALID' }, subscribeAck);
        expect(subscribeAck).toHaveBeenCalledWith(expect.objectContaining({
            error: { code: 'MOBILE_REALTIME_SUBSCRIPTION_INVALID', message: expect.any(String) },
        }));

        const unsubscribeAck = vi.fn();
        await candidate.handlers.get('unsubscribe')!({ facilityId: 'not-a-uuid', topic: 'WORK_ORDER' }, unsubscribeAck);
        expect(unsubscribeAck).toHaveBeenCalledWith(expect.objectContaining({
            error: { code: 'MOBILE_REALTIME_SUBSCRIPTION_INVALID', message: expect.any(String) },
        }));
    });

    it('enforces the room limit and reports authorization failures without joining', async () => {
        const h = harness();
        const candidate = socket();
        await authenticate(h, candidate);
        await h.handlers.get('connection')!(candidate);
        let roomIndex = 0;
        h.fieldService.authorizeRealtimeSubscription.mockImplementation(async () => ({ room: `room-${roomIndex += 1}` }));
        const subscribe = candidate.handlers.get('subscribe')!;
        for (let index = 0; index < 10; index += 1) {
            await subscribe({
                facilityId: '33333333-3333-4333-8333-333333333333',
                topic: 'WORK_ORDER',
                recordId: `55555555-5555-4555-8555-${String(index).padStart(12, '0')}`,
            }, vi.fn());
        }
        const limited = vi.fn();
        await subscribe({
            facilityId: '33333333-3333-4333-8333-333333333333',
            topic: 'WORK_ORDER',
            recordId: '66666666-6666-4666-8666-666666666666',
        }, limited);
        expect(limited).toHaveBeenCalledWith(expect.objectContaining({
            error: { code: 'MOBILE_REALTIME_ROOM_LIMIT', message: expect.any(String) },
        }));

        const deniedHarness = harness();
        const denied = socket();
        await authenticate(deniedHarness, denied);
        await deniedHarness.handlers.get('connection')!(denied);
        deniedHarness.fieldService.authorizeRealtimeSubscription.mockRejectedValueOnce(Object.assign(new Error('forbidden'), { code: 'DENIED' }));
        const deniedAck = vi.fn();
        await denied.handlers.get('subscribe')!({
            facilityId: '33333333-3333-4333-8333-333333333333',
            topic: 'WORK_ORDER',
            recordId: '55555555-5555-4555-8555-555555555555',
        }, deniedAck);
        expect(deniedAck).toHaveBeenCalledWith(expect.objectContaining({
            error: { code: 'MOBILE_REALTIME_SUBSCRIPTION_FORBIDDEN', message: expect.any(String) },
        }));
        expect(denied.join).not.toHaveBeenCalled();
    });

    it('leaves only the exact matching subscription and acknowledges absent rooms idempotently', async () => {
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
        const unsubscribe = candidate.handlers.get('unsubscribe')!;
        const ack = vi.fn();
        await unsubscribe(subscription, ack);
        expect(candidate.leave).toHaveBeenCalledWith('mobile:company-1:facility-1:work:record-1');
        expect(ack).toHaveBeenCalledWith({ ok: true });

        const absentAck = vi.fn();
        await unsubscribe({ ...subscription, recordId: '66666666-6666-4666-8666-666666666666' }, absentAck);
        expect(absentAck).toHaveBeenCalledWith({ ok: true });
    });

    it('resets the event budget after its window and applies backpressure within one window', async () => {
        let currentTime = Date.now();
        const h = harness({ now: () => currentTime });
        const candidate = socket();
        await authenticate(h, candidate);
        await h.handlers.get('connection')!(candidate);
        const subscribe = candidate.handlers.get('subscribe')!;
        for (let index = 0; index < 30; index += 1) await subscribe({ topic: 'INVALID' }, vi.fn());
        const blocked = vi.fn();
        await subscribe({ topic: 'INVALID' }, blocked);
        expect(blocked).toHaveBeenCalledWith(expect.objectContaining({
            error: { code: 'MOBILE_REALTIME_BACKPRESSURE', message: expect.any(String) },
        }));

        currentTime += 60_000;
        const reset = vi.fn();
        await subscribe({ topic: 'INVALID' }, reset);
        expect(reset).toHaveBeenCalledWith(expect.objectContaining({
            error: { code: 'MOBILE_REALTIME_SUBSCRIPTION_INVALID', message: expect.any(String) },
        }));
    });

    it('untracks the socket on disconnect and skips disconnected subscribers during publish', async () => {
        const h = harness();
        const disconnected = socket();
        await authenticate(h, disconnected);
        await h.handlers.get('connection')!(disconnected);
        await disconnected.handlers.get('subscribe')!({
            facilityId: '33333333-3333-4333-8333-333333333333',
            topic: 'WORK_ORDER',
            recordId: '55555555-5555-4555-8555-555555555555',
        }, vi.fn());
        disconnected.connected = false;
        await expect(h.registry.publish('mobile:company-1:facility-1:work:record-1', {
            protocolVersion: 2,
            eventId: '77777777-7777-4777-8777-777777777777',
            eventType: 'RECORD_CHANGED',
        })).resolves.toEqual({ delivered: 0, removed: 0 });

        await disconnected.handlers.get('disconnect')!();
        expect(h.registry.disconnectDevice('company-1', 'user-1', 'device-1', 'DEVICE_REVOKED')).toBe(0);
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

        expect(candidate.emit).toHaveBeenCalledWith('auth:revoked', { cause: 'AUTHORIZATION_CHANGED' });
        expect(candidate.disconnect).toHaveBeenCalledWith(true);
    });

    it('revokes only once when refresh room reauthorization loses live authority', async () => {
        const h = harness();
        const candidate = socket();
        await authenticate(h, candidate);
        await h.handlers.get('connection')!(candidate);
        await candidate.handlers.get('subscribe')!({
            facilityId: '33333333-3333-4333-8333-333333333333',
            topic: 'WORK_ORDER',
            recordId: '55555555-5555-4555-8555-555555555555',
        }, vi.fn());
        h.fieldService.assertRealtimeEnabled
            .mockResolvedValueOnce(principal())
            .mockRejectedValueOnce(new Error('authority unavailable'));
        const acknowledge = vi.fn();

        await candidate.handlers.get('auth:refresh')!({ accessToken: 'a'.repeat(64) }, acknowledge);

        expect(acknowledge).toHaveBeenCalledOnce();
        expect(acknowledge).toHaveBeenCalledWith(expect.objectContaining({
            error: { code: 'MOBILE_REALTIME_UNAUTHORIZED', message: expect.any(String) },
        }));
        expect(candidate.emit).toHaveBeenCalledTimes(1);
        expect(candidate.emit).toHaveBeenCalledWith('auth:revoked', { cause: 'AUTHORIZATION_CHANGED' });
        expect(candidate.disconnect).toHaveBeenCalledTimes(1);
        expect(candidate.disconnect).toHaveBeenCalledWith(true);
        expect(candidate.emit).not.toHaveBeenCalledWith('mobile:event', expect.anything());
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

    it('installs a fresh read-only authority revision before publish without retaining a token', async () => {
        const h = harness();
        const candidate = socket();
        await authenticate(h, candidate);
        await h.handlers.get('connection')!(candidate);
        await candidate.handlers.get('subscribe')!({
            facilityId: '33333333-3333-4333-8333-333333333333',
            topic: 'WORK_ORDER',
            recordId: '55555555-5555-4555-8555-555555555555',
        }, vi.fn());
        h.fieldService.assertRealtimeEnabled.mockResolvedValueOnce(principal({
            accessToken: 'must-never-be-stored',
            accountAccess: {
                state: 'READ_ONLY_GRACE', mode: 'READ_ONLY',
                dates: { trialStartedAt: null, trialEndsAt: null, readOnlyEndsAt: '2026-08-27T00:00:00.000Z' },
                support: { email: null, url: null }, checkoutEnabled: false,
            },
            accountAccessRevision: 'c'.repeat(64),
        }));

        const payload = {
            protocolVersion: 2 as const,
            eventId: '77777777-7777-4777-8777-777777777777',
            eventType: 'RECORD_CHANGED' as const,
        };
        await expect(h.registry.publish(
            'mobile:company-1:facility-1:work:record-1',
            payload,
        )).resolves.toEqual({ delivered: 1, removed: 0 });

        expect((candidate.data as Record<string, unknown>).mobileAuth).toMatchObject({
            accessToken: '',
            accountAccess: { mode: 'READ_ONLY' },
            accountAccessRevision: 'c'.repeat(64),
        });
        expect(JSON.stringify((candidate.data as Record<string, unknown>).mobileAuth))
            .not.toContain('must-never-be-stored');
        expect(candidate.emit).toHaveBeenCalledWith('mobile:event', payload);
    });

    it('disconnects without emitting when live authority is blocked, malformed, or unavailable before publish', async () => {
        for (const failure of [
            Object.assign(new Error('blocked'), { code: 'MOBILE_ACCOUNT_ACCESS_RESTRICTED' }),
            new Error('malformed authority'),
            new Error('authority unavailable'),
        ]) {
            const h = harness();
            const candidate = socket();
            await authenticate(h, candidate);
            await h.handlers.get('connection')!(candidate);
            await candidate.handlers.get('subscribe')!({
                facilityId: '33333333-3333-4333-8333-333333333333',
                topic: 'WORK_ORDER',
                recordId: '55555555-5555-4555-8555-555555555555',
            }, vi.fn());
            h.fieldService.assertRealtimeEnabled.mockRejectedValueOnce(failure);

            await expect(h.registry.publish('mobile:company-1:facility-1:work:record-1', {
                protocolVersion: 2,
                eventId: '77777777-7777-4777-8777-777777777777',
                eventType: 'RECORD_CHANGED',
            })).resolves.toEqual({ delivered: 0, removed: 1 });
            expect(candidate.disconnect).toHaveBeenCalledWith(true);
            expect(candidate.emit).not.toHaveBeenCalledWith('mobile:event', expect.anything());
        }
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
        expect(h.registry.disconnectDevice('other-company', 'user-1', 'device-1', 'DEVICE_REVOKED')).toBe(0);
        expect(h.registry.disconnectDevice('company-1', 'user-1', 'device-1', 'DEVICE_REVOKED')).toBe(1);
        expect(candidate.emit).toHaveBeenCalledWith('auth:revoked', { cause: 'DEVICE_REVOKED' });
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
        expect(first.emit).toHaveBeenCalledWith('auth:revoked', { cause: 'AUTHORIZATION_CHANGED' });
        expect(second.emit).toHaveBeenCalledWith('auth:revoked', { cause: 'AUTHORIZATION_CHANGED' });
        expect(JSON.stringify(first.emit.mock.calls)).not.toContain('account-deleted');
        expect(first.disconnect).toHaveBeenCalledWith(true);
        expect(second.disconnect).toHaveBeenCalledWith(true);
    });
});
