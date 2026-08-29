import { MemoryAccessSession } from '@/auth/session';
import { MobileLogoutCoordinator } from '@/auth/logoutCoordinator';
import type { SqlDatabase } from '@/db/types';
import * as Crypto from 'expo-crypto';
import {
  ACTIVE_REFRESH_TOKEN_KEY,
  activateVaultSlot,
  clearOfflineDenyAndActivateVaultSlot,
  denyOfflineVaultAccess,
  loadActiveVaultSlot,
  persistActiveVaultSlot,
  reserveVaultSlot,
  type ActiveVaultSlot,
} from '@/runtime/sessionLocator';
import { MobilePublicAuthGateway, MobilePublicAuthTransportError } from '@/runtime/authGateway';

const scope = {
  companyId: '00000000-0000-4000-8000-000000000001',
  principalId: '00000000-0000-4000-8000-000000000002',
};
const tokens = (suffix: string) => ({
  accessToken: `access-${suffix}`,
  refreshToken: `refresh-${suffix}`,
  tokenType: 'Bearer' as const,
  expiresInSeconds: 900,
});
const fullAccess = {
  state: 'ACTIVE' as const,
  mode: 'FULL' as const,
  dates: { trialStartedAt: null, trialEndsAt: null, readOnlyEndsAt: null },
  support: { email: null, url: null },
  checkoutEnabled: false as const,
};
const readOnlyAccess = {
  ...fullAccess,
  state: 'READ_ONLY_GRACE' as const,
  mode: 'READ_ONLY' as const,
  dates: { ...fullAccess.dates, readOnlyEndsAt: '2026-08-12T00:00:00.000Z' },
};
const blockedAccess = { ...fullAccess, state: 'SUSPENDED' as const, mode: 'BLOCKED' as const };
const FULL_AUTHORITY_REVISION = 'a'.repeat(64);
const READ_ONLY_AUTHORITY_REVISION = 'b'.repeat(64);
const refreshV2 = (
  suffix: string,
  accountAccess: typeof fullAccess | typeof readOnlyAccess = fullAccess,
  accountAccessRevision = FULL_AUTHORITY_REVISION,
) => ({ ...tokens(suffix), accountAccess, accountAccessRevision });
const loginV2 = (
  suffix: string,
  accountAccess: typeof fullAccess | typeof readOnlyAccess = fullAccess,
  accountAccessRevision = FULL_AUTHORITY_REVISION,
) => ({
  outcome: 'SESSION' as const,
  ...refreshV2(suffix, accountAccess, accountAccessRevision),
  deviceId: '00000000-0000-4000-8000-000000000003',
  deviceSessionId: '00000000-0000-4000-8000-000000000004',
  integrityVerification: 'METADATA_ONLY' as const,
});
const evidenceLifecycle = () => ({
  prepareForCredentialPurge: jest.fn(async () => ({ keyPurged: false, pendingPreserved: true })),
});

describe('mobile token session', () => {
  it('publishes a read-only v2 session while keeping account authority memory-only', async () => {
    const writes: { key: string; value: string }[] = [];
    const store = {
      get: jest.fn(),
      set: jest.fn(async (key: string, value: string) => { writes.push({ key, value }); }),
      remove: jest.fn(),
    };
    const session = new MemoryAccessSession(scope, store, jest.fn());
    await session.publishLogin(loginV2('read-only', readOnlyAccess, READ_ONLY_AUTHORITY_REVISION));
    expect(session.currentAccessToken()).toBe('access-read-only');
    expect(session.currentAccountAccess()).toEqual(readOnlyAccess);
    expect(session.currentAccountAccessRevision()).toBe(READ_ONLY_AUTHORITY_REVISION);
    expect(writes).toHaveLength(1);
    expect(JSON.stringify(writes)).not.toContain('READ_ONLY_GRACE');
    expect(JSON.stringify(writes)).not.toContain(READ_ONLY_AUTHORITY_REVISION);
  });

  it('never publishes restricted or privacy-only login outcomes as a normal session', async () => {
    for (const outcome of [
      { outcome: 'RESTRICTED', accountAccess: blockedAccess, accountAccessRevision: FULL_AUTHORITY_REVISION },
      {
        outcome: 'PRIVACY_ONLY', privacyStatusToken: 'privacy', tokenType: 'Bearer',
        expiresInSeconds: 900, access: 'PRIVACY_STATUS_ONLY',
      },
    ]) {
      const store = { get: jest.fn(), set: jest.fn(), remove: jest.fn() };
      const session = new MemoryAccessSession(scope, store, jest.fn());
      await expect(session.publishLogin(outcome as never)).rejects.toThrow();
      expect(session.currentState()).toBe('SIGN_IN_REQUIRED');
      expect(session.currentAccessToken()).toBeNull();
      expect(session.currentAccountAccess()).toBeNull();
      expect(session.currentAccountAccessRevision()).toBeNull();
      expect(store.set).not.toHaveBeenCalled();
    }
  });

  it('publishes FULL to READ_ONLY to FULL refresh authority atomically to subscribers', async () => {
    let next = refreshV2('read-only', readOnlyAccess, READ_ONLY_AUTHORITY_REVISION);
    const writes: string[] = [];
    const store = {
      get: jest.fn(async () => 'refresh-current'),
      set: jest.fn(async (_key: string, value: string) => { writes.push(value); }),
      remove: jest.fn(),
    };
    const session = new MemoryAccessSession(scope, store, async () => next);
    await session.publishLogin(loginV2('full'));
    const observed: { mode: string | undefined; revision: string | null; token: string | null }[] = [];
    const unsubscribe = session.subscribeAuthority(() => observed.push({
      mode: session.currentAccountAccess()?.mode,
      revision: session.currentAccountAccessRevision(),
      token: session.currentAccessToken(),
    }));
    await session.refresh();
    next = refreshV2('full-again');
    await session.refresh();
    unsubscribe();
    expect(observed).toEqual([
      { mode: 'READ_ONLY', revision: READ_ONLY_AUTHORITY_REVISION, token: 'access-read-only' },
      { mode: 'FULL', revision: FULL_AUTHORITY_REVISION, token: 'access-full-again' },
    ]);
    expect(JSON.stringify(writes)).not.toContain('READ_ONLY_GRACE');
    expect(JSON.stringify(writes)).not.toContain(READ_ONLY_AUTHORITY_REVISION);
  });

  it('does not publish new access or authority when rotated refresh persistence fails', async () => {
    let rejectCommit = false;
    const store = {
      get: jest.fn(async () => 'refresh-old'),
      set: jest.fn(async () => { if (rejectCommit) throw new Error('secure store unavailable'); }),
      remove: jest.fn(),
    };
    const refreshRequest = jest.fn(async () => refreshV2('new', readOnlyAccess, READ_ONLY_AUTHORITY_REVISION));
    const session = new MemoryAccessSession(scope, store, refreshRequest);
    await session.publishLogin(loginV2('old'));
    const observed: { revision: string | null; token: string | null }[] = [];
    session.subscribeAuthority(() => observed.push({
      revision: session.currentAccountAccessRevision(), token: session.currentAccessToken(),
    }));
    rejectCommit = true;
    await expect(session.refresh()).rejects.toThrow('REFRESH_TOKEN_COMMIT_FAILED');
    expect(session.currentState()).toBe('SIGN_IN_REQUIRED');
    expect(session.currentAccessToken()).toBeNull();
    expect(session.currentAccountAccess()).toBeNull();
    expect(session.currentAccountAccessRevision()).toBeNull();
    expect(observed).toEqual([{ revision: null, token: null }]);
    expect(observed).not.toContainEqual({ revision: READ_ONLY_AUTHORITY_REVISION, token: 'access-new' });
    await expect(session.refresh()).rejects.toThrow('REAUTHENTICATION_REQUIRED');
    expect(refreshRequest).toHaveBeenCalledTimes(1);
    expect(store.get).toHaveBeenCalledTimes(1);
  });

  it('clears memory authority on require-sign-in and logout', async () => {
    const store = { get: jest.fn(), set: jest.fn(), remove: jest.fn() };
    const session = new MemoryAccessSession(scope, store, jest.fn());
    await session.publishLogin(loginV2('require-sign-in'));
    session.requireSignIn();
    expect(session.currentAccountAccess()).toBeNull();
    expect(session.currentAccountAccessRevision()).toBeNull();

    await session.publishLogin(loginV2('logout'));
    await session.logout();
    expect(session.currentAccountAccess()).toBeNull();
    expect(session.currentAccountAccessRevision()).toBeNull();
  });

  it('publishes tokens and authority from a strict full v2 login response', async () => {
    let stored = '';
    const store = {
      get: jest.fn(async () => stored || null),
      set: jest.fn(async (_key: string, value: string) => { stored = value; }),
      remove: jest.fn(),
    };
    const session = new MemoryAccessSession(scope, store, jest.fn());
    await session.publishLogin(loginV2('full-login'));
    expect(session.currentAccessToken()).toBe('access-full-login');
    expect(stored).toBe('refresh-full-login');
  });

  it('keeps refresh strict when a login-shaped response appears on the refresh boundary', async () => {
    const store = {
      get: jest.fn(async () => 'refresh-old'),
      set: jest.fn(),
      remove: jest.fn(),
    };
    const refreshRequest = jest.fn(async () => loginV2('wrong-boundary'));
    const session = new MemoryAccessSession(scope, store, refreshRequest);
    await session.publishLogin(loginV2('old'));
    await expect(session.refresh()).rejects.toThrow();
    expect(session.currentState()).toBe('SIGN_IN_REQUIRED');
    expect(session.currentAccessToken()).toBeNull();
    expect(session.currentAccountAccess()).toBeNull();
    expect(session.currentAccountAccessRevision()).toBeNull();
    await expect(session.refresh()).rejects.toThrow('REAUTHENTICATION_REQUIRED');
    expect(refreshRequest).toHaveBeenCalledTimes(1);
    expect(store.get).toHaveBeenCalledTimes(1);
  });

  it.each([401, 403])('fences a second refresh after an explicit %s rejection', async (status) => {
    const store = { get: jest.fn(async () => 'refresh-old'), set: jest.fn(), remove: jest.fn() };
    const rejection = { status, code: 'REFRESH_REJECTED' };
    const refreshRequest = jest.fn(async () => { throw rejection; });
    const session = new MemoryAccessSession(scope, store, refreshRequest);
    await session.publishLogin(loginV2('old'));

    await expect(session.refresh()).rejects.toBe(rejection);
    await expect(session.refresh()).rejects.toThrow('REAUTHENTICATION_REQUIRED');
    expect(session.currentState()).toBe('SIGN_IN_REQUIRED');
    expect(refreshRequest).toHaveBeenCalledTimes(1);
    expect(store.get).toHaveBeenCalledTimes(1);
  });

  it('does not read a refresh secret when sign-in becomes required while resolving its secret name', async () => {
    const store = { get: jest.fn(async () => 'refresh-old'), set: jest.fn(), remove: jest.fn() };
    const refreshRequest = jest.fn(async () => refreshV2('new'));
    const session = new MemoryAccessSession(scope, store, refreshRequest, ACTIVE_REFRESH_TOKEN_KEY);
    await session.publishLogin(loginV2('old'));

    const staleRefresh = session.refresh();
    session.requireSignIn();
    await expect(session.refresh()).rejects.toThrow('REAUTHENTICATION_REQUIRED');
    await expect(staleRefresh).rejects.toThrow('REAUTHENTICATION_REQUIRED');
    expect(store.get).not.toHaveBeenCalled();
    expect(refreshRequest).not.toHaveBeenCalled();
  });

  it('does not send a refresh secret when sign-in becomes required while reading it', async () => {
    let releaseRead!: () => void;
    const readGate = new Promise<void>((resolve) => { releaseRead = resolve; });
    let readStarted!: () => void;
    const readStart = new Promise<void>((resolve) => { readStarted = resolve; });
    const store = {
      get: jest.fn(async () => {
        readStarted();
        await readGate;
        return 'refresh-old';
      }),
      set: jest.fn(),
      remove: jest.fn(),
    };
    const refreshRequest = jest.fn(async () => refreshV2('new'));
    const session = new MemoryAccessSession(scope, store, refreshRequest);
    await session.publishLogin(loginV2('old'));

    const staleRefresh = session.refresh();
    await readStart;
    session.requireSignIn();
    await expect(session.refresh()).rejects.toThrow('REAUTHENTICATION_REQUIRED');
    releaseRead();
    await expect(staleRefresh).rejects.toThrow('REAUTHENTICATION_REQUIRED');
    expect(store.get).toHaveBeenCalledTimes(1);
    expect(refreshRequest).not.toHaveBeenCalled();
  });

  it('allows an anonymous cold start to restore a persisted refresh token', async () => {
    let stored = 'refresh-persisted';
    const store = {
      get: jest.fn(async () => stored),
      set: jest.fn(async (_name: string, value: string) => { stored = value; }),
      remove: jest.fn(),
    };
    const refreshRequest = jest.fn(async () => refreshV2('restored'));
    const session = new MemoryAccessSession(scope, store, refreshRequest);

    await expect(session.refresh()).resolves.toBe('access-restored');
    expect(session.currentState()).toBe('AUTHENTICATED');
    expect(session.currentAccountAccess()).toEqual(fullAccess);
    expect(refreshRequest).toHaveBeenCalledWith('refresh-persisted');
    expect(stored).toBe('refresh-restored');
  });

  it('reopens refresh only after a successful login publishes a new session', async () => {
    let stored = '';
    const store = {
      get: jest.fn(async () => stored || null),
      set: jest.fn(async (_name: string, value: string) => { stored = value; }),
      remove: jest.fn(),
    };
    const refreshRequest = jest.fn()
      .mockRejectedValueOnce(new Error('connection reset after response'))
      .mockResolvedValueOnce(refreshV2('after-login'));
    const session = new MemoryAccessSession(scope, store, refreshRequest);
    await session.publishLogin(loginV2('old'));

    await expect(session.refresh()).rejects.toThrow('REFRESH_AMBIGUOUS');
    await expect(session.refresh()).rejects.toThrow('REAUTHENTICATION_REQUIRED');
    await session.publishLogin(loginV2('new-login'));
    await expect(session.refresh()).resolves.toBe('access-after-login');
    expect(session.currentState()).toBe('AUTHENTICATED');
    expect(refreshRequest).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['public constructor', () => new MobilePublicAuthTransportError('NOT_DISPATCHED')],
    ['plain structural object', () => Object.assign(new Error('forged pre-dispatch'), {
      code: 'MOBILE_TRANSPORT_UNAVAILABLE', requestDispatchState: 'NOT_DISPATCHED',
    })],
  ])('treats forged NOT_DISPATCHED provenance from a %s as terminal', async (_label, createError) => {
    let stored = '';
    const store = {
      get: jest.fn(async () => stored || null),
      set: jest.fn(async (_name: string, value: string) => { stored = value; }),
      remove: jest.fn(),
    };
    const transport = createError();
    const refreshRequest = jest.fn(async () => { throw transport; });
    const session = new MemoryAccessSession(scope, store, refreshRequest);
    await session.publishLogin(loginV2('old'));

    await expect(session.refresh()).rejects.toThrow('REFRESH_AMBIGUOUS');
    expect(session.currentState()).toBe('SIGN_IN_REQUIRED');
    expect(session.currentAccessToken()).toBeNull();
    await expect(session.refresh()).rejects.toThrow('REAUTHENTICATION_REQUIRED');
    expect(refreshRequest).toHaveBeenCalledTimes(1);
  });

  it('treats a real refresh HTTP 200 body timeout as terminal ambiguity without leaking body details', async () => {
    jest.useFakeTimers();
    try {
      let stored = '';
      const store = {
        get: jest.fn(async () => stored || null),
        set: jest.fn(async (_name: string, value: string) => { stored = value; }),
        remove: jest.fn(),
      };
      const fetcher = jest.fn(async () => ({
        ok: true,
        status: 200,
        headers: new Headers({ 'x-neryth-mobile-contract-version': '2' }),
        json: () => new Promise<unknown>(() => undefined),
      } as unknown as Response));
      const gateway = new MobilePublicAuthGateway('https://api.neryth.test', fetcher as typeof fetch, 50);
      const session = new MemoryAccessSession(scope, store, (token) => gateway.refresh(token));
      await session.publishLogin(loginV2('old'));

      const refresh = session.refresh();
      const rejection = refresh.catch((error: unknown) => error);
      await jest.advanceTimersByTimeAsync(50);
      const error = await rejection;

      expect(error).toMatchObject({ message: 'REFRESH_AMBIGUOUS' });
      expect(error).not.toBeInstanceOf(MobilePublicAuthTransportError);
      expect(String(error)).not.toContain('refresh-old');
      expect(session.currentState()).toBe('SIGN_IN_REQUIRED');
      await expect(session.refresh()).rejects.toThrow('REAUTHENTICATION_REQUIRED');
      expect(fetcher).toHaveBeenCalledTimes(1);
    } finally {
      jest.useRealTimers();
    }
  });

  it('treats a real refresh response-loss rejection as bounded terminal ambiguity', async () => {
    let stored = '';
    const store = {
      get: jest.fn(async () => stored || null),
      set: jest.fn(async (_name: string, value: string) => { stored = value; }),
      remove: jest.fn(),
    };
    const fetcher = jest.fn(async () => { throw new Error('raw response loss with secret refresh-old'); });
    const gateway = new MobilePublicAuthGateway('https://api.neryth.test', fetcher as typeof fetch);
    const session = new MemoryAccessSession(scope, store, (token) => gateway.refresh(token));
    await session.publishLogin(loginV2('old'));

    const error = await session.refresh().catch((cause: unknown) => cause);
    expect(error).toMatchObject({ message: 'REFRESH_AMBIGUOUS' });
    expect(error).not.toBeInstanceOf(MobilePublicAuthTransportError);
    expect(String(error)).not.toContain('raw response loss');
    expect(String(error)).not.toContain('refresh-old');
    await expect(session.refresh()).rejects.toThrow('REAUTHENTICATION_REQUIRED');
    expect(fetcher).toHaveBeenCalledTimes(1);
  });


  it('keeps access tokens memory-only and stores refresh plus an opaque vault slot under fixed aliases', async () => {
    const secrets = new Map<string, string>();
    const writes: { key: string; value: string; secretClass: string }[] = [];
    const store = {
      get: async (key: string) => secrets.get(key) ?? null,
      set: async (key: string, value: string, secretClass: string) => {
        writes.push({ key, value, secretClass });
        secrets.set(key, value);
      },
      remove: jest.fn(),
    };
    const session = new MemoryAccessSession(null, store as never, async () => refreshV2('rotated'), ACTIVE_REFRESH_TOKEN_KEY);
    await session.publishLogin(loginV2('initial'));
    await persistActiveVaultSlot(store as never, {
      version: 1,
      slot: '10000000-0000-4000-8000-000000000001',
      slots: ['10000000-0000-4000-8000-000000000001'],
    });
    expect(session.currentAccessToken()).toBe('access-initial');
    expect(await loadActiveVaultSlot(store as never)).toEqual({
      version: 2, slot: '10000000-0000-4000-8000-000000000001',
      slots: ['10000000-0000-4000-8000-000000000001'],
      offlineDeny: null,
    });
    expect(writes.find(({ key }) => key === ACTIVE_REFRESH_TOKEN_KEY)).toMatchObject({
      value: 'refresh-initial', secretClass: 'REFRESH_TOKEN',
    });
    expect(JSON.stringify(writes)).not.toContain('access-initial');
    expect(JSON.stringify(writes)).not.toContain(scope.companyId);
    expect(JSON.stringify(writes)).not.toContain(scope.principalId);
  });

  it('retains a bounded opaque slot directory for A to B to A principal recovery without storing scope metadata', async () => {
    const stored = new Map<string, string>();
    const store = {
      get: async (key: string) => stored.get(key) ?? null,
      set: async (key: string, value: string) => { stored.set(key, value); },
      remove: jest.fn(),
    };
    const first = '10000000-0000-4000-8000-000000000001';
    const second = '20000000-0000-4000-8000-000000000002';
    let locator: ActiveVaultSlot = { version: 2, slot: first, slots: [first], offlineDeny: null };
    locator = activateVaultSlot(locator, second);
    locator = activateVaultSlot(locator, first);
    await persistActiveVaultSlot(store as never, locator);
    await expect(loadActiveVaultSlot(store as never)).resolves.toEqual({
      version: 2,
      slot: first,
      slots: [first, second],
      offlineDeny: null,
    });
    const encoded = JSON.stringify([...stored.values()]);
    expect(encoded).not.toContain(scope.companyId);
    expect(encoded).not.toContain(scope.principalId);
    expect(encoded).not.toContain('companyId');
    expect(encoded).not.toContain('principalId');
    expect(encoded).not.toContain('facilityId');
  });

  it('reserves a slot idempotently without changing the active locator or mutating input', async () => {
    const first = '10000000-0000-4000-8000-000000000001';
    const second = '20000000-0000-4000-8000-000000000002';
    const locator: ActiveVaultSlot = {
      version: 2,
      slot: first,
      slots: [first],
      offlineDeny: {
        version: 1,
        reason: 'EXPLICIT_AUTH_REJECTION',
        nonce: '90000000-0000-4000-8000-000000000009',
      },
    };
    const before = structuredClone(locator);

    const reserved = reserveVaultSlot(locator, second);
    expect(reserved).toEqual({ ...locator, slots: [first, second] });
    expect(reserved.slot).toBe(first);
    expect(locator).toEqual(before);
    expect(reserveVaultSlot(reserved, second)).toEqual(reserved);
    expect(() => reserveVaultSlot(locator, 'not-a-uuid')).toThrow('ACTIVE_VAULT_SLOT_INVALID');

    const fullSlots = Array.from({ length: 16 }, (_, index) =>
      `10000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`);
    const fullLocator: ActiveVaultSlot = {
      version: 2,
      slot: fullSlots[0]!,
      slots: fullSlots,
      offlineDeny: locator.offlineDeny,
    };
    const fullBefore = structuredClone(fullLocator);
    await expect(Promise.resolve().then(() => reserveVaultSlot(
      fullLocator,
      '30000000-0000-4000-8000-000000000003',
    ))).rejects.toThrow('ACTIVE_VAULT_SLOT_LIMIT_EXCEEDED');
    expect(fullLocator).toEqual(fullBefore);
  });

  it('migrates a legacy locator and atomically denies offline access without losing opaque vault slots', async () => {
    const first = '10000000-0000-4000-8000-000000000001';
    const stored = new Map<string, string>([[
      'neryth.active-vault-slot.v1',
      JSON.stringify({ version: 1, slot: first, slots: [first] }),
    ]]);
    const store = {
      get: async (key: string) => stored.get(key) ?? null,
      set: async (key: string, value: string) => { stored.set(key, value); },
      remove: jest.fn(),
    };

    const migrated = await loadActiveVaultSlot(store as never);
    expect(migrated).toEqual({ version: 2, slot: first, slots: [first], offlineDeny: null });
    const denied = await denyOfflineVaultAccess(
      store as never,
      migrated,
      'EXPLICIT_AUTH_REJECTION',
      '90000000-0000-4000-8000-000000000009',
    );

    expect(denied).toEqual({
      version: 2,
      slot: null,
      slots: [first],
      offlineDeny: {
        version: 1,
        reason: 'EXPLICIT_AUTH_REJECTION',
        nonce: '90000000-0000-4000-8000-000000000009',
      },
    });
    expect(JSON.stringify(denied)).not.toContain(scope.companyId);
    expect(JSON.stringify(denied)).not.toContain(scope.principalId);
    expect(store.remove).not.toHaveBeenCalled();

    await expect(clearOfflineDenyAndActivateVaultSlot(store as never, denied, first)).resolves.toEqual({
      version: 2,
      slot: first,
      slots: [first],
      offlineDeny: null,
    });
  });

  it.each([
    JSON.stringify({ version: 3, slot: null, slots: [], offlineDeny: null }),
    JSON.stringify({ version: 2, slot: null, slots: [], offlineDeny: { version: 1, reason: 'raw backend error', nonce: 'x' } }),
    JSON.stringify({ version: 2, slot: null, slots: [], offlineDeny: null, companyId: scope.companyId }),
  ])('fails closed for malformed or unknown locator payload %s', async (encoded) => {
    const store = {
      get: async () => encoded,
      set: jest.fn(),
      remove: jest.fn(),
    };
    await expect(loadActiveVaultSlot(store as never)).rejects.toThrow('ACTIVE_VAULT_SLOT_INVALID');
    expect(store.set).not.toHaveBeenCalled();
  });

  it('fails closed when the atomic locator write cannot be confirmed', async () => {
    const first = '10000000-0000-4000-8000-000000000001';
    const store = {
      get: async () => JSON.stringify({ version: 2, slot: first, slots: [first], offlineDeny: null }),
      set: jest.fn(async () => undefined),
      remove: jest.fn(),
    };
    await expect(denyOfflineVaultAccess(
      store as never,
      { version: 2, slot: first, slots: [first], offlineDeny: null },
      'EXPLICIT_AUTH_REJECTION',
      '90000000-0000-4000-8000-000000000009',
    )).rejects.toThrow('ACTIVE_VAULT_SLOT_COMMIT_FAILED');
  });

  it('fails closed when a legacy locator cannot be atomically migrated', async () => {
    const first = '10000000-0000-4000-8000-000000000001';
    const legacy = JSON.stringify({ version: 1, slot: first, slots: [first] });
    const store = {
      get: async () => legacy,
      set: jest.fn(async () => { throw new Error('SECURE_STORE_WRITE_FAILED'); }),
      remove: jest.fn(),
    };

    await expect(loadActiveVaultSlot(store as never)).rejects.toThrow('ACTIVE_VAULT_SLOT_INVALID');
    expect(store.set).toHaveBeenCalledTimes(1);
    expect(store.remove).not.toHaveBeenCalled();
  });

  it('single-flights 100 parallel unauthorized responses and never retries an old token', async () => {
    let stored = 'refresh-old';
    const store = {
      get: jest.fn(async () => stored), set: jest.fn(async (_key, value) => { stored = value; }), remove: jest.fn(),
    };
    const refresh = jest.fn(async () => refreshV2('new'));
    const session = new MemoryAccessSession(scope, store, refresh);
    await session.publishLogin(loginV2('old'));
    const replacements = await Promise.all(Array.from({ length: 100 }, () => session.accessTokenAfterUnauthorized('access-old')));
    expect(new Set(replacements)).toEqual(new Set(['access-new']));
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(stored).toBe('refresh-new');
  });

  it('requires sign-in on response loss and preserves secrets/vault data', async () => {
    const store = { get: jest.fn(async () => 'refresh-old'), set: jest.fn(), remove: jest.fn() };
    const refreshRequest = jest.fn(async () => { throw new Error('connection reset after response'); });
    const session = new MemoryAccessSession(scope, store, refreshRequest);
    await session.publishLogin(loginV2('old'));
    await expect(session.refresh()).rejects.toThrow('REFRESH_AMBIGUOUS');
    expect(session.currentState()).toBe('SIGN_IN_REQUIRED');
    expect(session.currentAccessToken()).toBeNull();
    expect(session.currentAccountAccess()).toBeNull();
    expect(session.currentAccountAccessRevision()).toBeNull();
    expect(store.remove).not.toHaveBeenCalled();
    await expect(session.refresh()).rejects.toThrow('REAUTHENTICATION_REQUIRED');
    expect(refreshRequest).toHaveBeenCalledTimes(1);
    expect(store.get).toHaveBeenCalledTimes(1);
  });

  it('commits the rotated refresh token before publishing access', async () => {
    const events: string[] = [];
    const store = {
      get: async () => 'refresh-old',
      set: async (_key: string, value: string) => { events.push(`store:${value}`); },
      remove: jest.fn(),
    };
    const session = new MemoryAccessSession(scope, store, async () => refreshV2('new'));
    await session.publishLogin(loginV2('old'));
    events.length = 0;
    await session.refresh();
    events.push(`publish:${session.currentAccessToken()}`);
    expect(events).toEqual(['store:refresh-new', 'publish:access-new']);
  });

  it('keeps a newer login when an older logout finishes late', async () => {
    const store = { get: jest.fn(), set: jest.fn(), remove: jest.fn() };
    const session = new MemoryAccessSession(scope, store, jest.fn());
    await session.publishLogin(loginV2('old'));
    const oldGeneration = session.captureGeneration();
    await session.publishLogin(loginV2('new'));
    await expect(session.logoutIfGeneration(oldGeneration)).resolves.toBe(false);
    expect(session.currentAccessToken()).toBe('access-new');
  });

  it('does not let a stale refresh read or send credentials during a newer login generation', async () => {
    let releaseRefresh!: () => void;
    const refreshWait = new Promise<void>((resolve) => { releaseRefresh = resolve; });
    const store = { get: jest.fn(async () => 'refresh-old'), set: jest.fn(), remove: jest.fn() };
    const refreshRequest = jest.fn(async () => {
      await refreshWait;
      throw new Error('old refresh failed');
    });
    const session = new MemoryAccessSession(scope, store, refreshRequest);
    await session.publishLogin(loginV2('old'));
    const staleRefresh = session.refresh();
    await session.publishLogin(loginV2('new'));
    releaseRefresh();
    await expect(staleRefresh).rejects.toThrow();
    expect(refreshRequest).not.toHaveBeenCalled();
    expect(session.currentAccessToken()).toBe('access-new');
    expect(session.currentState()).toBe('AUTHENTICATED');
  });

  it('does not let a stale serialized logout removal delete a newer login refresh token', async () => {
    let releaseLogoutName!: () => void;
    const logoutNameGate = new Promise<void>((resolve) => { releaseLogoutName = resolve; });
    const originalDigest = Crypto.digestStringAsync;
    const digest = jest.spyOn(Crypto, 'digestStringAsync')
      .mockImplementationOnce(async (...args: Parameters<typeof Crypto.digestStringAsync>) => {
        await logoutNameGate;
        return originalDigest(...args);
      });
    let stored = 'refresh-old';
    const store = {
      get: jest.fn(async () => stored),
      set: jest.fn(async (_name: string, value: string) => { stored = value; }),
      remove: jest.fn(async () => { stored = ''; }),
    };
    const session = new MemoryAccessSession(scope, store, jest.fn());
    await session.publishLogin(loginV2('old'));
    const generation = session.captureGeneration();
    const staleLogout = session.logoutIfGeneration(generation);
    await Promise.resolve();
    await session.publishLogin(loginV2('new'));
    releaseLogoutName();
    await expect(staleLogout).resolves.toBe(false);
    expect(stored).toBe('refresh-new');
    expect(store.remove).not.toHaveBeenCalled();
    expect(session.currentAccessToken()).toBe('access-new');
    digest.mockRestore();
  });

  it('relinquishes an old logout claim when a new login starts during native token removal', async () => {
    let releaseRemove!: () => void;
    const removeGate = new Promise<void>((resolve) => { releaseRemove = resolve; });
    let removeStarted!: () => void;
    const removeStart = new Promise<void>((resolve) => { removeStarted = resolve; });
    let stored = 'refresh-old';
    const store = {
      get: jest.fn(async () => stored),
      set: jest.fn(async (_name: string, value: string) => { stored = value; }),
      remove: jest.fn(async () => {
        removeStarted();
        await removeGate;
        stored = '';
      }),
    };
    const session = new MemoryAccessSession(scope, store, jest.fn());
    await session.publishLogin(loginV2('old'));
    const oldGeneration = session.captureGeneration();
    const staleLogout = session.logoutIfGeneration(oldGeneration);
    await removeStart;
    const newLogin = session.publishLogin(loginV2('new'));
    releaseRemove();
    await expect(staleLogout).resolves.toBe(false);
    await newLogin;
    expect(stored).toBe('refresh-new');
    expect(session.currentAccessToken()).toBe('access-new');
    expect(session.currentState()).toBe('AUTHENTICATED');
  });

  it('never destroys or locks a new login that starts while coordinated token removal is in flight', async () => {
    let releaseRemove!: () => void;
    const removeGate = new Promise<void>((resolve) => { releaseRemove = resolve; });
    let removeStarted!: () => void;
    const removeStart = new Promise<void>((resolve) => { removeStarted = resolve; });
    const database = {
      execAsync: async () => undefined, runAsync: async () => ({ changes: 1, lastInsertRowId: 0 }),
      getFirstAsync: async () => null, getAllAsync: async () => [],
      withExclusiveTransactionAsync: async (task: (db: SqlDatabase) => Promise<void>) => task(database as SqlDatabase),
      closeAsync: async () => undefined,
    } as SqlDatabase;
    const store = {
      get: jest.fn(), set: jest.fn(),
      remove: jest.fn(async () => { removeStarted(); await removeGate; }),
    };
    const session = new MemoryAccessSession(scope, store, jest.fn());
    await session.publishLogin(loginV2('old'));
    const signingKey = { destroy: jest.fn() };
    const clearQueryScope = jest.fn();
    const lockVault = jest.fn();
    const coordinator = new MobileLogoutCoordinator({
      ...scope, database, session, signingKey: signingKey as never,
      serverLogout: jest.fn(), clearQueryScope, lockVault, evidenceLifecycle: evidenceLifecycle(),
    });
    const staleLogout = coordinator.logout();
    await removeStart;
    const newLogin = session.publishLogin(loginV2('new'));
    releaseRemove();
    await expect(staleLogout).resolves.toMatchObject({
      localClosed: false, errorCode: 'SESSION_GENERATION_CHANGED',
    });
    await newLogin;
    expect(session.currentAccessToken()).toBe('access-new');
    expect(signingKey.destroy).not.toHaveBeenCalled();
    expect(clearQueryScope).not.toHaveBeenCalled();
    expect(lockVault).not.toHaveBeenCalled();
  });

  it('logs out locally when server revoke is unconfirmed and preserves the pending queue', async () => {
    const runs: { sql: string; params: unknown[] }[] = [];
    const database: SqlDatabase = {
      execAsync: async () => undefined,
      runAsync: async (sql, ...params) => { runs.push({ sql, params }); return { changes: 1, lastInsertRowId: 0 }; },
      getFirstAsync: async () => null,
      getAllAsync: async () => [],
      withExclusiveTransactionAsync: async (task) => task(database),
      closeAsync: async () => undefined,
    };
    const store = { get: jest.fn(), set: jest.fn(), remove: jest.fn() };
    const session = new MemoryAccessSession(scope, store, jest.fn());
    await session.publishLogin(loginV2('old'));
    const signingKey = { destroy: jest.fn() };
    const lockVault = jest.fn();
    const clearQueryScope = jest.fn();
    const pendingEvidenceLifecycle = evidenceLifecycle();
    const coordinator = new MobileLogoutCoordinator({
      ...scope, database, session, signingKey: signingKey as never,
      serverLogout: async () => { throw new Error('offline'); }, lockVault, clearQueryScope,
      evidenceLifecycle: pendingEvidenceLifecycle,
    });
    await expect(coordinator.logout()).resolves.toMatchObject({
      serverConfirmed: false, serverUnconfirmed: true,
      localClosed: true, pendingPreserved: true, errorCode: 'SERVER_LOGOUT_UNCONFIRMED',
      steps: { server: { status: 'REJECTED', errorCode: 'SERVER_LOGOUT_UNCONFIRMED' } },
    });
    expect(session.currentAccessToken()).toBeNull();
    expect(signingKey.destroy).toHaveBeenCalledTimes(1);
    expect(clearQueryScope).toHaveBeenCalledTimes(1);
    expect(lockVault).toHaveBeenCalledTimes(1);
    expect(runs.some(({ sql }) => sql.includes("state='FROZEN'"))).toBe(true);
    expect(runs.some(({ sql }) => sql.includes("LOGOUT_PENDING_PRESERVED"))).toBe(true);
    expect(pendingEvidenceLifecycle.prepareForCredentialPurge).toHaveBeenCalledWith('LOGOUT', expect.any(Function));
    expect(store.remove).toHaveBeenCalledTimes(1);
  });

  it('still locks the vault when query cleanup fails during logout', async () => {
    const database = {
      execAsync: async () => undefined, runAsync: async () => ({ changes: 1, lastInsertRowId: 0 }),
      getFirstAsync: async () => null, getAllAsync: async () => [],
      withExclusiveTransactionAsync: async (task: (db: SqlDatabase) => Promise<void>) => task(database as SqlDatabase),
      closeAsync: async () => undefined,
    } as SqlDatabase;
    const session = new MemoryAccessSession(scope, { get: jest.fn(), set: jest.fn(), remove: jest.fn() }, jest.fn());
    await session.publishLogin(loginV2('old'));
    const lockVault = jest.fn();
    const coordinator = new MobileLogoutCoordinator({
      ...scope, database, session, signingKey: { destroy: jest.fn() } as never,
      serverLogout: jest.fn(), clearQueryScope: async () => { throw new Error('query cache failed'); }, lockVault, evidenceLifecycle: evidenceLifecycle(),
    });
    await expect(coordinator.logout()).resolves.toMatchObject({
      serverConfirmed: true, serverUnconfirmed: false,
      localClosed: false, pendingPreserved: true, errorCode: 'QUERY_SCOPE_CLEAR_FAILED',
    });
    expect(lockVault).toHaveBeenCalledTimes(1);
    expect(session.currentAccessToken()).toBeNull();
  });

  it('closes local state before a hanging server revoke reaches its timeout', async () => {
    let releaseServer!: () => void;
    const hangingServer = new Promise<void>((resolve) => { releaseServer = resolve; });
    const database = {
      execAsync: async () => undefined, runAsync: async () => ({ changes: 1, lastInsertRowId: 0 }),
      getFirstAsync: async () => null, getAllAsync: async () => [],
      withExclusiveTransactionAsync: async (task: (db: SqlDatabase) => Promise<void>) => task(database as SqlDatabase),
      closeAsync: async () => undefined,
    } as SqlDatabase;
    const session = new MemoryAccessSession(scope, { get: jest.fn(), set: jest.fn(), remove: jest.fn() }, jest.fn());
    await session.publishLogin(loginV2('old'));
    const lockVault = jest.fn();
    const coordinator = new MobileLogoutCoordinator({
      ...scope, database, session, signingKey: { destroy: jest.fn() } as never,
      serverLogout: () => hangingServer, clearQueryScope: jest.fn(), lockVault, evidenceLifecycle: evidenceLifecycle(),
    });
    const result = coordinator.logout();
    await new Promise((resolve) => setTimeout(resolve, 0));
    const closedBeforeNetwork = lockVault.mock.calls.length === 1 && session.currentAccessToken() === null;
    releaseServer();
    await result;
    expect(closedBeforeNetwork).toBe(true);
  });

  it('bounds a never-returning server revoke and reports the timeout truthfully', async () => {
    const database = {
      execAsync: async () => undefined, runAsync: async () => ({ changes: 1, lastInsertRowId: 0 }),
      getFirstAsync: async () => null, getAllAsync: async () => [],
      withExclusiveTransactionAsync: async (task: (db: SqlDatabase) => Promise<void>) => task(database as SqlDatabase),
      closeAsync: async () => undefined,
    } as SqlDatabase;
    const session = new MemoryAccessSession(scope, { get: jest.fn(), set: jest.fn(), remove: jest.fn() }, jest.fn());
    await session.publishLogin(loginV2('old'));
    const lockVault = jest.fn();
    const coordinator = new MobileLogoutCoordinator({
      ...scope, database, session, signingKey: { destroy: jest.fn() } as never,
      serverLogout: () => new Promise(() => undefined), clearQueryScope: jest.fn(), lockVault,
      evidenceLifecycle: evidenceLifecycle(),
      serverLogoutTimeoutMs: 5,
    });
    await expect(coordinator.logout()).resolves.toMatchObject({
      serverConfirmed: false, serverUnconfirmed: true,
      localClosed: true, pendingPreserved: true, errorCode: 'SERVER_LOGOUT_TIMEOUT',
      steps: { server: { status: 'TIMED_OUT', errorCode: 'SERVER_LOGOUT_TIMEOUT' } },
    });
    expect(lockVault).toHaveBeenCalledTimes(1);
  });

  it('reports local close failure while still clearing access, signing and refresh secrets', async () => {
    const database = {
      execAsync: async () => undefined, runAsync: async () => ({ changes: 1, lastInsertRowId: 0 }),
      getFirstAsync: async () => null, getAllAsync: async () => [],
      withExclusiveTransactionAsync: async (task: (db: SqlDatabase) => Promise<void>) => task(database as SqlDatabase),
      closeAsync: async () => undefined,
    } as SqlDatabase;
    const store = { get: jest.fn(), set: jest.fn(), remove: jest.fn() };
    const session = new MemoryAccessSession(scope, store, jest.fn());
    await session.publishLogin(loginV2('old'));
    const signingKey = { destroy: jest.fn() };
    const coordinator = new MobileLogoutCoordinator({
      ...scope, database, session, signingKey: signingKey as never, serverLogout: jest.fn(),
      clearQueryScope: jest.fn(), lockVault: async () => { throw new Error('native handle alive'); }, evidenceLifecycle: evidenceLifecycle(),
    });
    await expect(coordinator.logout()).resolves.toMatchObject({ localClosed: false, errorCode: 'VAULT_LOCK_FAILED' });
    expect(session.currentAccessToken()).toBeNull();
    expect(store.remove).toHaveBeenCalledTimes(1);
    expect(signingKey.destroy).toHaveBeenCalledTimes(1);
  });
});
