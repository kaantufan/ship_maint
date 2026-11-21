import type { SqlDatabase } from '@/db/types';

type FacilitySelectionRow = Readonly<{
  company_id: string;
  principal_id: string;
  authz_version: number;
  facility_id: string;
  revision: number;
  updated_at: string;
}>;

type FacilitySelectionScope = Readonly<{
  database: SqlDatabase;
  companyId: string;
  principalId: string;
  authzVersion: number;
}>;

export type FacilitySelectionResolution =
  | Readonly<{
    status: 'SELECTED';
    facilityId: string;
    revision: number;
    source: 'PERSISTED' | 'AUTO_SINGLE';
  }>
  | Readonly<{
    status: 'REQUIRED';
    reason: 'NOT_SELECTED' | 'STALE_AUTHORITY';
    revision: number | null;
  }>
  | Readonly<{ status: 'UNAVAILABLE'; reason: 'NO_ASSIGNED_FACILITY' }>;

function assertScope(input: Omit<FacilitySelectionScope, 'database'>): void {
  if (!input.companyId || !input.principalId || !Number.isSafeInteger(input.authzVersion)
    || input.authzVersion <= 0) {
    throw new Error('MOBILE_FACILITY_SELECTION_SCOPE_INVALID');
  }
}

function uniqueCurrentFacilityIds(input: {
  assignedFacilityIds: readonly string[];
  availableFacilityIds: readonly string[];
}): string[] {
  const available = new Set(input.availableFacilityIds);
  return [...new Set(input.assignedFacilityIds)].filter((facilityId) => available.has(facilityId));
}

export async function readFacilitySelection(
  input: FacilitySelectionScope,
): Promise<FacilitySelectionRow | null> {
  assertScope(input);
  const row = await input.database.getFirstAsync<FacilitySelectionRow>(
    `SELECT company_id,principal_id,authz_version,facility_id,revision,updated_at
     FROM facility_selection WHERE company_id=? AND principal_id=?`,
    input.companyId,
    input.principalId,
  );
  if (!row) return null;
  if (row.company_id !== input.companyId || row.principal_id !== input.principalId
    || !Number.isSafeInteger(row.authz_version) || row.authz_version <= 0
    || !Number.isSafeInteger(row.revision) || row.revision <= 0
    || typeof row.facility_id !== 'string' || row.facility_id.length === 0
    || typeof row.updated_at !== 'string' || !Number.isFinite(Date.parse(row.updated_at))) {
    throw new Error('MOBILE_FACILITY_SELECTION_CORRUPT');
  }
  return row;
}

export async function commitFacilitySelection(input: FacilitySelectionScope & {
  facilityId: string;
  assignedFacilityIds: readonly string[];
  expectedRevision: number | null;
  now?: () => string;
}): Promise<Readonly<{ facilityId: string; revision: number }>> {
  assertScope(input);
  const assignedFacilityIds = [...new Set(input.assignedFacilityIds)];
  if (!input.facilityId || assignedFacilityIds.length !== input.assignedFacilityIds.length
    || !assignedFacilityIds.includes(input.facilityId)) {
    throw new Error('MOBILE_FACILITY_SELECTION_TARGET_INVALID');
  }
  if (input.expectedRevision !== null
    && (!Number.isSafeInteger(input.expectedRevision) || input.expectedRevision <= 0)) {
    throw new Error('MOBILE_FACILITY_SELECTION_REVISION_INVALID');
  }
  const revision = (input.expectedRevision ?? 0) + 1;
  if (!Number.isSafeInteger(revision)) throw new Error('MOBILE_FACILITY_SELECTION_REVISION_INVALID');
  const updatedAt = (input.now ?? (() => new Date().toISOString()))();
  if (!Number.isFinite(Date.parse(updatedAt))) throw new Error('MOBILE_FACILITY_SELECTION_TIME_INVALID');

  await input.database.withExclusiveTransactionAsync(async (transaction) => {
    const authority = await transaction.getFirstAsync<{
      authz_version: number;
      snapshot_json: string;
    }>(
      `SELECT authz_version,snapshot_json FROM authorization_snapshot
       WHERE company_id=? AND principal_id=?`,
      input.companyId,
      input.principalId,
    );
    let persistedAssignedFacilityIds: unknown = null;
    try {
      const parsed = JSON.parse(authority?.snapshot_json ?? '') as Record<string, unknown>;
      persistedAssignedFacilityIds = parsed.assignedFacilityIds;
      if (parsed.companyId !== input.companyId || parsed.principalId !== input.principalId
        || parsed.authzVersion !== input.authzVersion) {
        throw new Error('MOBILE_FACILITY_SELECTION_AUTHORITY_STALE');
      }
    } catch {
      throw new Error('MOBILE_FACILITY_SELECTION_AUTHORITY_STALE');
    }
    if (!authority || authority.authz_version !== input.authzVersion
      || !Array.isArray(persistedAssignedFacilityIds)
      || persistedAssignedFacilityIds.length !== assignedFacilityIds.length
      || new Set(persistedAssignedFacilityIds).size !== assignedFacilityIds.length
      || persistedAssignedFacilityIds.some((value) => typeof value !== 'string'
        || !assignedFacilityIds.includes(value))) {
      throw new Error('MOBILE_FACILITY_SELECTION_AUTHORITY_STALE');
    }
    const result = input.expectedRevision === null
      ? await transaction.runAsync(
        `INSERT INTO facility_selection(company_id,principal_id,authz_version,facility_id,revision,updated_at)
         SELECT ?,?,?,?,?,? WHERE NOT EXISTS (
           SELECT 1 FROM facility_selection WHERE company_id=? AND principal_id=?
         )`,
        input.companyId,
        input.principalId,
        input.authzVersion,
        input.facilityId,
        revision,
        updatedAt,
        input.companyId,
        input.principalId,
      )
      : await transaction.runAsync(
        `UPDATE facility_selection
         SET authz_version=?,facility_id=?,revision=?,updated_at=?
         WHERE company_id=? AND principal_id=? AND revision=?`,
        input.authzVersion,
        input.facilityId,
        revision,
        updatedAt,
        input.companyId,
        input.principalId,
        input.expectedRevision,
      );
    if (result.changes !== 1) throw new Error('MOBILE_FACILITY_SELECTION_CAS_CONFLICT');
  });
  return Object.freeze({ facilityId: input.facilityId, revision });
}

export async function resolveFacilitySelection(input: FacilitySelectionScope & {
  assignedFacilityIds: readonly string[];
  availableFacilityIds: readonly string[];
  now?: () => string;
}): Promise<FacilitySelectionResolution> {
  assertScope(input);
  const facilityIds = uniqueCurrentFacilityIds(input);
  if (facilityIds.length === 0) {
    return Object.freeze({ status: 'UNAVAILABLE', reason: 'NO_ASSIGNED_FACILITY' });
  }

  const persisted = await readFacilitySelection(input);
  if (persisted) {
    if (persisted.authz_version !== input.authzVersion || !facilityIds.includes(persisted.facility_id)) {
      return Object.freeze({ status: 'REQUIRED', reason: 'STALE_AUTHORITY', revision: persisted.revision });
    }
    return Object.freeze({
      status: 'SELECTED',
      facilityId: persisted.facility_id,
      revision: persisted.revision,
      source: 'PERSISTED',
    });
  }
  if (facilityIds.length !== 1) {
    return Object.freeze({ status: 'REQUIRED', reason: 'NOT_SELECTED', revision: null });
  }
  try {
    const selected = await commitFacilitySelection({
      database: input.database,
      companyId: input.companyId,
      principalId: input.principalId,
      authzVersion: input.authzVersion,
      facilityId: facilityIds[0]!,
      assignedFacilityIds: facilityIds,
      expectedRevision: null,
      ...(input.now ? { now: input.now } : {}),
    });
    return Object.freeze({ ...selected, status: 'SELECTED', source: 'AUTO_SINGLE' });
  } catch (error) {
    if (!(error instanceof Error) || error.message !== 'MOBILE_FACILITY_SELECTION_CAS_CONFLICT') throw error;
    const raced = await readFacilitySelection(input);
    if (!raced || raced.authz_version !== input.authzVersion || !facilityIds.includes(raced.facility_id)) {
      return Object.freeze({
        status: 'REQUIRED', reason: 'STALE_AUTHORITY', revision: raced?.revision ?? null,
      });
    }
    return Object.freeze({
      status: 'SELECTED', facilityId: raced.facility_id, revision: raced.revision, source: 'PERSISTED',
    });
  }
}
