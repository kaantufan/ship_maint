import { MobileApiError, type MobileApiClient } from '@/api/client';
import type { SqlDatabase } from '@/db/types';
import { applyChangePageAtomically } from './changeFeed';
import {
  applyReceiptsAtomically,
  loadDurableBatch,
  quarantineDurableBatch,
  type DurableBatch,
} from './journal';
import {
  assertMobileOperationAuthorized,
  type MobileOfflineAuthorizationContext,
} from './authorization';

export function fullJitterDelay(attempt: number, random = Math.random): number {
  return Math.floor(random() * Math.min(300_000, 2_000 * (2 ** Math.max(0, Math.min(30, attempt)))));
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

export class MobileSyncEngine {
  private readonly flights = new Map<string, Promise<void>>();

  constructor(
    private readonly database: SqlDatabase,
    private readonly api: MobileApiClient,
    private readonly authorizationProvider: MobileAuthorizationProvider,
    private readonly now: () => number = Date.now,
    private readonly random: () => number = Math.random,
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
      `SELECT batch_id FROM sync_batch_runtime
       WHERE state IN ('QUEUED','RETRYABLE','ACCEPTED') AND (retry_at IS NULL OR retry_at<=?)
       ORDER BY updated_at ASC LIMIT ?`,
      new Date(this.now()).toISOString(), limit,
    );
    return Promise.allSettled(rows.map(({ batch_id: batchId }) => this.kick(batchId)));
  }

  private async execute(batchId: string): Promise<void> {
    const durable = await loadDurableBatch(this.database, batchId);
    if (durable.runtimeState === 'TERMINAL' || durable.runtimeState === 'QUARANTINED' || durable.runtimeState === 'FROZEN') return;

    if (durable.retryAt && Date.parse(durable.retryAt) > this.now()) return;

    if (durable.runtimeState !== 'ACCEPTED') {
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

    let receipt: Awaited<ReturnType<MobileApiClient['submitBatchWire']>>;
    try {
      receipt = durable.runtimeState === 'ACCEPTED'
        ? await this.api.pollBatch(batchId)
        : await this.api.submitBatchWire(durable.wireBatchJson);
    } catch (error) {
      await this.recordTransportFailure(durable, error);
      throw error;
    }

    const outcome = await applyReceiptsAtomically({
      database: this.database,
      batchId,
      expectedOperationIds: durable.batch.operations.map((operation) => operation.opId),
      results: receipt.operations,
    });
    if (!outcome.terminal) return;

    const cursor = await this.database.getFirstAsync<{ cursor: string | null }>(
      `SELECT cursor FROM change_cursor WHERE company_id=? AND principal_id=? AND facility_id=?`,
      durable.batch.companyId, durable.batch.principalId, durable.batch.facilityId,
    );
    const page = await this.api.changes(durable.batch.facilityId, cursor?.cursor ?? null);
    await applyChangePageAtomically({
      database: this.database,
      companyId: durable.batch.companyId,
      principalId: durable.batch.principalId,
      facilityId: durable.batch.facilityId,
      page,
    });
  }

  private async recordTransportFailure(durable: DurableBatch, error: unknown): Promise<void> {
    const attempt = durable.attemptCount + 1;
    const retryable = !(error instanceof MobileApiError) || error.status === 429 || error.status >= 500;
    const delay = error instanceof MobileApiError
      ? retryDelay(error, attempt, this.now(), this.random)
      : fullJitterDelay(attempt, this.random);
    const state = retryable
      ? durable.runtimeState === 'ACCEPTED' ? 'ACCEPTED' : 'RETRYABLE'
      : 'QUARANTINED';
    const operationState = retryable
      ? durable.runtimeState === 'ACCEPTED' ? 'ACCEPTED' : 'RETRYABLE'
      : 'QUARANTINED';
    const code = error instanceof MobileApiError ? error.code : 'MOBILE_NETWORK_RETRY';
    const now = new Date(this.now()).toISOString();
    const retryAt = retryable ? new Date(this.now() + delay).toISOString() : null;
    await this.database.withExclusiveTransactionAsync(async (transaction) => {
      await transaction.runAsync(
        `UPDATE sync_batch_runtime SET state=?,attempt_count=?,retry_at=?,last_error_code=?,updated_at=? WHERE batch_id=?`,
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
}
