import { MobileApiClient, MobileApiError, MobileProtocolError, MobileRequestAbortedError, MobileTransportError } from '@/api/client';
import type { MemoryAccessSession } from '@/auth/session';
import { sanitizeSyncProgressDiagnostic, type SyncProgressPoint } from '@/sync/progressDiagnostics';

const batchId = '00000000-0000-4000-8000-000000000009';
const receipt = { protocolVersion: 2, schemaVersion: 1, batchId, status: 'ACCEPTED', operations: [] };
const response = (body: unknown = receipt, status = 200, contract = '2') => ({
  ok: status >= 200 && status < 300, status,
  headers: new Headers({ 'x-neryth-mobile-contract-version': contract }), json: async () => body,
}) as Response;
const booleans = { foreground: true, online: true, fullAuthority: true, generationCurrent: true,
  engineCurrent: false, engineGuardChecked: false, onlineFlight: false, progressFlight: false, timerScheduled: false };

function setup(fetcher: typeof fetch, sink?: (point: SyncProgressPoint) => void) {
  const events: SyncProgressPoint[] = [];
  const session = { currentAccessToken: jest.fn(() => 'private-access-token'),
    accessTokenAfterUnauthorized: jest.fn(async () => 'private-replacement') };
  const client = new MobileApiClient('https://api.neryth.test', session as unknown as MemoryAccessSession,
    fetcher, 100, 2, sink ?? ((point) => { events.push(point); }));
  return { client, session, events };
}

afterEach(() => { jest.useRealTimers(); });

describe('nonsecret API boundary diagnostics', () => {
  it('records dispatch and response boundaries with only allowlisted fields', async () => {
    const fetcher = jest.fn(async () => response());
    const f = setup(fetcher);
    await expect(f.client.pollBatch(batchId)).resolves.toEqual(receipt);
    expect(f.events.map(({ stage, status }) => `${stage}:${status}`)).toEqual([
      'API_REQUEST:START', 'API_FETCH:START', 'API_FETCH:PASS', 'API_JSON:START', 'API_JSON:PASS', 'API_REQUEST:PASS',
    ]);
    for (const event of f.events) {
      expect(Object.keys(event).sort()).toEqual(['stage', 'state', 'status']);
      expect(sanitizeSyncProgressDiagnostic({ ...event, ...booleans })).not.toBeNull();
    }
    expect(JSON.stringify(f.events)).not.toMatch(/private|neryth\.test|00000000/);
  });

  it.each(['absent', 'throw', 'reject'] as const)('preserves success and dispatch without a usable %s sink', async (kind) => {
    const fetcher = jest.fn(async () => response());
    const session = { currentAccessToken: () => 'private' } as MemoryAccessSession;
    const sink = kind === 'absent' ? undefined : kind === 'throw'
      ? () => { throw new Error('private'); } : async () => { throw new Error('private'); };
    const client = new MobileApiClient('https://api.neryth.test', session, fetcher, 100, 2, sink);
    await expect(client.pollBatch(batchId)).resolves.toEqual(receipt);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('classifies native fetch rejection without copying native exception fields', async () => {
    const f = setup(jest.fn(async () => { throw Object.assign(new Error('private URL'), { code: 'private-native-code' }); }));
    await expect(f.client.pollBatch(batchId)).rejects.toBeInstanceOf(MobileTransportError);
    expect(f.events).toContainEqual({ stage: 'API_FETCH', status: 'FAIL', state: 'UNKNOWN' });
    expect(f.events.some((event) => event.stage === 'API_TIMEOUT')).toBe(false);
    expect(JSON.stringify(f.events)).not.toContain('private');
  });

  it('classifies missing session without dispatching a request', async () => {
    const fetcher = jest.fn(async () => response());
    const f = setup(fetcher);
    f.session.currentAccessToken.mockReturnValue('');
    await expect(f.client.pollBatch(batchId)).rejects.toMatchObject({ code: 'SIGN_IN_REQUIRED', status: 401 });
    expect(fetcher).not.toHaveBeenCalled();
    expect(f.events).toContainEqual({ stage: 'API_SESSION', status: 'FAIL', state: 'UNKNOWN' });
  });

  it('preserves the exact refresh error object even when the sink throws', async () => {
    const error = new Error('private refresh failure');
    for (const sink of [undefined, () => { throw new Error('sink failure'); }]) {
      const f = setup(jest.fn(async () => response({}, 401)), sink);
      f.session.accessTokenAfterUnauthorized.mockRejectedValue(error);
      await expect(f.client.pollBatch(batchId)).rejects.toBe(error);
      if (!sink) expect(f.events).toContainEqual({ stage: 'API_REFRESH', status: 'FAIL', state: 'UNKNOWN' });
    }
  });

  it.each(['deadline', 'caller'] as const)('separates %s cancellation from a native fetch failure and preserves boundary identity', async (kind) => {
    jest.useFakeTimers();
    let requestSignal: AbortSignal | undefined;
    const f = setup(jest.fn((_input: RequestInfo | URL, init?: RequestInit) => {
      requestSignal = init?.signal ?? undefined;
      return new Promise<Response>(() => undefined);
    }));
    const caller = new AbortController();
    const settled = f.client.pollBatch(batchId, caller.signal).catch((error: unknown) => error);
    if (kind === 'deadline') await jest.advanceTimersByTimeAsync(100);
    else caller.abort(new Error('private caller reason'));
    const error = await settled;
    expect(error).toBe(requestSignal?.reason);
    expect(error).toBeInstanceOf(kind === 'deadline' ? MobileTransportError : MobileRequestAbortedError);
    expect(f.events).toContainEqual({ stage: kind === 'deadline' ? 'API_TIMEOUT' : 'API_ABORT', status: 'FAIL', state: 'UNKNOWN' });
    expect(f.events.some((event) => event.stage === 'API_FETCH' && event.status === 'FAIL')).toBe(false);
    expect(jest.getTimerCount()).toBe(0);
  });

  it('rejects an already aborted caller before dispatch', async () => {
    const fetcher = jest.fn(async () => response());
    const f = setup(fetcher); const caller = new AbortController(); caller.abort();
    await expect(f.client.pollBatch(batchId, caller.signal)).rejects.toBeInstanceOf(MobileRequestAbortedError);
    expect(fetcher).not.toHaveBeenCalled();
    expect(f.events.at(-1)).toEqual({ stage: 'API_ABORT', status: 'FAIL', state: 'UNKNOWN' });
  });

  it('keeps the first deadline boundary when a synchronous sink reenters caller cancellation', async () => {
    jest.useFakeTimers();
    const caller = new AbortController();
    let requestSignal: AbortSignal | undefined;
    const events: SyncProgressPoint[] = [];
    const f = setup(jest.fn((_input: RequestInfo | URL, init?: RequestInit) => {
      requestSignal = init?.signal ?? undefined;
      return new Promise<Response>(() => undefined);
    }), (point) => {
      events.push(point);
      if (point.stage === 'API_TIMEOUT') caller.abort(new Error('private reentrant reason'));
    });
    const settled = f.client.pollBatch(batchId, caller.signal).catch((error: unknown) => error);
    await jest.advanceTimersByTimeAsync(100);
    const error = await settled;
    expect(error).toBeInstanceOf(MobileTransportError);
    expect(error).toBe(requestSignal?.reason);
    expect(events.filter((point) => point.stage === 'API_TIMEOUT')).toHaveLength(1);
    expect(events.some((point) => point.stage === 'API_ABORT')).toBe(false);
    expect(jest.getTimerCount()).toBe(0);
  });

  it('preserves the selected request failure when its diagnostic synchronously cancels the caller', async () => {
    const caller = new AbortController();
    const selectedError = new MobileTransportError();
    const f = setup(jest.fn(async () => response({}, 401)), (point) => {
      if (point.stage === 'API_REQUEST' && point.status === 'FAIL') {
        caller.abort(new Error('private diagnostic cancellation'));
      }
    });
    f.session.accessTokenAfterUnauthorized.mockRejectedValue(selectedError);
    await expect(f.client.pollBatch(batchId, caller.signal)).rejects.toBe(selectedError);
    expect(caller.signal.aborted).toBe(true);
  });

  it.each(['contract', 'schema', 'json', 'http'] as const)('distinguishes the %s boundary while retaining the public error contract', async (kind) => {
    const value = kind === 'contract' ? response(receipt, 200, '999')
      : kind === 'schema' ? response({ private: 'payload' })
        : kind === 'http' ? response({ error: { code: 'PRIVATE_SERVER_CODE', message: 'private body' } }, 503)
          : { ...response(), json: async () => { throw new Error('private JSON'); } } as Response;
    const f = setup(jest.fn(async () => value));
    const error = await f.client.pollBatch(batchId).catch((failure: unknown) => failure);
    expect(error).toBeInstanceOf(kind === 'contract' || kind === 'schema' ? MobileProtocolError : MobileApiError);
    const stage = { contract: 'API_CONTRACT', schema: 'API_PROTOCOL', json: 'API_JSON', http: 'API_HTTP' }[kind];
    expect(f.events).toContainEqual({ stage, status: 'FAIL', state: 'UNKNOWN' });
    expect(JSON.stringify(f.events)).not.toMatch(/PRIVATE_SERVER_CODE|private/);
  });
});
