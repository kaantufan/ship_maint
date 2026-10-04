import {
  MobileLogoutCoordinator,
  type MobileLogoutCommitFence,
  type MobileLogoutRetryStep,
} from '@/auth/logoutCoordinator';
import { MemoryAccessSession } from '@/auth/session';
import type { SqlDatabase } from '@/db/types';

const scope = {
  companyId: '00000000-0000-4000-8000-000000000001',
  principalId: '00000000-0000-4000-8000-000000000002',
};
const authorityRevision = 'a'.repeat(64);
const login = (suffix: string) => ({
  outcome: 'SESSION' as const,
  accessToken: `access-${suffix}`,
  refreshToken: `refresh-${suffix}`,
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
  accountAccessRevision: authorityRevision,
});

type HarnessOptions = {
  failQueue?: () => boolean;
  failEvidence?: () => boolean;
  preserveEvidence?: () => boolean;
  failSession?: () => boolean;
  failSigner?: () => boolean;
  failQuery?: () => boolean;
  failVault?: () => boolean;
  serverLogout?: (signal?: AbortSignal) => Promise<unknown>;
  serverLogoutTimeoutMs?: number;
  queryCleanup?: (fence: MobileLogoutCommitFence) => Promise<void>;
  beforeQueueFreeze?: () => Promise<void>;
};

async function createHarness(options: HarnessOptions = {}) {
  const calls = {
    queue: 0,
    evidence: 0,
    session: 0,
    signer: 0,
    query: 0,
    vault: 0,
    server: 0,
  };
  const database = {
    execAsync: async () => undefined,
    runAsync: async () => ({ changes: 1, lastInsertRowId: 0 }),
    getFirstAsync: async () => null,
    getAllAsync: async () => [],
    withExclusiveTransactionAsync: async (task: (db: SqlDatabase) => Promise<void>) => {
      calls.queue += 1;
      await options.beforeQueueFreeze?.();
      if (options.failQueue?.()) throw new Error('raw queue detail must stay private');
      await task(database as SqlDatabase);
    },
    closeAsync: async () => undefined,
  } as SqlDatabase;
  const secrets = new Map<string, string>();
  const store = {
    get: jest.fn(async (key: string) => secrets.get(key) ?? null),
    set: jest.fn(async (key: string, value: string) => {
      secrets.set(key, value);
    }),
    remove: jest.fn(async (key: string) => {
      calls.session += 1;
      if (options.failSession?.()) throw new Error('raw refresh secret detail must stay private');
      secrets.delete(key);
    }),
  };
  const session = new MemoryAccessSession(scope, store, jest.fn());
  await session.publishLogin(login('old'));
  const signingKey = {
    destroy: jest.fn(() => {
      calls.signer += 1;
      if (options.failSigner?.()) throw new Error('raw signing detail must stay private');
    }),
  };
  const clearQueryScope = options.queryCleanup
    ? jest.fn(options.queryCleanup)
    : jest.fn(async (fence: MobileLogoutCommitFence) => {
      calls.query += 1;
      if (options.failQuery?.()) throw new Error('raw query detail must stay private');
      fence.commitIfCurrent(() => undefined);
    });
  const lockVault = jest.fn(async (fence: MobileLogoutCommitFence) => {
    calls.vault += 1;
    if (options.failVault?.()) throw new Error('raw vault detail must stay private');
    fence.commitIfCurrent(() => undefined);
  });
  const evidenceLifecycle = {
    prepareForCredentialPurge: jest.fn(async (
      _reason: 'LOGOUT',
      isGenerationCurrent: () => boolean,
    ) => {
      calls.evidence += 1;
      if (!isGenerationCurrent()) throw new Error('stale evidence generation');
      if (options.failEvidence?.()) throw new Error('raw evidence detail must stay private');
      return { keyPurged: false, pendingPreserved: options.preserveEvidence?.() ?? true };
    }),
  };
  const serverLogout = jest.fn(async (signal?: AbortSignal) => {
    calls.server += 1;
    return options.serverLogout?.(signal);
  });
  const coordinator = new MobileLogoutCoordinator({
    ...scope,
    database,
    session,
    signingKey: signingKey as never,
    serverLogout,
    lockVault,
    clearQueryScope,
    evidenceLifecycle,
    ...(options.serverLogoutTimeoutMs === undefined
      ? {}
      : { serverLogoutTimeoutMs: options.serverLogoutTimeoutMs }),
  });
  return { calls, coordinator, session, serverLogout };
}

describe('mobile logout closure receipt and recovery', () => {
  it.each<{
    label: string;
    option: keyof Pick<HarnessOptions,
      'failQueue' | 'failEvidence' | 'failSession' | 'failSigner' | 'failQuery' | 'failVault'>;
    step: MobileLogoutRetryStep;
    receipt: keyof Awaited<ReturnType<MobileLogoutCoordinator['logout']>>['steps'];
    call: keyof Omit<Awaited<ReturnType<typeof createHarness>>['calls'], 'server'>;
    code: string;
  }>([
    {
      label: 'pending queue freeze', option: 'failQueue', step: 'PENDING_QUEUE',
      receipt: 'pendingQueue', call: 'queue', code: 'PENDING_QUEUE_FREEZE_FAILED',
    },
    {
      label: 'evidence preservation', option: 'failEvidence', step: 'EVIDENCE',
      receipt: 'evidence', call: 'evidence', code: 'EVIDENCE_LIFECYCLE_FREEZE_FAILED',
    },
    {
      label: 'refresh secret removal', option: 'failSession', step: 'SESSION_SECRET',
      receipt: 'sessionSecret', call: 'session', code: 'REFRESH_TOKEN_REMOVE_FAILED',
    },
    {
      label: 'signing key destruction', option: 'failSigner', step: 'SIGNING_KEY',
      receipt: 'signingKey', call: 'signer', code: 'SIGNING_KEY_LOCK_FAILED',
    },
    {
      label: 'query scope clear', option: 'failQuery', step: 'QUERY_SCOPE',
      receipt: 'queryScope', call: 'query', code: 'QUERY_SCOPE_CLEAR_FAILED',
    },
    {
      label: 'vault lock', option: 'failVault', step: 'VAULT',
      receipt: 'vault', call: 'vault', code: 'VAULT_LOCK_FAILED',
    },
  ])('keeps a retry owner and reports $label failure without raw details', async ({
    option, step, receipt, call, code,
  }) => {
    let shouldFail = true;
    const harness = await createHarness({ [option]: () => shouldFail });
    const result = await harness.coordinator.logout();

    expect(result.localClosed).toBe(false);
    expect(result.steps[receipt]).toEqual({ status: 'FAILED', errorCode: code });
    expect(result.recovery?.pendingSteps()).toContain(step);
    expect(JSON.stringify(result)).not.toContain('raw ');
    expect(JSON.stringify(result)).not.toContain('recovery');
    shouldFail = false;
    const recovered = await result.recovery?.retry();
    const repeated = await result.recovery?.retry();
    expect(recovered).toMatchObject({
      localClosed: true,
      steps: { [receipt]: { status: 'COMPLETED', errorCode: null } },
    });
    expect(repeated).toBe(recovered);
    expect(harness.calls[call]).toBe(2);
    expect(harness.calls.server).toBe(1);
  });

  it('treats an evidence pending-preserved false receipt as a local closure failure', async () => {
    let preserved = false;
    const harness = await createHarness({ preserveEvidence: () => preserved });
    const result = await harness.coordinator.logout();

    expect(result).toMatchObject({
      localClosed: false,
      pendingPreserved: false,
      errorCode: 'EVIDENCE_PENDING_NOT_PRESERVED',
      steps: { evidence: { status: 'FAILED', errorCode: 'EVIDENCE_PENDING_NOT_PRESERVED' } },
    });
    expect(result.recovery?.pendingSteps()).toContain('EVIDENCE');
    preserved = true;
    await expect(result.recovery?.retry()).resolves.toMatchObject({
      localClosed: true,
      pendingPreserved: true,
      steps: { evidence: { status: 'COMPLETED', errorCode: null } },
    });
    expect(harness.calls.evidence).toBe(2);
  });

  it.each([
    ['pending queue', 'failQueue'],
    ['evidence preservation', 'failEvidence'],
  ] as const)('keeps the vault open while %s still needs the database', async (_label, option) => {
    let shouldFail = true;
    const harness = await createHarness({ [option]: () => shouldFail });

    const initial = await harness.coordinator.logout();

    expect(initial.localClosed).toBe(false);
    expect(initial.recovery?.pendingSteps()).toContain('VAULT');
    expect(harness.calls.vault).toBe(0);
    shouldFail = false;

    const recovered = await initial.recovery?.retry();

    expect(recovered?.localClosed).toBe(true);
    expect(harness.calls.vault).toBe(1);
  });

  it('separates confirmed, rejected and timed-out server closure from local closure', async () => {
    const confirmed = await (await createHarness()).coordinator.logout();
    const rejected = await (await createHarness({
      serverLogout: async () => { throw new Error('raw server rejection'); },
    })).coordinator.logout();
    const timedOut = await (await createHarness({
      serverLogout: () => new Promise(() => undefined),
      serverLogoutTimeoutMs: 5,
    })).coordinator.logout();

    expect(confirmed).toMatchObject({
      localClosed: true, serverConfirmed: true, serverUnconfirmed: false,
      steps: { server: { status: 'CONFIRMED', errorCode: null } },
    });
    expect(rejected).toMatchObject({
      localClosed: true, serverConfirmed: false, serverUnconfirmed: true,
      steps: { server: { status: 'REJECTED', errorCode: 'SERVER_LOGOUT_UNCONFIRMED' } },
    });
    expect(timedOut).toMatchObject({
      localClosed: true, serverConfirmed: false, serverUnconfirmed: true,
      steps: { server: { status: 'TIMED_OUT', errorCode: 'SERVER_LOGOUT_TIMEOUT' } },
    });
  });

  it('never retries an old local handle after a newer login changes the generation', async () => {
    let shouldFail = true;
    const harness = await createHarness({ failQuery: () => shouldFail });
    const initial = await harness.coordinator.logout();
    shouldFail = false;
    await harness.session.publishLogin(login('new'));

    const recovered = await initial.recovery?.retry();

    expect(recovered).toMatchObject({ localClosed: false, errorCode: 'SESSION_GENERATION_CHANGED' });
    expect(harness.calls.query).toBe(1);
    expect(harness.session.currentAccessToken()).toBe('access-new');
  });

  it('retries an unconfirmed server closure without repeating successful local steps', async () => {
    let shouldReject = true;
    const harness = await createHarness({
      serverLogout: async () => {
        if (shouldReject) throw new Error('raw first rejection');
      },
    });
    const initial = await harness.coordinator.logout();
    shouldReject = false;

    const recovered = await initial.recovery?.retry();

    expect(recovered).toMatchObject({ serverConfirmed: true, serverUnconfirmed: false, localClosed: true });
    expect(harness.calls).toMatchObject({ queue: 1, evidence: 1, session: 1, signer: 1, query: 1, vault: 1, server: 2 });
  });

  it('reports a generation change that occurs while server confirmation is in flight', async () => {
    let releaseServer!: () => void;
    const serverGate = new Promise<void>((resolve) => { releaseServer = resolve; });
    const harness = await createHarness({ serverLogout: () => serverGate });
    const logout = harness.coordinator.logout();
    for (let index = 0; index < 10 && harness.calls.vault === 0; index += 1) {
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    const localClosureReachedVault = harness.calls.vault;
    await harness.session.publishLogin(login('new-during-server'));
    releaseServer();

    expect(localClosureReachedVault).toBe(1);
    await expect(logout).resolves.toMatchObject({
      localClosed: true,
      serverConfirmed: true,
      errorCode: 'SESSION_GENERATION_CHANGED',
    });
    expect(harness.session.currentAccessToken()).toBe('access-new-during-server');
  });

  it('keeps completed logout calls idempotent', async () => {
    const harness = await createHarness();
    const first = await harness.coordinator.logout();
    const second = await harness.coordinator.logout();

    expect(second).toBe(first);
    expect(harness.calls).toMatchObject({
      queue: 1, evidence: 1, session: 1, signer: 1, query: 1, vault: 1, server: 1,
    });
  });

  it('supersedes an active old-generation flight without returning its result to a new logout', async () => {
    let releaseOldQueue!: () => void;
    let oldQueueStarted!: () => void;
    const oldQueueGate = new Promise<void>((resolve) => { releaseOldQueue = resolve; });
    const oldQueueStart = new Promise<void>((resolve) => { oldQueueStarted = resolve; });
    let queueAttempt = 0;
    const harness = await createHarness({
      beforeQueueFreeze: async () => {
        queueAttempt += 1;
        if (queueAttempt !== 1) return;
        oldQueueStarted();
        await oldQueueGate;
      },
    });
    const oldLogout = harness.coordinator.logout();
    await oldQueueStart;
    await harness.session.publishLogin(login('new-while-old-flight-blocked'));

    const newLogout = harness.coordinator.logout();
    const duplicateNewLogout = harness.coordinator.logout();
    expect(duplicateNewLogout).toBe(newLogout);
    releaseOldQueue();

    await expect(oldLogout).resolves.toMatchObject({ errorCode: 'SESSION_GENERATION_CHANGED' });
    const newResult = await newLogout;
    expect(newResult).toMatchObject({ localClosed: true, serverConfirmed: true, errorCode: null });
    expect(harness.session.currentAccessToken()).toBeNull();
    expect(harness.calls).toMatchObject({
      queue: 2, evidence: 1, session: 1, signer: 1, query: 1, vault: 1, server: 2,
    });
  });

  it('binds the completed cache to its exact generation and publishes recovered closure', async () => {
    let failVault = true;
    const harness = await createHarness({ failVault: () => failVault });
    const initial = await harness.coordinator.logout();
    failVault = false;
    const recovered = await initial.recovery?.retry();

    expect(recovered?.localClosed).toBe(true);
    await expect(harness.coordinator.logout()).resolves.toBe(recovered);
    expect(harness.calls.vault).toBe(2);

    await harness.session.publishLogin(login('next-generation'));
    const secondGeneration = await harness.coordinator.logout();
    expect(secondGeneration).not.toBe(recovered);
    expect(harness.calls.session).toBe(2);
    expect(harness.calls.server).toBe(2);
  });

  it('requires a commit-time fence before an async recovery can clear a newer session resource', async () => {
    let first = true;
    let releaseRetry!: () => void;
    let retryStarted!: () => void;
    const retryGate = new Promise<void>((resolve) => { releaseRetry = resolve; });
    const retryStart = new Promise<void>((resolve) => { retryStarted = resolve; });
    let destructiveCommits = 0;
    let retryFence: MobileLogoutCommitFence | undefined;
    const harness = await createHarness({
      queryCleanup: async (fence) => {
        harness.calls.query += 1;
        if (first) {
          first = false;
          throw new Error('initial cleanup failure');
        }
        retryFence = fence;
        retryStarted();
        await retryGate;
        fence.commitIfCurrent(() => { destructiveCommits += 1; });
      },
    });
    const initial = await harness.coordinator.logout();
    const retry = initial.recovery?.retry();
    await retryStart;
    expect(retryFence).toBeDefined();
    await harness.session.publishLogin(login('new-before-query-commit'));
    releaseRetry();

    await expect(retry).resolves.toMatchObject({
      localClosed: false,
      errorCode: 'SESSION_GENERATION_CHANGED',
    });
    expect(destructiveCommits).toBe(0);
    expect(harness.session.currentAccessToken()).toBe('access-new-before-query-commit');
  });

  it('never replays a legacy async cleanup that has no commit-time ownership seam', async () => {
    let legacyCalls = 0;
    const harness = await createHarness({
      queryCleanup: async () => {
        legacyCalls += 1;
        throw new Error('legacy cleanup failed');
      },
    });
    const initial = await harness.coordinator.logout();

    const retried = await initial.recovery?.retry();

    expect(retried).toMatchObject({
      localClosed: false,
      steps: { queryScope: { status: 'FAILED', errorCode: 'QUERY_SCOPE_CLEAR_FAILED' } },
    });
    expect(legacyCalls).toBe(1);
    expect(retried?.recovery?.pendingSteps()).toContain('QUERY_SCOPE');
  });

  it('keeps every recovery-owned secret outside JSON, reflection, keys and spread', async () => {
    const harness = await createHarness({ failVault: () => true });
    const result = await harness.coordinator.logout();
    const recovery = result.recovery;
    expect(recovery).not.toBeNull();

    expect(JSON.stringify(recovery)).toBe('{}');
    expect(Reflect.ownKeys(recovery ?? {})).toEqual([]);
    expect(Object.keys(recovery ?? {})).toEqual([]);
    expect({ ...recovery }).toEqual({});
    expect(JSON.stringify(recovery)).not.toContain('access-old');
    expect(JSON.stringify(recovery)).not.toContain('refresh-old');
  });

  it('aborts a timed-out revoke and never overlaps its retry with the underlying attempt', async () => {
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => { releaseFirst = resolve; });
    let active = 0;
    let maxActive = 0;
    const signals: (AbortSignal | undefined)[] = [];
    const harness = await createHarness({
      serverLogoutTimeoutMs: 5,
      serverLogout: async (signal) => {
        signals.push(signal);
        active += 1;
        maxActive = Math.max(maxActive, active);
        if (signals.length === 1) await firstGate;
        active -= 1;
      },
    });
    const initial = await harness.coordinator.logout();
    expect(initial.steps.server.status).toBe('TIMED_OUT');
    expect(signals[0]?.aborted).toBe(true);

    const stillTimedOut = await initial.recovery?.retry();
    expect(stillTimedOut?.steps.server.status).toBe('TIMED_OUT');
    expect(harness.calls.server).toBe(1);
    releaseFirst();
    await new Promise((resolve) => setTimeout(resolve, 0));

    const recovered = await initial.recovery?.retry();
    expect(recovered?.serverConfirmed).toBe(true);
    expect(harness.calls.server).toBe(2);
    expect(maxActive).toBe(1);
  });
});
