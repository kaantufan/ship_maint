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
  }) {}

  logout(): Promise<MobileLogoutResult> {
    if (this.flight) return this.flight;
    this.flight = this.execute().finally(() => { this.flight = null; });
    return this.flight;
  }

  private async execute(): Promise<MobileLogoutResult> {
    const generation = this.dependencies.session.captureGeneration();
    let serverRevoked = false;
    let errorCode: string | null = null;
    try {
      await this.dependencies.serverLogout();
      serverRevoked = true;
    } catch {
      errorCode = 'SERVER_LOGOUT_UNCONFIRMED';
    }

    if (!this.dependencies.session.isGenerationCurrent(generation)) {
      return { serverRevoked, localClosed: false, pendingPreserved: false, errorCode: 'SESSION_GENERATION_CHANGED' };
    }

    let pendingPreserved = true;
    try {
      await freezePendingOperationsForLogout(this.dependencies);
    } catch {
      pendingPreserved = false;
      errorCode = errorCode ?? 'PENDING_QUEUE_FREEZE_FAILED';
    }

    let claimed = false;
    let localClosed = true;
    try {
      claimed = await this.dependencies.session.logoutIfGeneration(generation);
    } catch {
      // logoutIfGeneration clears the access token synchronously before the
      // SecureStore removal. Continue closing every in-memory/native handle.
      claimed = true;
      localClosed = false;
      errorCode = errorCode ?? 'REFRESH_TOKEN_REMOVE_FAILED';
    }
    if (!claimed) {
      return { serverRevoked, localClosed: false, pendingPreserved, errorCode: 'SESSION_GENERATION_CHANGED' };
    }
    try { this.dependencies.signingKey.destroy(); } catch {
      localClosed = false;
      errorCode = errorCode ?? 'SIGNING_KEY_LOCK_FAILED';
    }
    try { await this.dependencies.clearQueryScope(); } catch {
      localClosed = false;
      errorCode = errorCode ?? 'QUERY_SCOPE_CLEAR_FAILED';
    }
    try { await this.dependencies.lockVault(); } catch {
      localClosed = false;
      errorCode = errorCode ?? 'VAULT_LOCK_FAILED';
    }
    return { serverRevoked, localClosed, pendingPreserved, errorCode };
  }
}
