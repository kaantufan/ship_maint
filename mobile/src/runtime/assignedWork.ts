import {
  MobileBootstrapV2ResponseSchema,
  MobileChangePageSchema,
  MobileMyWorkSnapshotPayloadSchema,
  type MobileChangePage,
  type MobileMyWorkSnapshotPayload,
} from '@neryth/shared/mobile';
import type { MobileApiClient } from '@/api/client';
import type { SqlDatabase } from '@/db/types';
import { workOfflineFacts, type CachedAssignedWork } from '@/features/work-execution/types';

export const AssignedWorkProjectionSchema = MobileMyWorkSnapshotPayloadSchema;
export type AssignedWorkProjection = MobileMyWorkSnapshotPayload;

export type AssignedWorkCacheResult = {
  cached: number;
  unavailable: number;
  nextCursor: string | null;
};

export type AssignedWorkAuthorityInput = Readonly<{
  companyId: string;
  principalId: string;
  facilityId: string;
  authzVersion: number;
  authorizationRevision: string;
}>;

type RuntimeBootstrapAuthorityRow = Readonly<{
  company_id: string;
  principal_id: string;
  authz_version: number;
  bootstrap_json: string;
  quarantined_at: string | null;
  account_access_mode: string;
  account_access_revision: string | null;
}>;

function assertAuthorizationRevision(value: string): void {
  if (typeof value !== 'string' || value.length < 1) throw new Error('MY_WORK_AUTHORIZATION_REVISION_INVALID');
}

async function assertAssignedWorkAuthorityInTransaction(
  database: SqlDatabase,
  input: AssignedWorkAuthorityInput,
): Promise<void> {
  assertAuthorizationRevision(input.authorizationRevision);
  const row = await database.getFirstAsync<RuntimeBootstrapAuthorityRow>(
    `SELECT company_id,principal_id,authz_version,bootstrap_json,quarantined_at,
       account_access_mode,account_access_revision
     FROM runtime_bootstrap_cache WHERE company_id=? AND principal_id=?`,
    input.companyId, input.principalId,
  );
  if (!row || row.quarantined_at !== null
    || row.company_id !== input.companyId
    || row.principal_id !== input.principalId
    || row.authz_version !== input.authzVersion) {
    throw new Error('MY_WORK_AUTHORIZATION_STALE');
  }
  try {
    const bootstrap = MobileBootstrapV2ResponseSchema.parse(JSON.parse(row.bootstrap_json));
    const facility = bootstrap.facilities.find(({ id }) => id === input.facilityId);
    if (bootstrap.principal.companyId !== input.companyId
      || bootstrap.principal.principalId !== input.principalId
      || bootstrap.principal.authzVersion !== input.authzVersion
      || bootstrap.authorizationRevision !== input.authorizationRevision
      || row.account_access_mode !== bootstrap.accountAccess.mode
      || row.account_access_revision !== bootstrap.accountAccessRevision
      || !bootstrap.principal.assignedFacilityIds.includes(input.facilityId)
      || !facility
      || facility.manifest.companyId !== input.companyId
      || facility.manifest.facilityId !== input.facilityId
      || facility.manifest.authzVersion !== input.authzVersion) {
      throw new Error('MY_WORK_AUTHORIZATION_STALE');
    }
  } catch (error) {
    if (error instanceof Error && error.message === 'MY_WORK_AUTHORIZATION_STALE') throw error;
    throw new Error('MY_WORK_AUTHORIZATION_STALE');
  }
}

function toExecutableWork(
  projection: AssignedWorkProjection,
  entityId: string,
): CachedAssignedWork | null {
  if (projection.projection === 'OWN_REQUEST'
    || projection.workOrderId !== entityId
    || (projection.meteredPartId === null) !== (projection.expectedVersion === null)) return null;
  return {
    companyId: projection.companyId,
    principalId: projection.principalId,
    authzVersion: projection.authzVersion,
    facilityId: projection.facilityId,
    localId: projection.workOrderId,
    workOrderId: projection.workOrderId,
    baseVersion: projection.baseVersion,
    title: projection.title,
    assetName: projection.assetName ?? projection.title,
    checklistItems: projection.checklistItems
      .slice()
      .sort((left, right) => left.sortOrder - right.sortOrder)
      .map(({ id, description, isCompleted }) => ({ id, description, expectedCompleted: isCompleted })),
    meteredPartId: projection.meteredPartId,
    meterExpectedVersion: projection.expectedVersion,
    ...workOfflineFacts(projection),
    updatedAt: projection.updatedAt,
  };
}

export async function applyAssignedWorkPage(input: {
  database: SqlDatabase;
  companyId: string;
  principalId: string;
  facilityId: string;
  authzVersion: number;
  authorizationRevision: string;
  page: MobileChangePage;
  isRuntimeCurrent?: () => boolean;
}): Promise<AssignedWorkCacheResult> {
  const assertCurrent = () => {
    if (input.isRuntimeCurrent && !input.isRuntimeCurrent()) {
      throw new Error('MOBILE_RUNTIME_GENERATION_STALE');
    }
  };
  assertCurrent();
  assertAuthorizationRevision(input.authorizationRevision);
  const parsedPage = MobileChangePageSchema.safeParse(input.page);
  if (!parsedPage.success) throw new Error('ASSIGNED_WORK_PAGE_INVALID');
  const page = parsedPage.data;
  let cached = 0;
  let unavailable = 0;
  await input.database.withExclusiveTransactionAsync(async (transaction) => {
    assertCurrent();
    await assertAssignedWorkAuthorityInTransaction(transaction, input);
    assertCurrent();
    const stored = await transaction.getFirstAsync<{ cursor: string | null }>(
      `SELECT cursor FROM my_work_cursor
       WHERE company_id=? AND principal_id=? AND authz_version=? AND facility_id=?`,
      input.companyId, input.principalId, input.authzVersion, input.facilityId,
    );
    assertCurrent();
    if ((stored?.cursor ?? null) !== page.cursor) throw new Error('MY_WORK_CURSOR_MISMATCH');
    for (const change of page.changes) {
      if (change.companyId !== input.companyId || change.facilityId !== input.facilityId
        || change.entityType !== 'WorkOrder') throw new Error('MY_WORK_SCOPE_MISMATCH');
      if (change.tombstone) {
        await transaction.runAsync(
          `UPDATE work_item SET tombstone=1,sync_state='QUARANTINED',quarantine_reason='SERVER_TOMBSTONE',updated_at=?
           WHERE company_id=? AND principal_id=? AND authz_version=? AND facility_id=? AND server_id=?`,
          change.changedAt, input.companyId, input.principalId, input.authzVersion,
          input.facilityId, change.entityId,
        );
        assertCurrent();
        continue;
      }
      const parsedProjection = AssignedWorkProjectionSchema.safeParse(change.payload);
      if (!parsedProjection.success) throw new Error('ASSIGNED_WORK_PROJECTION_INVALID');
      const projection = parsedProjection.data;
      if (projection.companyId !== input.companyId
        || projection.principalId !== input.principalId
        || projection.facilityId !== input.facilityId
        || projection.authzVersion !== input.authzVersion) {
        throw new Error('MY_WORK_AUTHORIZATION_MISMATCH');
      }
      const work = toExecutableWork(projection, change.entityId);
      if (!work) {
        unavailable += 1;
        continue;
      }
      await transaction.runAsync(
        `INSERT INTO work_item(company_id,principal_id,authz_version,facility_id,local_id,server_id,base_version,server_version,
          tombstone,sync_state,payload_json,updated_at)
         VALUES (?,?,?,?,?,?,?,?,0,'CACHED',?,?)
         ON CONFLICT(company_id,principal_id,authz_version,facility_id,local_id) DO UPDATE SET
          server_id=excluded.server_id,server_version=excluded.server_version,
          tombstone=CASE WHEN work_item.sync_state='CACHED' THEN 0 ELSE work_item.tombstone END,
          base_version=CASE WHEN work_item.sync_state='CACHED' THEN excluded.base_version ELSE work_item.base_version END,
          sync_state=CASE WHEN work_item.sync_state='CACHED' THEN excluded.sync_state ELSE work_item.sync_state END,
          quarantine_reason=CASE WHEN work_item.sync_state='CACHED' THEN NULL ELSE work_item.quarantine_reason END,
          payload_json=CASE WHEN work_item.sync_state='CACHED' THEN excluded.payload_json ELSE work_item.payload_json END,
          updated_at=CASE WHEN work_item.sync_state='CACHED' THEN excluded.updated_at ELSE work_item.updated_at END`,
        work.companyId, work.principalId, work.authzVersion, work.facilityId, work.localId, work.workOrderId,
        work.baseVersion, change.serverVersion, JSON.stringify(work), work.updatedAt,
      );
      assertCurrent();
      cached += 1;
    }
    await transaction.runAsync(
      `INSERT INTO my_work_cursor(company_id,principal_id,authz_version,facility_id,cursor,updated_at)
       VALUES (?,?,?,?,?,?)
       ON CONFLICT(company_id,principal_id,authz_version,facility_id)
       DO UPDATE SET cursor=excluded.cursor,updated_at=excluded.updated_at`,
      input.companyId, input.principalId, input.authzVersion,
      input.facilityId, page.nextCursor, new Date().toISOString(),
    );
    assertCurrent();
  });
  assertCurrent();
  return { cached, unavailable, nextCursor: page.nextCursor };
}

export class AssignedWorkPuller {
  private readonly flights = new Map<string, Promise<AssignedWorkCacheResult>>();

  constructor(
    private readonly database: SqlDatabase,
    private readonly api: Pick<MobileApiClient, 'myWork'>,
  ) {}

  pull(input: {
    companyId: string;
    principalId: string;
    facilityId: string;
    authzVersion: number;
    authorizationRevision: string;
    isRuntimeCurrent?: () => boolean;
  }): Promise<AssignedWorkCacheResult> {
    assertAuthorizationRevision(input.authorizationRevision);
    const key = JSON.stringify([
      input.companyId,
      input.principalId,
      input.authzVersion,
      input.authorizationRevision,
      input.facilityId,
    ]);
    const active = this.flights.get(key);
    if (active) return active;
    const flight = this.execute(input).finally(() => {
      if (this.flights.get(key) === flight) this.flights.delete(key);
    });
    this.flights.set(key, flight);
    return flight;
  }

  private async execute(input: {
    companyId: string;
    principalId: string;
    facilityId: string;
    authzVersion: number;
    authorizationRevision: string;
    isRuntimeCurrent?: () => boolean;
  }): Promise<AssignedWorkCacheResult> {
    const assertCurrent = () => {
      if (input.isRuntimeCurrent && !input.isRuntimeCurrent()) {
        throw new Error('MOBILE_RUNTIME_GENERATION_STALE');
      }
    };
    assertCurrent();
    let cursor = (await this.database.getFirstAsync<{ cursor: string | null }>(
      `SELECT cursor FROM my_work_cursor
       WHERE company_id=? AND principal_id=? AND authz_version=? AND facility_id=?`,
      input.companyId, input.principalId, input.authzVersion, input.facilityId,
    ))?.cursor ?? null;
    assertCurrent();
    let cached = 0;
    let unavailable = 0;
    for (let pageIndex = 0; pageIndex < 100; pageIndex += 1) {
      const page = await this.api.myWork(input.facilityId, cursor, 50);
      assertCurrent();
      if (page.cursor !== cursor) throw new Error('MY_WORK_CURSOR_MISMATCH');
      const wirePage: MobileChangePage = {
        protocolVersion: page.protocolVersion,
        schemaVersion: page.schemaVersion,
        cursor: page.cursor,
        nextCursor: page.nextCursor,
        changes: page.changes,
      };
      const outcome = await applyAssignedWorkPage({ ...input, database: this.database, page: wirePage });
      assertCurrent();
      cached += outcome.cached;
      unavailable += outcome.unavailable;
      cursor = outcome.nextCursor;
      if (!page.hasMore) return { cached, unavailable, nextCursor: cursor };
    }
    throw new Error('MY_WORK_PAGE_LIMIT_EXCEEDED');
  }
}

type WorkSelectionScope = Readonly<{
  database: SqlDatabase;
  companyId: string;
  principalId: string;
  authzVersion: number;
  facilityId: string;
}>;

type WorkSelectionRow = Readonly<{
  company_id: string;
  principal_id: string;
  authz_version: number;
  facility_id: string;
  selected_work_local_id: string | null;
  revision: number;
  updated_at: string;
}>;

export type WorkSelectionResolution = Readonly<{
  selectedWorkLocalId: string | null;
  revision: number | null;
  clearedInvalidSelection: boolean;
}>;

function assertWorkSelectionScope(input: Omit<WorkSelectionScope, 'database'>): void {
  if (!input.companyId || !input.principalId || !input.facilityId
    || !Number.isSafeInteger(input.authzVersion) || input.authzVersion <= 0) {
    throw new Error('MOBILE_WORK_SELECTION_SCOPE_INVALID');
  }
}

export async function readWorkSelection(input: WorkSelectionScope): Promise<WorkSelectionRow | null> {
  assertWorkSelectionScope(input);
  const row = await input.database.getFirstAsync<WorkSelectionRow>(
    `SELECT company_id,principal_id,authz_version,facility_id,selected_work_local_id,revision,updated_at
     FROM work_selection
     WHERE company_id=? AND principal_id=? AND authz_version=? AND facility_id=?`,
    input.companyId, input.principalId, input.authzVersion, input.facilityId,
  );
  if (!row) return null;
  if (row.company_id !== input.companyId || row.principal_id !== input.principalId
    || row.authz_version !== input.authzVersion || row.facility_id !== input.facilityId
    || (row.selected_work_local_id !== null && !row.selected_work_local_id)
    || !Number.isSafeInteger(row.revision) || row.revision <= 0
    || !Number.isFinite(Date.parse(row.updated_at))) {
    throw new Error('MOBILE_WORK_SELECTION_CORRUPT');
  }
  return row;
}

export async function commitWorkSelection(input: WorkSelectionScope & {
  selectedWorkLocalId: string | null;
  expectedRevision: number | null;
  now?: () => string;
}): Promise<Readonly<{ selectedWorkLocalId: string | null; revision: number }>> {
  assertWorkSelectionScope(input);
  if (input.expectedRevision !== null
    && (!Number.isSafeInteger(input.expectedRevision) || input.expectedRevision <= 0)) {
    throw new Error('MOBILE_WORK_SELECTION_REVISION_INVALID');
  }
  if (input.selectedWorkLocalId !== null && !input.selectedWorkLocalId) {
    throw new Error('MOBILE_WORK_SELECTION_TARGET_INVALID');
  }
  const revision = (input.expectedRevision ?? 0) + 1;
  if (!Number.isSafeInteger(revision)) throw new Error('MOBILE_WORK_SELECTION_REVISION_INVALID');
  const updatedAt = (input.now ?? (() => new Date().toISOString()))();
  if (!Number.isFinite(Date.parse(updatedAt))) throw new Error('MOBILE_WORK_SELECTION_TIME_INVALID');

  await input.database.withExclusiveTransactionAsync(async (transaction) => {
    const authority = await transaction.getFirstAsync<{ authz_version: number }>(
      `SELECT authz_version FROM authorization_snapshot
       WHERE company_id=? AND principal_id=? AND authz_version=?`,
      input.companyId, input.principalId, input.authzVersion,
    );
    if (authority?.authz_version !== input.authzVersion) {
      throw new Error('MOBILE_WORK_SELECTION_AUTHORITY_STALE');
    }
    if (input.selectedWorkLocalId !== null) {
      const work = await transaction.getFirstAsync<{ local_id: string }>(
        `SELECT local_id FROM work_item
         WHERE company_id=? AND principal_id=? AND authz_version=? AND facility_id=? AND local_id=?
           AND tombstone=0
           AND (sync_state NOT IN ('FROZEN','QUARANTINED')
             OR (sync_state='QUARANTINED' AND quarantine_reason='WORK_TERMINAL'
               AND json_extract(payload_json,'$.status') IN ('CONFLICT','REJECTED','QUARANTINED')))`,
        input.companyId, input.principalId, input.authzVersion, input.facilityId,
        input.selectedWorkLocalId,
      );
      if (work?.local_id !== input.selectedWorkLocalId) {
        throw new Error('MOBILE_WORK_SELECTION_TARGET_INVALID');
      }
    }
    const result = input.expectedRevision === null
      ? await transaction.runAsync(
        `INSERT INTO work_selection(
          company_id,principal_id,authz_version,facility_id,selected_work_local_id,revision,updated_at
        ) SELECT ?,?,?,?,?,?,? WHERE NOT EXISTS (
          SELECT 1 FROM work_selection
          WHERE company_id=? AND principal_id=? AND authz_version=? AND facility_id=?
        )`,
        input.companyId, input.principalId, input.authzVersion, input.facilityId,
        input.selectedWorkLocalId, revision, updatedAt,
        input.companyId, input.principalId, input.authzVersion, input.facilityId,
      )
      : await transaction.runAsync(
        `UPDATE work_selection SET selected_work_local_id=?,revision=?,updated_at=?
         WHERE company_id=? AND principal_id=? AND authz_version=? AND facility_id=? AND revision=?`,
        input.selectedWorkLocalId, revision, updatedAt,
        input.companyId, input.principalId, input.authzVersion, input.facilityId,
        input.expectedRevision,
      );
    if (result.changes !== 1) throw new Error('MOBILE_WORK_SELECTION_CAS_CONFLICT');
  });
  return Object.freeze({ selectedWorkLocalId: input.selectedWorkLocalId, revision });
}

export async function resolveWorkSelection(input: WorkSelectionScope & {
  workItems: readonly CachedAssignedWork[];
  now?: () => string;
}): Promise<WorkSelectionResolution> {
  assertWorkSelectionScope(input);
  const validIds = new Set(input.workItems.filter((work) => work.companyId === input.companyId
    && work.principalId === input.principalId && work.authzVersion === input.authzVersion
    && work.facilityId === input.facilityId).map((work) => work.localId));
  const persisted = await readWorkSelection(input);
  if (!persisted) {
    return Object.freeze({ selectedWorkLocalId: null, revision: null, clearedInvalidSelection: false });
  }
  if (persisted.selected_work_local_id === null || validIds.has(persisted.selected_work_local_id)) {
    return Object.freeze({
      selectedWorkLocalId: persisted.selected_work_local_id,
      revision: persisted.revision,
      clearedInvalidSelection: false,
    });
  }
  try {
    const cleared = await commitWorkSelection({
      ...input,
      selectedWorkLocalId: null,
      expectedRevision: persisted.revision,
      ...(input.now ? { now: input.now } : {}),
    });
    return Object.freeze({ ...cleared, clearedInvalidSelection: true });
  } catch (error) {
    if (!(error instanceof Error) || error.message !== 'MOBILE_WORK_SELECTION_CAS_CONFLICT') throw error;
    const raced = await readWorkSelection(input);
    if (!raced || raced.selected_work_local_id === null || !validIds.has(raced.selected_work_local_id)) {
      return Object.freeze({
        selectedWorkLocalId: null,
        revision: raced?.revision ?? null,
        clearedInvalidSelection: true,
      });
    }
    return Object.freeze({
      selectedWorkLocalId: raced.selected_work_local_id,
      revision: raced.revision,
      clearedInvalidSelection: false,
    });
  }
}
