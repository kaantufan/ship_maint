import {
  MobilePrincipalSnapshotSchema,
  OfflineAuthorizationLeaseSchema,
  type MobilePrincipalSnapshot,
  type OfflineAuthorizationLease,
} from '@neryth/shared/mobile';
import type { SqlDatabase } from '@/db/types';
import type { TrustedClock } from './trustedClock';

const MOBILE_OPERATION_ENTITY_TYPES: Readonly<Record<string, string>> = Object.freeze({
  WORK_ORDER_START: 'WorkOrder',
  WORK_ORDER_PAUSE: 'WorkOrder',
  WORK_ORDER_COMPLETION_SUBMIT: 'WorkOrder',
  CHECKLIST_ITEM_CAS: 'WorkOrderChecklist',
  MEASUREMENT_APPEND: 'Part',
  COMMENT_APPEND: 'WorkOrder',
  TIME_ENTRY_APPEND: 'WorkOrder',
  EVIDENCE_DESCRIPTOR_APPEND: 'WorkOrder',
  INVENTORY_CONSUMPTION_APPEND: 'WorkOrder',
});

export type MobileOfflineAuthorizationContext = {
  principal: MobilePrincipalSnapshot;
  lease: OfflineAuthorizationLease;
  leaseToken: string;
  deviceId: string;
  clock: TrustedClock;
  killSwitches: { mobileAccessDisabled: boolean; offlineWritesDisabled: boolean };
};

export async function persistAuthorization(input: {
  database: SqlDatabase;
  principal: MobilePrincipalSnapshot;
  leases: readonly { lease: OfflineAuthorizationLease; leaseToken: string }[];
  receivedMonotonicMs: number;
}): Promise<void> {
  const principal = MobilePrincipalSnapshotSchema.parse(input.principal);
  const leases = input.leases.map((entry) => ({ ...entry, lease: OfflineAuthorizationLeaseSchema.parse(entry.lease) }));
  await input.database.withExclusiveTransactionAsync(async (transaction) => {
    await transaction.runAsync(
      `INSERT INTO authorization_snapshot(company_id, principal_id, authz_version, role, snapshot_json, trusted_issued_at, received_monotonic_ms)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(company_id, principal_id) DO UPDATE SET
         authz_version=excluded.authz_version, role=excluded.role, snapshot_json=excluded.snapshot_json,
         trusted_issued_at=excluded.trusted_issued_at, received_monotonic_ms=excluded.received_monotonic_ms`,
      principal.companyId, principal.principalId, principal.authzVersion, principal.role,
      JSON.stringify(principal), principal.issuedAt, Math.floor(input.receivedMonotonicMs),
    );
    await transaction.runAsync(
      `UPDATE offline_lease SET quarantined_at=? WHERE company_id=? AND principal_id=? AND quarantined_at IS NULL`,
      new Date().toISOString(), principal.companyId, principal.principalId,
    );
    for (const entry of leases) {
      if (entry.lease.companyId !== principal.companyId || entry.lease.principalId !== principal.principalId
        || entry.lease.authzVersion !== principal.authzVersion
        || !principal.assignedFacilityIds.includes(entry.lease.facilityId)) {
        throw new Error('LEASE_SCOPE_MISMATCH');
      }
      await transaction.runAsync(
        `INSERT INTO offline_lease(lease_id, company_id, principal_id, facility_id, device_id, authz_version,
          issued_at, expires_at, lease_token, allowed_operations_json, quarantined_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)
         ON CONFLICT(lease_id) DO UPDATE SET lease_token=excluded.lease_token,
          allowed_operations_json=excluded.allowed_operations_json, expires_at=excluded.expires_at,
          quarantined_at=NULL`,
        entry.lease.leaseId, entry.lease.companyId, entry.lease.principalId, entry.lease.facilityId,
        entry.lease.deviceId, entry.lease.authzVersion, entry.lease.issuedAt, entry.lease.expiresAt,
        entry.leaseToken, JSON.stringify(entry.lease.allowedOperationTypes),
      );
    }
    const facilities = JSON.stringify(principal.assignedFacilityIds);
    await transaction.runAsync(
      `UPDATE operation_status SET state='QUARANTINED', last_error_code='AUTHORIZATION_REVOKED', updated_at=?
       WHERE state IN ('QUEUED','RETRYABLE','ACCEPTED') AND op_id IN (
         SELECT op_id FROM operation_envelope
         WHERE company_id=? AND principal_id=?
           AND (authz_version<>? OR facility_id NOT IN (SELECT value FROM json_each(?)) OR ?='VIEWER')
       )`,
      new Date().toISOString(), principal.companyId, principal.principalId, principal.authzVersion, facilities, principal.role,
    );
  });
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
  const expectedEntityType = MOBILE_OPERATION_ENTITY_TYPES[input.operationType];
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
