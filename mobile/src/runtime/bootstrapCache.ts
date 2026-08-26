import {
  MobileBootstrapV2ResponseSchema,
  type MobileBootstrapV2Response,
  type MobilePrincipalSnapshot,
} from '@neryth/shared/mobile';
import type { SqlDatabase } from '@/db/types';
import {
  persistAuthorizationWithBootstrapCache,
  quarantineWritableAuthorityInTransaction,
} from '@/sync/authorization';

export type CachedBootstrap = {
  bootstrap: MobileBootstrapV2Response;
  receivedMonotonicMs: number;
  cachedAt: string;
};

export function assertMeBootstrapCoherent(
  me: { principal: MobilePrincipalSnapshot },
  bootstrap: MobileBootstrapV2Response,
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
  bootstrap: MobileBootstrapV2Response;
  receivedMonotonicMs: number;
}): Promise<void> {
  const bootstrap = MobileBootstrapV2ResponseSchema.parse(input.bootstrap);
  const { principal } = bootstrap;
  const cachedAt = new Date().toISOString();
  await persistAuthorizationWithBootstrapCache({
    database: input.database,
    principal,
    accountAccess: bootstrap.accountAccess,
    accountAccessRevision: bootstrap.accountAccessRevision,
    leases: bootstrap.leases,
    receivedMonotonicMs: input.receivedMonotonicMs,
    bootstrapCache: { bootstrapJson: JSON.stringify(bootstrap), cachedAt },
  });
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
    account_access_mode: string;
    account_access_revision: string | null;
  }>(
    `SELECT bootstrap_json,received_monotonic_ms,cached_at,quarantined_at,
       account_access_mode,account_access_revision
     FROM runtime_bootstrap_cache WHERE company_id=? AND principal_id=?`,
    input.companyId, input.principalId,
  );
  if (!row || row.quarantined_at) return null;
  let bootstrap: MobileBootstrapV2Response;
  try { bootstrap = MobileBootstrapV2ResponseSchema.parse(JSON.parse(row.bootstrap_json)); } catch {
    await quarantineBootstrapCache(input.database, input.companyId, input.principalId, 'BOOTSTRAP_CACHE_INVALID');
    return null;
  }
  if (bootstrap.principal.companyId !== input.companyId || bootstrap.principal.principalId !== input.principalId) {
    await quarantineBootstrapCache(input.database, input.companyId, input.principalId, 'BOOTSTRAP_CACHE_SCOPE_MISMATCH');
    return null;
  }
  if (row.account_access_mode !== bootstrap.accountAccess.mode
    || row.account_access_revision !== bootstrap.accountAccessRevision) {
    await quarantineBootstrapCache(input.database, input.companyId, input.principalId, 'BOOTSTRAP_CACHE_AUTHORITY_MISMATCH');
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
    await quarantineWritableAuthorityInTransaction({
      database: transaction, companyId, principalId, reason, now,
    });
  });
}
