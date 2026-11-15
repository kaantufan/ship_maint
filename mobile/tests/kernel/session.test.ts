import {
  ActiveRefreshCredentialCoordinator,
  MemoryAccessSession,
  type ActiveRefreshCredentialFence,
  type ActiveRefreshCredentialPublication,
} from '@/auth/session';
import { MobileLogoutCoordinator } from '@/auth/logoutCoordinator';
import type { SqlDatabase } from '@/db/types';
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
import { MobileApiError, MobileTransportError } from '@/api/client';
import {
  MobilePublicAuthGateway,
  MobilePublicAuthTransportError,
  isRetryablePreDispatchTransportError,
} from '@/runtime/authGateway';
import * as SecureStore from '@/security/secureStore';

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

function createSessionStore(initial: string | null = null) {
  let stored = initial;
  return {
    get: jest.fn(async () => stored),
    set: jest.fn(async (_key: string, value: string) => { stored = value; }),
    remove: jest.fn(async () => { stored = null; }),
    read: () => stored,
  };
}

describe('mobile token session', () => {
  it('publishes a read-only v2 session while keeping account authority memory-only', async () => {
    const writes: { key: string; value: string }[] = [];
    let stored: string | null = null;
    const store = {
      get: jest.fn(async () => stored),
      set: jest.fn(async (key: string, value: string) => { writes.push({ key, value }); stored = value; }),
      remove: jest.fn(async () => { stored = null; }),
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

  it('fences a blocked A publish before B can publish on the shared coordinator', async () => {
    let stored: string | null = null;
    let releaseASet!: () => void;
    let aSetStarted!: () => void;
    const aSetStart = new Promise<void>((resolve) => { aSetStarted = resolve; });
    const aSetGate = new Promise<void>((resolve) => { releaseASet = resolve; });
    const store = {
      get: jest.fn(async () => stored),
      set: jest.fn(async (_key: string, value: string) => {
        if (value === 'refresh-a') {
          aSetStarted();
          await aSetGate;
        }
        stored = value;
      }),
      remove: jest.fn(async () => { stored = null; }),
    };
    const coordinator = new ActiveRefreshCredentialCoordinator();
    const sessionA = new MemoryAccessSession(scope, store, jest.fn(), undefined, coordinator);
    const sessionB = new MemoryAccessSession(scope, store, jest.fn(), undefined, coordinator);

    const publishA = sessionA.publishLogin(loginV2('a'));
    await aSetStart;
    const publishB = sessionB.publishLogin(loginV2('b'));
    releaseASet();

    await expect(publishA).rejects.toThrow('REFRESH_TOKEN_COMMIT_FAILED');
    await expect(publishB).resolves.toBeUndefined();
    expect(stored).toBe('refresh-b');
    expect(sessionA.currentState()).toBe('SIGN_IN_REQUIRED');
    expect(sessionB.currentAccessToken()).toBe('access-b');
  });

  it('binds a login publication to its pre-name fence so delayed A cannot overwrite B', async () => {
    let stored: string | null = null;
    let releaseADigest!: () => void;
    let aDigestStarted!: () => void;
    const aDigestGate = new Promise<void>((resolve) => { releaseADigest = resolve; });
    const aDigestStart = new Promise<void>((resolve) => { aDigestStarted = resolve; });
    let digestCalls = 0;
    const scopedName = jest.spyOn(SecureStore, 'scopedSecretName').mockImplementation(async () => {
      digestCalls += 1;
      if (digestCalls === 1) {
        aDigestStarted();
        await aDigestGate;
      }
      return 'ab'.repeat(32);
    });
    const store = {
      get: jest.fn(async () => stored),
      set: jest.fn(async (_key: string, value: string) => { stored = value; }),
      remove: jest.fn(async () => { stored = null; }),
    };
    const coordinator = new ActiveRefreshCredentialCoordinator();
    const sessionA = new MemoryAccessSession(scope, store, jest.fn(), undefined, coordinator);
    const sessionB = new MemoryAccessSession(scope, store, jest.fn(), undefined, coordinator);

    try {
      const publishA = sessionA.publishLogin(loginV2('a'));
      await aDigestStart;
      await expect(sessionB.publishLogin(loginV2('b'))).resolves.toBeUndefined();
      expect(stored).toBe('refresh-b');
      expect(sessionB.currentAccessToken()).toBe('access-b');

      releaseADigest();
      await expect(publishA).rejects.toThrow('REFRESH_TOKEN_COMMIT_FAILED');
      expect(store.set).toHaveBeenCalledTimes(1);
      expect(store.set).toHaveBeenCalledWith(
        expect.any(String), 'refresh-b', 'REFRESH_TOKEN',
      );
      expect(store.remove).not.toHaveBeenCalled();
      expect(stored).toBe('refresh-b');
      expect(sessionA.currentAccessToken()).toBeNull();
      expect(sessionB.currentAccessToken()).toBe('access-b');
      expect(coordinator.pendingFlights()).toEqual([]);
    } finally {
      releaseADigest();
      scopedName.mockRestore();
    }
  });

  it('does not let an old owner logout remove a newer owner publication', async () => {
    const store = createSessionStore();
    const coordinator = new ActiveRefreshCredentialCoordinator();
    const sessionA = new MemoryAccessSession(scope, store, jest.fn(), undefined, coordinator);
    const sessionB = new MemoryAccessSession(scope, store, jest.fn(), undefined, coordinator);
    await sessionA.publishLogin(loginV2('a'));
    await sessionB.publishLogin(loginV2('b'));

    await expect(sessionA.logoutIfGeneration(sessionA.captureGeneration())).resolves.toBe(false);
    expect(store.read()).toBe('refresh-b');
    expect(sessionB.currentAccessToken()).toBe('access-b');
  });

  it('fences a blocked A refresh rotation and lets B publish after stale cleanup', async () => {
    let stored: string | null = null;
    let releaseRotation!: () => void;
    let rotationStarted!: () => void;
    const rotationStart = new Promise<void>((resolve) => { rotationStarted = resolve; });
    const rotationGate = new Promise<void>((resolve) => { releaseRotation = resolve; });
    const store = {
      get: jest.fn(async () => stored),
      set: jest.fn(async (_key: string, value: string) => {
        if (value === 'refresh-a-rotated') {
          rotationStarted();
          await rotationGate;
        }
        stored = value;
      }),
      remove: jest.fn(async () => { stored = null; }),
    };
    const coordinator = new ActiveRefreshCredentialCoordinator();
    const refreshA = jest.fn(async () => refreshV2('a-rotated'));
    const sessionA = new MemoryAccessSession(scope, store, refreshA, undefined, coordinator);
    const sessionB = new MemoryAccessSession(scope, store, jest.fn(), undefined, coordinator);
    await sessionA.publishLogin(loginV2('a'));

    const refresh = sessionA.refresh();
    await rotationStart;
    const publishB = sessionB.publishLogin(loginV2('b'));
    releaseRotation();

    await expect(refresh).rejects.toThrow('SESSION_GENERATION_CHANGED');
    await expect(publishB).resolves.toBeUndefined();
    expect(stored).toBe('refresh-b');
    expect(sessionB.currentAccessToken()).toBe('access-b');
    expect(refreshA).toHaveBeenCalledWith('refresh-a');
  });

  it('enforces lifecycle guards before and after durable publication', async () => {
    const preStore = createSessionStore();
    const preSession = new MemoryAccessSession(scope, preStore, jest.fn());
    await expect(preSession.publishLogin(loginV2('pre-stale'), () => false))
      .rejects.toThrow('REFRESH_TOKEN_COMMIT_FAILED');
    expect(preStore.set).not.toHaveBeenCalled();

    const postStore = createSessionStore();
    let guardCalls = 0;
    const postSession = new MemoryAccessSession(scope, postStore, jest.fn());
    await expect(postSession.publishLogin(loginV2('post-stale'), () => ++guardCalls < 3))
      .rejects.toThrow('REFRESH_TOKEN_COMMIT_FAILED');
    expect(postStore.remove).toHaveBeenCalledTimes(1);
    expect(postStore.read()).toBeNull();
    expect(postSession.currentState()).toBe('SIGN_IN_REQUIRED');
  });

  it('cleans a login fenced by require-sign-in at the final durable readback', async () => {
    let stored: string | null = null;
    let fenceAtReadback = true;
    let session!: MemoryAccessSession;
    const store = {
      get: jest.fn(() => {
        const read = Promise.resolve(stored);
        if (fenceAtReadback && stored === 'refresh-final-gap') {
          fenceAtReadback = false;
          void read.then(() => { session.requireSignIn(); });
        }
        return read;
      }),
      set: jest.fn(async (_key: string, value: string) => { stored = value; }),
      remove: jest.fn(async () => { stored = null; }),
    };
    const coordinator = new ActiveRefreshCredentialCoordinator();
    session = new MemoryAccessSession(scope, store, jest.fn(), undefined, coordinator);
    const sessionB = new MemoryAccessSession(scope, store, jest.fn(), undefined, coordinator);

    await expect(session.publishLogin(loginV2('final-gap')))
      .rejects.toThrow('REFRESH_TOKEN_COMMIT_FAILED');
    expect(store.remove).toHaveBeenCalledTimes(1);
    expect(stored).toBeNull();
    expect(session.currentAccessToken()).toBeNull();
    expect(session.currentState()).toBe('SIGN_IN_REQUIRED');
    await expect(sessionB.publishLogin(loginV2('after-final-gap'))).resolves.toBeUndefined();
    expect(stored).toBe('refresh-after-final-gap');
    expect(sessionB.currentAccessToken()).toBe('access-after-final-gap');
  });

  it('finishes owner-safe cleanup before rejecting a post-publication stale login', async () => {
    let stored: string | null = null;
    let releaseRemove!: () => void;
    let removeStarted!: () => void;
    const removeGate = new Promise<void>((resolve) => { releaseRemove = resolve; });
    const removeStart = new Promise<void>((resolve) => { removeStarted = resolve; });
    const store = {
      get: jest.fn(async () => stored),
      set: jest.fn(async (_key: string, value: string) => { stored = value; }),
      remove: jest.fn(async () => {
        removeStarted();
        await removeGate;
        stored = null;
      }),
    };
    const coordinator = new ActiveRefreshCredentialCoordinator(ACTIVE_REFRESH_TOKEN_KEY);
    const sessionA = new MemoryAccessSession(
      null, store, jest.fn(), ACTIVE_REFRESH_TOKEN_KEY, coordinator,
    );
    const sessionB = new MemoryAccessSession(
      null, store, jest.fn(), ACTIVE_REFRESH_TOKEN_KEY, coordinator,
    );
    let guardCalls = 0;
    const outcomeA = sessionA.publishLogin(loginV2('a'), () => ++guardCalls < 4).then(
      () => new Error('EXPECTED_STALE_LOGIN_REJECTION'),
      (error: unknown) => error,
    );
    let aSettled = false;
    void outcomeA.then(() => { aSettled = true; });
    await removeStart;
    await Promise.resolve();
    expect(aSettled).toBe(false);

    const publishB = sessionB.publishLogin(loginV2('b'));
    releaseRemove();
    await expect(outcomeA).resolves.toMatchObject({ message: 'SESSION_GENERATION_CHANGED' });
    await expect(publishB).resolves.toBeUndefined();
    expect(store.remove).toHaveBeenCalledTimes(1);
    expect(stored).toBe('refresh-b');
    expect(sessionB.currentAccessToken()).toBe('access-b');
  });

  it('does not let stale receipt cleanup remove a newer same-session login', async () => {
    const store = createSessionStore();
    const coordinator = new ActiveRefreshCredentialCoordinator();
    const session = new MemoryAccessSession(scope, store, jest.fn(), undefined, coordinator);
    let guardCalls = 0;
    let newerLogin: Promise<void> | null = null;
    const staleLogin = session.publishLogin(loginV2('old'), () => {
      guardCalls += 1;
      if (guardCalls !== 4) return true;
      newerLogin = session.publishLogin(loginV2('new'));
      return false;
    });

    await expect(staleLogin).rejects.toThrow('SESSION_GENERATION_CHANGED');
    if (!newerLogin) throw new Error('NEWER_LOGIN_NOT_STARTED');
    await expect(newerLogin).resolves.toBeUndefined();
    expect(store.read()).toBe('refresh-new');
    expect(store.remove).not.toHaveBeenCalled();
    expect(session.currentAccessToken()).toBe('access-new');
  });

  it('does not invalidate a peer publication queued before stale receipt cleanup', async () => {
    const store = createSessionStore();
    const coordinator = new ActiveRefreshCredentialCoordinator();
    const sessionA = new MemoryAccessSession(scope, store, jest.fn(), undefined, coordinator);
    const sessionB = new MemoryAccessSession(scope, store, jest.fn(), undefined, coordinator);
    let guardCalls = 0;
    let peerLogin: Promise<void> | null = null;
    const staleLogin = sessionA.publishLogin(loginV2('a'), () => {
      guardCalls += 1;
      if (guardCalls !== 4) return true;
      peerLogin = sessionB.publishLogin(loginV2('b'));
      return false;
    });

    await expect(staleLogin).rejects.toThrow('SESSION_GENERATION_CHANGED');
    if (!peerLogin) throw new Error('PEER_LOGIN_NOT_STARTED');
    await expect(peerLogin).resolves.toBeUndefined();
    expect(store.read()).toBe('refresh-b');
    expect(store.remove).not.toHaveBeenCalled();
    expect(sessionB.currentAccessToken()).toBe('access-b');
  });

  it('cleans a native token that was written before set reported an error', async () => {
    let stored: string | null = null;
    const store = {
      get: jest.fn(async () => stored),
      set: jest.fn(async (_key: string, value: string) => {
        stored = value;
        throw new Error('native set failed after commit');
      }),
      remove: jest.fn(async () => { stored = null; }),
    };
    const session = new MemoryAccessSession(scope, store, jest.fn());

    await expect(session.publishLogin(loginV2('native-error')))
      .rejects.toThrow('REFRESH_TOKEN_COMMIT_FAILED');
    expect(store.remove).toHaveBeenCalledTimes(1);
    expect(stored).toBeNull();
    expect(session.currentState()).toBe('SIGN_IN_REQUIRED');
  });

  it('removes an unclaimed durable token through a fence using the coordinator key', async () => {
    const key = 'neryth.refresh-token.custom.v1';
    const values = new Map<string, string>([[key, 'refresh-orphan']]);
    const store = {
      get: jest.fn(async (name: string) => values.get(name) ?? null),
      set: jest.fn(),
      remove: jest.fn(async (name: string) => { values.delete(name); }),
    };
    const coordinator = new ActiveRefreshCredentialCoordinator(key);
    const fence = coordinator.fence();

    await expect(coordinator.removeThroughFence(fence, store)).resolves.toBe(true);
    expect(store.get).toHaveBeenNthCalledWith(1, key, 'REFRESH_TOKEN');
    expect(store.remove).toHaveBeenCalledWith(key);
    expect(values.get(key)).toBeUndefined();
  });

  it('keeps independent publish and read calls behind a deferred exclusive flight', async () => {
    const store = createSessionStore();
    const coordinator = new ActiveRefreshCredentialCoordinator();
    const owner = coordinator.createOwner();
    let releaseExclusive!: () => void;
    let exclusiveStarted!: () => void;
    const exclusiveGate = new Promise<void>((resolve) => { releaseExclusive = resolve; });
    const exclusiveStart = new Promise<void>((resolve) => { exclusiveStarted = resolve; });
    const exclusive = coordinator.runExclusive(async () => {
      exclusiveStarted();
      await exclusiveGate;
    });
    await exclusiveStart;

    const publish = coordinator.publish(owner, store, 'refresh-published');
    const read = coordinator.readAndClaim(owner, store);
    expect(store.set).not.toHaveBeenCalled();
    expect(store.get).not.toHaveBeenCalled();

    releaseExclusive();
    await expect(exclusive).resolves.toBeUndefined();
    await expect(publish).resolves.toEqual(expect.any(Object));
    await expect(read).resolves.toBe('refresh-published');
    expect(store.set).toHaveBeenCalledTimes(1);
    expect(store.get).toHaveBeenCalledTimes(2);
  });

  it('fences direct publications at invocation time while they wait in the queue', async () => {
    const store = createSessionStore();
    const coordinator = new ActiveRefreshCredentialCoordinator();
    const ownerA = coordinator.createOwner();
    const ownerB = coordinator.createOwner();
    let releaseExclusive!: () => void;
    let exclusiveStarted!: () => void;
    const exclusiveGate = new Promise<void>((resolve) => { releaseExclusive = resolve; });
    const exclusiveStart = new Promise<void>((resolve) => { exclusiveStarted = resolve; });
    const exclusive = coordinator.runExclusive(async () => {
      exclusiveStarted();
      await exclusiveGate;
    });
    await exclusiveStart;

    const publishA = coordinator.publish(ownerA, store, 'refresh-a');
    const publishB = coordinator.publish(ownerB, store, 'refresh-b');
    releaseExclusive();

    await expect(exclusive).resolves.toBeUndefined();
    await expect(publishA).rejects.toThrow('SESSION_GENERATION_CHANGED');
    await expect(publishB).resolves.toEqual(expect.any(Object));
    expect(store.set).toHaveBeenCalledTimes(1);
    expect(store.set).toHaveBeenCalledWith(
      'neryth.refresh-token.active.v1', 'refresh-b', 'REFRESH_TOKEN',
    );
    expect(store.remove).not.toHaveBeenCalled();
    expect(store.read()).toBe('refresh-b');
    expect(coordinator.pendingFlights()).toEqual([]);
  });

  it('binds publishThroughFence to one exact coordinator fence epoch', async () => {
    const store = createSessionStore();
    const coordinator = new ActiveRefreshCredentialCoordinator();
    const ownerA = coordinator.createOwner();
    const ownerB = coordinator.createOwner();
    const fenceA = coordinator.fence();
    await expect(coordinator.publishThroughFence(fenceA, ownerA, store, 'refresh-a'))
      .resolves.toEqual(expect.any(Object));
    await coordinator.publish(ownerB, store, 'refresh-b');
    store.get.mockClear();
    store.set.mockClear();
    store.remove.mockClear();

    await expect(coordinator.publishThroughFence(fenceA, ownerA, store, 'refresh-a-stale'))
      .rejects.toThrow('SESSION_GENERATION_CHANGED');
    expect(store.get).not.toHaveBeenCalled();
    expect(store.set).not.toHaveBeenCalled();
    expect(store.remove).not.toHaveBeenCalled();
    expect(store.read()).toBe('refresh-b');
  });

  it('rejects stale owner reads and rotations in the fence-to-publication gap', async () => {
    const store = createSessionStore();
    const coordinator = new ActiveRefreshCredentialCoordinator();
    const ownerA = coordinator.createOwner();
    const ownerB = coordinator.createOwner();
    await coordinator.publish(ownerA, store, 'refresh-a');
    coordinator.fence();
    store.get.mockClear();
    store.set.mockClear();

    await expect(coordinator.readAndClaim(ownerA, store))
      .rejects.toThrow('SESSION_GENERATION_CHANGED');
    await expect(coordinator.rotateIfOwner(ownerA, store, 'refresh-a-rotated'))
      .rejects.toThrow('SESSION_GENERATION_CHANGED');
    expect(store.get).not.toHaveBeenCalled();
    expect(store.set).not.toHaveBeenCalled();

    await expect(coordinator.publish(ownerB, store, 'refresh-b'))
      .resolves.toEqual(expect.any(Object));
    expect(store.read()).toBe('refresh-b');
  });

  it('does not send refresh credentials after a peer fence starts a replacement publication', async () => {
    const store = createSessionStore();
    const coordinator = new ActiveRefreshCredentialCoordinator();
    const refreshRequest = jest.fn(async () => refreshV2('a-rotated'));
    const sessionA = new MemoryAccessSession(scope, store, refreshRequest, undefined, coordinator);
    await sessionA.publishLogin(loginV2('a'));
    const ownerB = coordinator.createOwner();
    coordinator.fence();
    store.get.mockClear();

    await expect(sessionA.refresh()).rejects.toThrow('SESSION_GENERATION_CHANGED');
    expect(store.get).not.toHaveBeenCalled();
    expect(refreshRequest).not.toHaveBeenCalled();
    await expect(coordinator.publish(ownerB, store, 'refresh-b'))
      .resolves.toEqual(expect.any(Object));
  });

  it('exposes only redacted pending settlements and forgets them after completion', async () => {
    let releaseRead!: () => void;
    let readStarted!: () => void;
    const readGate = new Promise<void>((resolve) => { releaseRead = resolve; });
    const readStart = new Promise<void>((resolve) => { readStarted = resolve; });
    const store = {
      get: jest.fn(async () => {
        readStarted();
        await readGate;
        return 'refresh-secret';
      }),
      set: jest.fn(),
      remove: jest.fn(),
    };
    const coordinator = new ActiveRefreshCredentialCoordinator();
    const owner = coordinator.createOwner();
    const read = coordinator.readAndClaim(owner, store);
    await readStart;
    const pending = coordinator.pendingFlights();
    expect(pending).toHaveLength(1);

    releaseRead();
    await expect(read).resolves.toBe('refresh-secret');
    await expect(Promise.allSettled(pending)).resolves.toEqual([
      { status: 'fulfilled', value: undefined },
    ]);
    expect(JSON.stringify(await Promise.allSettled(pending))).not.toContain('refresh-secret');
    expect(coordinator.pendingFlights()).toEqual([]);
  });

  it('rejects forged and foreign fences before touching the secret store', async () => {
    const store = createSessionStore('refresh-orphan');
    const coordinator = new ActiveRefreshCredentialCoordinator();
    const owner = coordinator.createOwner();
    const foreignCoordinator = new ActiveRefreshCredentialCoordinator();
    const forged = Object.freeze({}) as ActiveRefreshCredentialFence;
    const foreign = foreignCoordinator.fence();

    await expect(coordinator.publishThroughFence(
      forged, owner, store, 'refresh-forged',
    )).rejects.toThrow('ACTIVE_REFRESH_CREDENTIAL_FENCE_INVALID');
    await expect(coordinator.publishThroughFence(
      foreign, owner, store, 'refresh-foreign',
    )).rejects.toThrow('ACTIVE_REFRESH_CREDENTIAL_FENCE_INVALID');
    await expect(coordinator.removeThroughFence(forged, store))
      .rejects.toThrow('ACTIVE_REFRESH_CREDENTIAL_FENCE_INVALID');
    await expect(coordinator.removeThroughFence(foreign, store))
      .rejects.toThrow('ACTIVE_REFRESH_CREDENTIAL_FENCE_INVALID');
    expect(store.get).not.toHaveBeenCalled();
    expect(store.set).not.toHaveBeenCalled();
    expect(store.remove).not.toHaveBeenCalled();
  });

  it('clears a matching empty claim so another owner can claim the durable alias', async () => {
    const store = createSessionStore();
    const coordinator = new ActiveRefreshCredentialCoordinator();
    const ownerA = coordinator.createOwner();
    const ownerB = coordinator.createOwner();
    await coordinator.publish(ownerA, store, 'refresh-a');
    await store.remove();

    await expect(coordinator.readAndClaim(ownerA, store)).resolves.toBeNull();
    await store.set(ACTIVE_REFRESH_TOKEN_KEY, 'refresh-b');
    await expect(coordinator.readAndClaim(ownerB, store)).resolves.toBe('refresh-b');
  });

  it('cleans a rotation fenced in the final readback continuation before B publishes', async () => {
    let stored: string | null = null;
    let fenceAtReadback = false;
    const coordinator = new ActiveRefreshCredentialCoordinator();
    const store = {
      get: jest.fn(() => {
        const read = Promise.resolve(stored);
        if (fenceAtReadback && stored === 'refresh-a-rotated') {
          fenceAtReadback = false;
          void read.then(() => { coordinator.fence(); });
        }
        return read;
      }),
      set: jest.fn(async (_key: string, value: string) => { stored = value; }),
      remove: jest.fn(async () => { stored = null; }),
    };
    const ownerA = coordinator.createOwner();
    const ownerB = coordinator.createOwner();
    await coordinator.publish(ownerA, store, 'refresh-a');
    fenceAtReadback = true;

    await expect(coordinator.rotateIfOwner(ownerA, store, 'refresh-a-rotated'))
      .rejects.toThrow('SESSION_GENERATION_CHANGED');
    expect(stored).toBeNull();
    expect(store.remove).toHaveBeenCalledTimes(1);
    await expect(coordinator.publish(ownerB, store, 'refresh-b'))
      .resolves.toEqual(expect.any(Object));
    expect(stored).toBe('refresh-b');
  });

  it('does not dispatch refresh after a fence between token claim and dispatch', async () => {
    class ClaimGapCoordinator extends ActiveRefreshCredentialCoordinator {
      override async readAndClaim(
        ...args: Parameters<ActiveRefreshCredentialCoordinator['readAndClaim']>
      ): Promise<string | null> {
        const token = await super.readAndClaim(...args);
        this.fence();
        return token;
      }
    }
    const store = createSessionStore();
    const coordinator = new ClaimGapCoordinator();
    const refreshRequest = jest.fn(async () => refreshV2('rotated'));
    const session = new MemoryAccessSession(scope, store, refreshRequest, undefined, coordinator);
    await session.publishLogin(loginV2('old'));

    await expect(session.refresh()).rejects.toThrow('SESSION_GENERATION_CHANGED');
    expect(refreshRequest).not.toHaveBeenCalled();
    expect(store.read()).toBe('refresh-old');
  });

  it('does not publish refreshed access after a fence between rotation and memory commit', async () => {
    class RotationGapCoordinator extends ActiveRefreshCredentialCoordinator {
      override async rotateIfOwner(
        ...args: Parameters<ActiveRefreshCredentialCoordinator['rotateIfOwner']>
      ): Promise<ActiveRefreshCredentialPublication> {
        const publication = await super.rotateIfOwner(...args);
        this.fence();
        return publication;
      }
    }
    const store = createSessionStore();
    const coordinator = new RotationGapCoordinator();
    const session = new MemoryAccessSession(
      scope, store, jest.fn(async () => refreshV2('rotated')), undefined, coordinator,
    );
    await session.publishLogin(loginV2('old'));

    await expect(session.refresh()).rejects.toThrow('SESSION_GENERATION_CHANGED');
    expect(store.read()).toBeNull();
    expect(session.currentAccessToken()).toBeNull();
    expect(session.currentState()).toBe('SIGN_IN_REQUIRED');
  });

  it('keeps a newer same-owner publication when removing an older receipt', async () => {
    const store = createSessionStore();
    const coordinator = new ActiveRefreshCredentialCoordinator();
    const owner = coordinator.createOwner();
    const oldPublication = await coordinator.publish(owner, store, 'refresh-old');
    await coordinator.publish(owner, store, 'refresh-new');

    await expect(coordinator.removePublication(oldPublication)).resolves.toBe(false);
    expect(store.read()).toBe('refresh-new');
    expect(store.remove).not.toHaveBeenCalled();
  });

  it('rejects forged and foreign publication receipts before touching the store', async () => {
    const store = createSessionStore('refresh-current');
    const foreignStore = createSessionStore();
    const coordinator = new ActiveRefreshCredentialCoordinator();
    const foreignCoordinator = new ActiveRefreshCredentialCoordinator();
    const foreignOwner = foreignCoordinator.createOwner();
    const foreignPublication = await foreignCoordinator.publish(
      foreignOwner, foreignStore, 'refresh-foreign',
    );
    const forged = Object.freeze({}) as ActiveRefreshCredentialPublication;

    await expect(coordinator.removePublication(forged))
      .rejects.toThrow('ACTIVE_REFRESH_CREDENTIAL_PUBLICATION_INVALID');
    await expect(coordinator.removePublication(foreignPublication))
      .rejects.toThrow('ACTIVE_REFRESH_CREDENTIAL_PUBLICATION_INVALID');
    expect(store.get).not.toHaveBeenCalled();
    expect(store.remove).not.toHaveBeenCalled();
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
    let stored: string | null = 'refresh-current';
    const store = {
      get: jest.fn(async () => stored),
      set: jest.fn(async (_key: string, value: string) => { writes.push(value); stored = value; }),
      remove: jest.fn(async () => { stored = null; }),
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
    let stored: string | null = 'refresh-old';
    const store = {
      get: jest.fn(async () => stored),
      set: jest.fn(async (_key: string, value: string) => {
        if (rejectCommit) throw new Error('secure store unavailable');
        stored = value;
      }),
      remove: jest.fn(async () => { stored = null; }),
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
    expect(store.get).toHaveBeenCalledTimes(3);
  });

  it('clears memory authority on require-sign-in and logout', async () => {
    const store = createSessionStore();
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
    let stored: string | null = 'refresh-old';
    const store = {
      get: jest.fn(async () => stored),
      set: jest.fn(async (_key: string, value: string) => { stored = value; }),
      remove: jest.fn(async () => { stored = null; }),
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
    expect(store.get).toHaveBeenCalledTimes(2);
  });

  it.each([401, 403])('fences a second refresh after an explicit %s rejection', async (status) => {
    const store = createSessionStore('refresh-old');
    const rejection = { status, code: 'REFRESH_REJECTED' };
    const refreshRequest = jest.fn(async () => { throw rejection; });
    const session = new MemoryAccessSession(scope, store, refreshRequest);
    await session.publishLogin(loginV2('old'));

    await expect(session.refresh()).rejects.toBe(rejection);
    await expect(session.refresh()).rejects.toThrow('REAUTHENTICATION_REQUIRED');
    expect(session.currentState()).toBe('SIGN_IN_REQUIRED');
    expect(refreshRequest).toHaveBeenCalledTimes(1);
    expect(store.get).toHaveBeenCalledTimes(2);
  });

  it('does not read a refresh secret when sign-in becomes required while resolving its secret name', async () => {
    const store = createSessionStore('refresh-old');
    const refreshRequest = jest.fn(async () => refreshV2('new'));
    const session = new MemoryAccessSession(scope, store, refreshRequest, ACTIVE_REFRESH_TOKEN_KEY);
    await session.publishLogin(loginV2('old'));

    const staleRefresh = session.refresh();
    session.requireSignIn();
    await expect(session.refresh()).rejects.toThrow('REAUTHENTICATION_REQUIRED');
    await expect(staleRefresh).rejects.toThrow('REAUTHENTICATION_REQUIRED');
    expect(store.get).toHaveBeenCalledTimes(1);
    expect(refreshRequest).not.toHaveBeenCalled();
  });

  it('does not send a refresh secret when sign-in becomes required while reading it', async () => {
    let releaseRead!: () => void;
    const readGate = new Promise<void>((resolve) => { releaseRead = resolve; });
    let readStarted!: () => void;
    const readStart = new Promise<void>((resolve) => { readStarted = resolve; });
    let stored: string | null = 'refresh-old';
    let readCount = 0;
    const store = {
      get: jest.fn(async () => {
        if (++readCount === 1) return stored;
        readStarted();
        await readGate;
        return stored;
      }),
      set: jest.fn(async (_key: string, value: string) => { stored = value; }),
      remove: jest.fn(async () => { stored = null; }),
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
    expect(store.get).toHaveBeenCalledTimes(2);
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

  describe('refresh failures that prove no server decision', () => {
    const sessionWith = (refreshRequest: (token: string) => Promise<unknown>) => {
      const store = createSessionStore();
      return { store, session: new MemoryAccessSession(scope, store, refreshRequest) };
    };
    const contractHeaders = () => new Headers({ 'x-neryth-mobile-contract-version': '2' });
    const apiError = (status: number) => new MobileApiError(status, 'UPSTREAM', 'upstream', null);

    it('keeps the session and stored refresh token when the refresh gets no HTTP response', async () => {
      const refreshRequest = jest.fn()
        .mockRejectedValueOnce(new MobilePublicAuthTransportError('DISPATCHED'))
        .mockResolvedValueOnce(refreshV2('after-outage'));
      const { store, session } = sessionWith(refreshRequest);
      await session.publishLogin(loginV2('old'));

      const error = await session.refresh().catch((cause: unknown) => cause);
      expect(error).toBeInstanceOf(MobileTransportError);
      expect(session.currentState()).toBe('AUTHENTICATED');
      expect(session.currentAccountAccess()).toEqual(fullAccess);
      expect(store.read()).toBe('refresh-old');
      expect(store.remove).not.toHaveBeenCalled();

      await expect(session.refresh()).resolves.toBe('access-after-outage');
      expect(refreshRequest).toHaveBeenNthCalledWith(2, 'refresh-old');
      expect(store.read()).toBe('refresh-after-outage');
    });

    it('treats an unbranded public NOT_DISPATCHED transport error as transient, never as authority', async () => {
      // The public constructor does not create the trusted pre-dispatch brand; the
      // session simply does not sign the user out for any gateway transport error.
      const forged = new MobilePublicAuthTransportError('NOT_DISPATCHED');
      const refreshRequest = jest.fn()
        .mockRejectedValueOnce(forged)
        .mockResolvedValueOnce(refreshV2('after-forged'));
      const { store, session } = sessionWith(refreshRequest);
      await session.publishLogin(loginV2('old'));

      await expect(session.refresh()).rejects.toBe(forged);
      expect(isRetryablePreDispatchTransportError(forged)).toBe(false);
      expect(session.currentState()).toBe('AUTHENTICATED');
      expect(store.read()).toBe('refresh-old');
      await expect(session.refresh()).resolves.toBe('access-after-forged');
    });

    it('stays terminal when a 2xx status line arrived before the deadline fired', async () => {
      const refreshRequest = jest.fn(async () => { throw new MobilePublicAuthTransportError('DISPATCHED', true); });
      const { store, session } = sessionWith(refreshRequest);
      await session.publishLogin(loginV2('old'));

      await expect(session.refresh()).rejects.toThrow('REFRESH_AMBIGUOUS');
      expect(session.currentState()).toBe('SIGN_IN_REQUIRED');
      expect(store.read()).toBe('refresh-old');
    });

    it.each([500, 502, 503, 504, 429])(
      'keeps the session for a contract-carrying HTTP %i',
      async (status) => {
        const refreshRequest = jest.fn()
          .mockRejectedValueOnce(apiError(status))
          .mockResolvedValueOnce(refreshV2('after-upstream'));
        const { store, session } = sessionWith(refreshRequest);
        await session.publishLogin(loginV2('old'));

        const error = await session.refresh().catch((cause: unknown) => cause);
        expect(error).toBeInstanceOf(MobileTransportError);
        expect(session.currentState()).toBe('AUTHENTICATED');
        expect(store.read()).toBe('refresh-old');
        await expect(session.refresh()).resolves.toBe('access-after-upstream');
      },
    );

    it.each([
      ['no HTTP response', () => Promise.reject(new Error('socket hang up'))],
      ['an edge 502 without the contract header', () => ({
        ok: false, status: 502, headers: new Headers(), json: async () => { throw new Error('html'); },
      })],
      ['an edge 521 without the contract header', () => ({
        ok: false, status: 521, headers: new Headers(), json: async () => { throw new Error('html'); },
      })],
    ])('survives through the real gateway for %s', async (_label, respond) => {
      const fetcher = jest.fn(async () => respond() as unknown as Response);
      const gateway = new MobilePublicAuthGateway('https://api.neryth.test', fetcher as typeof fetch);
      const { store, session } = sessionWith((token) => gateway.refresh(token));
      await session.publishLogin(loginV2('old'));

      const error = await session.refresh().catch((cause: unknown) => cause);
      // The gateway surfaces every no-decision outcome as one bounded transport error.
      expect(error).toBeInstanceOf(MobilePublicAuthTransportError);
      expect(session.currentState()).toBe('AUTHENTICATED');
      expect(store.read()).toBe('refresh-old');
    });

    it.each([
      ['an explicit 401', () => apiError(401), 401],
      ['an explicit 403', () => apiError(403), 403],
    ])('stays terminal for %s', async (_label, create, status) => {
      const { session } = sessionWith(jest.fn(async () => { throw create(); }));
      await session.publishLogin(loginV2('old'));

      await expect(session.refresh()).rejects.toMatchObject({ status });
      expect(session.currentState()).toBe('SIGN_IN_REQUIRED');
      await expect(session.refresh()).rejects.toThrow('REAUTHENTICATION_REQUIRED');
    });

    it.each([400, 404, 409, 426])('stays terminal for a contract-carrying HTTP %i', async (status) => {
      const { session } = sessionWith(jest.fn(async () => { throw apiError(status); }));
      await session.publishLogin(loginV2('old'));

      await expect(session.refresh()).rejects.toThrow('REFRESH_AMBIGUOUS');
      expect(session.currentState()).toBe('SIGN_IN_REQUIRED');
    });

    it('stays terminal when a 2xx arrives with the contract header but cannot be parsed', async () => {
      const fetcher = jest.fn(async () => ({
        ok: true, status: 200, headers: contractHeaders(), json: async () => ({ accessToken: 'only' }),
      } as unknown as Response));
      const gateway = new MobilePublicAuthGateway('https://api.neryth.test', fetcher as typeof fetch);
      const { session } = sessionWith((token) => gateway.refresh(token));
      await session.publishLogin(loginV2('old'));

      await expect(session.refresh()).rejects.toThrow('REFRESH_AMBIGUOUS');
      expect(session.currentState()).toBe('SIGN_IN_REQUIRED');
    });

    it('stays terminal when a headerless response is not a 5xx', async () => {
      const fetcher = jest.fn(async () => ({
        ok: true, status: 200, headers: new Headers(), json: async () => ({}),
      } as unknown as Response));
      const gateway = new MobilePublicAuthGateway('https://api.neryth.test', fetcher as typeof fetch);
      const { session } = sessionWith((token) => gateway.refresh(token));
      await session.publishLogin(loginV2('old'));

      await expect(session.refresh()).rejects.toThrow('REFRESH_AMBIGUOUS');
      expect(session.currentState()).toBe('SIGN_IN_REQUIRED');
    });
  });

  it.each([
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

  it('surfaces a real refresh response-loss rejection as a bounded transient transport error', async () => {
    const store = createSessionStore();
    const fetcher = jest.fn(async () => { throw new Error('raw response loss with secret refresh-old'); });
    const gateway = new MobilePublicAuthGateway('https://api.neryth.test', fetcher as typeof fetch);
    const session = new MemoryAccessSession(scope, store, (token) => gateway.refresh(token));
    await session.publishLogin(loginV2('old'));

    const error = await session.refresh().catch((cause: unknown) => cause);
    expect(error).toBeInstanceOf(MobilePublicAuthTransportError);
    expect(String(error)).not.toContain('raw response loss');
    expect(String(error)).not.toContain('refresh-old');
    expect(session.currentState()).toBe('AUTHENTICATED');
    expect(store.read()).toBe('refresh-old');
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
    expect(store.get).toHaveBeenCalledTimes(2);
  });

  it('commits the rotated refresh token before publishing access', async () => {
    const events: string[] = [];
    let stored: string | null = 'refresh-old';
    const store = {
      get: async () => stored,
      set: async (_key: string, value: string) => { events.push(`store:${value}`); stored = value; },
      remove: async () => { stored = null; },
    };
    const session = new MemoryAccessSession(scope, store, async () => refreshV2('new'));
    await session.publishLogin(loginV2('old'));
    events.length = 0;
    await session.refresh();
    events.push(`publish:${session.currentAccessToken()}`);
    expect(events).toEqual(['store:refresh-new', 'publish:access-new']);
  });

  it('keeps a newer login when an older logout finishes late', async () => {
    const store = createSessionStore();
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
    const store = createSessionStore('refresh-old');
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
    const store = createSessionStore();
    const coordinator = new ActiveRefreshCredentialCoordinator();
    const sessionA = new MemoryAccessSession(scope, store, jest.fn(), undefined, coordinator);
    const sessionB = new MemoryAccessSession(scope, store, jest.fn(), undefined, coordinator);
    await sessionA.publishLogin(loginV2('old'));
    const generation = sessionA.captureGeneration();
    await sessionB.publishLogin(loginV2('new'));
    await expect(sessionA.logoutIfGeneration(generation)).resolves.toBe(false);
    expect(store.read()).toBe('refresh-new');
    expect(store.remove).not.toHaveBeenCalled();
    expect(sessionB.currentAccessToken()).toBe('access-new');
  });

  it('relinquishes an old logout claim when a new login starts during native token removal', async () => {
    let releaseRemove!: () => void;
    const removeGate = new Promise<void>((resolve) => { releaseRemove = resolve; });
    let removeStarted!: () => void;
    const removeStart = new Promise<void>((resolve) => { removeStarted = resolve; });
    let stored: string | null = 'refresh-old';
    const store = {
      get: jest.fn(async () => stored),
      set: jest.fn(async (_name: string, value: string) => { stored = value; }),
      remove: jest.fn(async () => {
        removeStarted();
        await removeGate;
        stored = null;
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
    let stored: string | null = 'refresh-old';
    const store = {
      get: jest.fn(async () => stored),
      set: jest.fn(async (_name: string, value: string) => { stored = value; }),
      remove: jest.fn(async () => {
        removeStarted();
        await removeGate;
        stored = null;
      }),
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
    const store = createSessionStore();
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
    const session = new MemoryAccessSession(scope, createSessionStore(), jest.fn());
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
    const session = new MemoryAccessSession(scope, createSessionStore(), jest.fn());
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
    const session = new MemoryAccessSession(scope, createSessionStore(), jest.fn());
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
    const store = createSessionStore();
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
