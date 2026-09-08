import { emitSyncProgress, type SyncProgressPoint } from './progressDiagnostics';
import {
  MobileApiError,
  MobileProtocolError,
  MobileTransportError,
  type MobileApiClient,
} from '@/api/client';
import type { SqlDatabase } from '@/db/types';
import { applyChangePageAtomically } from './changeFeed';
import {
  applyReceiptsAtomically,
  DurableBatchIntegrityError,
  loadDurableBatch,
  quarantineDurableBatch,
  type DurableBatch,
} from './journal';
import {
  assertMobileOperationAuthorized,
  type MobileOfflineAuthorizationContext,
} from './authorization';

const MAX_CHANGE_PAGES_PER_KICK = 10;

export function fullJitterDelay(attempt: number, random = Math.random): number {
  const exponent = Math.max(0, Math.min(30, attempt - 1));
  return Math.floor(random() * Math.min(300_000, 2_000 * (2 ** exponent)));
}

export function retryDelay(error: MobileApiError, attempt: number, now = Date.now(), random = Math.random): number {
  if (error.status === 429 && error.retryAfter) {
    if (/^[0-9]+$/.test(error.retryAfter)) return Math.min(300_000, Number(error.retryAfter) * 1_000);
    const parsed = Date.parse(error.retryAfter);
    if (Number.isFinite(parsed)) return Math.min(300_000, Math.max(0, parsed - now));
  }
  return fullJitterDelay(attempt, random);
}

export type MobileAuthorizationProvider = (
  batch: DurableBatch['batch'],
) => MobileOfflineAuthorizationContext | Promise<MobileOfflineAuthorizationContext>;

function retryableRemoteFailure(error: unknown): boolean {
  return error instanceof MobileTransportError
    || (error instanceof MobileApiError && (error.status === 429 || error.status >= 500));
}

function failureCode(error: unknown): string {
  if (error instanceof MobileApiError || error instanceof MobileProtocolError || error instanceof MobileTransportError) {
    return error.code;
  }
  return 'MOBILE_PROTOCOL_INVALID';
}

export class MobileSyncEngine {
  private readonly flights = new Map<string, Promise<void>>();
  private readonly blockedCorruptBatches = new Set<string>();
  private readonly localRecovery = new Map<string, { attempt: number; retryAt: number }>();
  private readonly pendingReceipts = new Map<string, Awaited<ReturnType<MobileApiClient['pollBatch']>>>();

  constructor(
    private readonly database: SqlDatabase,
    private readonly api: MobileApiClient,
    private readonly authorizationProvider: MobileAuthorizationProvider,
    private readonly now: () => number = Date.now,
    private readonly random: () => number = Math.random,
    private readonly diagnostic?: (point: SyncProgressPoint) => void,
  ) {}

  kick(batchId: string): Promise<void> {
    const active = this.flights.get(batchId);
    if (active) return active;
    const flight = this.execute(batchId).finally(() => {
      if (this.flights.get(batchId) === flight) this.flights.delete(batchId);
    });
    this.flights.set(batchId, flight);
    return flight;
  }

  async drainReady(limit = 50): Promise<PromiseSettledResult<void>[]> {
    const rows = await this.database.getAllAsync<{ batch_id: string }>(
      `SELECT batch_id FROM (
         SELECT batch_id,updated_at FROM sync_batch_runtime
          WHERE state IN ('QUEUED','RETRYABLE','ACCEPTED') AND (retry_at IS NULL OR retry_at<=?)
         UNION
         SELECT batch_id,updated_at FROM sync_change_convergence
          WHERE state='PENDING' AND (retry_at IS NULL OR retry_at<=?)
       ) ORDER BY updated_at ASC LIMIT ?`,
      new Date(this.now()).toISOString(), new Date(this.now()).toISOString(), limit,
    );
    return Promise.allSettled(rows.map(({ batch_id: batchId }) => this.kick(batchId)));
  }

  async nextProgressAt(): Promise<number | null> {
    const row = await this.database.getFirstAsync<{ retry_at: string | null; updated_at: string }>(
      `SELECT retry_at,updated_at FROM (
         SELECT retry_at,updated_at FROM sync_batch_runtime
          WHERE state IN ('QUEUED','RETRYABLE','ACCEPTED')
         UNION ALL
         SELECT retry_at,updated_at FROM sync_change_convergence
          WHERE state='PENDING'
       ) ORDER BY COALESCE(retry_at,updated_at) ASC LIMIT 1`,
    );
    if (!row) return null;
    const parsed = Date.parse(row.retry_at ?? row.updated_at);
    if (!row.retry_at && Number.isFinite(parsed)) return parsed + 2_000;
    return Number.isFinite(parsed) ? parsed : this.now();
  }

  private async execute(batchId: string): Promise<void> {
    if (this.blockedCorruptBatches.has(batchId)) return;
    const recovery = this.localRecovery.get(batchId);
    if (recovery && recovery.retryAt > this.now()) return;

    let durable: DurableBatch;
    try {
      emitSyncProgress(this.diagnostic, { stage: 'LOAD_BATCH', status: 'START', state: 'UNKNOWN' });
      durable = await loadDurableBatch(this.database, batchId);
      emitSyncProgress(this.diagnostic, { stage: 'LOAD_BATCH', status: 'PASS', state: durable.runtimeState });
      this.localRecovery.delete(batchId);
    } catch (error) {
      emitSyncProgress(this.diagnostic, { stage: 'LOAD_BATCH', status: 'FAIL', state: 'UNKNOWN' });
      await this.handleDurableLoadFailure(batchId, error);
      throw error;
    }
    if (durable.runtimeState === 'QUARANTINED' || durable.runtimeState === 'FROZEN') return;
    if (durable.runtimeState === 'TERMINAL') {
      if (durable.changeState === 'PENDING'
        && (!durable.changeRetryAt || Date.parse(durable.changeRetryAt) <= this.now())) {
        emitSyncProgress(this.diagnostic, { stage: 'CONVERGE', status: 'START', state: durable.runtimeState });
        await this.convergeChanges(durable);
        emitSyncProgress(this.diagnostic, { stage: 'CONVERGE', status: 'PASS', state: durable.runtimeState });
      }
      return;
    }
    if (durable.retryAt && Date.parse(durable.retryAt) > this.now()) return;

    let receipt = this.pendingReceipts.get(batchId);
    if (durable.runtimeState !== 'ACCEPTED' && !receipt) {
      try {
        const authorization = await this.authorizationProvider(durable.batch);
        if (authorization.leaseToken !== durable.batch.offlineLeaseToken) {
          throw new Error('OFFLINE_LEASE_TOKEN_MISMATCH');
        }
        for (const operation of durable.batch.operations) {
          assertMobileOperationAuthorized({
            authorization,
            companyId: operation.companyId,
            principalId: operation.principalId,
            facilityId: operation.facilityId,
            deviceId: operation.deviceId,
            authzVersion: operation.authzVersion,
            operationType: operation.operationType,
            entityType: operation.entityType,
          });
        }
      } catch (error) {
        await quarantineDurableBatch(this.database, batchId, 'AUTHORIZATION_REVOKED');
        throw error;
      }
    }

    if (!receipt) {
      try {
        emitSyncProgress(this.diagnostic, { stage: durable.runtimeState === 'ACCEPTED' ? 'POLL' : 'SUBMIT', status: 'START', state: durable.runtimeState });
        receipt = durable.runtimeState === 'ACCEPTED'
          ? await this.api.pollBatch(batchId, undefined, durable.batch.protocolVersion)
          : await this.api.submitBatchWire(durable.wireBatchJson);
        emitSyncProgress(this.diagnostic, { stage: durable.runtimeState === 'ACCEPTED' ? 'POLL' : 'SUBMIT', status: 'PASS', state: durable.runtimeState });
        // Keep an acknowledged server receipt in memory until its entire
        // SQLite transaction commits. A temporary SQLITE_FULL must never
        // cause this runtime to re-submit the mutation body.
        this.pendingReceipts.set(batchId, receipt);
      } catch (error) {
        try {
          emitSyncProgress(this.diagnostic, { stage: durable.runtimeState === 'ACCEPTED' ? 'POLL' : 'SUBMIT', status: 'FAIL', state: durable.runtimeState });
          await this.recordMutationFailure(durable, error);
        } catch {
          this.scheduleLocalRecovery(batchId);
        }
        throw error;
      }
    }

    let outcome: Awaited<ReturnType<typeof applyReceiptsAtomically>>;
    try {
      emitSyncProgress(this.diagnostic, { stage: 'APPLY_RECEIPT', status: 'START', state: durable.runtimeState });
      outcome = await applyReceiptsAtomically({
        database: this.database,
        batchId,
        expectedOperationIds: durable.batch.operations.map((operation) => operation.opId),
        results: receipt.operations,
      });
      emitSyncProgress(this.diagnostic, { stage: 'APPLY_RECEIPT', status: 'PASS', state: outcome.state });
      this.pendingReceipts.delete(batchId);
      this.localRecovery.delete(batchId);
    } catch (error) {
      emitSyncProgress(this.diagnostic, { stage: 'APPLY_RECEIPT', status: 'FAIL', state: durable.runtimeState });
      if (error instanceof Error && error.message.startsWith('RECEIPT_')) {
        this.pendingReceipts.delete(batchId);
      } else {
        await this.recordReceiptPersistenceFailure(durable);
      }
      throw error;
    }
    if (outcome.terminal) {
      emitSyncProgress(this.diagnostic, { stage: 'CONVERGE', status: 'START', state: 'TERMINAL' });
      await this.convergeChanges({ ...durable, changeState: 'PENDING' });
      emitSyncProgress(this.diagnostic, { stage: 'CONVERGE', status: 'PASS', state: 'TERMINAL' });
    }
  }

  private async handleDurableLoadFailure(batchId: string, error: unknown): Promise<void> {
    if (error instanceof DurableBatchIntegrityError) {
      try {
        await quarantineDurableBatch(this.database, batchId, error.code);
        this.blockedCorruptBatches.add(batchId);
        this.localRecovery.delete(batchId);
        return;
      } catch {
        // The database may itself be unavailable/full. Fall through to an
        // in-memory bounded retry so one bad row cannot create a hot loop.
      }
    }
    const { retryAt } = this.scheduleLocalRecovery(batchId);
    try {
      await this.database.runAsync(
        `UPDATE sync_batch_runtime SET attempt_count=attempt_count+1,retry_at=?,last_error_code=?,updated_at=? WHERE batch_id=?`,
        new Date(retryAt).toISOString(),
        error instanceof DurableBatchIntegrityError ? error.code : 'MOBILE_LOCAL_DURABLE_LOAD_RETRY',
        new Date(this.now()).toISOString(), batchId,
      );
    } catch {
      // The in-memory deadline remains authoritative for this process.
    }
  }

  private async recordReceiptPersistenceFailure(durable: DurableBatch): Promise<void> {
    const { attempt, retryAt } = this.scheduleLocalRecovery(durable.batch.batchId);
    try {
      await this.database.runAsync(
        `UPDATE sync_batch_runtime SET state='ACCEPTED',attempt_count=?,retry_at=?,
          last_error_code='MOBILE_RECEIPT_PERSIST_RETRY',updated_at=?
         WHERE batch_id=? AND state IN ('QUEUED','ACCEPTED','RETRYABLE')`,
        Math.max(durable.attemptCount + 1, attempt), new Date(retryAt).toISOString(),
        new Date(this.now()).toISOString(), durable.batch.batchId,
      );
    } catch {
      // Preserve the receipt in memory and honor the bounded retry deadline.
    }
  }

  private scheduleLocalRecovery(batchId: string): { attempt: number; retryAt: number } {
    const attempt = (this.localRecovery.get(batchId)?.attempt ?? 0) + 1;
    const retryAt = this.now() + fullJitterDelay(attempt, this.random);
    const recovery = { attempt, retryAt };
    this.localRecovery.set(batchId, recovery);
    return recovery;
  }

  private async convergeChanges(durable: DurableBatch): Promise<void> {
    let cursorRow = await this.database.getFirstAsync<{ cursor: string | null }>(
      `SELECT cursor FROM change_cursor WHERE company_id=? AND principal_id=? AND facility_id=?`,
      durable.batch.companyId, durable.batch.principalId, durable.batch.facilityId,
    );
    let cursor = cursorRow?.cursor ?? null;
    for (let pageIndex = 0; pageIndex < MAX_CHANGE_PAGES_PER_KICK; pageIndex += 1) {
      let page: Awaited<ReturnType<MobileApiClient['changes']>>;
      try {
        page = await this.api.changes(durable.batch.facilityId, cursor);
      } catch (error) {
        await this.recordChangeFailure(durable, error, false);
        throw error;
      }
      if (page.cursor !== cursor || (page.hasMore && (!page.nextCursor || page.nextCursor === cursor))) {
        const error = new MobileProtocolError();
        await this.recordChangeFailure(durable, error, false);
        throw error;
      }
      try {
        await applyChangePageAtomically({
          database: this.database,
          companyId: durable.batch.companyId,
          principalId: durable.batch.principalId,
          facilityId: durable.batch.facilityId,
          page,
        });
      } catch (error) {
        await this.recordChangeFailure(
          durable,
          error,
          !(error instanceof Error && error.message === 'FOREIGN_SCOPE_CHANGE'),
        );
        throw error;
      }
      cursor = page.nextCursor;
      if (!page.hasMore) {
        await this.database.runAsync(
          `UPDATE sync_change_convergence SET state='CONVERGED',retry_at=NULL,last_error_code=NULL,updated_at=? WHERE batch_id=?`,
          new Date(this.now()).toISOString(), durable.batch.batchId,
        );
        return;
      }
    }
    await this.database.runAsync(
      `UPDATE sync_change_convergence SET state='PENDING',retry_at=?,updated_at=? WHERE batch_id=?`,
      new Date(this.now()).toISOString(), new Date(this.now()).toISOString(), durable.batch.batchId,
    );
  }

  private async recordMutationFailure(durable: DurableBatch, error: unknown): Promise<void> {
    const attempt = durable.attemptCount + 1;
    const retryable = retryableRemoteFailure(error);
    const delay = error instanceof MobileApiError
      ? retryDelay(error, attempt, this.now(), this.random)
      : fullJitterDelay(attempt, this.random);
    const state = retryable
      ? durable.runtimeState === 'ACCEPTED' ? 'ACCEPTED' : 'RETRYABLE'
      : 'QUARANTINED';
    const operationState = retryable
      ? durable.runtimeState === 'ACCEPTED' ? 'ACCEPTED' : 'RETRYABLE'
      : 'QUARANTINED';
    const code = failureCode(error);
    const now = new Date(this.now()).toISOString();
    const retryAt = retryable ? new Date(this.now() + delay).toISOString() : null;
    await this.database.withExclusiveTransactionAsync(async (transaction) => {
      await transaction.runAsync(
        `UPDATE sync_batch_runtime SET state=?,attempt_count=?,retry_at=?,last_error_code=?,updated_at=?
         WHERE batch_id=? AND state IN ('QUEUED','ACCEPTED','RETRYABLE')`,
        state, attempt, retryAt, code, now, durable.batch.batchId,
      );
      await transaction.runAsync(
        `UPDATE operation_status SET state=?,attempt_count=?,retry_at=?,last_error_code=?,updated_at=?
         WHERE op_id IN (SELECT op_id FROM operation_envelope WHERE batch_id=?)
           AND state IN ('QUEUED','RETRYABLE','ACCEPTED')`,
        operationState, attempt, retryAt, code, now, durable.batch.batchId,
      );
    });
  }

  private async recordChangeFailure(durable: DurableBatch, error: unknown, localApplyFailure: boolean): Promise<void> {
    const attempt = durable.changeAttemptCount + 1;
    const retryable = localApplyFailure || retryableRemoteFailure(error);
    const delay = error instanceof MobileApiError
      ? retryDelay(error, attempt, this.now(), this.random)
      : fullJitterDelay(attempt, this.random);
    await this.database.runAsync(
      `UPDATE sync_change_convergence SET state=?,attempt_count=?,retry_at=?,last_error_code=?,updated_at=? WHERE batch_id=?`,
      retryable ? 'PENDING' : 'NEEDS_ACTION', attempt,
      retryable ? new Date(this.now() + delay).toISOString() : null,
      localApplyFailure ? 'MOBILE_LOCAL_CHANGE_APPLY_RETRY' : failureCode(error),
      new Date(this.now()).toISOString(), durable.batch.batchId,
    );
  }
}
