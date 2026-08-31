import {
  MobileAccountAccessRevisionSchema,
  MobileAccountAccessSchema,
  MobileBootstrapV2ResponseSchema,
  MobileLeaseV2ResponseSchema,
  MobilePrincipalSnapshotSchema,
  OfflineAuthorizationLeaseSchema,
  mobileExpectedEntityType,
  type MobileAccountAccess,
  type MobileLeaseV2Response,
  type MobilePrincipalSnapshot,
  type OfflineAuthorizationLease,
} from '@neryth/shared/mobile';
import type { SqlDatabase } from '@/db/types';
import type { TrustedClock } from './trustedClock';
import { TrustedClock as RuntimeTrustedClock } from './trustedClock';

export type MobileOfflineAuthorizationContext = {
  principal: MobilePrincipalSnapshot;
  lease: OfflineAuthorizationLease;
  leaseToken: string;
  deviceId: string;
  clock: TrustedClock;
  killSwitches: { mobileAccessDisabled: boolean; offlineWritesDisabled: boolean };
};

export type PersistAuthorizationInput = {
  database: SqlDatabase;
  principal: MobilePrincipalSnapshot;
  accountAccess: MobileAccountAccess;
  accountAccessRevision: string;
  /** Full wire authorization revision. Required when persisting the bootstrap cache. */
  authorizationRevision?: string;
  leases: readonly MobileLeaseV2Response[];
  receivedMonotonicMs: number;
};

export type BootstrapCacheWrite = { bootstrapJson: string; cachedAt: string };

export type PersistAuthorizationWithBootstrapCacheInput = PersistAuthorizationInput & {
  authorizationRevision: string;
  bootstrapCache: BootstrapCacheWrite;
};

type RuntimeBootstrapCacheRow = {
  company_id: string;
  principal_id: string;
  authz_version: number;
  bootstrap_json: string;
  quarantined_at: string | null;
  account_access_mode: string;
  account_access_revision: string | null;
};

type ParsedBootstrap = ReturnType<typeof MobileBootstrapV2ResponseSchema.parse>;

/**
 * The trusted clock must start no earlier than any credential it may validate.
 * A refreshed lease can legitimately be issued after the principal snapshot;
 * anchoring only to principal.issuedAt would make that fresh lease appear to
 * come from the future and fail closed as AMBIGUOUS.
 *
 * Keep the original wire representation for durable readback while validating
 * the date values before selecting the latest one. A malformed timestamp must
 * never become a trusted clock anchor.
 */
export function trustedIssuedAtForAuthorization(
  principal: Pick<MobilePrincipalSnapshot, 'issuedAt'>,
  leases: readonly MobileLeaseV2Response[],
): string {
  const issuedAtValues = [principal.issuedAt, ...leases.map((entry) => entry.lease.issuedAt)];
  let latest: { value: string; epochMs: number } | null = null;
  for (const value of issuedAtValues) {
    const epochMs = Date.parse(value);
    if (!Number.isFinite(epochMs)) throw new Error('AUTHORIZATION_ISSUED_AT_INVALID');
    if (latest === null || epochMs > latest.epochMs) latest = { value, epochMs };
  }
  if (latest === null) throw new Error('AUTHORIZATION_ISSUED_AT_INVALID');
  return latest.value;
}

function assertAuthorizationRevision(value: string | undefined): string {
  if (typeof value !== 'string' || value.length < 1) {
    throw new Error('AUTHORIZATION_REVISION_INVALID');
  }
  return value;
}

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record).sort().map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`).join(',')}}`;
}

/**
 * Return the confidentiality-bearing portion of a bootstrap response.
 * Issuance timestamps, display labels, lease tokens, account billing/write
 * metadata, and delivery/protocol hints may rotate without changing the read
 * authorization epoch.  Role, facility assignment/capabilities, and the
 * mobile/field read kill switches must remain exact.
 */
function bootstrapAuthorityGraph(bootstrap: ParsedBootstrap): string {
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

function isExactRuntimeBootstrapAuthority(input: {
  row: RuntimeBootstrapCacheRow | null;
  companyId: string;
  principalId: string;
  authzVersion: number;
  authorizationRevision: string;
  candidateBootstrap: ParsedBootstrap;
}): boolean {
  const { row } = input;
  if (!row || row.quarantined_at !== null
    || row.company_id !== input.companyId
    || row.principal_id !== input.principalId
    || row.authz_version !== input.authzVersion) return false;
  try {
    const bootstrap = MobileBootstrapV2ResponseSchema.parse(JSON.parse(row.bootstrap_json));
    return bootstrap.principal.companyId === input.companyId
      && bootstrap.principal.principalId === input.principalId
      && bootstrap.principal.authzVersion === input.authzVersion
      && bootstrap.authorizationRevision === input.authorizationRevision
      && row.account_access_mode === bootstrap.accountAccess.mode
      && row.account_access_revision === bootstrap.accountAccessRevision
      && bootstrapAuthorityGraph(bootstrap) === bootstrapAuthorityGraph(input.candidateBootstrap);
  } catch {
    return false;
  }
}

/**
 * Retires all loader-visible rows in the candidate wire partition.  The
 * payload and sync state remain available for forensic/recovery workflows;
 * tombstoning is the only visibility transition for this cleanup.
 */
async function retireCandidateWirePartitionInTransaction(input: {
  database: SqlDatabase;
  companyId: string;
  principalId: string;
  authzVersion: number;
  reason: string;
  now: string;
}): Promise<void> {
  const { database, companyId, principalId, authzVersion, reason, now } = input;
  const retireVisibleWorkSql = `UPDATE work_item SET tombstone=1,quarantine_reason=?,updated_at=?
     WHERE company_id=? AND principal_id=? AND authz_version=? AND tombstone=0
       AND (sync_state NOT IN ('QUARANTINED','FROZEN')
         OR (sync_state='QUARANTINED' AND quarantine_reason='WORK_TERMINAL'
           AND json_extract(payload_json,'$.status') IN ('CONFLICT','REJECTED','QUARANTINED')))`;
  await database.runAsync(
    retireVisibleWorkSql,
    reason, now, companyId, principalId, authzVersion,
  );
  await database.runAsync(
    `UPDATE my_work_cursor SET cursor=NULL,updated_at=?
     WHERE company_id=? AND principal_id=? AND authz_version=?`,
    now, companyId, principalId, authzVersion,
  );
  await database.runAsync(
    `DELETE FROM work_selection
     WHERE company_id=? AND principal_id=? AND authz_version=?`,
    companyId, principalId, authzVersion,
  );
  await database.runAsync(
    `UPDATE field_projection_cache SET invalidated_at=?,invalidation_reason=?
     WHERE invalidated_at IS NULL AND company_id=? AND principal_id=? AND authz_version=?`,
    now, reason, companyId, principalId, authzVersion,
  );

  const residual = await database.getFirstAsync<{ count: number }>(
    `SELECT count(*) AS count FROM work_item
     WHERE company_id=? AND principal_id=? AND authz_version=? AND tombstone=0
       AND (sync_state NOT IN ('QUARANTINED','FROZEN')
         OR (sync_state='QUARANTINED' AND quarantine_reason='WORK_TERMINAL'
           AND json_extract(payload_json,'$.status') IN ('CONFLICT','REJECTED','QUARANTINED')))`,
    companyId, principalId, authzVersion,
  );
  if (residual && Number(residual.count) > 0) {
    throw new Error('AUTHORIZATION_PARTITION_RETIREMENT_INCOMPLETE');
  }
}

export async function quarantineWritableAuthorityInTransaction(input: {
  database: SqlDatabase;
  companyId: string;
  principalId: string;
  reason: string;
  now: string;
}): Promise<void> {
  const { database, companyId, principalId, reason, now } = input;
  await database.runAsync(
    `UPDATE offline_lease SET quarantined_at=?
     WHERE company_id=? AND principal_id=? AND quarantined_at IS NULL`,
    now, companyId, principalId,
  );
  await database.runAsync(
    `UPDATE operation_status SET state='QUARANTINED',last_error_code=?,updated_at=?
     WHERE state IN ('QUEUED','RETRYABLE','ACCEPTED') AND op_id IN (
       SELECT op_id FROM operation_envelope WHERE company_id=? AND principal_id=?)`,
    reason, now, companyId, principalId,
  );
  await database.runAsync(
    `UPDATE sync_batch_runtime SET state='QUARANTINED',last_error_code=?,updated_at=?
     WHERE state IN ('QUEUED','RETRYABLE','ACCEPTED') AND batch_id IN (
       SELECT batch_id FROM sync_batch WHERE company_id=? AND principal_id=?)`,
    reason, now, companyId, principalId,
  );
  await database.runAsync(
    `UPDATE work_item SET sync_state='FROZEN',quarantine_reason=?,updated_at=?
     WHERE company_id=? AND principal_id=? AND tombstone=0 AND sync_state<>'CACHED'
       AND sync_state NOT IN ('FROZEN','QUARANTINED','APPLIED','REJECTED','CONFLICT')`,
    reason, now, companyId, principalId,
  );
  await database.runAsync(
    `UPDATE work_submission_stage SET state='QUARANTINED',updated_at=?
     WHERE company_id=? AND principal_id=? AND state IN ('QUEUED','SEALED')`,
    now, companyId, principalId,
  );
  await database.runAsync(
    `UPDATE evidence_metadata SET sync_state='FROZEN',updated_at=?
     WHERE company_id=? AND principal_id=? AND tombstone=0
       AND sync_state NOT IN ('REMOTE_AVAILABLE','REJECTED','QUARANTINED','FROZEN','DELETED')`,
    now, companyId, principalId,
  );
  await database.runAsync(
    `UPDATE evidence_upload_attempt SET quarantined_at=?,quarantine_reason=?
     WHERE company_id=? AND principal_id=? AND state<>'COMPLETE' AND quarantined_at IS NULL`,
    now, reason, companyId, principalId,
  );
}

async function persistAuthorizationGraph(
  input: PersistAuthorizationInput,
  bootstrapCache?: BootstrapCacheWrite,
): Promise<void> {
  const principal = MobilePrincipalSnapshotSchema.parse(input.principal);
  const accountAccess = MobileAccountAccessSchema.parse(input.accountAccess);
  const accountAccessRevision = MobileAccountAccessRevisionSchema.parse(input.accountAccessRevision);
  const authorizationRevision = bootstrapCache
    ? assertAuthorizationRevision(input.authorizationRevision)
    : input.authorizationRevision;
  let candidateBootstrap: ParsedBootstrap | null = null;
  if (bootstrapCache) {
    try {
      candidateBootstrap = MobileBootstrapV2ResponseSchema.parse(JSON.parse(bootstrapCache.bootstrapJson));
    } catch {
      throw new Error('AUTHORIZATION_BOOTSTRAP_INVALID');
    }
    if (candidateBootstrap.authorizationRevision !== authorizationRevision
      || candidateBootstrap.principal.companyId !== principal.companyId
      || candidateBootstrap.principal.principalId !== principal.principalId
      || candidateBootstrap.principal.authzVersion !== principal.authzVersion
      || candidateBootstrap.principal.role !== principal.role
      || candidateBootstrap.principal.assignedFacilityIds.length !== principal.assignedFacilityIds.length
      || candidateBootstrap.principal.assignedFacilityIds.some((id) => !principal.assignedFacilityIds.includes(id))
      || canonicalJson(candidateBootstrap.accountAccess) !== canonicalJson(accountAccess)
      || candidateBootstrap.accountAccessRevision !== accountAccessRevision) {
      throw new Error('AUTHORIZATION_BOOTSTRAP_MISMATCH');
    }
  }
  const leases = input.leases.map((entry) => MobileLeaseV2ResponseSchema.parse(entry));
  // Keep the positional comparison intentional: the separately supplied lease
  // list must remain the same ordered wire payload as the cached bootstrap.
  // The combined writer has one production caller, which passes bootstrap.leases
  // directly; a reordered or independently assembled list fails closed.
  if (candidateBootstrap && (candidateBootstrap.leases.length !== leases.length
    || candidateBootstrap.leases.some((entry, index) => canonicalJson(entry) !== canonicalJson(leases[index])))) {
    throw new Error('AUTHORIZATION_BOOTSTRAP_MISMATCH');
  }
  if (!Number.isFinite(input.receivedMonotonicMs) || input.receivedMonotonicMs < 0) {
    throw new Error('AUTHORIZATION_MONOTONIC_TIME_INVALID');
  }
  if (accountAccess.mode !== 'FULL' && leases.length > 0) throw new Error('LEASE_ACCOUNT_ACCESS_MISMATCH');
  for (const entry of leases) {
    if (entry.accountAccessRevision !== accountAccessRevision
      || canonicalJson(entry.accountAccess) !== canonicalJson(accountAccess)
      || entry.lease.companyId !== principal.companyId
      || entry.lease.principalId !== principal.principalId
      || entry.lease.authzVersion !== principal.authzVersion
      || !principal.assignedFacilityIds.includes(entry.lease.facilityId)) {
      throw new Error('LEASE_SCOPE_MISMATCH');
    }
  }
  // Only derive the clock anchor after the complete graph has passed scope,
  // access-revision, and lease validation above.
  const trustedIssuedAt = trustedIssuedAtForAuthorization(principal, leases);
  const facilities = JSON.stringify(principal.assignedFacilityIds);
  let leaseMonotonicQuarantineDetected = false;
  await input.database.withExclusiveTransactionAsync(async (transaction) => {
    const previous = await transaction.getFirstAsync<{
      authz_version: number;
      account_access_mode: string;
      account_access_revision: string | null;
    }>(
      `SELECT authz_version,account_access_mode,account_access_revision FROM authorization_snapshot
       WHERE company_id=? AND principal_id=?`,
      principal.companyId, principal.principalId,
    );
    const previousBootstrap = bootstrapCache
      ? await transaction.getFirstAsync<RuntimeBootstrapCacheRow>(
        `SELECT company_id,principal_id,authz_version,bootstrap_json,quarantined_at,
           account_access_mode,account_access_revision
         FROM runtime_bootstrap_cache WHERE company_id=? AND principal_id=?`,
        principal.companyId, principal.principalId,
      )
      : null;
    const now = new Date().toISOString();
    const authorizationVersionChanged = previous !== null
      && previous.authz_version !== principal.authzVersion;
    const authorityRevisionChanged = previous !== null
      && previous.account_access_revision !== accountAccessRevision;
    const candidateWireRevisionChanged = Boolean(bootstrapCache && !isExactRuntimeBootstrapAuthority({
      row: previousBootstrap,
      companyId: principal.companyId,
      principalId: principal.principalId,
      authzVersion: principal.authzVersion,
      authorizationRevision: authorizationRevision!,
      candidateBootstrap: candidateBootstrap!,
    }));
    const quarantineReason = accountAccess.mode !== 'FULL'
      ? 'ACCOUNT_ACCESS_NOT_FULL'
      : authorizationVersionChanged
        ? 'AUTHORIZATION_VERSION_CHANGED'
        : authorityRevisionChanged ? 'ACCOUNT_ACCESS_REVISION_CHANGED'
          : candidateWireRevisionChanged ? 'AUTHORIZATION_REVISION_CHANGED' : null;
    if (candidateWireRevisionChanged) {
      await retireCandidateWirePartitionInTransaction({
        database: transaction,
        companyId: principal.companyId,
        principalId: principal.principalId,
        authzVersion: principal.authzVersion,
        reason: 'AUTHORIZATION_REVISION_CHANGED',
        now,
      });
    }
    if (quarantineReason) {
      await quarantineWritableAuthorityInTransaction({
        database: transaction,
        companyId: principal.companyId,
        principalId: principal.principalId,
        reason: quarantineReason,
        now,
      });
    }
    await transaction.runAsync(
      `INSERT INTO authorization_snapshot(company_id,principal_id,authz_version,role,snapshot_json,
        trusted_issued_at,received_monotonic_ms,account_access_mode,account_access_revision)
       VALUES (?,?,?,?,?,?,?,?,?)
       ON CONFLICT(company_id,principal_id) DO UPDATE SET
         authz_version=excluded.authz_version,role=excluded.role,snapshot_json=excluded.snapshot_json,
         trusted_issued_at=excluded.trusted_issued_at,received_monotonic_ms=excluded.received_monotonic_ms,
         account_access_mode=excluded.account_access_mode,account_access_revision=excluded.account_access_revision`,
      principal.companyId, principal.principalId, principal.authzVersion, principal.role,
      JSON.stringify(principal), trustedIssuedAt, Math.floor(input.receivedMonotonicMs),
      accountAccess.mode, accountAccessRevision,
    );
    if (bootstrapCache) {
      await transaction.runAsync(
        `INSERT INTO runtime_bootstrap_cache(company_id,principal_id,authz_version,bootstrap_json,
          received_monotonic_ms,cached_at,quarantined_at,quarantine_reason,
          account_access_mode,account_access_revision)
         VALUES (?,?,?,?,?,?,NULL,NULL,?,?)
         ON CONFLICT(company_id,principal_id) DO UPDATE SET authz_version=excluded.authz_version,
          bootstrap_json=excluded.bootstrap_json,received_monotonic_ms=excluded.received_monotonic_ms,
          cached_at=excluded.cached_at,quarantined_at=NULL,quarantine_reason=NULL,
          account_access_mode=excluded.account_access_mode,
          account_access_revision=excluded.account_access_revision`,
        principal.companyId, principal.principalId, principal.authzVersion, bootstrapCache.bootstrapJson,
        Math.floor(input.receivedMonotonicMs), bootstrapCache.cachedAt, accountAccess.mode, accountAccessRevision,
      );
    }
    if (!quarantineReason) {
      const leaseQuarantineWhere = leases.length === 0
        ? 'company_id=? AND principal_id=? AND quarantined_at IS NULL'
        : `company_id=? AND principal_id=? AND quarantined_at IS NULL
           AND (account_access_revision IS NULL OR account_access_revision<>? OR authz_version<>?
             OR facility_id NOT IN (SELECT value FROM json_each(?)) OR expires_at<=?
             OR lease_id NOT IN (SELECT value FROM json_each(?)))`;
      await transaction.runAsync(
        `UPDATE offline_lease SET quarantined_at=? WHERE ${leaseQuarantineWhere}`,
        now, principal.companyId, principal.principalId,
        ...(leases.length === 0 ? [] : [accountAccessRevision, principal.authzVersion, facilities,
          principal.issuedAt, JSON.stringify(leases.map((entry) => entry.lease.leaseId))]),
      );
    }
    if (accountAccess.mode === 'FULL') {
      for (const entry of leases) {
        const persisted = await transaction.runAsync(
          `INSERT INTO offline_lease(lease_id,company_id,principal_id,facility_id,device_id,authz_version,
            issued_at,expires_at,lease_token,allowed_operations_json,quarantined_at,account_access_revision)
           VALUES (?,?,?,?,?,?,?,?,?,?,NULL,?)
           ON CONFLICT(lease_id) DO UPDATE SET lease_token=excluded.lease_token,
            allowed_operations_json=excluded.allowed_operations_json,expires_at=excluded.expires_at,
            account_access_revision=excluded.account_access_revision
           WHERE offline_lease.quarantined_at IS NULL
             AND offline_lease.company_id=excluded.company_id
             AND offline_lease.principal_id=excluded.principal_id
             AND offline_lease.facility_id=excluded.facility_id
             AND offline_lease.device_id=excluded.device_id
             AND offline_lease.authz_version=excluded.authz_version
             AND offline_lease.account_access_revision=excluded.account_access_revision`,
          entry.lease.leaseId, entry.lease.companyId, entry.lease.principalId, entry.lease.facilityId,
          entry.lease.deviceId, entry.lease.authzVersion, entry.lease.issuedAt, entry.lease.expiresAt,
          entry.leaseToken, JSON.stringify(entry.lease.allowedOperationTypes), accountAccessRevision,
        );
        if (persisted.changes !== 1) leaseMonotonicQuarantineDetected = true;
      }
    }
    if (leaseMonotonicQuarantineDetected && bootstrapCache) {
      await transaction.runAsync(
        `UPDATE runtime_bootstrap_cache SET quarantined_at=?,quarantine_reason='OFFLINE_LEASE_MONOTONIC_QUARANTINE'
         WHERE company_id=? AND principal_id=?`,
        now, principal.companyId, principal.principalId,
      );
    }
    await transaction.runAsync(
      `UPDATE operation_status SET state='QUARANTINED',last_error_code='AUTHORIZATION_REVOKED',updated_at=?
       WHERE state IN ('QUEUED','RETRYABLE','ACCEPTED') AND op_id IN (
         SELECT op_id FROM operation_envelope WHERE company_id=? AND principal_id=?
           AND (authz_version<>? OR facility_id NOT IN (SELECT value FROM json_each(?))
             OR ? NOT IN ('TECHNICIAN','MANAGER','ADMIN','SUPER_ADMIN')))`,
      now, principal.companyId, principal.principalId, principal.authzVersion, facilities, principal.role,
    );
    await transaction.runAsync(
      `UPDATE work_item SET sync_state='FROZEN',quarantine_reason='AUTHORIZATION_REVOKED',updated_at=?
       WHERE company_id=? AND principal_id=? AND tombstone=0 AND sync_state<>'CACHED'
         AND sync_state NOT IN ('FROZEN','QUARANTINED','APPLIED','REJECTED','CONFLICT')
         AND (facility_id NOT IN (SELECT value FROM json_each(?))
           OR ? NOT IN ('TECHNICIAN','MANAGER','ADMIN','SUPER_ADMIN'))`,
      now, principal.companyId, principal.principalId, facilities, principal.role,
    );
  });
  if (leaseMonotonicQuarantineDetected) throw new Error('OFFLINE_LEASE_MONOTONIC_QUARANTINE');
}

export async function persistAuthorization(input: PersistAuthorizationInput): Promise<void> {
  return persistAuthorizationGraph(input);
}

export async function persistAuthorizationWithBootstrapCache(
  input: PersistAuthorizationWithBootstrapCacheInput,
): Promise<void> {
  return persistAuthorizationGraph(input, input.bootstrapCache);
}

export async function loadOfflineAuthorizationContext(input: {
  database: SqlDatabase;
  companyId: string;
  principalId: string;
  facilityId: string;
  deviceId: string;
  leaseToken?: string;
  killSwitches: { mobileAccessDisabled: boolean; offlineWritesDisabled: boolean };
  monotonicNow: () => number;
  wallNow: () => number;
}): Promise<MobileOfflineAuthorizationContext> {
  const snapshot = await input.database.getFirstAsync<{
    snapshot_json: string;
    trusted_issued_at: string;
    received_monotonic_ms: number;
    account_access_mode: string;
    account_access_revision: string | null;
  }>(
    `SELECT snapshot_json,trusted_issued_at,received_monotonic_ms,account_access_mode,
       account_access_revision FROM authorization_snapshot WHERE company_id=? AND principal_id=?`,
    input.companyId, input.principalId,
  );
  const leaseTokenPredicate = input.leaseToken === undefined ? '' : ' AND lease_token=?';
  const leaseRow = await input.database.getFirstAsync<{
    lease_id: string;
    company_id: string;
    principal_id: string;
    facility_id: string;
    device_id: string;
    authz_version: number;
    issued_at: string;
    expires_at: string;
    lease_token: string;
    account_access_revision: string | null;
    quarantined_at: string | null;
    allowed_operations_json: string;
  }>(
    `SELECT lease_id,company_id,principal_id,facility_id,device_id,authz_version,issued_at,expires_at,
       lease_token,account_access_revision,quarantined_at,allowed_operations_json FROM offline_lease
     WHERE company_id=? AND principal_id=? AND facility_id=? AND device_id=?${leaseTokenPredicate}
     ORDER BY (quarantined_at IS NULL) DESC,expires_at DESC LIMIT 1`,
    input.companyId, input.principalId, input.facilityId, input.deviceId,
    ...(input.leaseToken === undefined ? [] : [input.leaseToken]),
  );
  if (!snapshot || !leaseRow) throw new Error('OFFLINE_AUTHORIZATION_CACHE_MISSING');
  const revision = MobileAccountAccessRevisionSchema.safeParse(snapshot.account_access_revision);
  if (snapshot.account_access_mode !== 'FULL' || !revision.success
    || leaseRow.quarantined_at !== null || leaseRow.account_access_revision !== revision.data) {
    throw new Error('OFFLINE_AUTHORIZATION_STALE');
  }
  let principal: MobilePrincipalSnapshot;
  let lease: OfflineAuthorizationLease;
  try {
    principal = MobilePrincipalSnapshotSchema.parse(JSON.parse(snapshot.snapshot_json));
    lease = OfflineAuthorizationLeaseSchema.parse({
      protocolVersion: principal.protocolVersion,
      schemaVersion: principal.schemaVersion,
      leaseId: leaseRow.lease_id,
      companyId: leaseRow.company_id,
      principalId: leaseRow.principal_id,
      facilityId: leaseRow.facility_id,
      deviceId: leaseRow.device_id,
      authzVersion: leaseRow.authz_version,
      issuedAt: leaseRow.issued_at,
      expiresAt: leaseRow.expires_at,
      allowedOperationTypes: JSON.parse(leaseRow.allowed_operations_json),
    });
  } catch {
    throw new Error('OFFLINE_AUTHORIZATION_CACHE_INVALID');
  }
  if (principal.companyId !== input.companyId || principal.principalId !== input.principalId
    || principal.authzVersion !== lease.authzVersion || !principal.assignedFacilityIds.includes(input.facilityId)) {
    throw new Error('OFFLINE_AUTHORIZATION_CACHE_SCOPE_MISMATCH');
  }
  return {
    principal,
    lease,
    leaseToken: leaseRow.lease_token,
    deviceId: input.deviceId,
    clock: new RuntimeTrustedClock(
      Date.parse(snapshot.trusted_issued_at), snapshot.received_monotonic_ms,
      input.monotonicNow, input.wallNow,
    ),
    killSwitches: input.killSwitches,
  };
}

export function assertOfflineAuthorized(input: {
  principal: MobilePrincipalSnapshot;
  lease: OfflineAuthorizationLease;
  clock: TrustedClock;
  facilityId: string;
  operationType: string;
}): void {
  if (input.principal.role === 'VIEWER') throw new Error('OFFLINE_WRITE_FORBIDDEN');
  if (input.lease.companyId !== input.principal.companyId
    || input.lease.principalId !== input.principal.principalId
    || input.lease.facilityId !== input.facilityId
    || input.lease.authzVersion !== input.principal.authzVersion
    || !input.principal.assignedFacilityIds.includes(input.facilityId)
    || !input.clock.permits(input.lease, input.operationType)) {
    throw new Error('OFFLINE_AUTHORIZATION_STALE');
  }
}

export function assertMobileOperationAuthorized(input: {
  authorization: MobileOfflineAuthorizationContext;
  companyId: string;
  principalId: string;
  facilityId: string;
  deviceId: string;
  authzVersion: number;
  operationType: string;
  entityType: string;
}): void {
  const { authorization } = input;
  if (authorization.killSwitches.mobileAccessDisabled || authorization.killSwitches.offlineWritesDisabled) {
    throw new Error('MOBILE_OFFLINE_KILL_SWITCH');
  }
  if (authorization.principal.companyId !== input.companyId
    || authorization.principal.principalId !== input.principalId
    || authorization.principal.authzVersion !== input.authzVersion
    || authorization.lease.deviceId !== input.deviceId
    || authorization.deviceId !== input.deviceId
    || authorization.leaseToken.length < 1) {
    throw new Error('OFFLINE_AUTHORIZATION_SCOPE_MISMATCH');
  }
  const expectedEntityType = mobileExpectedEntityType(input.operationType);
  if (!expectedEntityType || expectedEntityType !== input.entityType) {
    throw new Error('OFFLINE_OPERATION_ENTITY_MISMATCH');
  }
  assertOfflineAuthorized({
    principal: authorization.principal,
    lease: authorization.lease,
    clock: authorization.clock,
    facilityId: input.facilityId,
    operationType: input.operationType,
  });
}
