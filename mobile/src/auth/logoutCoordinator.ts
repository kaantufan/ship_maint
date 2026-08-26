import type { MemoryAccessSession } from './session';
import type { SqlDatabase } from '@/db/types';
import type { DeviceSigningKey } from '@/security/deviceSigning';

export type MobileLogoutRetryStep =
  | 'PENDING_QUEUE'
  | 'EVIDENCE'
  | 'SESSION_SECRET'
  | 'SIGNING_KEY'
  | 'QUERY_SCOPE'
  | 'VAULT'
  | 'SERVER';

export type MobileLogoutErrorCode =
  | 'PENDING_QUEUE_FREEZE_FAILED'
  | 'EVIDENCE_LIFECYCLE_FREEZE_FAILED'
  | 'EVIDENCE_PENDING_NOT_PRESERVED'
  | 'REFRESH_TOKEN_REMOVE_FAILED'
  | 'SIGNING_KEY_LOCK_FAILED'
  | 'QUERY_SCOPE_CLEAR_FAILED'
  | 'VAULT_LOCK_FAILED'
  | 'SESSION_GENERATION_CHANGED'
  | 'SERVER_LOGOUT_TIMEOUT'
  | 'SERVER_LOGOUT_UNCONFIRMED';

export type MobileLogoutLocalStepReceipt = Readonly<{
  status: 'COMPLETED' | 'FAILED' | 'SKIPPED';
  errorCode: MobileLogoutErrorCode | null;
}>;

export type MobileLogoutServerStepReceipt = Readonly<{
  status: 'CONFIRMED' | 'REJECTED' | 'TIMED_OUT';
  errorCode: MobileLogoutErrorCode | null;
}>;

export type MobileLogoutStepsReceipt = Readonly<{
  pendingQueue: MobileLogoutLocalStepReceipt;
  evidence: MobileLogoutLocalStepReceipt;
  sessionSecret: MobileLogoutLocalStepReceipt;
  signingKey: MobileLogoutLocalStepReceipt;
  queryScope: MobileLogoutLocalStepReceipt;
  vault: MobileLogoutLocalStepReceipt;
  server: MobileLogoutServerStepReceipt;
}>;

/**
 * Owns failed in-memory resources until a bounded retry completes. The handle
 * is deliberately attached to MobileLogoutResult as a non-enumerable value so
 * it cannot be copied into snapshots or JSON logs by normal serialization.
 */
export type MobileLogoutRecoveryHandle = {
  pendingSteps(): readonly MobileLogoutRetryStep[];
  retry(): Promise<MobileLogoutResult>;
};

export type MobileLogoutResult = Readonly<{
  localClosed: boolean;
  pendingPreserved: boolean;
  serverConfirmed: boolean;
  serverUnconfirmed: boolean;
  errorCode: MobileLogoutErrorCode | null;
  steps: MobileLogoutStepsReceipt;
  recovery: MobileLogoutRecoveryHandle | null;
}>;

export type EvidenceLogoutLifecycle = {
  prepareForCredentialPurge(
    reason: 'LOGOUT',
    isGenerationCurrent: () => boolean,
  ): Promise<{ keyPurged: boolean; pendingPreserved: boolean }>;
};

export async function freezePendingOperationsForLogout(input: {
  database: SqlDatabase;
  companyId: string;
  principalId: string;
}): Promise<void> {
  await input.database.withExclusiveTransactionAsync(async (transaction) => {
    const now = new Date().toISOString();
    await transaction.runAsync(
      `UPDATE sync_batch_runtime SET state='FROZEN',retry_at=NULL,last_error_code='LOGOUT_PENDING_PRESERVED',updated_at=?
       WHERE batch_id IN (SELECT batch_id FROM sync_batch WHERE company_id=? AND principal_id=?)
         AND state IN ('QUEUED','ACCEPTED','RETRYABLE')`,
      now, input.companyId, input.principalId,
    );
    await transaction.runAsync(
      `UPDATE operation_status SET state='QUARANTINED',retry_at=NULL,last_error_code='LOGOUT_PENDING_PRESERVED',updated_at=?
       WHERE op_id IN (SELECT op_id FROM operation_envelope WHERE company_id=? AND principal_id=?)
         AND state IN ('QUEUED','ACCEPTED','RETRYABLE')`,
      now, input.companyId, input.principalId,
    );
  });
}

type ServerLogoutOutcome = {
  status: MobileLogoutServerStepReceipt['status'];
  errorCode: MobileLogoutErrorCode | null;
};

type LocalStepName = Exclude<MobileLogoutRetryStep, 'SERVER'>;
type LocalReceiptKey = Exclude<keyof MobileLogoutStepsReceipt, 'server'>;
type LocalRetryTask = () => Promise<void>;

const LOCAL_STEP_ORDER: readonly LocalStepName[] = [
  'PENDING_QUEUE',
  'EVIDENCE',
  'SESSION_SECRET',
  'SIGNING_KEY',
  'QUERY_SCOPE',
  'VAULT',
];

const LOCAL_RECEIPT_KEYS: Readonly<Record<LocalStepName, LocalReceiptKey>> = {
  PENDING_QUEUE: 'pendingQueue',
  EVIDENCE: 'evidence',
  SESSION_SECRET: 'sessionSecret',
  SIGNING_KEY: 'signingKey',
  QUERY_SCOPE: 'queryScope',
  VAULT: 'vault',
};

const SKIPPED_STEP = (): MobileLogoutLocalStepReceipt => ({ status: 'SKIPPED', errorCode: null });
const COMPLETED_STEP = (): MobileLogoutLocalStepReceipt => ({ status: 'COMPLETED', errorCode: null });
const FAILED_STEP = (errorCode: MobileLogoutErrorCode): MobileLogoutLocalStepReceipt => ({
  status: 'FAILED',
  errorCode,
});

function boundedServerLogout(task: () => Promise<unknown>, timeoutMs: number): Promise<ServerLogoutOutcome> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (outcome: ServerLogoutOutcome) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(outcome);
    };
    const timer = setTimeout(() => finish({
      status: 'TIMED_OUT',
      errorCode: 'SERVER_LOGOUT_TIMEOUT',
    }), timeoutMs);
    Promise.resolve().then(task).then(
      () => finish({ status: 'CONFIRMED', errorCode: null }),
      () => finish({ status: 'REJECTED', errorCode: 'SERVER_LOGOUT_UNCONFIRMED' }),
    );
  });
}

class LogoutRecovery implements MobileLogoutRecoveryHandle {
  private flight: Promise<MobileLogoutResult> | null = null;
  private settledResult: MobileLogoutResult | null = null;

  constructor(private readonly state: LogoutExecutionState) {}

  pendingSteps(): readonly MobileLogoutRetryStep[] {
    return [
      ...LOCAL_STEP_ORDER.filter((step) => this.state.retryTasks.has(step)),
      ...(this.state.server.status === 'CONFIRMED' ? [] : ['SERVER' as const]),
    ];
  }

  retry(): Promise<MobileLogoutResult> {
    if (this.settledResult) return Promise.resolve(this.settledResult);
    if (this.flight) return this.flight;
    this.flight = this.execute().finally(() => { this.flight = null; });
    return this.flight;
  }

  private async execute(): Promise<MobileLogoutResult> {
    if (!this.state.session.isGenerationCurrent(this.state.expectedGeneration)) {
      return this.state.result(this, 'SESSION_GENERATION_CHANGED');
    }

    for (const step of LOCAL_STEP_ORDER) {
      const task = this.state.retryTasks.get(step);
      if (!task) continue;
      if (!this.state.session.isGenerationCurrent(this.state.expectedGeneration)) {
        return this.state.result(this, 'SESSION_GENERATION_CHANGED');
      }
      try {
        await task();
        this.state.complete(step);
      } catch {
        this.state.fail(step, this.state.errorFor(step));
      }
      if (!this.state.session.isGenerationCurrent(this.state.expectedGeneration)) {
        return this.state.result(this, 'SESSION_GENERATION_CHANGED');
      }
    }

    if (this.state.server.status !== 'CONFIRMED') {
      if (!this.state.session.isGenerationCurrent(this.state.expectedGeneration)) {
        return this.state.result(this, 'SESSION_GENERATION_CHANGED');
      }
      this.state.server = await boundedServerLogout(
        this.state.serverLogout,
        this.state.serverLogoutTimeoutMs,
      );
      if (!this.state.session.isGenerationCurrent(this.state.expectedGeneration)) {
        return this.state.result(this, 'SESSION_GENERATION_CHANGED');
      }
    }

    const result = this.state.result(this);
    if (this.pendingSteps().length === 0) this.settledResult = result;
    return result;
  }
}

class LogoutExecutionState {
  readonly receipts: Record<LocalReceiptKey, MobileLogoutLocalStepReceipt> = {
    pendingQueue: SKIPPED_STEP(),
    evidence: SKIPPED_STEP(),
    sessionSecret: SKIPPED_STEP(),
    signingKey: SKIPPED_STEP(),
    queryScope: SKIPPED_STEP(),
    vault: SKIPPED_STEP(),
  };
  readonly retryTasks = new Map<LocalStepName, LocalRetryTask>();
  server: ServerLogoutOutcome = { status: 'REJECTED', errorCode: 'SERVER_LOGOUT_UNCONFIRMED' };
  expectedGeneration: number;

  constructor(
    readonly session: MemoryAccessSession,
    initialGeneration: number,
    readonly serverLogout: () => Promise<unknown>,
    readonly serverLogoutTimeoutMs: number,
  ) {
    this.expectedGeneration = initialGeneration;
  }

  complete(step: LocalStepName): void {
    this.receipts[LOCAL_RECEIPT_KEYS[step]] = COMPLETED_STEP();
    this.retryTasks.delete(step);
  }

  fail(step: LocalStepName, errorCode: MobileLogoutErrorCode, retry?: LocalRetryTask): void {
    this.receipts[LOCAL_RECEIPT_KEYS[step]] = FAILED_STEP(errorCode);
    if (retry) this.retryTasks.set(step, retry);
  }

  errorFor(step: LocalStepName): MobileLogoutErrorCode {
    const existing = this.receipts[LOCAL_RECEIPT_KEYS[step]].errorCode;
    if (existing) return existing;
    const fallback: Readonly<Record<LocalStepName, MobileLogoutErrorCode>> = {
      PENDING_QUEUE: 'PENDING_QUEUE_FREEZE_FAILED',
      EVIDENCE: 'EVIDENCE_LIFECYCLE_FREEZE_FAILED',
      SESSION_SECRET: 'REFRESH_TOKEN_REMOVE_FAILED',
      SIGNING_KEY: 'SIGNING_KEY_LOCK_FAILED',
      QUERY_SCOPE: 'QUERY_SCOPE_CLEAR_FAILED',
      VAULT: 'VAULT_LOCK_FAILED',
    };
    return fallback[step];
  }

  result(
    recovery: LogoutRecovery,
    overrideErrorCode?: MobileLogoutErrorCode,
  ): MobileLogoutResult {
    const localClosed = LOCAL_STEP_ORDER.every(
      (step) => this.receipts[LOCAL_RECEIPT_KEYS[step]].status === 'COMPLETED',
    );
    const pendingPreserved = this.receipts.pendingQueue.status === 'COMPLETED'
      && this.receipts.evidence.status === 'COMPLETED';
    const localError = LOCAL_STEP_ORDER
      .map((step) => this.receipts[LOCAL_RECEIPT_KEYS[step]].errorCode)
      .find((errorCode): errorCode is MobileLogoutErrorCode => errorCode !== null);
    const errorCode = overrideErrorCode ?? localError ?? this.server.errorCode;
    const steps: MobileLogoutStepsReceipt = Object.freeze({
      pendingQueue: Object.freeze({ ...this.receipts.pendingQueue }),
      evidence: Object.freeze({ ...this.receipts.evidence }),
      sessionSecret: Object.freeze({ ...this.receipts.sessionSecret }),
      signingKey: Object.freeze({ ...this.receipts.signingKey }),
      queryScope: Object.freeze({ ...this.receipts.queryScope }),
      vault: Object.freeze({ ...this.receipts.vault }),
      server: Object.freeze({ ...this.server }),
    });
    const enumerableResult = {
      localClosed,
      pendingPreserved,
      serverConfirmed: this.server.status === 'CONFIRMED',
      serverUnconfirmed: this.server.status !== 'CONFIRMED',
      errorCode,
      steps,
    };
    const result = enumerableResult as MobileLogoutResult;
    Object.defineProperty(result, 'recovery', {
      configurable: false,
      enumerable: false,
      value: recovery.pendingSteps().length > 0 ? recovery : null,
      writable: false,
    });
    return Object.freeze(result);
  }
}

export class MobileLogoutCoordinator {
  private flight: Promise<MobileLogoutResult> | null = null;
  private completed: MobileLogoutResult | null = null;

  constructor(private readonly dependencies: {
    companyId: string;
    principalId: string;
    database: SqlDatabase;
    session: MemoryAccessSession;
    signingKey: DeviceSigningKey;
    serverLogout: () => Promise<unknown>;
    lockVault: () => Promise<void>;
    clearQueryScope: () => Promise<void> | void;
    evidenceLifecycle: EvidenceLogoutLifecycle;
    serverLogoutTimeoutMs?: number;
  }) {}

  logout(): Promise<MobileLogoutResult> {
    if (this.completed) return Promise.resolve(this.completed);
    if (this.flight) return this.flight;
    this.flight = this.execute().then((result) => {
      this.completed = result;
      return result;
    }).finally(() => { this.flight = null; });
    return this.flight;
  }

  private async execute(): Promise<MobileLogoutResult> {
    const generation = this.dependencies.session.captureGeneration();
    const timeoutMs = this.dependencies.serverLogoutTimeoutMs ?? 3_000;
    const state = new LogoutExecutionState(
      this.dependencies.session,
      generation,
      this.dependencies.serverLogout,
      timeoutMs,
    );
    const recovery = new LogoutRecovery(state);
    // Start revocation immediately, but never let network latency hold the
    // decrypted vault or in-memory credentials open.
    const serverOutcome = boundedServerLogout(this.dependencies.serverLogout, timeoutMs);

    const freezePending = () => freezePendingOperationsForLogout(this.dependencies);
    try {
      await freezePending();
      state.complete('PENDING_QUEUE');
    } catch {
      state.fail('PENDING_QUEUE', 'PENDING_QUEUE_FREEZE_FAILED', freezePending);
    }
    if (!this.dependencies.session.isGenerationCurrent(generation)) {
      return this.sessionChanged(state, recovery, serverOutcome);
    }

    const preserveEvidence = async () => {
      const evidence = await this.dependencies.evidenceLifecycle.prepareForCredentialPurge(
        'LOGOUT',
        () => this.dependencies.session.isGenerationCurrent(state.expectedGeneration),
      );
      if (!evidence.pendingPreserved) throw new Error('EVIDENCE_PENDING_NOT_PRESERVED');
    };
    try {
      await preserveEvidence();
      state.complete('EVIDENCE');
    } catch (cause) {
      const errorCode = cause instanceof Error && cause.message === 'EVIDENCE_PENDING_NOT_PRESERVED'
        ? 'EVIDENCE_PENDING_NOT_PRESERVED'
        : 'EVIDENCE_LIFECYCLE_FREEZE_FAILED';
      state.fail('EVIDENCE', errorCode, preserveEvidence);
    }
    if (!this.dependencies.session.isGenerationCurrent(generation)) {
      return this.sessionChanged(state, recovery, serverOutcome);
    }

    const logoutAttempt = this.dependencies.session.logoutIfGeneration(generation);
    const logoutGeneration = this.dependencies.session.captureGeneration();
    state.expectedGeneration = logoutGeneration;
    let sessionClaimed = false;
    try {
      sessionClaimed = await logoutAttempt;
      if (sessionClaimed && this.dependencies.session.isGenerationCurrent(logoutGeneration)) {
        state.complete('SESSION_SECRET');
      }
    } catch {
      if (logoutGeneration !== generation
        && this.dependencies.session.isGenerationCurrent(logoutGeneration)) {
        state.fail('SESSION_SECRET', 'REFRESH_TOKEN_REMOVE_FAILED', () => this.retrySessionSecret(state));
      } else {
        return this.sessionChanged(state, recovery, serverOutcome);
      }
    }
    if (!sessionClaimed && state.receipts.sessionSecret.status !== 'FAILED') {
      return this.sessionChanged(state, recovery, serverOutcome);
    }
    if (!this.dependencies.session.isGenerationCurrent(state.expectedGeneration)) {
      return this.sessionChanged(state, recovery, serverOutcome);
    }

    this.runSyncStep(
      state,
      'SIGNING_KEY',
      'SIGNING_KEY_LOCK_FAILED',
      () => this.dependencies.signingKey.destroy(),
    );
    if (!this.dependencies.session.isGenerationCurrent(state.expectedGeneration)) {
      return this.sessionChanged(state, recovery, serverOutcome);
    }

    await this.runAsyncStep(
      state,
      'QUERY_SCOPE',
      'QUERY_SCOPE_CLEAR_FAILED',
      () => Promise.resolve(this.dependencies.clearQueryScope()),
    );
    if (!this.dependencies.session.isGenerationCurrent(state.expectedGeneration)) {
      return this.sessionChanged(state, recovery, serverOutcome);
    }

    await this.runAsyncStep(
      state,
      'VAULT',
      'VAULT_LOCK_FAILED',
      this.dependencies.lockVault,
    );
    if (!this.dependencies.session.isGenerationCurrent(state.expectedGeneration)) {
      return this.sessionChanged(state, recovery, serverOutcome);
    }

    state.server = await serverOutcome;
    if (!this.dependencies.session.isGenerationCurrent(state.expectedGeneration)) {
      return state.result(recovery, 'SESSION_GENERATION_CHANGED');
    }
    return state.result(recovery);
  }

  private async retrySessionSecret(state: LogoutExecutionState): Promise<void> {
    const expectedGeneration = state.expectedGeneration;
    const attempt = this.dependencies.session.logoutIfGeneration(expectedGeneration);
    const nextGeneration = this.dependencies.session.captureGeneration();
    state.expectedGeneration = nextGeneration;
    try {
      const claimed = await attempt;
      if (!claimed || !this.dependencies.session.isGenerationCurrent(nextGeneration)) {
        throw new Error('SESSION_GENERATION_CHANGED');
      }
    } catch (cause) {
      if (!this.dependencies.session.isGenerationCurrent(nextGeneration)) throw cause;
      throw new Error('REFRESH_TOKEN_REMOVE_FAILED');
    }
  }

  private runSyncStep(
    state: LogoutExecutionState,
    step: LocalStepName,
    errorCode: MobileLogoutErrorCode,
    task: () => void,
  ): void {
    try {
      task();
      state.complete(step);
    } catch {
      state.fail(step, errorCode, async () => task());
    }
  }

  private async runAsyncStep(
    state: LogoutExecutionState,
    step: LocalStepName,
    errorCode: MobileLogoutErrorCode,
    task: LocalRetryTask,
  ): Promise<void> {
    try {
      await task();
      state.complete(step);
    } catch {
      state.fail(step, errorCode, task);
    }
  }

  private async sessionChanged(
    state: LogoutExecutionState,
    recovery: LogoutRecovery,
    serverOutcome: Promise<ServerLogoutOutcome>,
  ): Promise<MobileLogoutResult> {
    state.server = await serverOutcome;
    return state.result(recovery, 'SESSION_GENERATION_CHANGED');
  }
}
