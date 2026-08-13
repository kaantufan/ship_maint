import { EventEmitter } from 'node:events';
import type { IncomingMessage } from 'node:http';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock('node:https', () => ({ default: { request: mocks.request } }));

import {
  assertPeerMatches,
  classifyOutboundStatus,
  postToPublicUrl,
  SafeOutboundRequestError,
  selectPinnedAddress,
} from './safeOutboundRequest';

function pendingRequest() {
  const request = new EventEmitter() as EventEmitter & {
    setTimeout: (ms: number, callback: () => void) => void;
    destroy: (error?: Error) => void;
    end: (body: string) => void;
    inactivity?: () => void;
  };
  request.setTimeout = (_ms, callback) => { request.inactivity = callback; };
  request.destroy = (error) => { if (error) queueMicrotask(() => request.emit('error', error)); };
  request.end = () => undefined;
  return request;
}

describe('safe outbound webhook request primitives', () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(() => vi.useRealTimers());

  it('pins a deterministic approved public address and rejects an unapproved peer', () => {
    expect(selectPinnedAddress(['2001:4860:4860::8888', '8.8.8.8'])).toBe('8.8.8.8');
    expect(() => assertPeerMatches('10.0.0.5', ['8.8.8.8'])).toThrow(/peer/i);
    expect(() => assertPeerMatches('::ffff:8.8.8.8', ['8.8.8.8'])).not.toThrow();
  });

  it('rejects redirects and classifies bounded retries without retrying validation 4xx', () => {
    expect(classifyOutboundStatus(302)).toEqual({ ok: false, retryable: false, code: 'WEBHOOK_REDIRECT_REJECTED' });
    expect(classifyOutboundStatus(429)).toEqual({ ok: false, retryable: true, code: 'WEBHOOK_RATE_LIMITED' });
    expect(classifyOutboundStatus(503)).toEqual({ ok: false, retryable: true, code: 'WEBHOOK_REMOTE_5XX' });
    expect(classifyOutboundStatus(422)).toEqual({ ok: false, retryable: false, code: 'WEBHOOK_REMOTE_4XX' });
    expect(classifyOutboundStatus(204)).toEqual({ ok: true, retryable: false, code: 'WEBHOOK_DELIVERED' });
  });

  it('pins the connection, rejects redirects, and never follows Location', async () => {
    mocks.request.mockImplementation((_options: unknown, callback: (response: IncomingMessage) => void) => {
      const request = pendingRequest();
      queueMicrotask(() => callback({
        statusCode: 302,
        socket: { remoteAddress: '8.8.8.8' },
        headers: { location: 'https://10.0.0.1/internal' },
        resume: vi.fn(),
        destroy: vi.fn(),
      } as unknown as IncomingMessage));
      return request;
    });
    await expect(postToPublicUrl('https://8.8.8.8/hook', { body: '{}' })).rejects.toMatchObject({
      code: 'WEBHOOK_REDIRECT_REJECTED', retryable: false,
    });
    expect(mocks.request).toHaveBeenCalledTimes(1);
  });

  it('enforces independent bounded total and inactivity timeouts', async () => {
    vi.useFakeTimers();
    const totalRequest = pendingRequest();
    mocks.request.mockReturnValueOnce(totalRequest);
    const total = postToPublicUrl('https://8.8.8.8/hook', { body: '{}', totalTimeoutMs: 100, inactivityTimeoutMs: 100 });
    const totalAssertion = expect(total).rejects.toEqual(expect.objectContaining({ code: 'WEBHOOK_TOTAL_TIMEOUT', retryable: true }));
    await vi.advanceTimersByTimeAsync(101);
    await totalAssertion;

    const inactivityRequest = pendingRequest();
    mocks.request.mockReturnValueOnce(inactivityRequest);
    const inactivity = postToPublicUrl('https://8.8.8.8/hook', { body: '{}', totalTimeoutMs: 1_000, inactivityTimeoutMs: 100 });
    const inactivityAssertion = expect(inactivity).rejects.toEqual(expect.objectContaining({ code: 'WEBHOOK_INACTIVITY_TIMEOUT', retryable: true }));
    await vi.advanceTimersByTimeAsync(0);
    inactivityRequest.inactivity?.();
    await vi.advanceTimersByTimeAsync(0);
    await inactivityAssertion;
    expect(SafeOutboundRequestError).toBeTypeOf('function');
  });
});
