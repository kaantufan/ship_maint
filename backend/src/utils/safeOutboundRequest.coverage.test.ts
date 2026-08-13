import { EventEmitter } from 'node:events';
import { beforeEach, describe, expect, it, vi } from 'vitest';

type MockIncomingResponse = {
  statusCode: number;
  socket: { remoteAddress: string };
  resume: ReturnType<typeof vi.fn>;
  destroy: ReturnType<typeof vi.fn>;
};

const mocks = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock('node:https', () => ({ default: { request: mocks.request } }));

import {
  assertPeerMatches,
  classifyOutboundStatus,
  postToPublicUrl,
  selectPinnedAddress,
} from './safeOutboundRequest';

function requestDouble() {
  const request = new EventEmitter() as EventEmitter & {
    setTimeout: (ms: number, callback: () => void) => void;
    destroy: (error?: Error) => void;
    end: (body: string) => void;
  };
  request.setTimeout = vi.fn();
  request.destroy = (error) => { if (error) queueMicrotask(() => request.emit('error', error)); };
  request.end = vi.fn();
  return request;
}

describe('safe outbound request fail-closed branches', () => {
  beforeEach(() => vi.clearAllMocks());

  it('rejects empty DNS selections, absent peers, and invalid status classes', () => {
    expect(() => selectPinnedAddress([])).toThrowError(expect.objectContaining({ code: 'WEBHOOK_DNS_EMPTY' }));
    expect(() => assertPeerMatches(undefined, ['8.8.8.8'])).toThrowError(expect.objectContaining({ code: 'WEBHOOK_PEER_MISMATCH' }));
    expect(classifyOutboundStatus(408)).toMatchObject({ retryable: true, code: 'WEBHOOK_REMOTE_4XX' });
    expect(classifyOutboundStatus(425)).toMatchObject({ retryable: true, code: 'WEBHOOK_REMOTE_4XX' });
    expect(classifyOutboundStatus(0)).toMatchObject({ retryable: false, code: 'WEBHOOK_REMOTE_STATUS_INVALID' });
  });

  it.each(['http://8.8.8.8/hook', 'https://user:secret@8.8.8.8/hook'])('rejects unsafe URL authority %s', async (url) => {
    await expect(postToPublicUrl(url, { body: '{}' })).rejects.toMatchObject({ code: 'WEBHOOK_URL_REJECTED', retryable: false });
    expect(mocks.request).not.toHaveBeenCalled();
  });

  it('rejects a private destination before opening a socket', async () => {
    await expect(postToPublicUrl('https://127.0.0.1/hook', { body: '{}' })).rejects.toMatchObject({ code: 'WEBHOOK_PRIVATE_ADDRESS' });
    expect(mocks.request).not.toHaveBeenCalled();
  });

  it('pins the socket while preserving host/SNI and resolves a non-redirect response', async () => {
    const outgoing = requestDouble();
    const response = {
      statusCode: 202,
      socket: { remoteAddress: '8.8.8.8' },
      resume: vi.fn(), destroy: vi.fn(),
    };
    mocks.request.mockImplementation((options: unknown, callback: (value: typeof response) => void) => {
      queueMicrotask(() => callback(response));
      return outgoing;
    });

    await expect(postToPublicUrl('https://8.8.8.8:8443/hook?event=1', {
      body: '{"ok":true}', headers: { 'X-Test': 'yes' }, totalTimeoutMs: 99_999, inactivityTimeoutMs: 1,
    })).resolves.toEqual({ status: 202 });
    expect(mocks.request).toHaveBeenCalledWith(expect.objectContaining({
      hostname: '8.8.8.8', port: 8443, path: '/hook?event=1', servername: undefined,
      headers: expect.objectContaining({ Host: '8.8.8.8:8443', 'X-Test': 'yes' }),
    }), expect.any(Function));
    expect(outgoing.setTimeout).toHaveBeenCalledWith(100, expect.any(Function));
    expect(outgoing.end).toHaveBeenCalledWith('{"ok":true}');
  });

  it('rejects peer rebinding and wraps generic network errors without double settlement', async () => {
    const rebound = requestDouble();
    mocks.request.mockImplementationOnce((_options: unknown, callback: (value: MockIncomingResponse) => void) => {
      queueMicrotask(() => callback({ statusCode: 200, socket: { remoteAddress: '10.0.0.1' }, resume: vi.fn(), destroy: vi.fn() }));
      return rebound;
    });
    await expect(postToPublicUrl('https://8.8.8.8/hook', { body: '{}' })).rejects.toMatchObject({ code: 'WEBHOOK_PEER_MISMATCH' });

    const failed = requestDouble();
    failed.end = () => queueMicrotask(() => failed.emit('error', new Error('ECONNRESET')));
    mocks.request.mockReturnValueOnce(failed);
    await expect(postToPublicUrl('https://8.8.8.8/hook', { body: '{}' })).rejects.toMatchObject({ code: 'WEBHOOK_NETWORK_ERROR', retryable: true });
  });
});
