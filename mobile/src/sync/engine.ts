import type { MobileSyncBatchRequest } from '@neryth/shared/mobile';
import { MobileApiError, type MobileApiClient } from '@/api/client';
import type { SqlDatabase } from '@/db/types';
import { applyChangePageAtomically } from './changeFeed';
import { applyReceiptsAtomically } from './journal';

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

export class MobileSyncEngine {
  private flight: Promise<void> | null = null;
  constructor(private readonly database: SqlDatabase, private readonly api: MobileApiClient) {}

  run(input: { batch: MobileSyncBatchRequest; cursor: string | null }): Promise<void> {
    if (this.flight) return this.flight;
    this.flight = this.execute(input).finally(() => { this.flight = null; });
    return this.flight;
  }

  private async execute(input: { batch: MobileSyncBatchRequest; cursor: string | null }): Promise<void> {
    let receipt: Awaited<ReturnType<MobileApiClient['submitBatch']>>;
    try {
      receipt = await this.api.submitBatch(input.batch);
    } catch (error) {
      const current = await this.database.getFirstAsync<{ attempt_count: number | null }>(
        `SELECT max(s.attempt_count) AS attempt_count FROM operation_status s
         JOIN operation_envelope e ON e.op_id=s.op_id WHERE e.batch_id=?`,
        input.batch.batchId,
      );
      const attempt = (current?.attempt_count ?? 0) + 1;
      const retryable = !(error instanceof MobileApiError) || error.status === 429 || error.status >= 500;
      const delay = error instanceof MobileApiError
        ? retryDelay(error, attempt)
        : fullJitterDelay(attempt);
      await this.database.withExclusiveTransactionAsync(async (transaction) => {
        await transaction.runAsync(
          `UPDATE operation_status SET state=?,attempt_count=?,retry_at=?,last_error_code=?,updated_at=?
           WHERE op_id IN (SELECT op_id FROM operation_envelope WHERE batch_id=?)
             AND state IN ('QUEUED','RETRYABLE','ACCEPTED')`,
          retryable ? 'RETRYABLE' : 'QUARANTINED',
          attempt,
          retryable ? new Date(Date.now() + delay).toISOString() : null,
          error instanceof MobileApiError ? error.code : 'MOBILE_NETWORK_RETRY',
          new Date().toISOString(),
          input.batch.batchId,
        );
      });
      throw error;
    }
    await applyReceiptsAtomically({
      database: this.database,
      batchId: input.batch.batchId,
      expectedOperationIds: input.batch.operations.map((operation) => operation.opId),
      results: receipt.operations,
    });
    const page = await this.api.changes(input.batch.facilityId, input.cursor);
    await applyChangePageAtomically({
      database: this.database,
      companyId: input.batch.companyId,
      principalId: input.batch.principalId,
      facilityId: input.batch.facilityId,
      page,
    });
  }
}
