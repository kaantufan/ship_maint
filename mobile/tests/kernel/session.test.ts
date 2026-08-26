import { MemoryAccessSession } from '@/auth/session';
import { MobileLogoutCoordinator } from '@/auth/logoutCoordinator';
import type { SqlDatabase } from '@/db/types';
import * as Crypto from 'expo-crypto';
import {
  ACTIVE_REFRESH_TOKEN_KEY,
  activateVaultSlot,
  loadActiveVaultSlot,
  persistActiveVaultSlot,
  type ActiveVaultSlot,
} from '@/runtime/sessionLocator';

const scope = {
  companyId: '00000000-0000-4000-8000-000000000001',
  principalId: '00000000-0000-4000-8000-000000000002',
};
const tokens = (suffix: string) => ({ accessToken: `access-${suffix}`, refreshToken: `refresh-${suffix}`, tokenType: 'Bearer', expiresInSeconds: 900 });
const evidenceLifecycle = () => ({
  prepareForCredentialPurge: jest.fn(async () => ({ keyPurged: false, pendingPreserved: true })),
});

describe('mobile token session', () => {
  it('publishes the shared token subset from a strict full-login response', async () => {
    let stored = '';
    const store = {
      get: jest.fn(async () => stored || null),
      set: jest.fn(async (_key: string, value: string) => { stored = value; }),
      remove: jest.fn(),
    };
    const session = new MemoryAccessSession(scope, store, jest.fn());
    await session.publishLogin({
      ...tokens('full-login'),
      deviceId: '00000000-0000-4000-8000-000000000003',
      deviceSessionId: '00000000-0000-4000-8000-000000000004',
      integrityVerification: 'METADATA_ONLY',
    });
    expect(session.currentAccessToken()).toBe('access-full-login');
    expect(stored).toBe('refresh-full-login');
  });

  it('keeps refresh strict when a login-shaped response appears on the refresh boundary', async () => {
    const store = {
      get: jest.fn(async () => 'refresh-old'),
      set: jest.fn(),
      remove: jest.fn(),
    };
    const session = new MemoryAccessSession(scope, store, async () => ({
      ...tokens('wrong-boundary'),
      deviceId: '00000000-0000-4000-8000-000000000003',
      deviceSessionId: '00000000-0000-4000-8000-000000000004',
      integrityVerification: 'METADATA_ONLY',
    }));
    await session.publishLogin(tokens('old'));
    await expect(session.refresh()).rejects.toThrow();
    expect(session.currentState()).toBe('SIGN_IN_REQUIRED');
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
    const session = new MemoryAccessSession(null, store as never, async () => tokens('rotated'), ACTIVE_REFRESH_TOKEN_KEY);
    await session.publishLogin(tokens('initial'));
    await persistActiveVaultSlot(store as never, {
      version: 1,
      slot: '10000000-0000-4000-8000-000000000001',
      slots: ['10000000-0000-4000-8000-000000000001'],
    });
    expect(session.currentAccessToken()).toBe('access-initial');
    expect(await loadActiveVaultSlot(store as never)).toEqual({
      version: 1, slot: '10000000-0000-4000-8000-000000000001',
      slots: ['10000000-0000-4000-8000-000000000001'],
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
    let locator: ActiveVaultSlot = { version: 1, slot: first, slots: [first] };
    locator = activateVaultSlot(locator, second);
    locator = activateVaultSlot(locator, first);
    await persistActiveVaultSlot(store as never, locator);
    await expect(loadActiveVaultSlot(store as never)).resolves.toEqual({
      version: 1,
      slot: first,
      slots: [first, second],
    });
    const encoded = JSON.stringify([...stored.values()]);
    expect(encoded).not.toContain(scope.companyId);
    expect(encoded).not.toContain(scope.principalId);
    expect(encoded).not.toContain('companyId');
    expect(encoded).not.toContain('principalId');
    expect(encoded).not.toContain('facilityId');
  });

  it('single-flights 100 parallel unauthorized responses and never retries an old token', async () => {
    let stored = 'refresh-old';
    const store = {
      get: jest.fn(async () => stored), set: jest.fn(async (_key, value) => { stored = value; }), remove: jest.fn(),
    };
    const refresh = jest.fn(async () => tokens('new'));
    const session = new MemoryAccessSession(scope, store, refresh);
    await session.publishLogin(tokens('old'));
    const replacements = await Promise.all(Array.from({ length: 100 }, () => session.accessTokenAfterUnauthorized('access-old')));
    expect(new Set(replacements)).toEqual(new Set(['access-new']));
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(stored).toBe('refresh-new');
  });

  it('requires sign-in on response loss and preserves secrets/vault data', async () => {
    const store = { get: jest.fn(async () => 'refresh-old'), set: jest.fn(), remove: jest.fn() };
    const session = new MemoryAccessSession(scope, store, async () => { throw new Error('connection reset after response'); });
    await session.publishLogin(tokens('old'));
    await expect(session.refresh()).rejects.toThrow('REFRESH_AMBIGUOUS');
    expect(session.currentState()).toBe('SIGN_IN_REQUIRED');
    expect(session.currentAccessToken()).toBeNull();
    expect(store.remove).not.toHaveBeenCalled();
  });

  it('commits the rotated refresh token before publishing access', async () => {
    const events: string[] = [];
    const store = {
      get: async () => 'refresh-old',
      set: async (_key: string, value: string) => { events.push(`store:${value}`); },
      remove: jest.fn(),
    };
    const session = new MemoryAccessSession(scope, store, async () => tokens('new'));
    await session.publishLogin(tokens('old'));
    events.length = 0;
    await session.refresh();
    events.push(`publish:${session.currentAccessToken()}`);
    expect(events).toEqual(['store:refresh-new', 'publish:access-new']);
  });

  it('keeps a newer login when an older logout finishes late', async () => {
    const store = { get: jest.fn(), set: jest.fn(), remove: jest.fn() };
    const session = new MemoryAccessSession(scope, store, jest.fn());
    await session.publishLogin(tokens('old'));
    const oldGeneration = session.captureGeneration();
    await session.publishLogin(tokens('new'));
    await expect(session.logoutIfGeneration(oldGeneration)).resolves.toBe(false);
    expect(session.currentAccessToken()).toBe('access-new');
  });

  it('does not let a stale refresh failure erase a newer login generation', async () => {
    let releaseRefresh!: () => void;
    const refreshWait = new Promise<void>((resolve) => { releaseRefresh = resolve; });
    const store = { get: jest.fn(async () => 'refresh-old'), set: jest.fn(), remove: jest.fn() };
    const session = new MemoryAccessSession(scope, store, async () => {
      await refreshWait;
      throw new Error('old refresh failed');
    });
    await session.publishLogin(tokens('old'));
    const staleRefresh = session.refresh();
    await session.publishLogin(tokens('new'));
    releaseRefresh();
    await expect(staleRefresh).rejects.toThrow('REFRESH_AMBIGUOUS');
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
    await session.publishLogin(tokens('old'));
    const generation = session.captureGeneration();
    const staleLogout = session.logoutIfGeneration(generation);
    await Promise.resolve();
    await session.publishLogin(tokens('new'));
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
    await session.publishLogin(tokens('old'));
    const oldGeneration = session.captureGeneration();
    const staleLogout = session.logoutIfGeneration(oldGeneration);
    await removeStart;
    const newLogin = session.publishLogin(tokens('new'));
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
    await session.publishLogin(tokens('old'));
    const signingKey = { destroy: jest.fn() };
    const clearQueryScope = jest.fn();
    const lockVault = jest.fn();
    const coordinator = new MobileLogoutCoordinator({
      ...scope, database, session, signingKey: signingKey as never,
      serverLogout: jest.fn(), clearQueryScope, lockVault, evidenceLifecycle: evidenceLifecycle(),
    });
    const staleLogout = coordinator.logout();
    await removeStart;
    const newLogin = session.publishLogin(tokens('new'));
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
    await session.publishLogin(tokens('old'));
    const signingKey = { destroy: jest.fn() };
    const lockVault = jest.fn();
    const clearQueryScope = jest.fn();
    const pendingEvidenceLifecycle = evidenceLifecycle();
    const coordinator = new MobileLogoutCoordinator({
      ...scope, database, session, signingKey: signingKey as never,
      serverLogout: async () => { throw new Error('offline'); }, lockVault, clearQueryScope,
      evidenceLifecycle: pendingEvidenceLifecycle,
    });
    await expect(coordinator.logout()).resolves.toEqual({
      serverRevoked: false, localClosed: true, pendingPreserved: true, errorCode: 'SERVER_LOGOUT_UNCONFIRMED',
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
    await session.publishLogin(tokens('old'));
    const lockVault = jest.fn();
    const coordinator = new MobileLogoutCoordinator({
      ...scope, database, session, signingKey: { destroy: jest.fn() } as never,
      serverLogout: jest.fn(), clearQueryScope: async () => { throw new Error('query cache failed'); }, lockVault, evidenceLifecycle: evidenceLifecycle(),
    });
    await expect(coordinator.logout()).resolves.toMatchObject({
      serverRevoked: true, localClosed: false, pendingPreserved: true, errorCode: 'QUERY_SCOPE_CLEAR_FAILED',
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
    await session.publishLogin(tokens('old'));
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
    await session.publishLogin(tokens('old'));
    const lockVault = jest.fn();
    const coordinator = new MobileLogoutCoordinator({
      ...scope, database, session, signingKey: { destroy: jest.fn() } as never,
      serverLogout: () => new Promise(() => undefined), clearQueryScope: jest.fn(), lockVault,
      evidenceLifecycle: evidenceLifecycle(),
      serverLogoutTimeoutMs: 5,
    });
    await expect(coordinator.logout()).resolves.toEqual({
      serverRevoked: false, localClosed: true, pendingPreserved: true, errorCode: 'SERVER_LOGOUT_TIMEOUT',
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
    await session.publishLogin(tokens('old'));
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
