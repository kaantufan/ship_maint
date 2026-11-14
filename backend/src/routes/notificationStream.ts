/**
 * SSE (Server-Sent Events) endpoint for real-time notification delivery.
 * Clients connect to GET /stream and receive notifications as they are dispatched.
 */

import { Router, Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import { authenticate } from '../middleware';
import logger from '../config/logger';

const router = Router();

// SSE clients map: userId -> Response[]
const sseClients = new Map<string, Response[]>();

// Upper bound when the access token carries no readable exp (authenticate already verified it).
const SSE_MAX_LIFETIME_MS = 15 * 60 * 1000;
const MAX_STREAMS_PER_USER = 5;

function streamLifetimeMs(req: Request): number {
  const authHeader = req.headers.authorization;
  const token = req.cookies?.access_token
    ?? (authHeader?.startsWith('Bearer ') ? authHeader.substring(7) : undefined);
  const exp = token ? (jwt.decode(token) as { exp?: number } | null)?.exp : undefined;
  return typeof exp === 'number' ? Math.max(0, exp * 1000 - Date.now()) : SSE_MAX_LIFETIME_MS;
}

/**
 * GET /stream
 * Opens an SSE connection for the authenticated user.
 * Sends a heartbeat every 30 seconds to keep the connection alive.
 */
router.get('/stream', authenticate, (req: Request, res: Response) => {
  const userId = req.user!.id;

  // Set SSE headers
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    'Connection': 'keep-alive',
    'X-Accel-Buffering': 'no', // Disable buffering for nginx proxies
  });

  // Send initial connection confirmation
  res.write('data: {"type":"connected"}\n\n');

  // Register this client
  if (!sseClients.has(userId)) {
    sseClients.set(userId, []);
  }
  const userStreams = sseClients.get(userId)!;
  // Evict the oldest stream, not the newest: a reload or reconnect leaves half-open streams behind.
  while (userStreams.length >= MAX_STREAMS_PER_USER) userStreams.shift()!.end();
  userStreams.push(res);

  logger.debug('SSE client connected', { userId, totalClients: sseClients.get(userId)!.length });

  // Heartbeat every 30 seconds to prevent connection timeout
  const heartbeat = setInterval(() => {
    try {
      res.write(': heartbeat\n\n');
    } catch {
      // Connection already closed, cleanup will handle it
      clearInterval(heartbeat);
    }
  }, 30000);

  // The stream is authorised by the access token it was opened with: end it at token expiry
  // (the client re-authenticates on reconnect). Revocation closes it via closeSSEForUser.
  const expiry = setTimeout(() => res.end(), streamLifetimeMs(req));

  // Cleanup on client disconnect
  req.on('close', () => {
    clearInterval(heartbeat);
    clearTimeout(expiry);
    const clients = sseClients.get(userId);
    if (clients) {
      const idx = clients.indexOf(res);
      if (idx >= 0) {
        clients.splice(idx, 1);
      }
      if (clients.length === 0) {
        sseClients.delete(userId);
      }
    }
    logger.debug('SSE client disconnected', { userId });
  });
});

/**
 * Send an SSE event to all connected clients of a specific user.
 * Called by the notification dispatcher when creating in-app notifications.
 */
export function sendSSEToUser(userId: string, data: any): void {
  const clients = sseClients.get(userId);
  if (!clients || clients.length === 0) return;

  const payload = `data: ${JSON.stringify(data)}\n\n`;

  for (const client of clients) {
    try {
      client.write(payload);
    } catch {
      // Stale connection — will be cleaned up on next disconnect event
    }
  }
}

/**
 * End every open stream of a user (logout, deactivation, authorization change).
 * Called from the socket revocation path so SSE obeys the same revocation as /ws.
 */
export function closeSSEForUser(userId: string): void {
  for (const client of [...(sseClients.get(userId) ?? [])]) {
    client.end();
  }
}

/**
 * Get count of currently connected SSE clients (for monitoring).
 */
export function getSSEClientCount(): number {
  let count = 0;
  for (const clients of sseClients.values()) {
    count += clients.length;
  }
  return count;
}

export default router;
