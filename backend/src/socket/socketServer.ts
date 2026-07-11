import { Server as HttpServer } from 'http';
import { Server as SocketIOServer, Socket } from 'socket.io';
import {
    verifySocketToken,
    SocketAuthData,
    canViewComments,
    canPostComment,
    canAccessWorkOrderRoom,
} from './middleware/socketAuth';
import logger from '../config/logger';

// Socket.io instance
let io: SocketIOServer | null = null;

// Connected users map: socketId -> auth data
const connectedUsers = new Map<string, SocketAuthData>();

// Room tracking: workOrderId -> Set of socketIds
const workOrderRooms = new Map<string, Set<string>>();

// Initialize Socket.io server
export const initSocketServer = (httpServer: HttpServer): SocketIOServer => {
    io = new SocketIOServer(httpServer, {
        path: '/ws',
        cors: {
            origin: '*', // Actual CORS validation happens in auth middleware
            credentials: true
        },
        pingTimeout: 60000,
        pingInterval: 25000
    });

    // Authentication middleware
    io.use(async (socket: Socket, next) => {
        try {
            const token = socket.handshake.auth.token as string ||
                          socket.handshake.query.token as string;

            if (!token) {
                return next(new Error('Authentication error: No token provided'));
            }

            const user = await verifySocketToken(token);
            if (!user) {
                return next(new Error('Authentication error: Invalid token'));
            }

            // Attach user data to socket
            socket.data.user = user;
            connectedUsers.set(socket.id, user);

            logger.info(`Socket authenticated: ${user.email} (${socket.id})`);
            next();
        } catch (error) {
            logger.error('Socket authentication error', { error });
            next(new Error('Authentication error'));
        }
    });

    io.on('connection', (socket: Socket) => {
        const user = socket.data.user as SocketAuthData;
        logger.info(`Socket connected: ${user.email} (${socket.id})`);

        // Join work order room
        socket.on('join:workorder', async (workOrderId: string) => {
          try {
            if (!canViewComments(user)) {
                socket.emit('error', { code: 'FORBIDDEN', message: 'Cannot view comments' });
                return;
            }

            // Validate workOrderId format (UUID)
            const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
            if (!uuidRegex.test(workOrderId)) {
                socket.emit('error', { code: 'INVALID_ID', message: 'Invalid work order ID' });
                return;
            }

            if (!(await canAccessWorkOrderRoom(user, workOrderId))) {
                socket.emit('error', { code: 'FORBIDDEN', message: 'Cannot access this work order' });
                return;
            }

            // Leave previous work order rooms
            socket.rooms.forEach((room) => {
                if (room.startsWith('wo:')) {
                    socket.leave(room);
                    const woId = room.replace('wo:', '');
                    const roomSet = workOrderRooms.get(woId);
                    if (roomSet) {
                        roomSet.delete(socket.id);
                        if (roomSet.size === 0) {
                            workOrderRooms.delete(woId);
                        }
                    }
                }
            });

            // Join new room
            const roomName = `wo:${workOrderId}`;
            socket.join(roomName);

            // Track room membership
            if (!workOrderRooms.has(workOrderId)) {
                workOrderRooms.set(workOrderId, new Set());
            }
            workOrderRooms.get(workOrderId)!.add(socket.id);

            logger.debug(`User ${user.email} joined room ${roomName}`);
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
            const roomName = `wo:${workOrderId}`;
            socket.leave(roomName);

            const roomSet = workOrderRooms.get(workOrderId);
            if (roomSet) {
                roomSet.delete(socket.id);
                if (roomSet.size === 0) {
                    workOrderRooms.delete(workOrderId);
                }
            }

            logger.debug(`User ${user.email} left room ${roomName}`);
            socket.emit('left', { room: roomName, workOrderId });
        });

        // Typing indicator
        socket.on('comment:typing', (data: { workOrderId: string; isTyping: boolean }) => {
            const { workOrderId, isTyping } = data;
            const roomName = `wo:${workOrderId}`;

            if (!socket.rooms.has(roomName)) {
                socket.emit('error', { code: 'FORBIDDEN', message: 'Join the authorized work order room first' });
                return;
            }

            // Broadcast to all OTHER users in the room
            socket.to(roomName).emit('user:typing', {
                workOrderId,
                userId: user.userId,
                userName: user.name,
                isTyping
            });
        });

        // Send comment (REST API is preferred, but this handles real-time)
        socket.on('comment:send', async (data: {
            workOrderId: string;
            content: string;
            attachments?: Array<{ url: string; type: string; name: string }>;
        }) => {
            const { workOrderId, content, attachments } = data;

            if (!canPostComment(user)) {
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

            const roomName = `wo:${workOrderId}`;

            if (!socket.rooms.has(roomName)) {
                socket.emit('error', { code: 'FORBIDDEN', message: 'Join the authorized work order room first' });
                return;
            }

            // Create comment via service (imported dynamically to avoid circular deps)
            try {
                const { createComment } = await import('../services/workOrderCommentService');
                const comment = await createComment({
                    companyId: user.companyId,
                    workOrderId,
                    userId: user.userId,
                    content: content.trim(),
                    attachments: attachments || []
                });

                // Broadcast to ALL users in the room (including sender for confirmation)
                const commentPayload = {
                    ...comment,
                    user: {
                        id: user.userId,
                        name: user.name
                    }
                };

                io!.to(roomName).emit('comment:new', commentPayload);
                logger.debug(`Comment broadcasted to room ${roomName}`);
            } catch (error) {
                logger.error('Failed to create comment via socket', { error });
                socket.emit('error', { code: 'CREATE_FAILED', message: 'Failed to create comment' });
            }
        });

        // Handle disconnect
        socket.on('disconnect', (reason) => {
            logger.info(`Socket disconnected: ${user.email} (${socket.id}), reason: ${reason}`);
            connectedUsers.delete(socket.id);

            // Clean up room tracking
            workOrderRooms.forEach((sockets, woId) => {
                if (sockets.has(socket.id)) {
                    sockets.delete(socket.id);
                    if (sockets.size === 0) {
                        workOrderRooms.delete(woId);
                    }
                }
            });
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
export const broadcastComment = (workOrderId: string, comment: any): void => {
    if (!io) return;

    const roomName = `wo:${workOrderId}`;
    io.to(roomName).emit('comment:new', comment);
    logger.debug(`Comment broadcasted via REST to room ${roomName}`);
};

// Get connected user count for a work order
export const getWorkOrderConnectedUsers = (workOrderId: string): number => {
    const sockets = workOrderRooms.get(workOrderId);
    return sockets ? sockets.size : 0;
};

// Get total connected sockets
export const getTotalConnectedSockets = (): number => {
    return connectedUsers.size;
};
