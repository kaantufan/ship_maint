import { Server as HttpServer } from 'http';
import { Server as SocketIOServer, Socket } from 'socket.io';
import {
    verifySocketToken,
    preverifySocketToken,
    refreshSocketPrincipal,
    isSocketSessionRevoked,
    isSocketRevocationStoreAvailable,
    SocketAuthData,
    SocketPrincipalData,
    canViewComments,
    canPostComment,
    resolveWorkOrderRealtimeScope,
    withLockedWorkOrderAccess,
    WorkOrderRealtimeScope,
} from './middleware/socketAuth';
import logger from '../config/logger';
import { UserRole } from '@prisma/client';
import { ForbiddenError, HttpError } from '../utils/errors';
import type { CommentWithUser } from '../services/workOrderCommentService';
import {
    onRemoteSocketRevocation,
    publishUserSocketRevocation,
    SocketRevocationEvent,
} from '../services/cacheInvalidator';
import { disconnectMobilePrincipalSockets, registerMobileRealtimeNamespace } from './mobileRealtime';
import { closeSSEForUser } from '../routes/notificationStream';

// Socket.io instance
let io: SocketIOServer | null = null;

// Connected users map: socketId -> auth data
const connectedUsers = new Map<string, SocketAuthData>();
const principalSockets = new Map<string, Set<string>>();
const sessionSockets = new Map<string, Set<string>>();

// Room tracking is keyed by the complete tenant + facility + work-order scope.
const workOrderRooms = new Map<string, Set<string>>();
const socketWorkOrderRooms = new Map<string, Set<string>>();

export type WorkOrderCommentRealtimeEvent = (CommentWithUser & {
    isUpdate?: never;
    isDeleted?: never;
}) | (CommentWithUser & {
    isUpdate: true;
    isDeleted?: never;
}) | {
    id: string;
    isDeleted: true;
    isUpdate?: never;
};

type PersistedWorkOrderCommentEvent = {
    id: string;
    companyId: string;
    workOrderId: string;
    userId: string | null;
    content: string;
    attachments: unknown;
    createdAt: Date;
    updatedAt: Date;
    user: { id: string; name: string; email: string } | null;
    isUpdate?: true;
};

type CommentAttachment = { url: string; type: string; name: string };

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isCommentAttachment(value: unknown): value is CommentAttachment {
    return isRecord(value)
        && typeof value.url === 'string'
        && typeof value.type === 'string'
        && typeof value.name === 'string';
}

function isCommentAttachmentList(value: unknown): value is CommentAttachment[] | undefined {
    return value === undefined || (Array.isArray(value) && value.every(isCommentAttachment));
}

function userRoomName(companyId: string, userId: string): string {
    return `tenant:${companyId}:user:${userId}`;
}

function workOrderRoomName(scope: Pick<WorkOrderRealtimeScope, 'companyId' | 'facilityId' | 'workOrderId'>): string {
    return `tenant:${scope.companyId}:facility:${scope.facilityId}:wo:${scope.workOrderId}`;
}

interface RevocationTombstone {
    recordedAt: number;
    reason: string;
}

const LOCAL_EXPIRY_SWEEP_INTERVAL_MS = 60_000;
const REVOCATION_TOMBSTONE_TTL_MS = 2 * 60_000;
const TYPING_AUTHORIZATION_FRESHNESS_MS = 1_000;
const MAX_USER_CONNECTIONS = 5;
const MAX_IMPERSONATION_CONNECTIONS = 2;
const AUTH_HANDSHAKE_WINDOW_MS = 60_000;
const MAX_AUTH_HANDSHAKES_PER_WINDOW = 30;
const MAX_CONCURRENT_SOCKET_AUTHORIZATIONS = 32;
const WORK_ORDER_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const revocationTombstones = new Map<string, RevocationTombstone>();
const authorizationRefreshes = new Map<string, Promise<SocketPrincipalData | null>>();
const tokenRevocationChecks = new Map<string, Promise<boolean>>();
const handshakeAttempts = new Map<string, { startedAt: number; count: number }>();
let localExpirySweepTimer: ReturnType<typeof setInterval> | null = null;
let activeSocketAuthorizations = 0;
let lastHandshakeCleanupAt = 0;

function revocationKey(companyId: string, userId: string): string {
    return `${companyId}:${userId}`;
}

function socketSessionKey(user: SocketAuthData): string {
    return `${revocationKey(user.companyId, user.userId)}:${user.sessionType}`;
}

function addToSocketIndex(index: Map<string, Set<string>>, key: string, socketId: string): void {
    const ids = index.get(key) ?? new Set<string>();
    ids.add(socketId);
    index.set(key, ids);
}

function removeFromSocketIndex(index: Map<string, Set<string>>, key: string, socketId: string): void {
    const ids = index.get(key);
    if (!ids) return;
    ids.delete(socketId);
    if (ids.size === 0) index.delete(key);
}

function setConnectedUser(socketId: string, user: SocketAuthData): void {
    const previous = connectedUsers.get(socketId);
    if (previous) {
        removeFromSocketIndex(
            principalSockets,
            revocationKey(previous.companyId, previous.userId),
            socketId,
        );
        removeFromSocketIndex(sessionSockets, socketSessionKey(previous), socketId);
    }
    connectedUsers.set(socketId, user);
    addToSocketIndex(principalSockets, revocationKey(user.companyId, user.userId), socketId);
    addToSocketIndex(sessionSockets, socketSessionKey(user), socketId);
}

function deleteConnectedUser(socketId: string): void {
    const user = connectedUsers.get(socketId);
    if (!user) return;
    connectedUsers.delete(socketId);
    removeFromSocketIndex(
        principalSockets,
        revocationKey(user.companyId, user.userId),
        socketId,
    );
    removeFromSocketIndex(sessionSockets, socketSessionKey(user), socketId);
}

function mergeSocketPrincipal(
    previous: SocketAuthData,
    principal: SocketPrincipalData,
): SocketAuthData {
    return {
        ...principal,
        sessionType: previous.sessionType,
        accessTokenHash: previous.accessTokenHash,
        expiresAt: previous.expiresAt,
        revocationCheckedAt: previous.revocationCheckedAt,
        isGodSession: previous.isGodSession,
        godAdminId: previous.godAdminId,
    };
}

function checkSocketTokenRevocationDeduped(user: SocketAuthData): Promise<boolean> {
    if (Date.now() - user.revocationCheckedAt <= 1_000) return Promise.resolve(false);
    const pending = tokenRevocationChecks.get(user.accessTokenHash);
    if (pending) return pending;

    const check = isSocketSessionRevoked(user)
        .finally(() => {
            if (tokenRevocationChecks.get(user.accessTokenHash) === check) {
                tokenRevocationChecks.delete(user.accessTokenHash);
            }
        });
    tokenRevocationChecks.set(user.accessTokenHash, check);
    return check;
}

function refreshSocketPrincipalDeduped(
    companyId: string,
    userId: string,
): Promise<SocketPrincipalData | null> {
    const key = revocationKey(companyId, userId);
    const pending = authorizationRefreshes.get(key);
    if (pending) return pending;

    const refresh = refreshSocketPrincipal(companyId, userId)
        .finally(() => {
            if (authorizationRefreshes.get(key) === refresh) {
                authorizationRefreshes.delete(key);
            }
        });
    authorizationRefreshes.set(key, refresh);
    return refresh;
}

function consumeHandshakeBudget(address: string): boolean {
    const now = Date.now();
    if (now - lastHandshakeCleanupAt >= AUTH_HANDSHAKE_WINDOW_MS) {
        for (const [key, entry] of handshakeAttempts) {
            if (now - entry.startedAt >= AUTH_HANDSHAKE_WINDOW_MS) handshakeAttempts.delete(key);
        }
        lastHandshakeCleanupAt = now;
    }
    const current = handshakeAttempts.get(address);
    if (!current || now - current.startedAt >= AUTH_HANDSHAKE_WINDOW_MS) {
        if (!current && handshakeAttempts.size >= 50_000) return false;
        handshakeAttempts.set(address, { startedAt: now, count: 1 });
        return true;
    }
    current.count += 1;
    return current.count <= MAX_AUTH_HANDSHAKES_PER_WINDOW;
}

function recordRevocation(event: SocketRevocationEvent): RevocationTombstone {
    const now = Date.now();
    cleanupRevocationTombstones(now);

    const tombstone = { recordedAt: now, reason: event.reason };
    revocationTombstones.set(revocationKey(event.companyId, event.userId), tombstone);
    return tombstone;
}

function cleanupRevocationTombstones(now = Date.now()): void {
    for (const [key, tombstone] of revocationTombstones) {
        if (now - tombstone.recordedAt > REVOCATION_TOMBSTONE_TTL_MS) {
            revocationTombstones.delete(key);
        }
    }
}

function removeSocketFromTrackedRooms(socketId: string): void {
    for (const roomName of socketWorkOrderRooms.get(socketId) ?? []) {
        const sockets = workOrderRooms.get(roomName);
        if (!sockets) continue;
        sockets.delete(socketId);
        if (sockets.size === 0) workOrderRooms.delete(roomName);
    }
    socketWorkOrderRooms.delete(socketId);
}

function revokeSocket(socket: Socket, reason: string): void {
    deleteConnectedUser(socket.id);
    removeSocketFromTrackedRooms(socket.id);
    socket.emit('auth:revoked', { reason });
    socket.disconnect(true);
}

function disconnectLocalPersonnelSockets(event: SocketRevocationEvent): number {
    recordRevocation(event);
    closeSSEForUser(event.userId);
    let disconnected = disconnectMobilePrincipalSockets(event.companyId, event.userId, event.reason);
    if (!io) return disconnected;

    for (const socketId of [...(principalSockets.get(
        revocationKey(event.companyId, event.userId),
    ) ?? [])]) {
        const socket = io.sockets.sockets.get(socketId);
        if (!socket) {
            deleteConnectedUser(socketId);
            continue;
        }

        revokeSocket(socket, event.reason);
        disconnected += 1;
    }
    return disconnected;
}

/**
 * Disconnect a tenant's personnel sockets locally and fan the revocation out
 * to every backend instance. The tenant predicate prevents an administrative
 * mutation from affecting a similarly identified user outside its scope.
 */
export function disconnectPersonnelSockets(
    companyId: string,
    userIds: string[],
    reason = 'authorization-changed',
): number {
    const uniqueUserIds = [...new Set(userIds)];
    let disconnected = 0;

    for (const userId of uniqueUserIds) {
        const event = { companyId, userId, reason };
        recordRevocation(event);
        closeSSEForUser(userId);
        disconnected += disconnectMobilePrincipalSockets(companyId, userId, reason);
        publishUserSocketRevocation(event).catch(() => {
            // The publisher logs and degrades to the local disconnect below.
        });
    }

    if (!io) return disconnected;
    for (const userId of uniqueUserIds) {
        for (const socketId of [...(principalSockets.get(
            revocationKey(companyId, userId),
        ) ?? [])]) {
            const socket = io.sockets.sockets.get(socketId);
            if (!socket) {
                deleteConnectedUser(socketId);
                continue;
            }
            revokeSocket(socket, reason);
            disconnected += 1;
        }
    }

    return disconnected;
}

onRemoteSocketRevocation((event) => {
    disconnectLocalPersonnelSockets(event);
});

function socketAuthorizationChanged(
    previous: SocketAuthData,
    current: SocketAuthData,
): boolean {
    return previous.companyId !== current.companyId
        || previous.userId !== current.userId
        || previous.role !== current.role
        || previous.rankId !== current.rankId
        || previous.authzVersion !== current.authzVersion;
}

async function requireCurrentSocketUser(
    socket: Socket,
    reason = 'authorization-changed',
    maxSnapshotAgeMs = 0,
): Promise<SocketAuthData | null> {
    const previous = socket.data.user as SocketAuthData | undefined;
    if (!previous) {
        revokeSocket(socket, 'authentication-required');
        return null;
    }

    if (Date.now() >= previous.expiresAt) {
        revokeSocket(socket, 'token-expired');
        return null;
    }

    if (
        maxSnapshotAgeMs > 0
        && Date.now() - previous.verifiedAt <= maxSnapshotAgeMs
    ) {
        return previous;
    }

    try {
        const [principal, revoked] = await Promise.all([
            refreshSocketPrincipalDeduped(previous.companyId, previous.userId),
            checkSocketTokenRevocationDeduped(previous),
        ]);
        const current = principal ? mergeSocketPrincipal(previous, principal) : null;
        // A revocation or client disconnect may have happened while the DB
        // query was in flight. Never resurrect that socket in connectedUsers.
        if (!socket.connected || !connectedUsers.has(socket.id)) return null;
        if (revoked || !current || socketAuthorizationChanged(previous, current)) {
            revokeSocket(socket, reason);
            return null;
        }

        socket.data.user = current;
        current.revocationCheckedAt = Date.now();
        setConnectedUser(socket.id, current);
        return current;
    } catch (error) {
        logger.error('Socket authorization refresh failed closed', {
            socketId: socket.id,
            userId: previous.userId,
            companyId: previous.companyId,
            error,
        });
        if (socket.connected && connectedUsers.has(socket.id)) {
            revokeSocket(
                socket,
                (isRecord(error) && error.code === 'REVOCATION_STORE_UNAVAILABLE')
                    ? 'realtime-unavailable'
                    : 'authorization-check-failed',
            );
        }
        return null;
    }
}

async function requireWorkOrderAccess(
    socket: Socket,
    user: SocketAuthData,
    workOrderId: string,
): Promise<WorkOrderRealtimeScope | null> {
    try {
        const scope = await resolveWorkOrderRealtimeScope(user, workOrderId);
        if (scope) return scope;
        socket.emit('error', { code: 'FORBIDDEN', message: 'Cannot access this work order' });
        return null;
    } catch (error) {
        logger.error('Socket work order access check failed closed', {
            socketId: socket.id,
            userId: user.userId,
            companyId: user.companyId,
            workOrderId,
            error,
        });
        revokeSocket(socket, 'authorization-check-failed');
        return null;
    }
}

function leaveTrackedWorkOrderRoom(socket: Socket, roomName: string): void {
    socket.leave(roomName);
    const sockets = workOrderRooms.get(roomName);
    if (sockets) {
        sockets.delete(socket.id);
        if (sockets.size === 0) workOrderRooms.delete(roomName);
    }
    const socketRooms = socketWorkOrderRooms.get(socket.id);
    socketRooms?.delete(roomName);
    if (socketRooms?.size === 0) socketWorkOrderRooms.delete(socket.id);
}

function trackedRoomForWorkOrder(socketId: string, workOrderId: string): string | null {
    const suffix = `:wo:${workOrderId}`;
    return [...(socketWorkOrderRooms.get(socketId) ?? [])]
        .find((roomName) => roomName.endsWith(suffix)) ?? null;
}

function sweepExpiredSockets(): void {
    cleanupRevocationTombstones();
    if (!io) return;
    const now = Date.now();
    for (const [socketId, user] of connectedUsers) {
        if (now < user.expiresAt) continue;
        const socket = io.sockets.sockets.get(socketId);
        if (socket) revokeSocket(socket, 'token-expired');
        else deleteConnectedUser(socketId);
    }
}

function startLocalSocketExpirySweep(): void {
    if (localExpirySweepTimer) clearInterval(localExpirySweepTimer);
    localExpirySweepTimer = setInterval(sweepExpiredSockets, LOCAL_EXPIRY_SWEEP_INTERVAL_MS);
    localExpirySweepTimer.unref?.();
}

// Initialize Socket.io server
// Same signature as the HTTP CORS `origin` callback in index.ts (one allow-list for both).
export type SocketOriginPolicy = (
    origin: string | undefined,
    callback: (err: Error | null, allow?: boolean) => void,
) => void;

export const initSocketServer = (httpServer: HttpServer, originPolicy: SocketOriginPolicy): SocketIOServer => {
    connectedUsers.clear();
    principalSockets.clear();
    sessionSockets.clear();
    workOrderRooms.clear();
    socketWorkOrderRooms.clear();
    authorizationRefreshes.clear();
    tokenRevocationChecks.clear();
    handshakeAttempts.clear();
    lastHandshakeCleanupAt = 0;
    activeSocketAuthorizations = 0;
    io = new SocketIOServer(httpServer, {
        path: '/ws',
        cors: {
            origin: originPolicy,
            credentials: true
        },
        // CORS headers do not stop a WebSocket upgrade, so enforce the same policy
        // on every transport. Clients without an Origin header (mobile) are allowed
        // by the policy itself, exactly as on the HTTP API.
        allowRequest: (req, callback) => {
            originPolicy(req.headers.origin, (err, allow) => callback(null, !err && allow === true));
        },
        pingTimeout: 60000,
        pingInterval: 25000
    });
    registerMobileRealtimeNamespace(io);
    startLocalSocketExpirySweep();

    // Authentication middleware
    io.use(async (socket: Socket, next) => {
        try {
            // Handshake auth only: query-string tokens end up in proxy/CDN URL logs.
            const token = socket.handshake.auth.token as string;

            if (!token) {
                return next(new Error('Authentication error: No token provided'));
            }

            if (!isSocketRevocationStoreAvailable()) {
                return next(new Error('REALTIME_UNAVAILABLE'));
            }

            const preverified = preverifySocketToken(token);
            if (!preverified) {
                return next(new Error('Authentication error: Invalid token'));
            }
            // Spend reconnect budget before Redis/DB hydration. This key is
            // claim-scoped, so a reverse proxy transport address cannot make
            // unrelated users share one limiter bucket.
            if (!consumeHandshakeBudget(revocationKey(
                preverified.companyId,
                preverified.userId,
            ))) {
                return next(new Error('Authentication error: Too many attempts'));
            }
            if (activeSocketAuthorizations >= MAX_CONCURRENT_SOCKET_AUTHORIZATIONS) {
                return next(new Error('Authentication error: Server busy'));
            }

            activeSocketAuthorizations += 1;
            let user: SocketAuthData | null;
            try {
                user = await verifySocketToken(token, preverified);
            } finally {
                activeSocketAuthorizations -= 1;
            }
            if (!user) {
                return next(new Error('Authentication error: Invalid token'));
            }

            // Attach user data to socket
            socket.data.user = user;

            logger.info(`Socket authenticated: ${user.email} (${socket.id})`);
            next();
        } catch (error) {
            logger.error('Socket authentication error', { error });
            if (isRecord(error) && error.code === 'REVOCATION_STORE_UNAVAILABLE') {
                return next(new Error('REALTIME_UNAVAILABLE'));
            }
            next(new Error('Authentication error'));
        }
    });

    io.on('connection', async (socket: Socket) => {
        const handshakeUser = socket.data.user as SocketAuthData;

        const connectionLimit = handshakeUser.sessionType === 'impersonation'
            ? MAX_IMPERSONATION_CONNECTIONS
            : MAX_USER_CONNECTIONS;
        const sessionKey = socketSessionKey(handshakeUser);
        const connectionCount = sessionSockets.get(sessionKey)?.size ?? 0;
        if (connectionCount >= connectionLimit) {
            socket.emit('error', {
                code: 'CONNECTION_LIMIT',
                message: 'Too many concurrent realtime connections',
            });
            socket.disconnect(true);
            return;
        }

        // Socket.IO does not expose the socket through io.sockets.sockets until
        // after namespace middleware finishes. Register here, then reconcile
        // immediately so a revocation in that lifecycle gap cannot be lost.
        setConnectedUser(socket.id, handshakeUser);
        socket.on('disconnect', (reason) => {
            logger.info(`Socket disconnected: ${handshakeUser.email} (${socket.id}), reason: ${reason}`);
            deleteConnectedUser(socket.id);
            removeSocketFromTrackedRooms(socket.id);
        });
        const tombstone = revocationTombstones.get(revocationKey(
            handshakeUser.companyId,
            handshakeUser.userId,
        ));
        if (tombstone && tombstone.recordedAt >= handshakeUser.verifiedAt) {
            revokeSocket(socket, tombstone.reason);
            return;
        }

        const user = await requireCurrentSocketUser(socket);
        if (!user) return;
        socket.join(userRoomName(user.companyId, user.userId));
        logger.info(`Socket connected: ${user.email} (${socket.id})`);

        const eventBudgets = new Map<string, { startedAt: number; count: number }>();
        const consumeEventBudget = (
            event: string,
            limit: number,
            windowMs: number,
        ): boolean => {
            const now = Date.now();
            const current = eventBudgets.get(event);
            if (!current || now - current.startedAt >= windowMs) {
                eventBudgets.set(event, { startedAt: now, count: 1 });
                return true;
            }
            current.count += 1;
            if (current.count <= limit) return true;
            socket.emit('error', { code: 'RATE_LIMITED', message: 'Too many realtime events' });
            return false;
        };

        // Join work order room
        socket.on('join:workorder', async (workOrderId: string) => {
          try {
            if (!consumeEventBudget('join:workorder', 20, 60_000)) return;
            const currentUser = await requireCurrentSocketUser(socket);
            if (!currentUser) return;

            if (!canViewComments(currentUser)) {
                socket.emit('error', { code: 'FORBIDDEN', message: 'Cannot view comments' });
                return;
            }

            // Validate workOrderId format (UUID)
            if (typeof workOrderId !== 'string' || !WORK_ORDER_ID_PATTERN.test(workOrderId)) {
                socket.emit('error', { code: 'INVALID_ID', message: 'Invalid work order ID' });
                return;
            }

            const scope = await requireWorkOrderAccess(socket, currentUser, workOrderId);
            if (!scope) return;

            // Leave previous work order rooms
            for (const trackedRoom of [...(socketWorkOrderRooms.get(socket.id) ?? [])]) {
                leaveTrackedWorkOrderRoom(socket, trackedRoom);
            }

            // Join new room
            const roomName = workOrderRoomName(scope);
            socket.join(roomName);

            // Track room membership
            if (!workOrderRooms.has(roomName)) {
                workOrderRooms.set(roomName, new Set());
            }
            workOrderRooms.get(roomName)!.add(socket.id);
            const socketRooms = socketWorkOrderRooms.get(socket.id) ?? new Set<string>();
            socketRooms.add(roomName);
            socketWorkOrderRooms.set(socket.id, socketRooms);

            logger.debug(`User ${currentUser.email} joined room ${roomName}`);
            socket.emit('joined', { room: roomName, workOrderId });
          } catch (error) {
            logger.error('Socket workorder authorization failed', {
              socketId: socket.id,
              workOrderId,
              error,
            });
            socket.emit('error', { code: 'ROOM_AUTH_FAILED', message: 'Unable to join work order room' });
          }
        });

        // Leave work order room
        socket.on('leave:workorder', (workOrderId: string) => {
            const roomName = trackedRoomForWorkOrder(socket.id, workOrderId);
            if (!roomName) return;
            leaveTrackedWorkOrderRoom(socket, roomName);

            logger.debug(`User ${user.email} left room ${roomName}`);
            socket.emit('left', { room: roomName, workOrderId });
        });

        // Typing indicator
        socket.on('comment:typing', async (data: { workOrderId: string; isTyping: boolean }) => {
            if (!consumeEventBudget('comment:typing', 30, 5_000)) return;
            if (
                !isRecord(data)
                || typeof data.workOrderId !== 'string'
                || !WORK_ORDER_ID_PATTERN.test(data.workOrderId)
                || typeof data.isTyping !== 'boolean'
            ) {
                socket.emit('error', { code: 'INVALID_PAYLOAD', message: 'Invalid typing payload' });
                return;
            }
            const { workOrderId, isTyping } = data;
            const joinedRoom = trackedRoomForWorkOrder(socket.id, workOrderId);

            const currentUser = await requireCurrentSocketUser(
                socket,
                'authorization-changed',
                TYPING_AUTHORIZATION_FRESHNESS_MS,
            );
            if (!currentUser) return;

            if (!joinedRoom || !socket.rooms.has(joinedRoom)) {
                socket.emit('error', { code: 'FORBIDDEN', message: 'Join the authorized work order room first' });
                return;
            }

            const scope = await requireWorkOrderAccess(socket, currentUser, workOrderId);
            const currentRoom = scope ? workOrderRoomName(scope) : null;
            if (!currentRoom || currentRoom !== joinedRoom) {
                leaveTrackedWorkOrderRoom(socket, joinedRoom);
                if (currentRoom && currentRoom !== joinedRoom) {
                    socket.emit('error', { code: 'FORBIDDEN', message: 'Work order facility scope changed' });
                }
                return;
            }

            // Broadcast to all OTHER users in the room
            socket.to(currentRoom).emit('user:typing', {
                workOrderId,
                userId: currentUser.userId,
                userName: currentUser.name,
                isTyping
            });
        });

        // Send comment (REST API is preferred, but this handles real-time)
        socket.on('comment:send', async (data: unknown) => {
            if (!consumeEventBudget('comment:send', 10, 60_000)) return;
            if (!isRecord(data)) {
                socket.emit('error', { code: 'INVALID_PAYLOAD', message: 'Invalid comment payload' });
                return;
            }
            const { workOrderId, content, attachments } = data;
            if (
                typeof workOrderId !== 'string'
                || !WORK_ORDER_ID_PATTERN.test(workOrderId)
                || typeof content !== 'string'
                || !isCommentAttachmentList(attachments)
                // Attachments must be work-order documents (REST route); no client sends them here.
                || (attachments !== undefined && attachments.length > 0)
            ) {
                socket.emit('error', { code: 'INVALID_PAYLOAD', message: 'Invalid comment payload' });
                return;
            }

            const currentUser = await requireCurrentSocketUser(socket);
            if (!currentUser) return;

            if (!canPostComment(currentUser)) {
                socket.emit('error', { code: 'FORBIDDEN', message: 'Cannot post comments' });
                return;
            }

            if (!content || content.trim().length === 0) {
                socket.emit('error', { code: 'INVALID_CONTENT', message: 'Comment cannot be empty' });
                return;
            }

            if (content.length > 5000) {
                socket.emit('error', { code: 'CONTENT_TOO_LONG', message: 'Comment exceeds 5000 characters' });
                return;
            }

            const joinedRoom = trackedRoomForWorkOrder(socket.id, workOrderId);

            if (!joinedRoom || !socket.rooms.has(joinedRoom)) {
                socket.emit('error', { code: 'FORBIDDEN', message: 'Join the authorized work order room first' });
                return;
            }

            const scope = await requireWorkOrderAccess(socket, currentUser, workOrderId);
            const currentRoom = scope ? workOrderRoomName(scope) : null;
            if (!currentRoom || currentRoom !== joinedRoom) {
                leaveTrackedWorkOrderRoom(socket, joinedRoom);
                if (currentRoom && currentRoom !== joinedRoom) {
                    socket.emit('error', { code: 'FORBIDDEN', message: 'Work order facility scope changed' });
                }
                return;
            }

            try {
                const locked = await withLockedWorkOrderAccess(
                    currentUser,
                    workOrderId,
                    UserRole.TECHNICIAN,
                    async (tx, access) => {
                        const lockedRoom = workOrderRoomName({
                            companyId: currentUser.companyId,
                            facilityId: access.facilityId,
                            workOrderId,
                        });
                        if (lockedRoom !== joinedRoom) {
                            throw new ForbiddenError(
                                'Work order facility scope changed',
                                'WORK_ORDER_COMMENT_FORBIDDEN',
                            );
                        }
                        const comment = await tx.workOrderComment.create({
                            data: {
                                companyId: currentUser.companyId,
                                workOrderId,
                                userId: access.actor.id,
                                userNameSnapshot: access.actor.name,
                                content: content.trim(),
                                attachments: [],
                            },
                            include: {
                                user: { select: { id: true, name: true, email: true } },
                            },
                        });
                        return { comment, room: lockedRoom, actor: access.actor };
                    },
                );

                const commentPayload: CommentWithUser = {
                    ...locked.comment,
                    userId: locked.actor.id,
                    user: {
                        id: locked.actor.id,
                        name: locked.actor.name,
                        email: locked.comment.user?.email ?? '',
                    }
                };

                io!.to(locked.room).emit('comment:new', commentPayload);
                logger.debug(`Comment broadcasted to room ${locked.room}`);
            } catch (error) {
                if (error instanceof HttpError && [403, 404].includes(error.statusCode)) {
                    leaveTrackedWorkOrderRoom(socket, joinedRoom);
                    socket.emit('error', {
                        code: 'FORBIDDEN',
                        message: 'Cannot access this work order',
                    });
                    return;
                }
                logger.error('Failed to create comment via socket', { error });
                socket.emit('error', { code: 'CREATE_FAILED', message: 'Failed to create comment' });
            }
        });

    });

    logger.info('Socket.io server initialized');
    return io;
};

// Get io instance
export const getIO = (): SocketIOServer => {
    if (!io) {
        throw new Error('Socket.io not initialized');
    }
    return io;
};

// Broadcast comment to all users in a work order room (used by REST API)
export function broadcastComment(
    companyId: string,
    facilityId: string,
    workOrderId: string,
    comment: WorkOrderCommentRealtimeEvent,
): void;
export function broadcastComment(
    companyId: string,
    facilityId: string,
    workOrderId: string,
    comment: PersistedWorkOrderCommentEvent,
): void;
export function broadcastComment(
    companyId: string,
    facilityId: string,
    workOrderId: string,
    comment: WorkOrderCommentRealtimeEvent | PersistedWorkOrderCommentEvent,
): void {
    if (!io) return;

    const roomName = workOrderRoomName({ companyId, facilityId, workOrderId });
    io.to(roomName).emit('comment:new', comment);
    logger.debug(`Comment broadcasted via REST to room ${roomName}`);
}

// Get connected user count for a work order
export const getWorkOrderConnectedUsers = (
    companyId: string,
    facilityId: string,
    workOrderId: string,
): number => {
    const sockets = workOrderRooms.get(workOrderRoomName({ companyId, facilityId, workOrderId }));
    return sockets ? sockets.size : 0;
};

// Get total connected sockets
export const getTotalConnectedSockets = (): number => {
    return connectedUsers.size;
};

/** @internal Test-only load harness; avoids 10,000 synthetic Socket.IO handshakes. */
export const _trackConnectedSocketForTesting = (
    socket: Socket,
    user: SocketAuthData,
): void => {
    if (process.env.NODE_ENV !== 'test') {
        throw new Error('Socket test harness is unavailable outside tests');
    }
    if (!io) throw new Error('Socket.io not initialized');
    io.sockets.sockets.set(socket.id, socket);
    socket.data.user = user;
    setConnectedUser(socket.id, user);
};

/** @internal Test-only entrypoint for the local, I/O-free expiry sweep. */
export const _sweepExpiredSocketsForTesting = sweepExpiredSockets;
