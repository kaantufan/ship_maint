import type { SqlDatabase } from '@/db/types';

export type RuntimeSyncCheckpointScope = Readonly<{
  companyId: string;
  principalId: string;
  authzVersion: number;
  facilityId: string;
  authorizationRevision: string;
}>;

type RuntimeSyncCheckpointRow = Readonly<{
  company_id: string;
  principal_id: string;
  authz_version: number;
  facility_id: string;
  authorization_revision: string;
  last_successful_sync: string;
}>;

const PERSISTENCE_FAILED = 'MOBILE_LAST_SUCCESSFUL_SYNC_PERSISTENCE_FAILED';
const STALE_RUNTIME = 'MOBILE_RUNTIME_GENERATION_STALE';

function assertScope(scope: RuntimeSyncCheckpointScope): void {
  if (!scope || typeof scope !== 'object'
    || !scope.companyId || !scope.principalId || !scope.facilityId
    || !scope.authorizationRevision
    || !Number.isSafeInteger(scope.authzVersion) || scope.authzVersion <= 0) {
    throw new Error('MOBILE_LAST_SUCCESSFUL_SYNC_SCOPE_INVALID');
  }
}

function isCanonicalTimestamp(value: unknown): value is string {
  if (typeof value !== 'string' || value.length !== 24
    || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)) return false;
  const parsed = new Date(value);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString() === value;
}

function isExactCheckpoint(
  row: RuntimeSyncCheckpointRow | null | undefined,
  scope: RuntimeSyncCheckpointScope,
  timestamp?: string,
  latestAllowedMs?: number,
): row is RuntimeSyncCheckpointRow {
  return row !== null && typeof row === 'object'
    && row.company_id === scope.companyId
    && row.principal_id === scope.principalId
    && row.authz_version === scope.authzVersion
    && row.facility_id === scope.facilityId
    && row.authorization_revision === scope.authorizationRevision
    && isCanonicalTimestamp(row.last_successful_sync)
    && (latestAllowedMs === undefined
      || Date.parse(row.last_successful_sync) <= latestAllowedMs)
    && (timestamp === undefined || row.last_successful_sync === timestamp);
}

function assertRuntimeCurrent(isCurrent: (() => boolean) | undefined): void {
  if (isCurrent && !isCurrent()) throw new Error(STALE_RUNTIME);
}

function normalizePersistenceFailure(error: unknown): Error {
  if (error instanceof Error && error.message === STALE_RUNTIME) return error;
  if (error instanceof Error && error.message === PERSISTENCE_FAILED) return error;
  return new Error(PERSISTENCE_FAILED);
}

/**
 * Stores the completion marker only after the caller has completed its full
 * online pipeline.  The transaction readback is deliberately exact: a
 * malformed or scope-mismatched row cannot become runtime authority.
 */
export async function persistLastSuccessfulSync(input: {
  database: SqlDatabase;
  scope: RuntimeSyncCheckpointScope;
  completedAt: string;
  isCurrent?: () => boolean;
}): Promise<void> {
  assertScope(input.scope);
  if (!isCanonicalTimestamp(input.completedAt)) {
    throw new Error('MOBILE_LAST_SUCCESSFUL_SYNC_TIME_INVALID');
  }
  assertRuntimeCurrent(input.isCurrent);

  try {
    await input.database.withExclusiveTransactionAsync(async (transaction) => {
      assertRuntimeCurrent(input.isCurrent);
      await transaction.runAsync(
        `INSERT INTO runtime_sync_checkpoint(
           company_id,principal_id,authz_version,facility_id,authorization_revision,last_successful_sync
         ) VALUES (?,?,?,?,?,?)
         ON CONFLICT(company_id,principal_id,authz_version,facility_id) DO UPDATE SET
           authorization_revision=excluded.authorization_revision,
           last_successful_sync=excluded.last_successful_sync`,
        input.scope.companyId,
        input.scope.principalId,
        input.scope.authzVersion,
        input.scope.facilityId,
        input.scope.authorizationRevision,
        input.completedAt,
      );
      assertRuntimeCurrent(input.isCurrent);
      const persisted = await transaction.getFirstAsync<RuntimeSyncCheckpointRow>(
        `SELECT company_id,principal_id,authz_version,facility_id,authorization_revision,last_successful_sync
         FROM runtime_sync_checkpoint
         WHERE company_id=? AND principal_id=? AND authz_version=? AND facility_id=?`,
        input.scope.companyId,
        input.scope.principalId,
        input.scope.authzVersion,
        input.scope.facilityId,
      );
      assertRuntimeCurrent(input.isCurrent);
      if (!isExactCheckpoint(persisted, input.scope, input.completedAt)) {
        throw new Error(PERSISTENCE_FAILED);
      }
    });
    // A late owner change after COMMIT must not reach COMPLETE publication.
    assertRuntimeCurrent(input.isCurrent);
  } catch (error) {
    throw normalizePersistenceFailure(error);
  }
}

/**
 * Reads only the exact active authority partition.  Bad, stale, future, or
 * revision-mismatched rows are informationally absent and never grant access.
 */
export async function loadLastSuccessfulSync(input: {
  database: SqlDatabase;
  scope: RuntimeSyncCheckpointScope;
  isCurrent?: () => boolean;
  wallNow?: () => number;
}): Promise<string | null> {
  assertScope(input.scope);
  assertRuntimeCurrent(input.isCurrent);
  let row: RuntimeSyncCheckpointRow | null = null;
  try {
    row = await input.database.getFirstAsync<RuntimeSyncCheckpointRow>(
      `SELECT company_id,principal_id,authz_version,facility_id,authorization_revision,last_successful_sync
       FROM runtime_sync_checkpoint
       WHERE company_id=? AND principal_id=? AND authz_version=? AND facility_id=?`,
      input.scope.companyId,
      input.scope.principalId,
      input.scope.authzVersion,
      input.scope.facilityId,
    );
  } catch (error) {
    if (error instanceof Error && error.message === STALE_RUNTIME) throw error;
    // This metadata is never authority.  A read failure therefore degrades to
    // "never synced" while the caller's current-owner guard remains intact.
    row = null;
  }
  assertRuntimeCurrent(input.isCurrent);
  const wallNow = input.wallNow?.() ?? Date.now();
  // A durable marker from the future is not evidence of a completed sync on
  // this runtime's clock; treat it as absent rather than displaying an
  // unbounded or forged success claim.
  if (!Number.isFinite(wallNow)) return null;
  return isExactCheckpoint(row, input.scope, undefined, wallNow)
    ? row.last_successful_sync
    : null;
}
