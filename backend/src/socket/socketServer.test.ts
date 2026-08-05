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
    canViewComments: vi.fn().mockReturnValue(true),
    canPostComment: vi.fn().mockReturnValue(true),
    canAccessWorkOrderRoom: vi.fn().mockResolvedValue(true),
    createComment: vi.fn(),
    publish: vi.fn().mockResolvedValue(true),
    registerRemoteRevocation: vi.fn(),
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
    canViewComments: socketMocks.canViewComments,
    canPostComment: socketMocks.canPostComment,
    canAccessWorkOrderRoom: socketMocks.canAccessWorkOrderRoom,
}));

vi.mock('../services/cacheInvalidator', () => ({
    publishUserSocketRevocation: socketMocks.publish,
    onRemoteSocketRevocation: socketMocks.registerRemoteRevocation,
}));

vi.mock('../services/workOrderCommentService', () => ({
    createComment: socketMocks.createComment,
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
    broadcastComment,
    getIO,
    getTotalConnectedSockets,
    getWorkOrderConnectedUsers,
    initSocketServer,
} from './socketServer';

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
        securityVersion: 1,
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
        socketMocks.canViewComments.mockReturnValue(true);
        socketMocks.canPostComment.mockReturnValue(true);
        socketMocks.canAccessWorkOrderRoom.mockResolvedValue(true);
        socketMocks.createComment.mockResolvedValue({
            id: 'comment-1',
            content: 'comment',
        });
        socketMocks.isSocketSessionRevoked.mockResolvedValue(false);
        socketMocks.findRevokedSocketTokenHashes.mockResolvedValue(new Set());
        socketMocks.isSocketRevocationStoreAvailable.mockReturnValue(true);
        socketMocks.refreshSocketPrincipals.mockResolvedValue(new Map());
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

    it('rejects missing, malformed, and unverifiable handshake tokens', async () => {
        const authMiddleware = socketMocks.io.use.mock.calls[0][0];

        const missingSocket = createSocket('missing-token');
        missingSocket.handshake.auth = {} as any;
        const missingNext = vi.fn();
        await authMiddleware(missingSocket, missingNext);
        expect(missingNext).toHaveBeenCalledWith(expect.objectContaining({
            message: 'Authentication error: No token provided',
        }));

        const malformedSocket = createSocket('malformed-token');
        socketMocks.preverifySocketToken.mockReturnValueOnce(null);
        const malformedNext = vi.fn();
        await authMiddleware(malformedSocket, malformedNext);
        expect(malformedNext).toHaveBeenCalledWith(expect.objectContaining({
            message: 'Authentication error: Invalid token',
        }));

        const unverifiableSocket = createSocket('unverifiable-token');
        socketMocks.verifySocketToken.mockResolvedValueOnce(null);
        const unverifiableNext = vi.fn();
        await authMiddleware(unverifiableSocket, unverifiableNext);
        expect(unverifiableNext).toHaveBeenCalledWith(expect.objectContaining({
            message: 'Authentication error: Invalid token',
        }));
    });

    it('accepts a query token and maps authorization-store and generic verifier failures', async () => {
        const authMiddleware = socketMocks.io.use.mock.calls[0][0];
        const user = authData('query-user');

        const querySocket = createSocket('query-token');
        querySocket.handshake.auth = {} as any;
        querySocket.handshake.query = { token: 'query-token' };
        socketMocks.verifySocketToken.mockResolvedValueOnce(user);
        const queryNext = vi.fn();
        await authMiddleware(querySocket, queryNext);
        expect(queryNext).toHaveBeenCalledWith();
        expect(querySocket.data.user).toEqual(user);

        socketMocks.verifySocketToken.mockRejectedValueOnce({ code: 'REVOCATION_STORE_UNAVAILABLE' });
        const unavailableNext = vi.fn();
        await authMiddleware(createSocket('store-unavailable'), unavailableNext);
        expect(unavailableNext).toHaveBeenCalledWith(expect.objectContaining({
            message: 'REALTIME_UNAVAILABLE',
        }));

        socketMocks.verifySocketToken.mockRejectedValueOnce(new Error('opaque verifier failure'));
        const failedNext = vi.fn();
        await authMiddleware(createSocket('generic-auth-failure'), failedNext);
        expect(failedNext).toHaveBeenCalledWith(expect.objectContaining({
            message: 'Authentication error',
        }));
    });

    it.each([
        ['user', 5],
        ['impersonation', 2],
    ])('enforces the %s session connection limit', async (sessionType, limit) => {
        const user = authData(`limited-${sessionType}`, { sessionType: sessionType as any });
        for (let index = 0; index < limit; index += 1) {
            _trackConnectedSocketForTesting(
                createSocket(`${sessionType}-existing-${index}`) as any,
                user,
            );
        }

        const blocked = createSocket(`${sessionType}-blocked`);
        await authenticateAndConnect(blocked, user);

        expect(blocked.emit).toHaveBeenCalledWith('error', {
            code: 'CONNECTION_LIMIT',
            message: 'Too many concurrent realtime connections',
        });
        expect(blocked.disconnect).toHaveBeenCalledWith(true);
    });

    it('fails closed when the initial principal disappears or revocation lookup fails', async () => {
        const user = authData('principal-failure');
        const missing = createSocket('principal-missing');
        socketMocks.refreshSocketPrincipal.mockResolvedValueOnce(null);
        socketMocks.verifySocketToken.mockResolvedValueOnce(user);
        await socketMocks.io.use.mock.calls[0][0](missing, vi.fn());
        socketMocks.io.sockets.sockets.set(missing.id, missing);
        const connectionHandler = socketMocks.io.on.mock.calls.find(
            ([event]) => event === 'connection',
        )![1];
        await connectionHandler(missing);
        expect(missing.disconnect).toHaveBeenCalledWith(true);

        const unavailable = createSocket('principal-store-unavailable');
        socketMocks.verifySocketToken.mockResolvedValueOnce(user);
        socketMocks.refreshSocketPrincipal.mockResolvedValueOnce({ ...user, verifiedAt: Date.now() });
        socketMocks.isSocketSessionRevoked.mockRejectedValueOnce({ code: 'REVOCATION_STORE_UNAVAILABLE' });
        await socketMocks.io.use.mock.calls[0][0](unavailable, vi.fn());
        socketMocks.io.sockets.sockets.set(unavailable.id, unavailable);
        await connectionHandler(unavailable);
        expect(unavailable.emit).toHaveBeenCalledWith('auth:revoked', {
            reason: 'realtime-unavailable',
        });
    });

    it('joins one authorized work-order room at a time, leaves, and tracks counts', async () => {
        const user = authData('room-user');
        const socket = createSocket('room-socket');
        await authenticateAndConnect(socket, user);
        const firstId = '00000000-0000-4000-8000-000000000001';
        const secondId = '00000000-0000-4000-8000-000000000002';
        const join = socket.handlers.get('join:workorder')!;
        const leave = socket.handlers.get('leave:workorder')!;

        await join(firstId);
        expect(socket.join).toHaveBeenCalledWith(`wo:${firstId}`);
        expect(getWorkOrderConnectedUsers(firstId)).toBe(1);

        await join(secondId);
        expect(socket.leave).toHaveBeenCalledWith(`wo:${firstId}`);
        expect(getWorkOrderConnectedUsers(firstId)).toBe(0);
        expect(getWorkOrderConnectedUsers(secondId)).toBe(1);

        leave(secondId);
        expect(getWorkOrderConnectedUsers(secondId)).toBe(0);
        expect(socket.emit).toHaveBeenCalledWith('left', {
            room: `wo:${secondId}`,
            workOrderId: secondId,
        });
    });

    it('denies unauthorized, malformed, inaccessible, and failed room joins', async () => {
        const user = authData('room-denied-user');
        const socket = createSocket('room-denied-socket');
        await authenticateAndConnect(socket, user);
        const join = socket.handlers.get('join:workorder')!;
        const workOrderId = '00000000-0000-4000-8000-000000000003';

        socketMocks.canViewComments.mockReturnValueOnce(false);
        await join(workOrderId);
        expect(socket.emit).toHaveBeenCalledWith('error', {
            code: 'FORBIDDEN',
            message: 'Cannot view comments',
        });

        await join({ hostile: true });
        expect(socket.emit).toHaveBeenCalledWith('error', {
            code: 'INVALID_ID',
            message: 'Invalid work order ID',
        });

        socketMocks.canAccessWorkOrderRoom.mockResolvedValueOnce(false);
        await join(workOrderId);
        expect(socket.emit).toHaveBeenCalledWith('error', {
            code: 'FORBIDDEN',
            message: 'Cannot access this work order',
        });

        socketMocks.canViewComments.mockImplementationOnce(() => {
            throw new Error('policy service failed');
        });
        await join(workOrderId);
        expect(socket.emit).toHaveBeenCalledWith('error', {
            code: 'ROOM_AUTH_FAILED',
            message: 'Unable to join work order room',
        });
    });

    it('rate-limits repeated room joins before another authorization refresh', async () => {
        const user = authData('join-rate-user');
        const socket = createSocket('join-rate-socket');
        await authenticateAndConnect(socket, user);
        const join = socket.handlers.get('join:workorder')!;

        for (let index = 0; index < 21; index += 1) {
            await join('not-a-uuid');
        }

        expect(socket.emit).toHaveBeenCalledWith('error', {
            code: 'RATE_LIMITED',
            message: 'Too many realtime events',
        });
    });

    it('validates typing payloads, room membership, access loss, and successful broadcast', async () => {
        const user = authData('typing-user');
        const socket = createSocket('typing-socket');
        await authenticateAndConnect(socket, user);
        const workOrderId = '00000000-0000-4000-8000-000000000004';
        const typing = socket.handlers.get('comment:typing')!;

        await typing(null);
        expect(socket.emit).toHaveBeenCalledWith('error', {
            code: 'INVALID_PAYLOAD',
            message: 'Invalid typing payload',
        });

        await typing({ workOrderId, isTyping: true });
        expect(socket.emit).toHaveBeenCalledWith('error', {
            code: 'FORBIDDEN',
            message: 'Join the authorized work order room first',
        });

        await socket.handlers.get('join:workorder')!(workOrderId);
        socketMocks.canAccessWorkOrderRoom.mockResolvedValueOnce(false);
        await typing({ workOrderId, isTyping: true });
        expect(socket.leave).toHaveBeenCalledWith(`wo:${workOrderId}`);

        await socket.handlers.get('join:workorder')!(workOrderId);
        await typing({ workOrderId, isTyping: false });
        expect(socket.to).toHaveBeenCalledWith(`wo:${workOrderId}`);
        expect(socket.to.mock.results.at(-1)?.value.emit).toHaveBeenCalledWith('user:typing', {
            workOrderId,
            userId: user.userId,
            userName: user.name,
            isTyping: false,
        });
    });

    it('validates comment permission, content bounds, and room membership', async () => {
        const user = authData('comment-denied-user');
        const socket = createSocket('comment-denied-socket');
        await authenticateAndConnect(socket, user);
        const workOrderId = '00000000-0000-4000-8000-000000000005';
        const send = socket.handlers.get('comment:send')!;

        await send(null);
        expect(socket.emit).toHaveBeenCalledWith('error', {
            code: 'INVALID_PAYLOAD',
            message: 'Invalid comment payload',
        });

        socketMocks.canPostComment.mockReturnValueOnce(false);
        await send({ workOrderId, content: 'comment' });
        expect(socket.emit).toHaveBeenCalledWith('error', {
            code: 'FORBIDDEN',
            message: 'Cannot post comments',
        });

        await send({ workOrderId, content: '   ' });
        expect(socket.emit).toHaveBeenCalledWith('error', {
            code: 'INVALID_CONTENT',
            message: 'Comment cannot be empty',
        });

        await send({ workOrderId, content: 'x'.repeat(5001) });
        expect(socket.emit).toHaveBeenCalledWith('error', {
            code: 'CONTENT_TOO_LONG',
            message: 'Comment exceeds 5000 characters',
        });

        await send({ workOrderId, content: 'valid but not joined' });
        expect(socket.emit).toHaveBeenCalledWith('error', {
            code: 'FORBIDDEN',
            message: 'Join the authorized work order room first',
        });
    });

    it('creates, broadcasts, and safely reports failures for authorized comments', async () => {
        const user = authData('comment-user');
        const socket = createSocket('comment-socket');
        await authenticateAndConnect(socket, user);
        const workOrderId = '00000000-0000-4000-8000-000000000006';
        await socket.handlers.get('join:workorder')!(workOrderId);
        const send = socket.handlers.get('comment:send')!;

        await send({ workOrderId, content: '  hello  ' });
        expect(socketMocks.createComment).toHaveBeenCalledWith({
            companyId: user.companyId,
            workOrderId,
            userId: user.userId,
            content: 'hello',
            attachments: [],
        });
        expect(socketMocks.io.to).toHaveBeenCalledWith(`wo:${workOrderId}`);
        expect(socketMocks.io.to.mock.results.at(-1)?.value.emit).toHaveBeenCalledWith(
            'comment:new',
            expect.objectContaining({
                id: 'comment-1',
                user: { id: user.userId, name: user.name },
            }),
        );

        socketMocks.createComment.mockRejectedValueOnce(new Error('write failed'));
        await send({
            workOrderId,
            content: 'with attachment',
            attachments: [{ url: '/file', type: 'text/plain', name: 'file' }],
        });
        expect(socket.emit).toHaveBeenCalledWith('error', {
            code: 'CREATE_FAILED',
            message: 'Failed to create comment',
        });
    });

    it('removes room membership when comment authorization is revoked', async () => {
        const user = authData('comment-revoked-user');
        const socket = createSocket('comment-revoked-socket');
        await authenticateAndConnect(socket, user);
        const workOrderId = '00000000-0000-4000-8000-000000000007';
        await socket.handlers.get('join:workorder')!(workOrderId);
        socketMocks.canAccessWorkOrderRoom.mockResolvedValueOnce(false);

        await socket.handlers.get('comment:send')!({ workOrderId, content: 'blocked' });

        expect(socket.leave).toHaveBeenCalledWith(`wo:${workOrderId}`);
        expect(getWorkOrderConnectedUsers(workOrderId)).toBe(0);
        expect(socketMocks.createComment).not.toHaveBeenCalled();
    });

    it('cleans indexed rooms on disconnect and expires both present and missing sockets', async () => {
        const activeUser = authData('disconnect-user');
        const activeSocket = createSocket('disconnect-socket');
        await authenticateAndConnect(activeSocket, activeUser);
        const workOrderId = '00000000-0000-4000-8000-000000000008';
        await activeSocket.handlers.get('join:workorder')!(workOrderId);
        activeSocket.handlers.get('disconnect')!('transport close');
        expect(getWorkOrderConnectedUsers(workOrderId)).toBe(0);
        expect(getTotalConnectedSockets()).toBe(0);

        const expiredSocket = createSocket('expired-present');
        _trackConnectedSocketForTesting(expiredSocket as any, authData('expired-present', {
            expiresAt: Date.now() - 1,
        }));
        const missingSocket = createSocket('expired-missing');
        _trackConnectedSocketForTesting(missingSocket as any, authData('expired-missing', {
            expiresAt: Date.now() - 1,
        }));
        socketMocks.io.sockets.sockets.delete(missingSocket.id);

        _sweepExpiredSocketsForTesting();

        expect(expiredSocket.emit).toHaveBeenCalledWith('auth:revoked', {
            reason: 'token-expired',
        });
        expect(getTotalConnectedSockets()).toBe(0);
    });

    it('broadcasts REST comments only after initialization and reports aggregate socket state', () => {
        const room = '00000000-0000-4000-8000-000000000009';
        const payload = { id: 'rest-comment' };
        expect(getIO()).toBe(socketMocks.io);

        broadcastComment(room, payload);

        expect(socketMocks.io.to).toHaveBeenCalledWith(`wo:${room}`);
        expect(socketMocks.io.to.mock.results.at(-1)?.value.emit).toHaveBeenCalledWith(
            'comment:new',
            payload,
        );
        expect(getWorkOrderConnectedUsers(room)).toBe(0);
        expect(getTotalConnectedSockets()).toBe(0);
    });

    it('degrades to local revocation when publication rejects and removes stale socket indexes', async () => {
        const user = authData('publish-failure-user');
        const socket = createSocket('publish-failure-socket');
        await authenticateAndConnect(socket, user);
        socketMocks.publish.mockRejectedValueOnce(new Error('redis down'));
        socketMocks.io.sockets.sockets.delete(socket.id);

        expect(disconnectPersonnelSockets(
            user.companyId,
            [user.userId],
            'authorization-changed',
        )).toBe(0);
        await Promise.resolve();

        expect(getTotalConnectedSockets()).toBe(0);
    });
});
