import type { MobilePrincipalSnapshot } from '@neryth/shared/mobile';
import type { ReturnTypeOfBootstrap } from './types';
import { parseBootstrapResponse } from '@/api/client';
import type { SqlDatabase } from '@/db/types';
import { persistAuthorization } from '@/sync/authorization';

export type CachedBootstrap = {
  bootstrap: ReturnTypeOfBootstrap;
  receivedMonotonicMs: number;
  cachedAt: string;
};

export function assertMeBootstrapCoherent(
  me: { principal: MobilePrincipalSnapshot },
  bootstrap: ReturnTypeOfBootstrap,
): void {
  if (me.principal.companyId !== bootstrap.principal.companyId
    || me.principal.principalId !== bootstrap.principal.principalId
    || me.principal.authzVersion !== bootstrap.principal.authzVersion
    || me.principal.role !== bootstrap.principal.role
    || me.principal.assignedFacilityIds.length !== bootstrap.principal.assignedFacilityIds.length
    || me.principal.assignedFacilityIds.some((id) => !bootstrap.principal.assignedFacilityIds.includes(id))) {
    throw new Error('MOBILE_BOOTSTRAP_AUTHORIZATION_MISMATCH');
  }
}

export async function persistBootstrapCache(input: {
  database: SqlDatabase;
  bootstrap: ReturnTypeOfBootstrap;
  receivedMonotonicMs: number;
}): Promise<void> {
  const { principal } = input.bootstrap;
  await persistAuthorization({
    database: input.database,
    principal,
    leases: input.bootstrap.leases,
    receivedMonotonicMs: input.receivedMonotonicMs,
  });
  const cachedAt = new Date().toISOString();
  await input.database.runAsync(
    `INSERT INTO runtime_bootstrap_cache(company_id,principal_id,authz_version,bootstrap_json,
      received_monotonic_ms,cached_at,quarantined_at,quarantine_reason)
     VALUES (?,?,?,?,?,?,NULL,NULL)
     ON CONFLICT(company_id,principal_id) DO UPDATE SET authz_version=excluded.authz_version,
      bootstrap_json=excluded.bootstrap_json,received_monotonic_ms=excluded.received_monotonic_ms,
      cached_at=excluded.cached_at,quarantined_at=NULL,quarantine_reason=NULL`,
    principal.companyId, principal.principalId, principal.authzVersion,
    JSON.stringify(input.bootstrap), Math.floor(input.receivedMonotonicMs), cachedAt,
  );
}

export async function loadBootstrapCache(input: {
  database: SqlDatabase;
  companyId: string;
  principalId: string;
  wallNow?: () => number;
}): Promise<CachedBootstrap | null> {
  const row = await input.database.getFirstAsync<{
    bootstrap_json: string;
    received_monotonic_ms: number;
    cached_at: string;
    quarantined_at: string | null;
  }>(
    `SELECT bootstrap_json,received_monotonic_ms,cached_at,quarantined_at
     FROM runtime_bootstrap_cache WHERE company_id=? AND principal_id=?`,
    input.companyId, input.principalId,
  );
  if (!row || row.quarantined_at) return null;
  let bootstrap: ReturnTypeOfBootstrap;
  try { bootstrap = parseBootstrapResponse(JSON.parse(row.bootstrap_json)); } catch {
    await quarantineBootstrapCache(input.database, input.companyId, input.principalId, 'BOOTSTRAP_CACHE_INVALID');
    return null;
  }
  if (bootstrap.principal.companyId !== input.companyId || bootstrap.principal.principalId !== input.principalId) {
    await quarantineBootstrapCache(input.database, input.companyId, input.principalId, 'BOOTSTRAP_CACHE_SCOPE_MISMATCH');
    return null;
  }
  const now = (input.wallNow ?? Date.now)();
  const issuedAt = Date.parse(bootstrap.principal.issuedAt);
  if (!Number.isFinite(issuedAt) || now < issuedAt - 5 * 60_000 || now - issuedAt > 30 * 24 * 60 * 60_000) {
    await quarantineBootstrapCache(input.database, input.companyId, input.principalId, 'BOOTSTRAP_CACHE_STALE');
    return null;
  }
  return { bootstrap, receivedMonotonicMs: row.received_monotonic_ms, cachedAt: row.cached_at };
}

export async function quarantineBootstrapCache(
  database: SqlDatabase,
  companyId: string,
  principalId: string,
  reason: string,
): Promise<void> {
  const now = new Date().toISOString();
  await database.withExclusiveTransactionAsync(async (transaction) => {
    await transaction.runAsync(
      `UPDATE runtime_bootstrap_cache SET quarantined_at=?,quarantine_reason=?
       WHERE company_id=? AND principal_id=? AND quarantined_at IS NULL`,
      now, reason, companyId, principalId,
    );
    await transaction.runAsync(
      `UPDATE work_item SET sync_state='QUARANTINED',quarantine_reason=?,updated_at=?
       WHERE company_id=? AND principal_id=? AND tombstone=0`,
      reason, now, companyId, principalId,
    );
    await transaction.runAsync(
      `UPDATE operation_status SET state='QUARANTINED',last_error_code=?,updated_at=?
       WHERE state IN ('QUEUED','RETRYABLE','ACCEPTED') AND op_id IN (
         SELECT op_id FROM operation_envelope WHERE company_id=? AND principal_id=?)`,
      reason, now, companyId, principalId,
    );
  });
}
