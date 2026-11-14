import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import jwt from 'jsonwebtoken';
import { EventEmitter } from 'events';
import type { Request, Response } from 'express';

vi.mock('../middleware', () => ({ authenticate: vi.fn() }));
vi.mock('../config/logger', () => ({ default: { debug: vi.fn() } }));

import router, { closeSSEForUser, getSSEClientCount, sendSSEToUser } from './notificationStream';

type StreamHandler = (req: Request, res: Response) => void;

function streamHandler(): StreamHandler {
  const layer = (router as unknown as {
    stack: Array<{ route?: { path: string; stack: Array<{ handle: StreamHandler }> } }>;
  }).stack.find((entry) => entry.route?.path === '/stream');
  const handle = layer?.route?.stack.at(-1)?.handle;
  if (!handle) throw new Error('Missing GET /stream');
  return handle;
}

function connect(userId: string, token?: string) {
  const req = Object.assign(new EventEmitter(), {
    user: { id: userId },
    headers: {},
    cookies: token ? { access_token: token } : {},
  }) as unknown as Request;
  const res = {
    writeHead: vi.fn(),
    write: vi.fn(),
    // Like a real socket, ending the response closes the request.
    end: vi.fn(() => { (req as unknown as EventEmitter).emit('close'); }),
  } as unknown as Response;
  streamHandler()(req, res);
  return { req, res };
}

describe('notification SSE stream lifetime', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('ends the stream when the access token expires and stops delivering', () => {
    const token = jwt.sign({ userId: 'u1' }, 'secret', { expiresIn: 60 });
    const { res } = connect('u1', token);
    expect(getSSEClientCount()).toBe(1);

    vi.advanceTimersByTime(59_000);
    expect(res.end).not.toHaveBeenCalled();
    vi.advanceTimersByTime(2_000);
    expect(res.end).toHaveBeenCalledTimes(1);
    expect(getSSEClientCount()).toBe(0);

    const writes = (res.write as ReturnType<typeof vi.fn>).mock.calls.length;
    sendSSEToUser('u1', { type: 'notification' });
    expect((res.write as ReturnType<typeof vi.fn>).mock.calls.length).toBe(writes);
  });

  it('falls back to a bounded lifetime when the token has no readable exp', () => {
    const { res } = connect('u2');
    vi.advanceTimersByTime(14 * 60_000);
    expect(res.end).not.toHaveBeenCalled();
    vi.advanceTimersByTime(2 * 60_000);
    expect(res.end).toHaveBeenCalledTimes(1);
  });

  it('caps a user at 5 concurrent streams by closing the oldest', () => {
    const token = jwt.sign({}, 's', { expiresIn: 900 });
    const streams = Array.from({ length: 5 }, () => connect('u5', token));
    expect(getSSEClientCount()).toBe(5);

    const newest = connect('u5', token);
    expect(streams[0].res.end).toHaveBeenCalledTimes(1);
    expect(streams.slice(1).every((s) => (s.res.end as ReturnType<typeof vi.fn>).mock.calls.length === 0)).toBe(true);
    expect(newest.res.end).not.toHaveBeenCalled();
    expect(getSSEClientCount()).toBe(5);

    const delivered = (newest.res.write as ReturnType<typeof vi.fn>).mock.calls.length;
    sendSSEToUser('u5', { type: 'notification' });
    expect((newest.res.write as ReturnType<typeof vi.fn>).mock.calls.length).toBe(delivered + 1);
    closeSSEForUser('u5');
  });

  it('closeSSEForUser ends only that user\'s streams (revocation path)', () => {
    const a1 = connect('u3', jwt.sign({}, 's', { expiresIn: 900 }));
    const a2 = connect('u3', jwt.sign({}, 's', { expiresIn: 900 }));
    const b = connect('u4', jwt.sign({}, 's', { expiresIn: 900 }));

    closeSSEForUser('u3');
    expect(a1.res.end).toHaveBeenCalledTimes(1);
    expect(a2.res.end).toHaveBeenCalledTimes(1);
    expect(b.res.end).not.toHaveBeenCalled();
    expect(getSSEClientCount()).toBe(1);
    closeSSEForUser('nobody');
    closeSSEForUser('u4');
    expect(getSSEClientCount()).toBe(0);
  });
});
