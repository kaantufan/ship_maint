import { beforeEach, describe, expect, it, vi } from 'vitest';
import { UserRole } from '@prisma/client';
import type { IncomingMessage, Server as HttpServer } from 'http';
import { Server as SocketIOServerMock } from 'socket.io';
import type { SocketAuthData } from './middleware/socketAuth';
import type { CommentWithUser } from '../services/workOrderCommentService';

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
    resolveWorkOrderRealtimeScope: vi.fn(),
    withLockedWorkOrderAccess: vi.fn(),
    commentCreate: vi.fn(),
    legacyCreateComment: vi.fn(),
    publish: vi.fn().mockResolvedValue(true),
    registerRemoteRevocation: vi.fn(),
    closeSSEForUser: vi.fn(),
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
    resolveWorkOrderRealtimeScope: socketMocks.resolveWorkOrderRealtimeScope,
    withLockedWorkOrderAccess: socketMocks.withLockedWorkOrderAccess,
}));

vi.mock('../services/workOrderCommentService', () => ({
    createComment: socketMocks.legacyCreateComment,
}));

vi.mock('../services/cacheInvalidator', () => ({
    publishUserSocketRevocation: socketMocks.publish,
    onRemoteSocketRevocation: socketMocks.registerRemoteRevocation,
}));

vi.mock('../routes/notificationStream', () => ({
    closeSSEForUser: socketMocks.closeSSEForUser,
}));

vi.mock('./mobileRealtime', () => ({
    registerMobileRealtimeNamespace: vi.fn(),
    disconnectMobilePrincipalSockets: vi.fn().mockReturnValue(0),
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
    broadcastComment,
    WorkOrderCommentRealtimeEvent,
    disconnectPersonnelSockets,
    getTotalConnectedSockets,
    initSocketServer,
} from './socketServer';
import { disconnectMobilePrincipalSockets } from './mobileRealtime';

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
    const handshake: { auth: { token?: string }; query: Record<string, string> } = { auth: { token: 'token' }, query: {} };
    const socket = {
        id,
        connected: true,
        handshake,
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

const originPolicy = vi.fn((origin: string | undefined, callback: (err: Error | null, allow?: boolean) => void) => {
    callback(null, !origin || origin === 'https://app.neryth.com');
});

describe('disconnectPersonnelSockets', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        socketMocks.io.sockets.sockets.clear();
        socketMocks.resolveWorkOrderRealtimeScope.mockImplementation((user, workOrderId) => Promise.resolve({
            companyId: user.companyId,
            facilityId: 'facility-1',
            userId: user.userId,
            workOrderId,
        }));
        socketMocks.isSocketSessionRevoked.mockResolvedValue(false);
        socketMocks.commentCreate.mockResolvedValue({ id: 'comment-1', content: 'locked comment' });
        socketMocks.legacyCreateComment.mockResolvedValue({ id: 'legacy-comment' });
        socketMocks.withLockedWorkOrderAccess.mockImplementation((_user, workOrderId, _role, operation) => operation({
            workOrderComment: { create: socketMocks.commentCreate },
        }, {
            workOrderId,
            facilityId: 'facility-1',
            actor: { id: 'user-room', name: 'user-room', role: UserRole.TECHNICIAN },
        }));
        socketMocks.findRevokedSocketTokenHashes.mockResolvedValue(new Set());
        socketMocks.isSocketRevocationStoreAvailable.mockReturnValue(true);
        socketMocks.refreshSocketPrincipals.mockResolvedValue(new Map());
        socketMocks.preverifySocketToken.mockReturnValue({
            userId: 'user-default',
            companyId: 'company-1',
            type: 'user',
            exp: Math.ceil((Date.now() + 60_000) / 1_000),
        });
        initSocketServer({} as HttpServer, originPolicy);
    });

    it('restricts the engine CORS origin to the shared HTTP policy instead of a wildcard', () => {
        const options = vi.mocked(SocketIOServerMock).mock.calls.at(-1)![1];
        expect(options?.cors).toMatchObject({ origin: originPolicy, credentials: true });
        expect(options?.cors).not.toMatchObject({ origin: '*' });
    });

    it.each([
        ['an allowed browser origin', 'https://app.neryth.com', true],
        ['a foreign browser origin', 'https://evil.example', false],
        ['a non-browser client without an Origin header', undefined, true],
    ])('enforces the origin policy on every transport for %s', (_label, origin, expected) => {
        const options = vi.mocked(SocketIOServerMock).mock.calls.at(-1)![1];
        const callback = vi.fn();
        options?.allowRequest?.({ headers: origin ? { origin } : {} } as IncomingMessage, callback);
        expect(callback).toHaveBeenCalledWith(null, expected);
    });

    it('does not accept the access token from the URL query string', async () => {
        const socket = createSocket('socket-query-token');
        socket.handshake = { auth: {}, query: { token: 'leaked-in-url-logs' } };
        const next = vi.fn();

        await socketMocks.io.use.mock.calls[0][0](socket, next);

        expect(next).toHaveBeenCalledWith(expect.objectContaining({
            message: 'Authentication error: No token provided',
        }));
        expect(socketMocks.preverifySocketToken).not.toHaveBeenCalled();
    });

    it('makes comment realtime discriminants mutually exclusive at compile time', () => {
        const deleted: WorkOrderCommentRealtimeEvent = { id: 'comment-deleted', isDeleted: true };
        expect(deleted).toEqual({ id: 'comment-deleted', isDeleted: true });

        // @ts-expect-error Comment events must be create, update, or delete.
        const bare: WorkOrderCommentRealtimeEvent = { id: 'comment-bare' };
        // @ts-expect-error A comment cannot be both an update and a deletion.
        const dual: WorkOrderCommentRealtimeEvent = { id: 'comment-dual', isDeleted: true, isUpdate: true };
        expect([bare, dual]).toHaveLength(2);
    });

    it('ends the user\'s SSE notification streams on local and remote revocation', () => {
        // Revocation tombstones outlive the test; own user ids keep them from disconnecting later tests.
        disconnectPersonnelSockets('company-1', ['user-sse-1', 'user-sse-2'], 'session-logged-out');
        expect(socketMocks.closeSSEForUser).toHaveBeenCalledWith('user-sse-1');
        expect(socketMocks.closeSSEForUser).toHaveBeenCalledWith('user-sse-2');

        socketMocks.closeSSEForUser.mockClear();
        remoteRevocationHandler({ companyId: 'company-1', userId: 'user-sse-3', reason: 'session-logged-out' });
        expect(socketMocks.closeSSEForUser).toHaveBeenCalledWith('user-sse-3');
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
        expect(disconnectMobilePrincipalSockets).toHaveBeenCalledWith(
            'company-1',
            'user-1',
            'authorization-changed',
        );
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
        expect(disconnectMobilePrincipalSockets).toHaveBeenCalledWith(
            'company-1',
            'user-2',
            'account-deactivated',
        );
    });

    it('replaces stale principal indexes when the same socket id is re-authenticated', () => {
        const socket = createSocket('socket-reused');
        socketMocks.io.sockets.sockets.set(socket.id, socket);
        _trackConnectedSocketForTesting(socket as never, authData('old-user'));
        _trackConnectedSocketForTesting(socket as never, authData('new-user'));

        expect(disconnectPersonnelSockets(
            'company-1',
            ['old-user'],
            'old-principal-revoked',
        )).toBe(0);
        expect(socket.disconnect).not.toHaveBeenCalled();

        expect(disconnectPersonnelSockets(
            'company-1',
            ['new-user'],
            'current-principal-revoked',
        )).toBe(1);
        expect(socket.disconnect).toHaveBeenCalledWith(true);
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
        expect(socketMocks.resolveWorkOrderRealtimeScope).not.toHaveBeenCalled();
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

    it('joins company, user and facility scoped rooms without exposing a global work-order room', async () => {
        const user = authData('user-room');
        const socket = createSocket('socket-room');
        await authenticateAndConnect(socket, user);

        expect(socket.join).toHaveBeenCalledWith('tenant:company-1:user:user-room');

        const workOrderId = '11111111-1111-4111-8111-111111111111';
        await socket.handlers.get('join:workorder')!(workOrderId);

        expect(socket.join).toHaveBeenCalledWith(
            `tenant:company-1:facility:facility-1:wo:${workOrderId}`,
        );
        expect(socket.join).not.toHaveBeenCalledWith(`wo:${workOrderId}`);
        expect(socket.emit).toHaveBeenCalledWith('joined', {
            room: `tenant:company-1:facility:facility-1:wo:${workOrderId}`,
            workOrderId,
        });
    });

    it('leaves and untracks the current scoped work-order room explicitly', async () => {
        const user = authData('user-leave');
        const socket = createSocket('socket-leave');
        await authenticateAndConnect(socket, user);
        const workOrderId = '12111111-1111-4111-8111-111111111111';
        await socket.handlers.get('join:workorder')!(workOrderId);

        await socket.handlers.get('leave:workorder')!(workOrderId);

        const room = `tenant:company-1:facility:facility-1:wo:${workOrderId}`;
        expect(socket.leave).toHaveBeenCalledWith(room);
        expect(socket.emit).toHaveBeenCalledWith('left', { room, workOrderId });
    });

    it('broadcasts typing only after the current facility-scoped room is reauthorized', async () => {
        const user = authData('user-typing');
        const socket = createSocket('socket-typing');
        await authenticateAndConnect(socket, user);
        const workOrderId = '13111111-1111-4111-8111-111111111111';
        await socket.handlers.get('join:workorder')!(workOrderId);

        await socket.handlers.get('comment:typing')!({ workOrderId, isTyping: true });

        const room = `tenant:company-1:facility:facility-1:wo:${workOrderId}`;
        expect(socket.to).toHaveBeenCalledWith(room);
        expect(socket.to.mock.results.at(-1)?.value.emit).toHaveBeenCalledWith('user:typing', {
            workOrderId,
            userId: 'user-typing',
            userName: 'user-typing',
            isTyping: true,
        });
    });

    it('removes a socket from its scoped work-order room when membership is revoked', async () => {
        const user = authData('user-revoked');
        const socket = createSocket('socket-revoked');
        await authenticateAndConnect(socket, user);
        const workOrderId = '22222222-2222-4222-8222-222222222222';
        await socket.handlers.get('join:workorder')!(workOrderId);
        socketMocks.resolveWorkOrderRealtimeScope.mockResolvedValueOnce(null);

        await socket.handlers.get('comment:typing')!({ workOrderId, isTyping: true });

        const room = `tenant:company-1:facility:facility-1:wo:${workOrderId}`;
        expect(socket.leave).toHaveBeenCalledWith(room);
        expect(socket.rooms.has(room)).toBe(false);
        expect(socket.emit).toHaveBeenCalledWith('error', {
            code: 'FORBIDDEN',
            message: 'Cannot access this work order',
        });
    });

    it('creates a socket comment only inside the locked live-authorization callback', async () => {
        const user = authData('user-room');
        const socket = createSocket('socket-comment');
        await authenticateAndConnect(socket, user);
        const workOrderId = '33333333-3333-4333-8333-333333333333';
        await socket.handlers.get('join:workorder')!(workOrderId);

        await socket.handlers.get('comment:send')!({ workOrderId, content: 'locked comment' });

        expect(socketMocks.withLockedWorkOrderAccess).toHaveBeenCalledWith(
            expect.objectContaining({ userId: 'user-room', companyId: 'company-1' }),
            workOrderId,
            UserRole.TECHNICIAN,
            expect.any(Function),
        );
        expect(socketMocks.commentCreate).toHaveBeenCalledWith({
            data: {
                companyId: 'company-1',
                workOrderId,
                userId: 'user-room',
                userNameSnapshot: 'user-room',
                content: 'locked comment',
                attachments: [],
            },
            include: {
                user: { select: { id: true, name: true, email: true } },
            },
        });
        expect(socketMocks.legacyCreateComment).not.toHaveBeenCalled();
    });

    it('preserves exact comment and deletion discriminants for REST broadcasts', () => {
        const deleted: { id: string; isDeleted: true } = { id: 'comment-deleted', isDeleted: true };
        const updated: CommentWithUser & { isUpdate: true } = {
            id: 'comment-updated',
            companyId: 'company-1',
            workOrderId: '55555555-5555-4555-8555-555555555555',
            userId: 'user-comment',
            content: 'updated',
            attachments: [],
            createdAt: new Date(),
            updatedAt: new Date(),
            isUpdate: true,
            user: { id: 'user-comment', name: 'Commenter', email: 'commenter@test.com' },
        };

        broadcastComment('company-1', 'facility-1', updated.workOrderId, updated);
        broadcastComment('company-1', 'facility-1', updated.workOrderId, deleted);

        expect(socketMocks.io.to).toHaveBeenCalledWith(
            'tenant:company-1:facility:facility-1:wo:55555555-5555-4555-8555-555555555555',
        );
        expect(socketMocks.io.to.mock.results.at(-1)?.value.emit).toHaveBeenCalledWith('comment:new', deleted);
    });

    it('rejects malformed comment attachment payloads before the locked write', async () => {
        const user = authData('user-invalid-comment');
        const socket = createSocket('socket-invalid-comment');
        await authenticateAndConnect(socket, user);
        const workOrderId = '44444444-4444-4444-8444-444444444444';
        await socket.handlers.get('join:workorder')!(workOrderId);

        await socket.handlers.get('comment:send')!({
            workOrderId,
            content: 'must not coerce attachment input',
            attachments: [{ url: '/safe', type: ['not-a-string'], name: 'attachment' }],
        });

        expect(socket.emit).toHaveBeenCalledWith('error', {
            code: 'INVALID_PAYLOAD',
            message: 'Invalid comment payload',
        });
        expect(socketMocks.withLockedWorkOrderAccess).not.toHaveBeenCalled();
    });

    it('rejects well-formed client-supplied attachments; photos go through the document upload', async () => {
        const user = authData('user-socket-attachment');
        const socket = createSocket('socket-attachment');
        await authenticateAndConnect(socket, user);
        const workOrderId = '66666666-6666-4666-8666-666666666666';
        await socket.handlers.get('join:workorder')!(workOrderId);

        await socket.handlers.get('comment:send')!({
            workOrderId,
            content: 'see link',
            attachments: [{ url: 'https://tracker.example/pixel.png', type: 'image/png', name: 'pixel.png' }],
        });

        expect(socket.emit).toHaveBeenCalledWith('error', { code: 'INVALID_PAYLOAD', message: 'Invalid comment payload' });
        expect(socketMocks.withLockedWorkOrderAccess).not.toHaveBeenCalled();

        await socket.handlers.get('comment:send')!({ workOrderId, content: 'text only', attachments: [] });
        expect(socketMocks.commentCreate).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({ content: 'text only', attachments: [] }),
        }));
    });
});
