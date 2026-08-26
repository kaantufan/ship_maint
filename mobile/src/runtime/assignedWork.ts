import {
  MobileChangePageSchema,
  MobileMyWorkSnapshotPayloadSchema,
  type MobileChangePage,
  type MobileMyWorkSnapshotPayload,
} from '@neryth/shared/mobile';
import type { MobileApiClient } from '@/api/client';
import type { SqlDatabase } from '@/db/types';
import type { CachedAssignedWork } from '@/features/work-execution';

export const AssignedWorkProjectionSchema = MobileMyWorkSnapshotPayloadSchema;
export type AssignedWorkProjection = MobileMyWorkSnapshotPayload;

export type AssignedWorkCacheResult = {
  cached: number;
  unavailable: number;
  nextCursor: string | null;
};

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
    updatedAt: projection.updatedAt,
  };
}

export async function applyAssignedWorkPage(input: {
  database: SqlDatabase;
  companyId: string;
  principalId: string;
  facilityId: string;
  authzVersion: number;
  page: MobileChangePage;
  isRuntimeCurrent?: () => boolean;
}): Promise<AssignedWorkCacheResult> {
  const assertCurrent = () => {
    if (input.isRuntimeCurrent && !input.isRuntimeCurrent()) {
      throw new Error('MOBILE_RUNTIME_GENERATION_STALE');
    }
  };
  assertCurrent();
  const parsedPage = MobileChangePageSchema.safeParse(input.page);
  if (!parsedPage.success) throw new Error('ASSIGNED_WORK_PAGE_INVALID');
  const page = parsedPage.data;
  let cached = 0;
  let unavailable = 0;
  await input.database.withExclusiveTransactionAsync(async (transaction) => {
    assertCurrent();
    const stored = await transaction.getFirstAsync<{ cursor: string | null }>(
      `SELECT cursor FROM my_work_cursor WHERE company_id=? AND principal_id=? AND facility_id=?`,
      input.companyId, input.principalId, input.facilityId,
    );
    assertCurrent();
    if ((stored?.cursor ?? null) !== page.cursor) throw new Error('MY_WORK_CURSOR_MISMATCH');
    for (const change of page.changes) {
      if (change.companyId !== input.companyId || change.facilityId !== input.facilityId
        || change.entityType !== 'WorkOrder') throw new Error('MY_WORK_SCOPE_MISMATCH');
      if (change.tombstone) {
        await transaction.runAsync(
          `UPDATE work_item SET tombstone=1,sync_state='QUARANTINED',quarantine_reason='SERVER_TOMBSTONE',updated_at=?
           WHERE company_id=? AND principal_id=? AND facility_id=? AND server_id=?`,
          change.changedAt, input.companyId, input.principalId, input.facilityId, change.entityId,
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
        `INSERT INTO work_item(company_id,principal_id,facility_id,local_id,server_id,base_version,server_version,
          tombstone,sync_state,payload_json,updated_at)
         VALUES (?,?,?,?,?,?,?,0,'CACHED',?,?)
         ON CONFLICT(company_id,principal_id,facility_id,local_id) DO UPDATE SET
          server_id=excluded.server_id,server_version=excluded.server_version,tombstone=0,
          base_version=CASE WHEN work_item.sync_state='CACHED' THEN excluded.base_version ELSE work_item.base_version END,
          sync_state=CASE WHEN work_item.sync_state='CACHED' THEN excluded.sync_state ELSE work_item.sync_state END,
          quarantine_reason=CASE WHEN work_item.sync_state='CACHED' THEN NULL ELSE work_item.quarantine_reason END,
          payload_json=CASE WHEN work_item.sync_state='CACHED' THEN excluded.payload_json ELSE work_item.payload_json END,
          updated_at=CASE WHEN work_item.sync_state='CACHED' THEN excluded.updated_at ELSE work_item.updated_at END`,
        work.companyId, work.principalId, work.facilityId, work.localId, work.workOrderId,
        work.baseVersion, change.serverVersion, JSON.stringify(work), work.updatedAt,
      );
      assertCurrent();
      cached += 1;
    }
    await transaction.runAsync(
      `INSERT INTO my_work_cursor(company_id,principal_id,facility_id,cursor,updated_at) VALUES (?,?,?,?,?)
       ON CONFLICT(company_id,principal_id,facility_id) DO UPDATE SET cursor=excluded.cursor,updated_at=excluded.updated_at`,
      input.companyId, input.principalId, input.facilityId, page.nextCursor, new Date().toISOString(),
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
    isRuntimeCurrent?: () => boolean;
  }): Promise<AssignedWorkCacheResult> {
    const key = `${input.companyId}:${input.principalId}:${input.facilityId}`;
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
    isRuntimeCurrent?: () => boolean;
  }): Promise<AssignedWorkCacheResult> {
    const assertCurrent = () => {
      if (input.isRuntimeCurrent && !input.isRuntimeCurrent()) {
        throw new Error('MOBILE_RUNTIME_GENERATION_STALE');
      }
    };
    assertCurrent();
    let cursor = (await this.database.getFirstAsync<{ cursor: string | null }>(
      `SELECT cursor FROM my_work_cursor WHERE company_id=? AND principal_id=? AND facility_id=?`,
      input.companyId, input.principalId, input.facilityId,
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
