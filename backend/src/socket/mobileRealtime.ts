import type { Server as SocketIOServer } from 'socket.io';
import {
    MobilePushPayloadSchema,
    MobileRealtimeAuthRefreshSchema,
    MobileRealtimeRevocationEnvelopeSchema,
    MobileRealtimeSubscriptionSchema,
    type MobilePushPayload,
    type MobileRealtimeRevocationCause,
    type MobileRealtimeSubscription,
} from '@neryth/shared/mobile';

import { mobileAuthService, type MobileAuthContext } from '../services/mobileAuthService';
import logger from '../config/logger';

const HANDSHAKE_WINDOW_MS = 60_000;
const HANDSHAKE_LIMIT = 20;
const MAX_HANDSHAKE_BUDGETS = 10_000;
const MAX_CONCURRENT_AUTHORIZATIONS = 64;
const EVENT_WINDOW_MS = 60_000;
const EVENT_LIMIT = 30;
const MAX_ROOMS_PER_SOCKET = 10;

type RealtimeDependencies = {
    authService: Pick<typeof mobileAuthService, 'authenticate' | 'tokenService'>;
    fieldService: {
        assertRealtimeEnabled(auth: MobileAuthContext): Promise<MobileAuthContext>;
        authorizeRealtimeSubscription(
            auth: MobileAuthContext,
            subscription: MobileRealtimeSubscription,
        ): Promise<{ room: string }>;
    };
    now?: () => number;
};

type StoredMobilePrincipal = Omit<MobileAuthContext, 'accessToken'> & { accessToken: '' };

type RealtimeSocketState = {
    auth: StoredMobilePrincipal;
    rooms: Map<string, MobileRealtimeSubscription>;
};

export interface MobileRealtimeServer {
    of(path: '/mobile'): {
        use(handler: (socket: MobileRealtimeSocket, next: (error?: Error) => void) => void | Promise<void>): unknown;
        on(event: 'connection', handler: (socket: MobileRealtimeSocket) => void | Promise<void>): unknown;
    };
}

export interface MobileRealtimeSocket {
    id: string;
    connected: boolean;
    conn: { transport: { name: string } };
    handshake: { auth: Record<string, unknown>; address: string };
    data: Record<string, unknown>;
    on(event: string, handler: (...args: never[]) => unknown): unknown;
    emit(event: string, value: unknown): unknown;
    join(room: string): unknown;
    leave(room: string): unknown;
    disconnect(close?: boolean): unknown;
}

function safePrincipal(auth: MobileAuthContext): StoredMobilePrincipal {
    if ((auth.contractVersion !== 1 && auth.contractVersion !== 2)
        || !/^[a-f0-9]{64}$/.test(auth.accountAccessRevision)
        || auth.accountAccess.mode === 'BLOCKED'
        || (auth.contractVersion === 1 && auth.accountAccess.mode !== 'FULL')) {
        throw new Error('Mobile realtime account context is not eligible');
    }
    return {
        claims: auth.claims,
        accessToken: '',
        authzFingerprint: auth.authzFingerprint,
        contractVersion: auth.contractVersion,
        accountAccess: auth.accountAccess,
        accountAccessRevision: auth.accountAccessRevision,
        device: { ...auth.device },
        user: { ...auth.user },
    };
}

function sameBoundSession(left: MobileAuthContext, right: MobileAuthContext): boolean {
    return left.user.companyId === right.user.companyId
        && left.user.id === right.user.id
        && left.device.id === right.device.id
        && left.device.sessionId === right.device.sessionId
        && left.contractVersion === right.contractVersion;
}

function claimsMatchAuthenticatedSession(
    claims: { companyId: string; userId: string; deviceId: string; deviceSessionId: string },
    auth: MobileAuthContext,
): boolean {
    return claims.companyId === auth.user.companyId
        && claims.userId === auth.user.id
        && claims.deviceId === auth.device.id
        && claims.deviceSessionId === auth.device.sessionId;
}

function canonicalError(code: string, message: string) {
    return { error: { code, message } };
}

function deviceKey(auth: Pick<MobileAuthContext, 'device' | 'user'>): string {
    return `${auth.user.companyId}\u0000${auth.user.id}\u0000${auth.device.id}`;
}

function socketIsDisconnected(socket: MobileRealtimeSocket): boolean {
    return socket.connected === false;
}

export function createMobileRealtimeRegistry(dependencies: RealtimeDependencies) {
    const now = dependencies.now ?? Date.now;
    const handshakeBudgets = new Map<string, { startedAt: number; count: number }>();
    const deviceSockets = new Map<string, Set<MobileRealtimeSocket>>();
    const socketStates = new Map<MobileRealtimeSocket, RealtimeSocketState>();
    let activeAuthorizations = 0;

    function consumeHandshakeBudget(key: string): boolean {
        const currentTime = now();
        const current = handshakeBudgets.get(key);
        if (!current || currentTime - current.startedAt >= HANDSHAKE_WINDOW_MS) {
            handshakeBudgets.set(key, { startedAt: currentTime, count: 1 });
            if (handshakeBudgets.size > MAX_HANDSHAKE_BUDGETS) {
                for (const [candidate, budget] of handshakeBudgets) {
                    if (currentTime - budget.startedAt >= HANDSHAKE_WINDOW_MS) handshakeBudgets.delete(candidate);
                }
                while (handshakeBudgets.size > MAX_HANDSHAKE_BUDGETS) {
                    const oldest = handshakeBudgets.keys().next().value as string | undefined;
                    if (!oldest) break;
                    handshakeBudgets.delete(oldest);
                }
            }
            return true;
        }
        current.count += 1;
        return current.count <= HANDSHAKE_LIMIT;
    }

    function track(socket: MobileRealtimeSocket, auth: MobileAuthContext): void {
        const key = deviceKey(auth);
        const sockets = deviceSockets.get(key) ?? new Set<MobileRealtimeSocket>();
        sockets.add(socket);
        deviceSockets.set(key, sockets);
        socket.data.mobileDeviceKey = key;
    }

    function untrack(socket: MobileRealtimeSocket): void {
        socketStates.delete(socket);
        const key = socket.data.mobileDeviceKey as string | undefined;
        if (!key) return;
        const sockets = deviceSockets.get(key);
        sockets?.delete(socket);
        if (sockets?.size === 0) deviceSockets.delete(key);
        delete socket.data.mobileDeviceKey;
    }

    function revoke(socket: MobileRealtimeSocket, cause: MobileRealtimeRevocationCause): void {
        untrack(socket);
        socket.emit('auth:revoked', MobileRealtimeRevocationEnvelopeSchema.parse({ cause }));
        socket.disconnect(true);
    }

    async function removeRoom(socket: MobileRealtimeSocket, state: RealtimeSocketState, room: string): Promise<void> {
        state.rooms.delete(room);
        await socket.leave(room);
    }

    async function reauthorizeRoom(
        socket: MobileRealtimeSocket,
        state: RealtimeSocketState,
        room: string,
    ): Promise<boolean> {
        const subscription = state.rooms.get(room);
        if (!subscription) return false;
        let auth: StoredMobilePrincipal;
        try {
            const current = await dependencies.fieldService.assertRealtimeEnabled(state.auth);
            if (!sameBoundSession(state.auth, current)) {
                throw new Error('Mobile realtime live principal binding mismatch');
            }
            auth = safePrincipal(current);
            if (socketStates.get(socket) !== state || socket.connected === false) return false;
            state.auth = auth;
            socket.data.mobileAuth = auth;
        } catch (error) {
            logger.warn('Mobile realtime principal authorization changed', {
                socketId: socket.id,
                code: (error as { code?: string })?.code,
            });
            revoke(socket, 'AUTHORIZATION_CHANGED');
            return false;
        }
        try {
            const authorized = await dependencies.fieldService.authorizeRealtimeSubscription(auth, subscription);
            if (authorized.room !== room) {
                await removeRoom(socket, state, room);
                return false;
            }
            return true;
        } catch (error) {
            await removeRoom(socket, state, room);
            logger.warn('Mobile realtime room authorization changed', {
                socketId: socket.id,
                code: (error as { code?: string })?.code,
            });
            return false;
        }
    }

    function register(io: MobileRealtimeServer): void {
        const namespace = io.of('/mobile');
        namespace.use(async (socket: MobileRealtimeSocket, next: (error?: Error) => void) => {
            if (socket.conn.transport.name !== 'websocket') {
                next(new Error('MOBILE_WEBSOCKET_REQUIRED'));
                return;
            }
            const parsed = MobileRealtimeAuthRefreshSchema.safeParse({
                accessToken: socket.handshake.auth?.accessToken,
            });
            if (!parsed.success) {
                next(new Error('MOBILE_REALTIME_UNAUTHORIZED'));
                return;
            }
            let claims;
            try {
                claims = dependencies.authService.tokenService.verifyAccessToken(parsed.data.accessToken);
            } catch {
                next(new Error('MOBILE_REALTIME_UNAUTHORIZED'));
                return;
            }
            const budgetKey = `${claims.companyId}\u0000${claims.userId}\u0000${claims.deviceId}\u0000${claims.deviceSessionId}`;
            if (!consumeHandshakeBudget(budgetKey) || activeAuthorizations >= MAX_CONCURRENT_AUTHORIZATIONS) {
                next(new Error('MOBILE_REALTIME_BACKPRESSURE'));
                return;
            }
            try {
                activeAuthorizations += 1;
                try {
                    const authenticated = await dependencies.authService.authenticate(parsed.data.accessToken);
                    if (!claimsMatchAuthenticatedSession(claims, authenticated)) {
                        throw new Error('Mobile realtime claim binding mismatch');
                    }
                    const auth = await dependencies.fieldService.assertRealtimeEnabled(authenticated);
                    if (!sameBoundSession(authenticated, auth)) {
                        throw new Error('Mobile realtime live principal binding mismatch');
                    }
                    socket.data.mobileAuth = safePrincipal(auth);
                    next();
                } finally {
                    activeAuthorizations -= 1;
                }
            } catch {
                next(new Error('MOBILE_REALTIME_UNAUTHORIZED'));
            }
        });

        namespace.on('connection', async (socket: MobileRealtimeSocket) => {
            let auth = socket.data.mobileAuth as StoredMobilePrincipal;
            if (!auth) {
                socket.disconnect(true);
                return;
            }
            track(socket, auth);
            const state: RealtimeSocketState = { auth, rooms: new Map() };
            socketStates.set(socket, state);
            logger.info('Mobile realtime connected', { socketId: socket.id, deviceId: auth.device.id });
            const eventBudget = { startedAt: now(), count: 0 };
            const consumeEventBudget = (): boolean => {
                const currentTime = now();
                if (currentTime - eventBudget.startedAt >= EVENT_WINDOW_MS) {
                    eventBudget.startedAt = currentTime;
                    eventBudget.count = 1;
                    return true;
                }
                eventBudget.count += 1;
                return eventBudget.count <= EVENT_LIMIT;
            };

            let expiryTimer: NodeJS.Timeout;
            const scheduleExpiry = (): void => {
                if (expiryTimer) clearTimeout(expiryTimer);
                const expiryDelay = Math.max(0, auth.claims.exp * 1_000 - now());
                expiryTimer = setTimeout(() => revoke(socket, 'TOKEN_EXPIRED'), expiryDelay);
                expiryTimer.unref?.();
            };
            scheduleExpiry();
            socket.on('disconnect', (reason?: string) => {
                clearTimeout(expiryTimer);
                untrack(socket);
                logger.info('Mobile realtime disconnected', { socketId: socket.id, reason });
            });

            socket.on('auth:refresh', async (value: unknown, acknowledge: (value: unknown) => void = () => undefined) => {
                if (!consumeEventBudget()) {
                    acknowledge(canonicalError('MOBILE_REALTIME_BACKPRESSURE', 'Too many realtime events'));
                    return;
                }
                const parsed = MobileRealtimeAuthRefreshSchema.safeParse(value);
                if (!parsed.success) {
                    acknowledge(canonicalError('MOBILE_REALTIME_REAUTH_INVALID', 'Mobile realtime credential is invalid'));
                    return;
                }
                try {
                    const refreshed = await dependencies.authService.authenticate(parsed.data.accessToken);
                    if (!sameBoundSession(auth, refreshed)) {
                        acknowledge(canonicalError('MOBILE_REALTIME_REAUTH_MISMATCH', 'Realtime reauthentication does not match this device session'));
                        revoke(socket, 'SESSION_REVOKED');
                        return;
                    }
                    const liveRefreshed = await dependencies.fieldService.assertRealtimeEnabled(refreshed);
                    if (!sameBoundSession(refreshed, liveRefreshed)) {
                        throw new Error('Mobile realtime live principal binding mismatch');
                    }
                    const refreshedPrincipal = safePrincipal(liveRefreshed);
                    // Publish the new authority context as one state transition
                    // before any asynchronous room reauthorization can observe it.
                    auth = refreshedPrincipal;
                    state.auth = refreshedPrincipal;
                    socket.data.mobileAuth = refreshedPrincipal;
                    for (const room of [...state.rooms.keys()]) {
                        await reauthorizeRoom(socket, state, room);
                        if (socketStates.get(socket) !== state || socket.connected === false) {
                            throw new Error('Mobile realtime authorization is no longer valid');
                        }
                    }
                    scheduleExpiry();
                    acknowledge({ ok: true, expiresAt: new Date(auth.claims.exp * 1_000).toISOString() });
                } catch {
                    acknowledge(canonicalError('MOBILE_REALTIME_UNAUTHORIZED', 'Mobile realtime authorization is no longer valid'));
                    if (socketStates.get(socket) === state && !socketIsDisconnected(socket)) {
                        revoke(socket, 'AUTHORIZATION_CHANGED');
                    }
                }
            });

            socket.on('subscribe', async (value: unknown, acknowledge: (value: unknown) => void = () => undefined) => {
                if (!consumeEventBudget()) {
                    acknowledge(canonicalError('MOBILE_REALTIME_BACKPRESSURE', 'Too many realtime events'));
                    return;
                }
                const parsed = MobileRealtimeSubscriptionSchema.safeParse(value);
                if (!parsed.success) {
                    acknowledge(canonicalError('MOBILE_REALTIME_SUBSCRIPTION_INVALID', 'Realtime subscription is invalid'));
                    return;
                }
                if (state.rooms.size >= MAX_ROOMS_PER_SOCKET) {
                    acknowledge(canonicalError('MOBILE_REALTIME_ROOM_LIMIT', 'Realtime room limit reached'));
                    return;
                }
                let currentPrincipal: StoredMobilePrincipal;
                try {
                    const current = await dependencies.fieldService.assertRealtimeEnabled(state.auth);
                    if (!sameBoundSession(state.auth, current)) {
                        throw new Error('Mobile realtime live principal binding mismatch');
                    }
                    currentPrincipal = safePrincipal(current);
                    if (socketStates.get(socket) !== state || socket.connected === false) return;
                    auth = currentPrincipal;
                    state.auth = currentPrincipal;
                    socket.data.mobileAuth = currentPrincipal;
                } catch (error) {
                    logger.warn('Mobile realtime principal authorization changed', {
                        socketId: socket.id,
                        code: (error as { code?: string })?.code,
                    });
                    acknowledge(canonicalError('MOBILE_REALTIME_UNAUTHORIZED', 'Mobile realtime authorization is no longer valid'));
                    revoke(socket, 'AUTHORIZATION_CHANGED');
                    return;
                }
                try {
                    const authorized = await dependencies.fieldService.authorizeRealtimeSubscription(currentPrincipal, parsed.data);
                    await socket.join(authorized.room);
                    state.rooms.set(authorized.room, parsed.data);
                    logger.info('Mobile realtime subscribed', { socketId: socket.id, topic: parsed.data.topic });
                    acknowledge({ ok: true, topic: parsed.data.topic, recordId: parsed.data.recordId ?? null });
                } catch (error) {
                    logger.warn('Mobile realtime subscription rejected', {
                        socketId: socket.id,
                        code: (error as { code?: string })?.code,
                    });
                    acknowledge(canonicalError('MOBILE_REALTIME_SUBSCRIPTION_FORBIDDEN', 'Realtime subscription is not authorized'));
                }
            });

            socket.on('unsubscribe', async (value: unknown, acknowledge: (value: unknown) => void = () => undefined) => {
                if (!consumeEventBudget()) {
                    acknowledge(canonicalError('MOBILE_REALTIME_BACKPRESSURE', 'Too many realtime events'));
                    return;
                }
                const parsed = MobileRealtimeSubscriptionSchema.safeParse(value);
                if (!parsed.success) {
                    acknowledge(canonicalError('MOBILE_REALTIME_SUBSCRIPTION_INVALID', 'Realtime subscription is invalid'));
                    return;
                }
                const joined = [...state.rooms.entries()].find(([, subscription]) => (
                    subscription.facilityId === parsed.data.facilityId
                    && subscription.topic === parsed.data.topic
                    && subscription.recordId === parsed.data.recordId
                ));
                if (joined) {
                    await removeRoom(socket, state, joined[0]);
                }
                acknowledge({ ok: true });
            });
        });
    }

    function disconnectDevice(
        companyId: string,
        userId: string,
        mobileDeviceId: string,
        cause: MobileRealtimeRevocationCause,
    ): number {
        const key = `${companyId}\u0000${userId}\u0000${mobileDeviceId}`;
        const sockets = [...(deviceSockets.get(key) ?? [])];
        for (const socket of sockets) revoke(socket, cause);
        return sockets.length;
    }

    function disconnectPrincipal(companyId: string, userId: string, reason: string): number {
        const keyPrefix = `${companyId}\u0000${userId}\u0000`;
        const sockets = [...deviceSockets.entries()]
            .filter(([key]) => key.startsWith(keyPrefix))
            .flatMap(([, registered]) => [...registered]);
        const parsedCause = MobileRealtimeRevocationEnvelopeSchema.shape.cause.safeParse(reason);
        const cause = parsedCause.success ? parsedCause.data : 'AUTHORIZATION_CHANGED';
        for (const socket of sockets) revoke(socket, cause);
        return sockets.length;
    }

    async function publish(
        room: string,
        payload: MobilePushPayload,
    ): Promise<{ delivered: number; removed: number }> {
        const validated = MobilePushPayloadSchema.parse(payload);
        let delivered = 0;
        let removed = 0;
        const candidates = [...socketStates.entries()].filter(([, state]) => state.rooms.has(room));
        for (const [socket, state] of candidates) {
            if (socketIsDisconnected(socket)) continue;
            if (!await reauthorizeRoom(socket, state, room)) {
                removed += 1;
                continue;
            }
            if (socketStates.get(socket) !== state || !state.rooms.has(room) || socketIsDisconnected(socket)) continue;
            socket.emit('mobile:event', validated);
            delivered += 1;
        }
        return { delivered, removed };
    }

    return { register, disconnectDevice, disconnectPrincipal, publish };
}

const lazyMobileFieldService: RealtimeDependencies['fieldService'] = {
    async assertRealtimeEnabled(auth) {
        const { mobileFieldOperationsService } = await import('../services/mobileFieldOperationsService');
        return mobileFieldOperationsService.assertRealtimeEnabled(auth);
    },
    async authorizeRealtimeSubscription(auth, subscription) {
        const { mobileFieldOperationsService } = await import('../services/mobileFieldOperationsService');
        return mobileFieldOperationsService.authorizeRealtimeSubscription(auth, subscription);
    },
};

export const mobileRealtimeRegistry = createMobileRealtimeRegistry({
    authService: mobileAuthService,
    fieldService: lazyMobileFieldService,
});

export function registerMobileRealtimeNamespace(io: SocketIOServer): void {
    mobileRealtimeRegistry.register(io);
}

export function disconnectMobileDeviceSockets(
    companyId: string,
    userId: string,
    deviceId: string,
    cause: MobileRealtimeRevocationCause,
): number {
    return mobileRealtimeRegistry.disconnectDevice(companyId, userId, deviceId, cause);
}

export function disconnectMobilePrincipalSockets(companyId: string, userId: string, reason: string): number {
    return mobileRealtimeRegistry.disconnectPrincipal(companyId, userId, reason);
}

export async function publishMobileRealtimeEvent(
    room: string,
    payload: MobilePushPayload,
): Promise<{ delivered: number; removed: number }> {
    return mobileRealtimeRegistry.publish(room, payload);
}
