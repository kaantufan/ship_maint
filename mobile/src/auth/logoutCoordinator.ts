import type { MemoryAccessSession } from './session';
import type { SqlDatabase } from '@/db/types';
import type { DeviceSigningKey } from '@/security/deviceSigning';

export type MobileLogoutResult = {
  serverRevoked: boolean;
  localClosed: boolean;
  pendingPreserved: boolean;
  errorCode: string | null;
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

type ServerLogoutOutcome = { revoked: boolean; errorCode: string | null };

function boundedServerLogout(task: () => Promise<unknown>, timeoutMs: number): Promise<ServerLogoutOutcome> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (outcome: ServerLogoutOutcome) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(outcome);
    };
    const timer = setTimeout(() => finish({ revoked: false, errorCode: 'SERVER_LOGOUT_TIMEOUT' }), timeoutMs);
    Promise.resolve().then(task).then(
      () => finish({ revoked: true, errorCode: null }),
      () => finish({ revoked: false, errorCode: 'SERVER_LOGOUT_UNCONFIRMED' }),
    );
  });
}

export class MobileLogoutCoordinator {
  private flight: Promise<MobileLogoutResult> | null = null;

  constructor(private readonly dependencies: {
    companyId: string;
    principalId: string;
    database: SqlDatabase;
    session: MemoryAccessSession;
    signingKey: DeviceSigningKey;
    serverLogout: () => Promise<unknown>;
    lockVault: () => Promise<void>;
    clearQueryScope: () => Promise<void> | void;
    serverLogoutTimeoutMs?: number;
  }) {}

  logout(): Promise<MobileLogoutResult> {
    if (this.flight) return this.flight;
    this.flight = this.execute().finally(() => { this.flight = null; });
    return this.flight;
  }

  private async execute(): Promise<MobileLogoutResult> {
    const generation = this.dependencies.session.captureGeneration();
    // Start revocation immediately, but never let network latency hold the
    // decrypted vault or in-memory credentials open.
    const serverOutcome = boundedServerLogout(
      this.dependencies.serverLogout,
      this.dependencies.serverLogoutTimeoutMs ?? 3_000,
    );

    let pendingPreserved = true;
    let localErrorCode: string | null = null;
    try {
      await freezePendingOperationsForLogout(this.dependencies);
    } catch {
      pendingPreserved = false;
      localErrorCode = 'PENDING_QUEUE_FREEZE_FAILED';
    }

    let claimed = false;
    let localClosed = true;
    try {
      claimed = await this.dependencies.session.logoutIfGeneration(generation);
    } catch {
      claimed = true;
      localClosed = false;
      localErrorCode = localErrorCode ?? 'REFRESH_TOKEN_REMOVE_FAILED';
    }
    if (!claimed) {
      const server = await serverOutcome;
      return {
        serverRevoked: server.revoked, localClosed: false, pendingPreserved,
        errorCode: 'SESSION_GENERATION_CHANGED',
      };
    }
    try { this.dependencies.signingKey.destroy(); } catch {
      localClosed = false;
      localErrorCode = localErrorCode ?? 'SIGNING_KEY_LOCK_FAILED';
    }
    try { await this.dependencies.clearQueryScope(); } catch {
      localClosed = false;
      localErrorCode = localErrorCode ?? 'QUERY_SCOPE_CLEAR_FAILED';
    }
    try { await this.dependencies.lockVault(); } catch {
      localClosed = false;
      localErrorCode = localErrorCode ?? 'VAULT_LOCK_FAILED';
    }

    const server = await serverOutcome;
    return {
      serverRevoked: server.revoked,
      localClosed,
      pendingPreserved,
      errorCode: localErrorCode ?? server.errorCode,
    };
  }
}
