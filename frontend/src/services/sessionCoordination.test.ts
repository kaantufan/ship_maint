import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

class FakeBroadcastChannel {
    static instances: FakeBroadcastChannel[] = [];
    private listener: ((event: MessageEvent) => void) | null = null;

    constructor(_name: string) {
        FakeBroadcastChannel.instances.push(this);
    }

    addEventListener(_type: string, listener: (event: MessageEvent) => void): void {
        this.listener = listener;
    }

    postMessage(_event: unknown): void {
        // The test injects a separate-tab message explicitly below.
    }

    emit(data: unknown): void {
        this.listener?.({ data } as MessageEvent);
    }

    close(): void {}
}

beforeEach(() => {
    FakeBroadcastChannel.instances = [];
    vi.stubGlobal('BroadcastChannel', FakeBroadcastChannel);
});

afterEach(() => {
    vi.unstubAllGlobals();
});

describe('session coordination hostile BroadcastChannel contract', () => {
    it('accepts a validated remote event and ignores malformed/unauthorized shapes', async () => {
        vi.resetModules();
        const { subscribeToSessionEvents } = await import('./sessionCoordination');
        const events: unknown[] = [];
        const unsubscribe = subscribeToSessionEvents((event) => events.push(event));
        const channel = FakeBroadcastChannel.instances[0];

        channel.emit({ version: 1, type: 'SESSION_CLEARED', id: 'remote-clear', sourceId: 'remote-tab' });
        channel.emit({ version: 1, type: 'SESSION_CLEARED', id: 'remote-clear', sourceId: 'remote-tab' });
        channel.emit({ version: 1, type: 'AUTHORIZATION_CHANGED', id: 'bad', sourceId: 'bad' });
        channel.emit({ version: 99, type: 'SESSION_CLEARED', id: 'bad-version', sourceId: 'remote-tab' });

        expect(events).toHaveLength(1);
        expect(events[0]).toMatchObject({ type: 'SESSION_CLEARED', id: 'remote-clear' });
        unsubscribe();
    });
});
