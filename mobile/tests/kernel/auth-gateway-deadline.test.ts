import {
  MobileProtocolError,
  MobileRequestAbortedError,
  MobileTransportError,
} from '@/api/client';
import {
  consumePasswordAuthenticatedSessionResult,
  MOBILE_PUBLIC_AUTH_MAX_TIMEOUT_MS,
  MobilePublicAuthGateway,
  MobilePublicAuthTransportError,
} from '@/runtime/authGateway';

type PublicAuthInvocation = {
  name: string;
  invoke: (gateway: MobilePublicAuthGateway, signal?: AbortSignal) => Promise<unknown>;
};

const publicAuthInvocations: PublicAuthInvocation[] = [
  {
    name: 'workspace',
    invoke: (gateway, signal) => gateway.discoverWorkspace('neryth', signal),
  },
  {
    name: 'challenge',
    invoke: (gateway, signal) => gateway.challenge({
      workspaceToken: 'workspace-token',
      identifier: 'tech@example.com',
      installationId: 'installation-id',
      deviceName: 'Bridge iPhone',
      platform: 'IOS',
      publicKey: 'public-key',
    }, signal),
  },
  {
    name: 'login',
    invoke: (gateway, signal) => gateway.login({
      challengeToken: 'challenge-token',
      identifier: 'tech@example.com',
      password: 'secret-never-log',
    }, signal),
  },
  {
    name: 'refresh',
    invoke: (gateway, signal) => gateway.refresh('refresh-secret-never-log', signal),
  },
  {
    name: 'me',
    invoke: (gateway, signal) => gateway.me('access-secret-never-log', signal),
  },
  {
    name: 'bootstrap',
    invoke: (gateway, signal) => gateway.bootstrap('access-secret-never-log', signal),
  },
];

function contractHeaders(): Headers {
  return new Headers({ 'x-neryth-mobile-contract-version': '2' });
}

function observeRejection(promise: Promise<unknown>): { read: () => unknown } {
  let rejection: unknown;
  void promise.catch((error: unknown) => { rejection = error; });
  return { read: () => rejection };
}

async function flushMicrotasks(): Promise<void> {
  for (let index = 0; index < 8; index += 1) await Promise.resolve();
}

describe.each(publicAuthInvocations)('public auth $name operation deadline', ({ invoke }) => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('bounds a fetch implementation that never settles', async () => {
    const fetcher = jest.fn((_url: RequestInfo | URL, _init?: RequestInit) => (
      new Promise<Response>(() => undefined)
    ));
    const gateway = new MobilePublicAuthGateway(
      'https://api.neryth.test',
      fetcher as typeof fetch,
      5_000,
    );

    const observed = observeRejection(invoke(gateway));
    await jest.advanceTimersByTimeAsync(5_000);
    await flushMicrotasks();

    expect(observed.read()).toBeInstanceOf(MobileTransportError);
    expect(observed.read()).toMatchObject({ requestDispatchState: 'DISPATCHED' });
    expect(fetcher.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
    expect(jest.getTimerCount()).toBe(0);
  });

  it('keeps the deadline active while a successful response body hangs', async () => {
    const response = {
      ok: true,
      status: 200,
      headers: contractHeaders(),
      json: () => new Promise<unknown>(() => undefined),
    } as unknown as Response;
    const gateway = new MobilePublicAuthGateway(
      'https://api.neryth.test',
      jest.fn(async () => response) as typeof fetch,
      5_000,
    );

    const observed = observeRejection(invoke(gateway));
    await jest.advanceTimersByTimeAsync(5_000);
    await flushMicrotasks();

    expect(observed.read()).toBeInstanceOf(MobileTransportError);
    expect(observed.read()).toMatchObject({ requestDispatchState: 'DISPATCHED' });
    expect(jest.getTimerCount()).toBe(0);
  });

  it.each([
    ['a 2xx status line followed by a hung body', true, 200, true],
    ['a contract-carrying 503 followed by a hung body', false, 503, false],
  ])('records whether a success response arrived before the deadline for %s', async (_label, ok, status, expected) => {
    const response = {
      ok,
      status,
      headers: contractHeaders(),
      json: () => new Promise<unknown>(() => undefined),
    } as unknown as Response;
    const gateway = new MobilePublicAuthGateway(
      'https://api.neryth.test',
      jest.fn(async () => response) as typeof fetch,
      5_000,
    );

    const observed = observeRejection(gateway.refresh('refresh-secret-never-log'));
    await jest.advanceTimersByTimeAsync(5_000);
    await flushMicrotasks();

    expect(observed.read()).toBeInstanceOf(MobilePublicAuthTransportError);
    expect(observed.read()).toMatchObject({ requestDispatchState: 'DISPATCHED', successResponseReceived: expected });
  });

  it('maps a contract-less 5xx edge page to transport and any other contract-less response to a protocol error', async () => {
    const respond = (status: number) => new MobilePublicAuthGateway(
      'https://api.neryth.test',
      jest.fn(async () => ({
        ok: status < 400, status, headers: new Headers(), json: async () => ({}),
      } as unknown as Response)) as typeof fetch,
    ).refresh('refresh-secret-never-log').catch((error: unknown) => error);

    expect(await respond(502)).toBeInstanceOf(MobilePublicAuthTransportError);
    expect(await respond(521)).toBeInstanceOf(MobilePublicAuthTransportError);
    expect(await respond(404)).toBeInstanceOf(MobileProtocolError);
    expect(await respond(200)).toBeInstanceOf(MobileProtocolError);
  });

  it('keeps the deadline active while a non-2xx response body hangs', async () => {
    const response = {
      ok: false,
      status: 503,
      headers: contractHeaders(),
      json: () => new Promise<unknown>(() => undefined),
    } as unknown as Response;
    const gateway = new MobilePublicAuthGateway(
      'https://api.neryth.test',
      jest.fn(async () => response) as typeof fetch,
      5_000,
    );

    const observed = observeRejection(invoke(gateway));
    await jest.advanceTimersByTimeAsync(5_000);
    await flushMicrotasks();

    expect(observed.read()).toBeInstanceOf(MobileTransportError);
    expect(jest.getTimerCount()).toBe(0);
  });

  it('preserves caller cancellation as a safe non-transport failure', async () => {
    const caller = new AbortController();
    const fetcher = jest.fn((_url: RequestInfo | URL, _init?: RequestInit) => (
      new Promise<Response>(() => undefined)
    ));
    const gateway = new MobilePublicAuthGateway(
      'https://api.neryth.test',
      fetcher as typeof fetch,
      5_000,
    );

    const observed = observeRejection(invoke(gateway, caller.signal));
    caller.abort(new Error('hostile-caller-reason'));
    await flushMicrotasks();

    expect(observed.read()).toBeInstanceOf(MobileRequestAbortedError);
    expect(String(observed.read())).not.toContain('hostile-caller-reason');
    expect(fetcher.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
    expect(jest.getTimerCount()).toBe(0);
  });
});

describe('password session authority', () => {
  const sessionBody = {
    outcome: 'SESSION' as const,
    accessToken: 'access',
    refreshToken: 'refresh',
    tokenType: 'Bearer' as const,
    expiresInSeconds: 900,
    deviceId: '00000000-0000-4000-8000-000000000003',
    deviceSessionId: '00000000-0000-4000-8000-000000000004',
    integrityVerification: 'METADATA_ONLY' as const,
    accountAccess: {
      state: 'ACTIVE' as const,
      mode: 'FULL' as const,
      dates: { trialStartedAt: null, trialEndsAt: null, readOnlyEndsAt: null },
      support: { email: null, url: null },
      checkoutEnabled: false as const,
    },
    accountAccessRevision: 'a'.repeat(64),
  };

  it('brands only a parsed SESSION response and consumes it once', async () => {
    const gateway = new MobilePublicAuthGateway(
      'https://api.neryth.test',
      jest.fn(async () => new Response(JSON.stringify(sessionBody), {
        status: 200,
        headers: contractHeaders(),
      })) as typeof fetch,
    );
    const result = await gateway.login({ challengeToken: 'challenge', identifier: 'user', password: 'secret' });

    expect(consumePasswordAuthenticatedSessionResult(result, gateway)).toBe(result);
    expect(() => consumePasswordAuthenticatedSessionResult(result, gateway)).toThrow('MOBILE_PASSWORD_SESSION_PROOF_REPLAY');
    expect(() => consumePasswordAuthenticatedSessionResult({ ...result }, gateway)).toThrow('MOBILE_PASSWORD_SESSION_PROOF_REQUIRED');
    expect(() => consumePasswordAuthenticatedSessionResult({ outcome: 'RESTRICTED' }, gateway)).toThrow('MOBILE_PASSWORD_SESSION_PROOF_REQUIRED');

    const otherGateway = new MobilePublicAuthGateway(
      'https://api.neryth.test',
      jest.fn(async () => new Response(JSON.stringify(sessionBody), {
        status: 200,
        headers: contractHeaders(),
      })) as typeof fetch,
    );
    const otherResult = await otherGateway.login({ challengeToken: 'challenge', identifier: 'user', password: 'secret' });
    expect(() => consumePasswordAuthenticatedSessionResult(otherResult, gateway))
      .toThrow('MOBILE_PASSWORD_SESSION_OWNER_MISMATCH');
    expect(consumePasswordAuthenticatedSessionResult(otherResult, otherGateway)).toBe(otherResult);
  });
});

describe('public auth deadline lifecycle', () => {
  it.each([
    Number.NaN,
    Number.POSITIVE_INFINITY,
    Number.NEGATIVE_INFINITY,
    -1,
    0,
    MOBILE_PUBLIC_AUTH_MAX_TIMEOUT_MS + 1,
  ])('rejects invalid timeout %p before transport', (timeoutMs) => {
    const fetcher = jest.fn();
    expect(() => new MobilePublicAuthGateway(
      'https://api.neryth.test',
      fetcher as typeof fetch,
      timeoutMs,
    )).toThrow(TypeError);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('keeps the timer and caller listener through body consumption, then cleans both', async () => {
    jest.useFakeTimers();
    const caller = new AbortController();
    const removeListener = jest.spyOn(caller.signal, 'removeEventListener');
    try {
      let resolveBody!: (value: unknown) => void;
      const body = new Promise<unknown>((resolve) => { resolveBody = resolve; });
      const response = {
        ok: true,
        status: 200,
        headers: contractHeaders(),
        json: () => body,
      } as unknown as Response;
      const gateway = new MobilePublicAuthGateway(
        'https://api.neryth.test',
        jest.fn(async () => response) as typeof fetch,
        5_000,
      );

      const request = gateway.discoverWorkspace('neryth', caller.signal);
      await flushMicrotasks();
      expect(jest.getTimerCount()).toBe(1);

      resolveBody({ workspaceToken: 'workspace', expiresInSeconds: 300, next: 'CHALLENGE' });
      await expect(request).resolves.toMatchObject({ next: 'CHALLENGE' });
      expect(jest.getTimerCount()).toBe(0);
      expect(removeListener).toHaveBeenCalledWith('abort', expect.any(Function));
    } finally {
      removeListener.mockRestore();
      jest.useRealTimers();
    }
  });

  it('contains late body failures after the timeout boundary settles', async () => {
    jest.useFakeTimers();
    const unhandled = jest.fn();
    process.on('unhandledRejection', unhandled);
    try {
      let rejectBody!: (error: Error) => void;
      const body = new Promise<unknown>((_resolve, reject) => { rejectBody = reject; });
      const response = {
        ok: true,
        status: 200,
        headers: contractHeaders(),
        json: () => body,
      } as unknown as Response;
      const gateway = new MobilePublicAuthGateway(
        'https://api.neryth.test',
        jest.fn(async () => response) as typeof fetch,
        5_000,
      );
      const settlements: string[] = [];
      const request = gateway.discoverWorkspace('neryth').then(
        () => settlements.push('fulfilled'),
        (error: unknown) => {
          settlements.push(error instanceof MobileTransportError ? 'transport' : 'other');
        },
      );

      await jest.advanceTimersByTimeAsync(5_000);
      await request;
      rejectBody(new Error('late-secret-body-failure'));
      await flushMicrotasks();

      expect(settlements).toEqual(['transport']);
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.removeListener('unhandledRejection', unhandled);
      jest.useRealTimers();
    }
  });

  it('does not consume a response that arrives after the timeout boundary settles', async () => {
    jest.useFakeTimers();
    const unhandled = jest.fn();
    process.on('unhandledRejection', unhandled);
    try {
      let resolveFetch!: (response: Response) => void;
      const fetcher = jest.fn(() => new Promise<Response>((resolve) => { resolveFetch = resolve; }));
      const json = jest.fn(async () => { throw new Error('late-timeout-body-secret'); });
      const gateway = new MobilePublicAuthGateway(
        'https://api.neryth.test',
        fetcher as typeof fetch,
        5_000,
      );
      const request = gateway.discoverWorkspace('neryth');

      const rejection = expect(request).rejects.toBeInstanceOf(MobileTransportError);
      await jest.advanceTimersByTimeAsync(5_000);
      await rejection;
      resolveFetch({
        ok: true,
        status: 200,
        headers: contractHeaders(),
        json,
      } as unknown as Response);
      await flushMicrotasks();

      expect(json).not.toHaveBeenCalled();
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.removeListener('unhandledRejection', unhandled);
      jest.useRealTimers();
    }
  });

  it('does not consume a response that arrives after caller cancellation', async () => {
    const unhandled = jest.fn();
    process.on('unhandledRejection', unhandled);
    try {
      const caller = new AbortController();
      let resolveFetch!: (response: Response) => void;
      const fetcher = jest.fn(() => new Promise<Response>((resolve) => { resolveFetch = resolve; }));
      const json = jest.fn(async () => { throw new Error('late-caller-body-secret'); });
      const gateway = new MobilePublicAuthGateway(
        'https://api.neryth.test',
        fetcher as typeof fetch,
        5_000,
      );
      const request = gateway.discoverWorkspace('neryth', caller.signal);

      caller.abort(new Error('hostile-caller-reason'));
      await expect(request).rejects.toBeInstanceOf(MobileRequestAbortedError);
      resolveFetch({
        ok: true,
        status: 200,
        headers: contractHeaders(),
        json,
      } as unknown as Response);
      await flushMicrotasks();

      expect(json).not.toHaveBeenCalled();
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.removeListener('unhandledRejection', unhandled);
    }
  });

  it('does not publish a late successful body after the timeout boundary settles', async () => {
    jest.useFakeTimers();
    try {
      let resolveBody!: (value: unknown) => void;
      const body = new Promise<unknown>((resolve) => { resolveBody = resolve; });
      const response = {
        ok: true,
        status: 200,
        headers: contractHeaders(),
        json: () => body,
      } as unknown as Response;
      const gateway = new MobilePublicAuthGateway(
        'https://api.neryth.test',
        jest.fn(async () => response) as typeof fetch,
        5_000,
      );
      const settlements: string[] = [];
      const request = gateway.discoverWorkspace('neryth').then(
        () => settlements.push('fulfilled'),
        (error: unknown) => {
          settlements.push(error instanceof MobileTransportError ? 'transport' : 'other');
        },
      );

      await jest.advanceTimersByTimeAsync(5_000);
      await request;
      resolveBody({ workspaceToken: 'late-workspace', expiresInSeconds: 300, next: 'CHALLENGE' });
      await flushMicrotasks();

      expect(settlements).toEqual(['transport']);
    } finally {
      jest.useRealTimers();
    }
  });

  it('sanitizes fetch and body implementation failures', async () => {
    const fetchFailure = new MobilePublicAuthGateway(
      'https://api.neryth.test',
      jest.fn(async () => { throw new Error('refresh-secret-never-log'); }) as typeof fetch,
    );
    const fetchError = await fetchFailure.discoverWorkspace('neryth').catch((error: unknown) => error);
    expect(fetchError).toBeInstanceOf(MobileTransportError);
    expect(fetchError).toBeInstanceOf(MobilePublicAuthTransportError);
    expect(fetchError).toMatchObject({ requestDispatchState: 'DISPATCHED' });
    expect(String(fetchError)).not.toContain('refresh-secret-never-log');

    const bodyFailure = new MobilePublicAuthGateway(
      'https://api.neryth.test',
      jest.fn(async () => ({
        ok: true,
        status: 200,
        headers: contractHeaders(),
        json: async () => { throw new Error('access-secret-never-log'); },
      } as unknown as Response)) as typeof fetch,
    );
    const bodyError = await bodyFailure.discoverWorkspace('neryth').catch((error: unknown) => error);
    expect(bodyError).toBeInstanceOf(MobileProtocolError);
    expect(String(bodyError)).not.toContain('access-secret-never-log');

    const schemaFailure = new MobilePublicAuthGateway(
      'https://api.neryth.test',
      jest.fn(async () => ({
        ok: true,
        status: 200,
        headers: contractHeaders(),
        json: async () => ({ workspaceToken: 'raw-secret-never-log' }),
      } as unknown as Response)) as typeof fetch,
    );
    const schemaError = await schemaFailure.discoverWorkspace('neryth').catch((error: unknown) => error);
    expect(schemaError).toBeInstanceOf(MobileProtocolError);
    expect(String(schemaError)).not.toContain('raw-secret-never-log');
  });
});
