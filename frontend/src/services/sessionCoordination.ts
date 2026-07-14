export type SessionCoordinationEvent =
    | {
          version: 1;
          type: 'SESSION_CLEARED';
          id: string;
          sourceId: string;
      }
    | {
          version: 1;
          type: 'SESSION_REPLACED';
          id: string;
          sourceId: string;
          authorizationSignature: string;
          persistedAuthState: string | null;
      };

const CHANNEL_NAME = 'neryth-session';
const STORAGE_EVENT_KEY = 'neryth-session-event';
const sourceId = createEventId();
const seenEventIds = new Set<string>();
const listeners = new Set<(event: SessionCoordinationEvent) => void>();
let channel: BroadcastChannel | null = null;
let initialized = false;

function createEventId(): string {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
        return crypto.randomUUID();
    }
    return `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function isSessionEvent(value: unknown): value is SessionCoordinationEvent {
    if (!value || typeof value !== 'object') return false;
    const candidate = value as Partial<SessionCoordinationEvent>;
    const commonFieldsValid = candidate.version === 1
        && typeof candidate.id === 'string'
        && typeof candidate.sourceId === 'string';
    if (!commonFieldsValid) return false;
    if (candidate.type === 'SESSION_CLEARED') return true;
    return candidate.type === 'SESSION_REPLACED'
        && typeof candidate.authorizationSignature === 'string'
        && (
            candidate.persistedAuthState === null
            || typeof candidate.persistedAuthState === 'string'
        );
}

function deliver(event: SessionCoordinationEvent): void {
    if (event.sourceId === sourceId || seenEventIds.has(event.id)) return;
    seenEventIds.add(event.id);
    if (seenEventIds.size > 128) {
        const oldest = seenEventIds.values().next().value;
        if (typeof oldest === 'string') seenEventIds.delete(oldest);
    }
    listeners.forEach((listener) => listener(event));
}

function initialize(): void {
    if (initialized || typeof window === 'undefined') return;
    initialized = true;

    if (typeof BroadcastChannel !== 'undefined') {
        try {
            channel = new BroadcastChannel(CHANNEL_NAME);
            channel.addEventListener('message', (message) => {
                if (isSessionEvent(message.data)) deliver(message.data);
            });
        } catch {
            channel = null;
        }
    }

    window.addEventListener('storage', (storageEvent) => {
        if (storageEvent.key !== STORAGE_EVENT_KEY || !storageEvent.newValue) return;
        try {
            const event: unknown = JSON.parse(storageEvent.newValue);
            if (isSessionEvent(event)) deliver(event);
        } catch {
            // Ignore malformed same-origin storage messages.
        }
    });
}

export function publishSessionCleared(): void {
    publish({
        version: 1,
        type: 'SESSION_CLEARED',
        id: createEventId(),
        sourceId,
    });
}

export function publishSessionReplaced(
    authorizationSignature: string,
    persistedAuthState: string | null,
): void {
    publish({
        version: 1,
        type: 'SESSION_REPLACED',
        id: createEventId(),
        sourceId,
        authorizationSignature,
        persistedAuthState,
    });
}

function publish(event: SessionCoordinationEvent): void {
    initialize();
    channel?.postMessage(event);

    // Safari versions without BroadcastChannel still receive this event in
    // every other tab. Remove it immediately so no session signal is retained.
    try {
        localStorage.setItem(STORAGE_EVENT_KEY, JSON.stringify(event));
        localStorage.removeItem(STORAGE_EVENT_KEY);
    } catch {
        // Private browsing/storage denial leaves BroadcastChannel as fallback.
    }
}

export function subscribeToSessionEvents(
    listener: (event: SessionCoordinationEvent) => void,
): () => void {
    initialize();
    listeners.add(listener);
    return () => listeners.delete(listener);
}
