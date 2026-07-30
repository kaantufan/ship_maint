import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    logger: {
        debug: vi.fn(),
    },
}));

vi.mock('../middleware', () => ({
    authenticate: (_req: unknown, _res: unknown, next: () => void) => next(),
}));
vi.mock('../config/logger', () => ({
    default: mocks.logger,
}));

import router, {
    getSSEClientCount,
    sendSSEToUser,
} from './notificationStream';

function streamHandler() {
    const layer = (router as unknown as {
        stack: Array<{
            route?: {
                path: string;
                methods: Record<string, boolean>;
                stack: Array<{ handle: (...args: any[]) => unknown }>;
            };
        }>;
    }).stack.find((entry) => entry.route?.path === '/stream' && entry.route.methods.get);
    if (!layer?.route) throw new Error('GET /stream route missing');
    return layer.route.stack.at(-1)!.handle;
}

function connection(userId: string) {
    let closeHandler: (() => void) | undefined;
    const req = {
        user: { id: userId },
        on: vi.fn((event: string, callback: () => void) => {
            if (event === 'close') closeHandler = callback;
        }),
    };
    const res = {
        writeHead: vi.fn(),
        write: vi.fn(),
    };
    streamHandler()(req, res);
    return {
        req,
        res,
        close: () => {
            if (!closeHandler) throw new Error('close handler missing');
            closeHandler();
        },
    };
}

describe('notification SSE stream', () => {
    beforeEach(() => {
        vi.useFakeTimers();
        vi.clearAllMocks();
    });

    afterEach(() => {
        vi.clearAllTimers();
        vi.useRealTimers();
    });

    it('registers, broadcasts, heartbeats, and removes multiple user connections', () => {
        sendSSEToUser('missing-user', { type: 'noop' });
        expect(getSSEClientCount()).toBe(0);

        const first = connection('user-1');
        const second = connection('user-1');
        expect(first.res.writeHead).toHaveBeenCalledWith(200, {
            'Content-Type': 'text/event-stream',
            'Cache-Control': 'no-cache',
            Connection: 'keep-alive',
            'X-Accel-Buffering': 'no',
        });
        expect(first.res.write).toHaveBeenNthCalledWith(
            1,
            'data: {"type":"connected"}\n\n',
        );
        expect(getSSEClientCount()).toBe(2);

        sendSSEToUser('user-1', { type: 'notification', id: 'notice-1' });
        expect(first.res.write).toHaveBeenCalledWith(
            'data: {"type":"notification","id":"notice-1"}\n\n',
        );
        expect(second.res.write).toHaveBeenCalledWith(
            'data: {"type":"notification","id":"notice-1"}\n\n',
        );

        vi.advanceTimersByTime(30_000);
        expect(first.res.write).toHaveBeenCalledWith(': heartbeat\n\n');

        first.close();
        expect(getSSEClientCount()).toBe(1);
        second.close();
        expect(getSSEClientCount()).toBe(0);

        // Disconnect callbacks may race with proxy/socket cleanup. Replaying one
        // after the map was removed must remain harmless.
        second.close();
        sendSSEToUser('user-1', { type: 'late' });
    });

    it('contains stale-client write failures for broadcasts and heartbeats', () => {
        const stale = connection('stale-user');
        stale.res.write.mockImplementation(() => {
            throw new Error('socket closed');
        });

        expect(() => sendSSEToUser('stale-user', { id: 'notice-1' })).not.toThrow();
        expect(() => vi.advanceTimersByTime(30_000)).not.toThrow();

        stale.close();
        expect(getSSEClientCount()).toBe(0);
    });
});
