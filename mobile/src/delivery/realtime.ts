import { io, type Socket } from 'socket.io-client';
import {
  MobilePushPayloadSchema,
  MobileRealtimeRevocationEnvelopeSchema,
  MobileRealtimeSubscriptionSchema,
  type MobilePushPayload,
  type MobileRealtimeRevocationCause,
  type MobileRealtimeSubscription,
} from '@neryth/shared/mobile';

const MIN_BACKOFF_MS = 2_000;
const MAX_BACKOFF_MS = 300_000;
const AUTH_REFRESH_MS = 10 * 60_000;
const ACK_TIMEOUT_MS = 10_000;
const EVENT_CACHE_LIMIT = 1_000;
const CONNECT_ERROR_CODES = new Set([
  'MOBILE_REALTIME_UNAUTHORIZED',
  'MOBILE_REALTIME_BACKPRESSURE',
  'MOBILE_WEBSOCKET_REQUIRED',
]);

type RealtimeStatus = 'connecting' | 'ready' | 'needsAction' | 'disabled';
function parseRevocationCause(value: unknown): MobileRealtimeRevocationCause | null {
  const parsed = MobileRealtimeRevocationEnvelopeSchema.safeParse(value);
  return parsed.success ? parsed.data.cause : null;
}

export class MobileRealtimeClient {
  private socket: Socket | null = null;
  private stopped = true;
  private attempt = 0;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private refreshTimer: ReturnType<typeof setTimeout> | null = null;
  // The failure that scheduled the current retry. A reconnect attempt keeps
  // reporting it until the channel is ready again, so an unrecovered channel
  // never briefly presents as healthy (and never reflows its status UI).
  private unrecoveredErrorCode: string | null = null;
  private readonly seenEventIds = new Set<string>();

  constructor(private readonly dependencies: {
    apiOrigin: string;
    accessToken: (forceRefresh?: boolean) => Promise<string>;
    subscription: () => MobileRealtimeSubscription | null;
    onPayload: (payload: MobilePushPayload) => void | Promise<void>;
    onStatus: (status: RealtimeStatus, errorCode?: string) => void;
    onAuthorityEvent?: (event: MobileRealtimeRevocationCause) => void;
    random?: () => number;
  }) {
    const url = new URL(dependencies.apiOrigin);
    if (url.protocol !== 'https:' || url.pathname !== '/' || url.search || url.hash) {
      throw new TypeError('MOBILE_REALTIME_ORIGIN_INVALID');
    }
  }

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    this.attempt = 0;
    this.unrecoveredErrorCode = null;
    void this.connect(false);
  }

  stop(): void {
    this.stopped = true;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    if (this.refreshTimer) clearTimeout(this.refreshTimer);
    this.retryTimer = null;
    this.refreshTimer = null;
    this.socket?.removeAllListeners();
    this.socket?.disconnect();
    this.socket = null;
    this.dependencies.onStatus('disabled');
  }

  private scheduleRetry(errorCode: string): void {
    if (this.stopped || this.retryTimer) return;
    if (this.refreshTimer) clearTimeout(this.refreshTimer);
    this.refreshTimer = null;
    const failed = this.socket;
    this.socket = null;
    failed?.removeAllListeners();
    failed?.disconnect();
    this.unrecoveredErrorCode = errorCode;
    this.dependencies.onStatus('connecting', errorCode);
    const cap = Math.min(MAX_BACKOFF_MS, MIN_BACKOFF_MS * (2 ** Math.min(this.attempt, 8)));
    const delay = Math.floor((this.dependencies.random?.() ?? Math.random()) * cap);
    this.attempt += 1;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      void this.connect(errorCode.includes('UNAUTHORIZED'));
    }, delay);
  }

  private rememberEvent(eventId: string): boolean {
    if (this.seenEventIds.has(eventId)) return false;
    this.seenEventIds.add(eventId);
    if (this.seenEventIds.size > EVENT_CACHE_LIMIT) {
      const oldest = this.seenEventIds.values().next().value as string | undefined;
      if (oldest) this.seenEventIds.delete(oldest);
    }
    return true;
  }

  private failAuthentication(socket: Socket, errorCode: string): void {
    if (this.socket !== socket) return;
    if (this.refreshTimer) clearTimeout(this.refreshTimer);
    this.refreshTimer = null;
    this.socket = null;
    socket.removeAllListeners();
    socket.disconnect();
    this.dependencies.onStatus('needsAction', errorCode);
  }

  private async connect(forceRefresh: boolean): Promise<void> {
    if (this.stopped) return;
    if (this.unrecoveredErrorCode) this.dependencies.onStatus('connecting', this.unrecoveredErrorCode);
    else this.dependencies.onStatus('connecting');
    let token: string;
    try {
      token = await this.dependencies.accessToken(forceRefresh);
    } catch {
      this.dependencies.onStatus('needsAction', 'MOBILE_REALTIME_UNAUTHORIZED');
      return;
    }
    if (this.stopped) return;
    const socket = io(new URL('/mobile', this.dependencies.apiOrigin).toString(), {
      path: '/socket.io',
      transports: ['websocket'],
      upgrade: false,
      reconnection: false,
      timeout: 15_000,
      auth: { accessToken: token },
    });
    this.socket = socket;
    socket.on('connect', () => {
      const subscription = this.dependencies.subscription();
      const parsed = MobileRealtimeSubscriptionSchema.safeParse(subscription);
      if (!parsed.success) {
        this.failAuthentication(socket, 'MOBILE_REALTIME_SUBSCRIPTION_INVALID');
        return;
      }
      socket.timeout(ACK_TIMEOUT_MS).emit('subscribe', parsed.data, (error: Error | null, acknowledgement: unknown) => {
        if (this.stopped || this.socket !== socket) return;
        if (error) {
          this.scheduleRetry('MOBILE_REALTIME_SUBSCRIPTION_TIMEOUT');
          return;
        }
        if (!acknowledgement || typeof acknowledgement !== 'object' || (acknowledgement as { ok?: unknown }).ok !== true) {
          this.failAuthentication(socket, 'MOBILE_REALTIME_SUBSCRIPTION_FORBIDDEN');
          return;
        }
        this.attempt = 0;
        this.unrecoveredErrorCode = null;
        this.dependencies.onStatus('ready');
        if (this.refreshTimer) clearTimeout(this.refreshTimer);
        this.refreshTimer = setTimeout(() => { void this.reauthenticate(); }, AUTH_REFRESH_MS);
      });
    });
    socket.on('mobile:event', (value: unknown) => {
      const parsed = MobilePushPayloadSchema.safeParse(value);
      if (!parsed.success) {
        this.dependencies.onStatus('needsAction', 'MOBILE_REALTIME_PAYLOAD_INVALID');
        return;
      }
      if (this.rememberEvent(parsed.data.eventId)) {
        void Promise.resolve()
          .then(() => this.dependencies.onPayload(parsed.data))
          .catch(() => this.dependencies.onStatus('needsAction', 'MOBILE_REALTIME_DELIVERY_FAILED'));
      }
    });
    socket.on('auth:revoked', (value: unknown) => {
      const cause = parseRevocationCause(value);
      if (cause) this.dependencies.onAuthorityEvent?.(cause);
      this.failAuthentication(socket, 'MOBILE_REALTIME_UNAUTHORIZED');
    });
    socket.on('connect_error', (error) => {
      const reported = error instanceof Error && CONNECT_ERROR_CODES.has(error.message)
        ? error.message
        : 'MOBILE_REALTIME_CONNECT_FAILED';
      this.scheduleRetry(reported);
    });
    socket.on('disconnect', (reason) => {
      if (!this.stopped && reason !== 'io client disconnect') {
        this.scheduleRetry('MOBILE_REALTIME_DISCONNECTED');
      }
    });
  }

  private async reauthenticate(): Promise<void> {
    const socket = this.socket;
    if (this.stopped || !socket?.connected) return;
    this.refreshTimer = null;
    try {
      const accessToken = await this.dependencies.accessToken(true);
      if (this.stopped || this.socket !== socket || !socket.connected) return;
      socket.timeout(ACK_TIMEOUT_MS).emit('auth:refresh', { accessToken }, (error: Error | null, acknowledgement: unknown) => {
        if (this.stopped || this.socket !== socket) return;
        if (error) {
          this.failAuthentication(socket, 'MOBILE_REALTIME_AUTH_REFRESH_TIMEOUT');
          return;
        }
        if (!acknowledgement || typeof acknowledgement !== 'object' || (acknowledgement as { ok?: unknown }).ok !== true) {
          this.failAuthentication(socket, 'MOBILE_REALTIME_UNAUTHORIZED');
          return;
        }
        this.refreshTimer = setTimeout(() => { void this.reauthenticate(); }, AUTH_REFRESH_MS);
      });
    } catch {
      this.failAuthentication(socket, 'MOBILE_REALTIME_UNAUTHORIZED');
    }
  }
}
