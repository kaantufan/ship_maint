import {
  MobileBootstrapV2ResponseSchema,
  MobilePrincipalSnapshotSchema,
  type MobileBootstrapV2Response,
  type MobilePrincipalSnapshot,
} from '@neryth/shared/mobile';
import type { SqlDatabase } from '@/db/types';
import {
  persistAuthorizationWithBootstrapCache,
  quarantineWritableAuthorityInTransaction,
  trustedIssuedAtForAuthorization,
} from '@/sync/authorization';

type ParsedBootstrap = ReturnType<typeof MobileBootstrapV2ResponseSchema.parse>;

type RuntimeBootstrapCacheRow = {
  company_id: string;
  principal_id: string;
  authz_version: number;
  bootstrap_json: string;
  received_monotonic_ms: number;
  cached_at: string;
  quarantined_at: string | null;
  quarantine_reason: string | null;
  account_access_mode: string;
  account_access_revision: string | null;
};

type AuthorizationSnapshotRow = {
  company_id: string;
  principal_id: string;
  authz_version: number;
  role: string;
  snapshot_json: string;
  trusted_issued_at: string;
  received_monotonic_ms: number;
  account_access_mode: string;
  account_access_revision: string | null;
};

type OfflineLeaseRow = {
  lease_id: string;
  company_id: string;
  principal_id: string;
  facility_id: string;
  device_id: string;
  authz_version: number;
  issued_at: string;
  expires_at: string;
  lease_token: string;
  allowed_operations_json: string;
  quarantined_at: string | null;
  account_access_revision: string | null;
};

type RetirementExpectation = {
  required: boolean;
  authzVersion: number;
};

const AUTHORITY_PERSISTENCE_FAILED = 'MOBILE_AUTHORITY_PERSISTENCE_FAILED';

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    const encoded = JSON.stringify(value);
    return encoded === undefined ? 'null' : encoded;
  }
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record).sort().map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`).join(',')}}`;
}

/**
 * This is deliberately the same authority subset used by the transactional
 * writer to decide whether the candidate wire partition must be retired.
 * Cosmetic/bootstrap delivery metadata can rotate without invalidating
 * loader-visible work, while role, facility capabilities, and read kill
 * switches cannot.
 */
function bootstrapRetirementAuthorityGraph(bootstrap: ParsedBootstrap): string {
  return canonicalJson({
    principal: {
      protocolVersion: bootstrap.principal.protocolVersion,
      schemaVersion: bootstrap.principal.schemaVersion,
      companyId: bootstrap.principal.companyId,
      principalId: bootstrap.principal.principalId,
      role: bootstrap.principal.role,
      assignedFacilityIds: [...bootstrap.principal.assignedFacilityIds].sort(),
      authzVersion: bootstrap.principal.authzVersion,
    },
    facilities: [...bootstrap.facilities]
      .sort((left, right) => left.id.localeCompare(right.id))
      .map(({ id, manifest }) => ({
        id,
        manifest: {
          protocolVersion: manifest.protocolVersion,
          schemaVersion: manifest.schemaVersion,
          companyId: manifest.companyId,
          facilityId: manifest.facilityId,
          sector: manifest.sector,
          capabilities: manifest.capabilities,
          authzVersion: manifest.authzVersion,
        },
      })),
    authorizationRevision: bootstrap.authorizationRevision,
    killSwitches: {
      mobileAccessDisabled: bootstrap.killSwitches.mobileAccessDisabled,
      fieldOperationsDisabled: bootstrap.killSwitches.fieldOperationsDisabled,
    },
  });
}

function isExactRetirementAuthority(
  row: RuntimeBootstrapCacheRow | null,
  candidate: ParsedBootstrap,
): boolean {
  if (!row || row.quarantined_at !== null
    || row.company_id !== candidate.principal.companyId
    || row.principal_id !== candidate.principal.principalId
    || row.authz_version !== candidate.principal.authzVersion) return false;
  try {
    const persisted = MobileBootstrapV2ResponseSchema.parse(JSON.parse(row.bootstrap_json));
    return persisted.principal.companyId === candidate.principal.companyId
      && persisted.principal.principalId === candidate.principal.principalId
      && persisted.principal.authzVersion === candidate.principal.authzVersion
      && persisted.authorizationRevision === candidate.authorizationRevision
      && row.account_access_mode === persisted.accountAccess.mode
      && row.account_access_revision === persisted.accountAccessRevision
      && bootstrapRetirementAuthorityGraph(persisted) === bootstrapRetirementAuthorityGraph(candidate);
  } catch {
    return false;
  }
}

async function retirementExpectationFor(
  database: SqlDatabase,
  candidate: ParsedBootstrap,
): Promise<RetirementExpectation> {
  const previous = await database.getFirstAsync<RuntimeBootstrapCacheRow>(
    `SELECT company_id,principal_id,authz_version,bootstrap_json,received_monotonic_ms,
       cached_at,quarantined_at,quarantine_reason,account_access_mode,account_access_revision
     FROM runtime_bootstrap_cache WHERE company_id=? AND principal_id=?`,
    candidate.principal.companyId, candidate.principal.principalId,
  );
  return {
    required: !isExactRetirementAuthority(previous, candidate),
    authzVersion: candidate.principal.authzVersion,
  };
}

function expectedReceivedMonotonicMs(receivedMonotonicMs: number): number {
  return Math.floor(receivedMonotonicMs);
}

function failAuthorityPersistence(): never {
  // Never include a database error or row contents here: lease tokens are
  // secrets and this path is intentionally safe to surface to runtime UI.
  throw new Error(AUTHORITY_PERSISTENCE_FAILED);
}

function exactBootstrapBody(
  persistedJson: string,
  candidate: ParsedBootstrap,
): boolean {
  try {
    const persisted = MobileBootstrapV2ResponseSchema.parse(JSON.parse(persistedJson));
    return canonicalJson(persisted) === canonicalJson(candidate);
  } catch {
    return false;
  }
}

function exactPrincipalBody(
  persistedJson: string,
  candidate: ParsedBootstrap,
): boolean {
  try {
    const persisted = JSON.parse(persistedJson);
    return canonicalJson(MobilePrincipalSnapshotSchema.parse(persisted))
      === canonicalJson(candidate.principal);
  } catch {
    return false;
  }
}

function exactAllowedOperations(
  persistedJson: string,
  expected: readonly string[],
): boolean {
  try {
    const persisted = JSON.parse(persistedJson);
    return canonicalJson(persisted) === canonicalJson(expected);
  } catch {
    return false;
  }
}

async function assertRetiredLoaderAuthority(
  database: SqlDatabase,
  candidate: RetirementExpectation,
  scope: { companyId: string; principalId: string },
): Promise<void> {
  if (!candidate.required) return;

  const visibleWork = await database.getFirstAsync<{ count: number }>(
    `SELECT count(*) AS count FROM work_item
     WHERE company_id=? AND principal_id=? AND authz_version=? AND tombstone=0
       AND (sync_state NOT IN ('QUARANTINED','FROZEN')
         OR (sync_state='QUARANTINED' AND quarantine_reason='WORK_TERMINAL'
           AND json_extract(payload_json,'$.status') IN ('CONFLICT','REJECTED','QUARANTINED')))`,
    scope.companyId, scope.principalId, candidate.authzVersion,
  );
  const liveCursor = await database.getFirstAsync<{ count: number }>(
    `SELECT count(*) AS count FROM my_work_cursor
     WHERE company_id=? AND principal_id=? AND authz_version=? AND cursor IS NOT NULL`,
    scope.companyId, scope.principalId, candidate.authzVersion,
  );
  const selection = await database.getFirstAsync<{ count: number }>(
    `SELECT count(*) AS count FROM work_selection
     WHERE company_id=? AND principal_id=? AND authz_version=?`,
    scope.companyId, scope.principalId, candidate.authzVersion,
  );
  const activeFieldCache = await database.getFirstAsync<{ count: number }>(
    `SELECT count(*) AS count FROM field_projection_cache
     WHERE invalidated_at IS NULL AND company_id=? AND principal_id=? AND authz_version=?`,
    scope.companyId, scope.principalId, candidate.authzVersion,
  );
  const counts = [visibleWork, liveCursor, selection, activeFieldCache];
  if (counts.some((row) => !row || !Number.isSafeInteger(Number(row.count)) || Number(row.count) !== 0)) {
    failAuthorityPersistence();
  }
}

async function assertBootstrapAuthorityReadback(input: {
  database: SqlDatabase;
  bootstrap: ParsedBootstrap;
  cachedAt: string;
  receivedMonotonicMs: number;
  retirement: RetirementExpectation;
}): Promise<void> {
  const { database, bootstrap, cachedAt, receivedMonotonicMs, retirement } = input;
  const received = expectedReceivedMonotonicMs(receivedMonotonicMs);
  const scope = {
    companyId: bootstrap.principal.companyId,
    principalId: bootstrap.principal.principalId,
  };

  const cache = await database.getFirstAsync<RuntimeBootstrapCacheRow>(
    `SELECT company_id,principal_id,authz_version,bootstrap_json,received_monotonic_ms,
       cached_at,quarantined_at,quarantine_reason,account_access_mode,account_access_revision
     FROM runtime_bootstrap_cache WHERE company_id=? AND principal_id=?`,
    scope.companyId, scope.principalId,
  );
  if (!cache
    || cache.company_id !== scope.companyId
    || cache.principal_id !== scope.principalId
    || cache.authz_version !== bootstrap.principal.authzVersion
    || cache.received_monotonic_ms !== received
    || cache.cached_at !== cachedAt
    || cache.quarantined_at !== null
    || cache.quarantine_reason !== null
    || cache.account_access_mode !== bootstrap.accountAccess.mode
    || cache.account_access_revision !== bootstrap.accountAccessRevision
    || !exactBootstrapBody(cache.bootstrap_json, bootstrap)) {
    failAuthorityPersistence();
  }

  const snapshot = await database.getFirstAsync<AuthorizationSnapshotRow>(
    `SELECT company_id,principal_id,authz_version,role,snapshot_json,trusted_issued_at,
       received_monotonic_ms,account_access_mode,account_access_revision
     FROM authorization_snapshot WHERE company_id=? AND principal_id=?`,
    scope.companyId, scope.principalId,
  );
  if (!snapshot
    || snapshot.company_id !== scope.companyId
    || snapshot.principal_id !== scope.principalId
    || snapshot.authz_version !== bootstrap.principal.authzVersion
    || snapshot.role !== bootstrap.principal.role
    || snapshot.trusted_issued_at !== trustedIssuedAtForAuthorization(bootstrap.principal, bootstrap.leases)
    || snapshot.received_monotonic_ms !== received
    || snapshot.account_access_mode !== bootstrap.accountAccess.mode
    || snapshot.account_access_revision !== bootstrap.accountAccessRevision
    || !exactPrincipalBody(snapshot.snapshot_json, bootstrap)) {
    failAuthorityPersistence();
  }

  const leases = await database.getAllAsync<OfflineLeaseRow>(
    `SELECT lease_id,company_id,principal_id,facility_id,device_id,authz_version,
       issued_at,expires_at,lease_token,allowed_operations_json,quarantined_at,
       account_access_revision
     FROM offline_lease
     WHERE company_id=? AND principal_id=? AND quarantined_at IS NULL
     ORDER BY lease_id`,
    scope.companyId, scope.principalId,
  );
  const persistedLeases = [...leases].sort((left, right) => left.lease_id.localeCompare(right.lease_id));
  const expectedLeases = [...bootstrap.leases].sort((left, right) => (
    left.lease.leaseId.localeCompare(right.lease.leaseId)
  ));
  if (persistedLeases.length !== expectedLeases.length) failAuthorityPersistence();
  const expectedLeaseIds = new Set<string>();
  expectedLeases.forEach((entry) => expectedLeaseIds.add(entry.lease.leaseId));
  if (expectedLeaseIds.size !== expectedLeases.length) failAuthorityPersistence();
  const persistedLeaseIds = new Set<string>();
  persistedLeases.forEach((entry) => persistedLeaseIds.add(entry.lease_id));
  if (persistedLeaseIds.size !== persistedLeases.length) failAuthorityPersistence();
  for (const [index, expected] of expectedLeases.entries()) {
    const persisted = persistedLeases[index];
    if (!persisted
      || persisted.lease_id !== expected.lease.leaseId
      || persisted.company_id !== expected.lease.companyId
      || persisted.principal_id !== expected.lease.principalId
      || persisted.facility_id !== expected.lease.facilityId
      || persisted.device_id !== expected.lease.deviceId
      || persisted.authz_version !== expected.lease.authzVersion
      || persisted.issued_at !== expected.lease.issuedAt
      || persisted.expires_at !== expected.lease.expiresAt
      || persisted.lease_token !== expected.leaseToken
      || persisted.quarantined_at !== null
      || persisted.account_access_revision !== expected.accountAccessRevision
      || !exactAllowedOperations(persisted.allowed_operations_json, expected.lease.allowedOperationTypes)) {
      failAuthorityPersistence();
    }
  }

  await assertRetiredLoaderAuthority(database, retirement, scope);
}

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
  let retirement: RetirementExpectation;
  try {
    retirement = await retirementExpectationFor(input.database, bootstrap);
  } catch {
    failAuthorityPersistence();
  }
  await persistAuthorizationWithBootstrapCache({
    database: input.database,
    principal,
    accountAccess: bootstrap.accountAccess,
    accountAccessRevision: bootstrap.accountAccessRevision,
    authorizationRevision: bootstrap.authorizationRevision,
    leases: bootstrap.leases,
    receivedMonotonicMs: input.receivedMonotonicMs,
    bootstrapCache: { bootstrapJson: JSON.stringify(bootstrap), cachedAt },
  });
  try {
    await assertBootstrapAuthorityReadback({
      database: input.database,
      bootstrap,
      cachedAt,
      receivedMonotonicMs: input.receivedMonotonicMs,
      retirement,
    });
  } catch (error) {
    if (error instanceof Error && error.message === AUTHORITY_PERSISTENCE_FAILED) throw error;
    failAuthorityPersistence();
  }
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
