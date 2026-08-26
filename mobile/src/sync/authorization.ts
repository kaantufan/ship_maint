import {
  MobileAccountAccessRevisionSchema,
  MobileAccountAccessSchema,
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

type PersistAuthorizationInput = {
  database: SqlDatabase;
  principal: MobilePrincipalSnapshot;
  accountAccess: MobileAccountAccess;
  accountAccessRevision: string;
  leases: readonly MobileLeaseV2Response[];
  receivedMonotonicMs: number;
};

type BootstrapCacheWrite = { bootstrapJson: string; cachedAt: string };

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
  const leases = input.leases.map((entry) => MobileLeaseV2ResponseSchema.parse(entry));
  if (!Number.isFinite(input.receivedMonotonicMs) || input.receivedMonotonicMs < 0) {
    throw new Error('AUTHORIZATION_MONOTONIC_TIME_INVALID');
  }
  if (accountAccess.mode !== 'FULL' && leases.length > 0) throw new Error('LEASE_ACCOUNT_ACCESS_MISMATCH');
  for (const entry of leases) {
    if (entry.accountAccessRevision !== accountAccessRevision
      || JSON.stringify(entry.accountAccess) !== JSON.stringify(accountAccess)
      || entry.lease.companyId !== principal.companyId
      || entry.lease.principalId !== principal.principalId
      || entry.lease.authzVersion !== principal.authzVersion
      || !principal.assignedFacilityIds.includes(entry.lease.facilityId)) {
      throw new Error('LEASE_SCOPE_MISMATCH');
    }
  }
  const facilities = JSON.stringify(principal.assignedFacilityIds);
  let versionDowngradeDetected = false;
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
    const now = new Date().toISOString();
    if (previous && principal.authzVersion < previous.authz_version) {
      await quarantineWritableAuthorityInTransaction({
        database: transaction,
        companyId: principal.companyId,
        principalId: principal.principalId,
        reason: 'AUTHORIZATION_VERSION_DOWNGRADE',
        now,
      });
      versionDowngradeDetected = true;
      return;
    }
    const authorityRevisionChanged = previous !== null
      && previous.account_access_revision !== accountAccessRevision;
    const quarantineReason = accountAccess.mode !== 'FULL'
      ? 'ACCOUNT_ACCESS_NOT_FULL'
      : authorityRevisionChanged ? 'ACCOUNT_ACCESS_REVISION_CHANGED' : null;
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
      JSON.stringify(principal), principal.issuedAt, Math.floor(input.receivedMonotonicMs),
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
      await transaction.runAsync(
        `UPDATE offline_lease SET quarantined_at=?
         WHERE company_id=? AND principal_id=? AND quarantined_at IS NULL
           AND (account_access_revision IS NULL OR account_access_revision<>? OR authz_version<>?
             OR facility_id NOT IN (SELECT value FROM json_each(?)) OR expires_at<=?)`,
        now, principal.companyId, principal.principalId, accountAccessRevision,
        principal.authzVersion, facilities, principal.issuedAt,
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
         AND (facility_id NOT IN (SELECT value FROM json_each(?))
           OR ? NOT IN ('TECHNICIAN','MANAGER','ADMIN','SUPER_ADMIN'))`,
      now, principal.companyId, principal.principalId, facilities, principal.role,
    );
  });
  if (versionDowngradeDetected) throw new Error('AUTHORIZATION_VERSION_DOWNGRADE');
  if (leaseMonotonicQuarantineDetected) throw new Error('OFFLINE_LEASE_MONOTONIC_QUARANTINE');
}

export async function persistAuthorization(input: PersistAuthorizationInput): Promise<void> {
  return persistAuthorizationGraph(input);
}

export async function persistAuthorizationWithBootstrapCache(
  input: PersistAuthorizationInput & { bootstrapCache: BootstrapCacheWrite },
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
