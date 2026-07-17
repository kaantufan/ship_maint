import { beforeEach, describe, expect, it, vi } from 'vitest';
import { UserRole } from '@prisma/client';
import type { SocketAuthData } from './middleware/socketAuth';

const socketMocks = vi.hoisted(() => ({
    io: {
        use: vi.fn(),
        on: vi.fn(),
        sockets: { sockets: new Map<string, any>() },
        to: vi.fn(() => ({ emit: vi.fn() })),
    },
    preverifySocketToken: vi.fn(),
    verifySocketToken: vi.fn(),
    refreshSocketPrincipal: vi.fn(),
    refreshSocketPrincipals: vi.fn().mockResolvedValue(new Map()),
    isSocketSessionRevoked: vi.fn().mockResolvedValue(false),
    findRevokedSocketTokenHashes: vi.fn().mockResolvedValue(new Set()),
    isSocketRevocationStoreAvailable: vi.fn().mockReturnValue(true),
    canAccessWorkOrderRoom: vi.fn().mockResolvedValue(true),
    publish: vi.fn().mockResolvedValue(true),
    registerRemoteRevocation: vi.fn(),
    findTenantDomain: vi.fn(),
    config: {
        nodeEnv: 'production',
        allowedOrigins: 'https://app.neryth.test,https://*.neryth.test',
    },
}));

vi.mock('socket.io', () => ({
    Server: vi.fn(function socketServerConstructor() {
        return socketMocks.io;
    }),
}));

vi.mock('./middleware/socketAuth', () => ({
    preverifySocketToken: socketMocks.preverifySocketToken,
    verifySocketToken: socketMocks.verifySocketToken,
    refreshSocketPrincipal: socketMocks.refreshSocketPrincipal,
    refreshSocketPrincipals: socketMocks.refreshSocketPrincipals,
    isSocketSessionRevoked: socketMocks.isSocketSessionRevoked,
    findRevokedSocketTokenHashes: socketMocks.findRevokedSocketTokenHashes,
    isSocketRevocationStoreAvailable: socketMocks.isSocketRevocationStoreAvailable,
    canViewComments: vi.fn().mockReturnValue(true),
    canPostComment: vi.fn().mockReturnValue(true),
    canAccessWorkOrderRoom: socketMocks.canAccessWorkOrderRoom,
}));

vi.mock('../services/cacheInvalidator', () => ({
    publishUserSocketRevocation: socketMocks.publish,
    onRemoteSocketRevocation: socketMocks.registerRemoteRevocation,
}));

vi.mock('../config', () => ({ config: socketMocks.config }));

vi.mock('../config/tenantPrisma', () => ({
    getTenantPrisma: vi.fn(() => ({
        tenantDomain: { findFirst: socketMocks.findTenantDomain },
    })),
}));

vi.mock('../config/logger', () => ({
    default: {
        info: vi.fn(),
        warn: vi.fn(),
        error: vi.fn(),
        debug: vi.fn(),
    },
}));

import {
    _sweepExpiredSocketsForTesting,
    _trackConnectedSocketForTesting,
    disconnectPersonnelSockets,
    disconnectPersonnelSocketsAcrossInstances,
    getTotalConnectedSockets,
    initSocketServer,
} from './socketServer';
import { Server as MockSocketIOServer } from 'socket.io';

const remoteRevocationHandler = socketMocks.registerRemoteRevocation.mock.calls[0][0];

function authData(
    userId: string,
    overrides: Partial<SocketAuthData> = {},
): SocketAuthData {
    return {
        userId,
        companyId: 'company-1',
        email: `${userId}@test.com`,
        name: userId,
        role: UserRole.TECHNICIAN,
        rankId: null,
        authzVersion: '2026-07-14T00:00:00.000Z',
        verifiedAt: Date.now(),
        sessionType: 'user',
        accessTokenHash: `hash-${userId}`,
        expiresAt: Date.now() + 60_000,
        revocationCheckedAt: 0,
        ...overrides,
    };
}

function createSocket(id: string) {
    const handlers = new Map<string, (...args: any[]) => any>();
    const socket = {
        id,
        connected: true,
        handshake: { auth: { token: 'token' }, query: {} },
        data: {} as Record<string, unknown>,
        rooms: new Set<string>([id]),
        emit: vi.fn(),
        disconnect: vi.fn(),
        on: vi.fn((event: string, handler: (...args: any[]) => any) => {
            handlers.set(event, handler);
        }),
        join: vi.fn((room: string) => {
            (socketMocks.io.sockets.sockets.get(id)?.rooms as Set<string>).add(room);
        }),
        leave: vi.fn((room: string) => {
            (socketMocks.io.sockets.sockets.get(id)?.rooms as Set<string>).delete(room);
        }),
        to: vi.fn(() => ({ emit: vi.fn() })),
        handlers,
    };
    socket.disconnect.mockImplementation(() => {
        socket.connected = false;
    });
    return socket;
}

function createCookieSocket(id: string, cookie: string) {
    const socket = createSocket(id);
    socket.handshake = {
        auth: {},
        query: {},
        headers: { cookie, origin: 'https://app.neryth.test' },
    } as any;
    return socket;
}

async function authenticateAndConnect(socket: ReturnType<typeof createSocket>, user: any) {
    socketMocks.preverifySocketToken.mockReturnValue({
        userId: user.userId,
        companyId: user.companyId,
        type: 'user',
        exp: Math.ceil(user.expiresAt / 1_000),
    });
    socketMocks.verifySocketToken.mockResolvedValue(user);
    socketMocks.refreshSocketPrincipal.mockResolvedValue({ ...user, verifiedAt: Date.now() });

    const authMiddleware = socketMocks.io.use.mock.calls[0][0];
    const next = vi.fn();
    await authMiddleware(socket, next);
    expect(next).toHaveBeenCalledWith();

    // Real Socket.IO lifecycle: the namespace map is populated only after the
    // authentication middleware has called next().
    socketMocks.io.sockets.sockets.set(socket.id, socket);
    const connectionHandler = socketMocks.io.on.mock.calls.find(
        ([event]) => event === 'connection',
    )![1];
    await connectionHandler(socket);
}

describe('disconnectPersonnelSockets', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        socketMocks.io.sockets.sockets.clear();
        socketMocks.canAccessWorkOrderRoom.mockResolvedValue(true);
        socketMocks.isSocketSessionRevoked.mockResolvedValue(false);
        socketMocks.findRevokedSocketTokenHashes.mockResolvedValue(new Set());
        socketMocks.isSocketRevocationStoreAvailable.mockReturnValue(true);
        socketMocks.refreshSocketPrincipals.mockResolvedValue(new Map());
        socketMocks.findTenantDomain.mockResolvedValue(null);
        socketMocks.preverifySocketToken.mockReturnValue({
            userId: 'user-default',
            companyId: 'company-1',
            type: 'user',
            exp: Math.ceil((Date.now() + 60_000) / 1_000),
        });
        initSocketServer({} as any);
    });

    it('disconnects only the tenant/user-scoped sockets and publishes the revocation', async () => {
        const user = authData('user-1');
        const socket = createSocket('socket-1');
        await authenticateAndConnect(socket, user);

        expect(disconnectPersonnelSockets(
            'company-other',
            ['user-1'],
            'authorization-changed',
        )).toBe(0);
        expect(socket.disconnect).not.toHaveBeenCalled();

        expect(disconnectPersonnelSockets(
            'company-1',
            ['user-1', 'user-1'],
            'authorization-changed',
        )).toBe(1);
        expect(socket.emit).toHaveBeenCalledWith('auth:revoked', {
            reason: 'authorization-changed',
        });
        expect(socket.disconnect).toHaveBeenCalledWith(true);
        expect(socketMocks.publish).toHaveBeenCalledWith({
            companyId: 'company-1',
            userId: 'user-1',
            reason: 'authorization-changed',
        });
    });

    it('fails closed when strict cross-instance revocation is false or rejected', async () => {
        socketMocks.publish.mockResolvedValueOnce(false);
        await expect(disconnectPersonnelSocketsAcrossInstances(
            'company-1',
            ['user-false'],
            'authorization-changed',
        )).rejects.toThrow('Cross-instance socket revocation is unavailable');

        socketMocks.publish.mockRejectedValueOnce(new Error('redis rejected'));
        await expect(disconnectPersonnelSocketsAcrossInstances(
            'company-1',
            ['user-reject'],
            'authorization-changed',
        )).rejects.toThrow('redis rejected');
    });

    it('applies a remote revocation locally without publishing it again', async () => {
        const user = authData('user-2');
        const socket = createSocket('socket-2');
        await authenticateAndConnect(socket, user);

        remoteRevocationHandler({
            companyId: 'company-1',
            userId: 'user-2',
            reason: 'account-deactivated',
        });

        expect(socket.disconnect).toHaveBeenCalledWith(true);
        expect(socketMocks.publish).not.toHaveBeenCalled();
    });

    it('closes the middleware-to-connection revocation race with a tombstone', async () => {
        const user = authData('user-race', { verifiedAt: Date.now() - 1_000 });
        const socket = createSocket('socket-race');
        socketMocks.verifySocketToken.mockResolvedValue(user);

        const authMiddleware = socketMocks.io.use.mock.calls[0][0];
        await authMiddleware(socket, vi.fn());

        // The socket is intentionally absent from io.sockets.sockets here.
        expect(disconnectPersonnelSockets(
            'company-1',
            ['user-race'],
            'role-changed-during-handshake',
        )).toBe(0);

        socketMocks.io.sockets.sockets.set(socket.id, socket);
        const connectionHandler = socketMocks.io.on.mock.calls.find(
            ([event]) => event === 'connection',
        )![1];
        await connectionHandler(socket);

        expect(socket.emit).toHaveBeenCalledWith('auth:revoked', {
            reason: 'role-changed-during-handshake',
        });
        expect(socket.disconnect).toHaveBeenCalledWith(true);
        expect(socketMocks.refreshSocketPrincipal).not.toHaveBeenCalled();
    });

    it('disconnects when the durable authorization revision changes before connection', async () => {
        const user = authData('user-version');
        const socket = createSocket('socket-version');
        socketMocks.verifySocketToken.mockResolvedValue(user);
        socketMocks.refreshSocketPrincipal.mockResolvedValue({
            ...user,
            authzVersion: '2026-07-14T00:00:01.000Z',
            verifiedAt: Date.now(),
        });

        const authMiddleware = socketMocks.io.use.mock.calls[0][0];
        await authMiddleware(socket, vi.fn());
        socketMocks.io.sockets.sockets.set(socket.id, socket);
        const connectionHandler = socketMocks.io.on.mock.calls.find(
            ([event]) => event === 'connection',
        )![1];
        await connectionHandler(socket);

        expect(socket.disconnect).toHaveBeenCalledWith(true);
        expect(socket.emit).toHaveBeenCalledWith('auth:revoked', {
            reason: 'authorization-changed',
        });
    });

    it('does not resurrect a socket revoked while the connection re-read is in flight', async () => {
        const user = authData('user-inflight');
        const socket = createSocket('socket-inflight');
        socketMocks.verifySocketToken.mockResolvedValue(user);
        let resolveRefresh!: (value: any) => void;
        socketMocks.refreshSocketPrincipal.mockImplementation(() => new Promise((resolve) => {
            resolveRefresh = resolve;
        }));

        await socketMocks.io.use.mock.calls[0][0](socket, vi.fn());
        socketMocks.io.sockets.sockets.set(socket.id, socket);
        const connectionHandler = socketMocks.io.on.mock.calls.find(
            ([event]) => event === 'connection',
        )![1];
        const connecting = connectionHandler(socket);

        expect(disconnectPersonnelSockets(
            'company-1',
            ['user-inflight'],
            'authorization-changed',
        )).toBe(1);
        resolveRefresh({ ...user, verifiedAt: Date.now() });
        await connecting;

        expect(getTotalConnectedSockets()).toBe(0);
        expect(socket.handlers.has('comment:send')).toBe(false);
    });

    it('re-authenticates privileged events instead of using a captured role snapshot', async () => {
        const user = authData('user-event');
        const socket = createSocket('socket-event');
        await authenticateAndConnect(socket, user);
        socketMocks.refreshSocketPrincipal.mockResolvedValue({
            ...user,
            role: UserRole.VIEWER,
            authzVersion: '2026-07-14T00:00:01.000Z',
            verifiedAt: Date.now(),
        });

        const commentHandler = socket.handlers.get('comment:send')!;
        await commentHandler({
            workOrderId: '00000000-0000-4000-8000-000000000001',
            content: 'stale authorization must not post',
        });

        expect(socket.disconnect).toHaveBeenCalledWith(true);
        expect(socket.emit).toHaveBeenCalledWith('auth:revoked', {
            reason: 'authorization-changed',
        });
        expect(socketMocks.canAccessWorkOrderRoom).not.toHaveBeenCalled();
    });

    it('checks the durable gate even for typing events inside the snapshot freshness window', async () => {
        const user = authData('user-typing-gate');
        const socket = createSocket('socket-typing-gate');
        await authenticateAndConnect(socket, user);
        socketMocks.isSocketSessionRevoked.mockClear();
        socketMocks.isSocketSessionRevoked.mockResolvedValueOnce(true);

        await socket.handlers.get('comment:typing')!({
            workOrderId: '00000000-0000-4000-8000-000000000001',
            isTyping: true,
        });

        expect(socketMocks.isSocketSessionRevoked).toHaveBeenCalledOnce();
        expect(socket.disconnect).toHaveBeenCalledWith(true);
        expect(socket.emit).toHaveBeenCalledWith('auth:revoked', {
            reason: 'authorization-changed',
        });
    });

    it('rejects handshakes deterministically while the revocation authority is unavailable', async () => {
        socketMocks.isSocketRevocationStoreAvailable.mockReturnValue(false);
        const socket = createSocket('socket-outage');
        const next = vi.fn();

        await socketMocks.io.use.mock.calls[0][0](socket, next);

        expect(next).toHaveBeenCalledWith(expect.objectContaining({
            message: 'REALTIME_UNAVAILABLE',
        }));
        expect(socketMocks.preverifySocketToken).not.toHaveBeenCalled();
        expect(socketMocks.verifySocketToken).not.toHaveBeenCalled();
    });

    it('binds Socket.IO to the canonical /ws transport path', () => {
        expect(MockSocketIOServer).toHaveBeenLastCalledWith(
            expect.anything(),
            expect.objectContaining({ path: '/ws' }),
        );
    });

    it('rejects inaccessible and missing work-order rooms without joining or distinguishing them', async () => {
        const user = authData('room-user');
        const socket = createSocket('room-socket');
        await authenticateAndConnect(socket, user);
        socketMocks.canAccessWorkOrderRoom.mockResolvedValue(false);
        socket.emit.mockClear();

        const joinRoom = socket.handlers.get('join:workorder')!;
        const inaccessibleId = '11111111-1111-4111-8111-111111111111';
        const missingId = '22222222-2222-4222-8222-222222222222';

        await joinRoom(inaccessibleId);
        const inaccessibleError = socket.emit.mock.calls.at(-1);
        socket.emit.mockClear();
        await joinRoom(missingId);
        const missingError = socket.emit.mock.calls.at(-1);

        expect(socketMocks.canAccessWorkOrderRoom).toHaveBeenNthCalledWith(1, expect.objectContaining({
            companyId: 'company-1',
            userId: 'room-user',
        }), inaccessibleId);
        expect(socketMocks.canAccessWorkOrderRoom).toHaveBeenNthCalledWith(2, expect.any(Object), missingId);
        expect(socket.join).not.toHaveBeenCalled();
        expect(inaccessibleError).toEqual(['error', { code: 'FORBIDDEN', message: 'Cannot access this work order' }]);
        expect(missingError).toEqual(inaccessibleError);
    });

    it('authenticates a browser handshake from the access_token cookie', async () => {
        const user = authData('cookie-user');
        socketMocks.preverifySocketToken.mockReturnValue({
            userId: user.userId,
            companyId: user.companyId,
            type: 'user',
            exp: Math.ceil(user.expiresAt / 1_000),
        });
        socketMocks.verifySocketToken.mockResolvedValue(user);
        const socket = createCookieSocket(
            'cookie-socket',
            'theme=dark; access_token=cookie-access-token; csrf-token=visible',
        );
        const next = vi.fn();

        await socketMocks.io.use.mock.calls[0][0](socket, next);

        expect(socketMocks.preverifySocketToken).toHaveBeenCalledWith('cookie-access-token');
        expect(socketMocks.verifySocketToken).toHaveBeenCalledWith(
            'cookie-access-token',
            expect.any(Object),
        );
        expect(next).toHaveBeenCalledWith();
    });

    it('does not accept a token from the Socket.IO query string', async () => {
        const socket = createSocket('query-token');
        socket.handshake = {
            auth: {},
            query: { token: 'query-secret' },
            headers: {},
        } as any;
        const next = vi.fn();

        await socketMocks.io.use.mock.calls[0][0](socket, next);

        expect(next).toHaveBeenCalledWith(expect.objectContaining({
            message: 'Authentication error: No token provided',
        }));
        expect(socketMocks.preverifySocketToken).not.toHaveBeenCalledWith('query-secret');
    });

    it('rejects an ambient cookie handshake from an untrusted origin', async () => {
        const socket = createCookieSocket('evil-origin', 'access_token=cookie-access-token');
        (socket.handshake as any).headers.origin = 'https://evil.example';
        const next = vi.fn();

        await socketMocks.io.use.mock.calls[0][0](socket, next);

        expect(next).toHaveBeenCalledWith(expect.objectContaining({
            message: 'Authentication error: Origin not allowed',
        }));
        expect(socketMocks.verifySocketToken).not.toHaveBeenCalled();
    });

    it('rejects an ambient cookie handshake with the null origin', async () => {
        const socket = createCookieSocket('null-origin', 'access_token=cookie-access-token');
        (socket.handshake as any).headers.origin = 'null';
        const next = vi.fn();

        await socketMocks.io.use.mock.calls[0][0](socket, next);

        expect(next).toHaveBeenCalledWith(expect.objectContaining({
            message: 'Authentication error: Origin not allowed',
        }));
        expect(socketMocks.verifySocketToken).not.toHaveBeenCalled();
    });

    it('accepts a verified custom domain only when it belongs to the token tenant', async () => {
        const user = authData('custom-domain-user');
        socketMocks.preverifySocketToken.mockReturnValue({
            userId: user.userId,
            companyId: user.companyId,
            type: 'user',
            exp: Math.ceil(user.expiresAt / 1_000),
        });
        socketMocks.findTenantDomain.mockResolvedValue({ id: 'domain-1' });
        socketMocks.verifySocketToken.mockResolvedValue(user);
        const socket = createCookieSocket('custom-domain', 'access_token=cookie-access-token');
        (socket.handshake as any).headers.origin = 'https://portal.customer.test';
        const next = vi.fn();

        await socketMocks.io.use.mock.calls[0][0](socket, next);

        expect(socketMocks.findTenantDomain).toHaveBeenCalledWith({
            where: {
                companyId: 'company-1',
                domain: 'portal.customer.test',
                verified: true,
            },
            select: { id: true },
        });
        expect(next).toHaveBeenCalledWith();
    });

    it('rejects a wildcard tenant origin on a non-default HTTPS port', async () => {
        const socket = createCookieSocket('wildcard-port', 'access_token=cookie-access-token');
        (socket.handshake as any).headers.origin = 'https://tenant.neryth.test:4443';
        const next = vi.fn();

        await socketMocks.io.use.mock.calls[0][0](socket, next);

        expect(next).toHaveBeenCalledWith(expect.objectContaining({
            message: 'Authentication error: Origin not allowed',
        }));
        expect(socketMocks.verifySocketToken).not.toHaveBeenCalled();
    });

    it('rejects duplicate access_token cookies instead of choosing one', async () => {
        const socket = createCookieSocket(
            'duplicate-cookie',
            'access_token=first; access_token=second',
        );
        const next = vi.fn();

        await socketMocks.io.use.mock.calls[0][0](socket, next);

        expect(next).toHaveBeenCalledWith(expect.objectContaining({
            message: 'Authentication error: No token provided',
        }));
        expect(socketMocks.preverifySocketToken).not.toHaveBeenCalled();
    });

    it('spends the principal handshake budget before expensive authorization', async () => {
        const user = authData('budget-user');
        socketMocks.preverifySocketToken.mockReturnValue({
            userId: user.userId,
            companyId: user.companyId,
            type: 'user',
            exp: Math.ceil(user.expiresAt / 1_000),
        });
        socketMocks.verifySocketToken.mockResolvedValue(user);

        const nextCalls = [];
        for (let index = 0; index < 31; index += 1) {
            const next = vi.fn();
            nextCalls.push(next);
            await socketMocks.io.use.mock.calls[0][0](createSocket(`budget-${index}`), next);
        }

        expect(socketMocks.verifySocketToken).toHaveBeenCalledTimes(30);
        expect(nextCalls[30]).toHaveBeenCalledWith(expect.objectContaining({
            message: 'Authentication error: Too many attempts',
        }));
    });

    it('sweeps 10,000 idle sockets without database or revocation-store queries', () => {
        for (let index = 0; index < 10_000; index += 1) {
            const socket = createSocket(`idle-${index}`);
            _trackConnectedSocketForTesting(socket as any, authData(`idle-user-${index}`, {
                expiresAt: Date.now() + 60_000,
            }));
        }
        socketMocks.refreshSocketPrincipal.mockClear();
        socketMocks.refreshSocketPrincipals.mockClear();
        socketMocks.isSocketSessionRevoked.mockClear();
        socketMocks.findRevokedSocketTokenHashes.mockClear();

        _sweepExpiredSocketsForTesting();

        expect(getTotalConnectedSockets()).toBe(10_000);
        expect(socketMocks.refreshSocketPrincipal).not.toHaveBeenCalled();
        expect(socketMocks.refreshSocketPrincipals).not.toHaveBeenCalled();
        expect(socketMocks.isSocketSessionRevoked).not.toHaveBeenCalled();
        expect(socketMocks.findRevokedSocketTokenHashes).not.toHaveBeenCalled();
    });
});
