import type { SqlDatabase } from '@/db/types';
import type { CachedAssignedWork, WorkExecutionDraft, WorkExecutionReceiptState } from './types';

export async function loadCachedAssignedWork(input: {
  database: SqlDatabase;
  companyId: string;
  principalId: string;
  facilityId: string;
}): Promise<CachedAssignedWork[]> {
  const rows = await input.database.getAllAsync<{ payload_json: string }>(
    `SELECT payload_json FROM work_item
     WHERE company_id=? AND principal_id=? AND facility_id=? AND tombstone=0
     ORDER BY updated_at DESC`,
    input.companyId, input.principalId, input.facilityId,
  );
  const result: CachedAssignedWork[] = [];
  for (const row of rows) {
    try {
      const parsed = JSON.parse(row.payload_json) as CachedAssignedWork;
      if (parsed.companyId === input.companyId && parsed.principalId === input.principalId
        && parsed.facilityId === input.facilityId && typeof parsed.workOrderId === 'string'
        && typeof parsed.title === 'string' && typeof parsed.assetName === 'string') result.push(parsed);
    } catch {
      // Corrupt cached rows stay excluded; recovery UI can quarantine them separately.
    }
  }
  return result;
}

export async function persistWorkDraft(database: SqlDatabase, draft: WorkExecutionDraft): Promise<void> {
  await database.runAsync(
    `INSERT INTO work_item(company_id,principal_id,facility_id,local_id,server_id,base_version,server_version,
      tombstone,sync_state,payload_json,updated_at)
     VALUES (?,?,?,?,?,?,NULL,0,?,?,?)
     ON CONFLICT(company_id,principal_id,facility_id,local_id) DO UPDATE SET
       base_version=excluded.base_version,sync_state=excluded.sync_state,
       payload_json=excluded.payload_json,updated_at=excluded.updated_at`,
    draft.companyId, draft.principalId, draft.facilityId, draft.localId, draft.workOrderId,
    draft.baseVersion, draft.status, JSON.stringify(draft), draft.updatedAt,
  );
}

export async function restoreWorkDraft(input: {
  database: SqlDatabase;
  companyId: string;
  principalId: string;
  facilityId: string;
  localId: string;
}): Promise<WorkExecutionDraft | null> {
  const row = await input.database.getFirstAsync<{ payload_json: string }>(
    `SELECT payload_json FROM work_item
     WHERE company_id=? AND principal_id=? AND facility_id=? AND local_id=? AND tombstone=0`,
    input.companyId, input.principalId, input.facilityId, input.localId,
  );
  if (!row) return null;
  try {
    const draft = JSON.parse(row.payload_json) as WorkExecutionDraft;
    if (draft.companyId !== input.companyId || draft.principalId !== input.principalId
      || draft.facilityId !== input.facilityId || draft.localId !== input.localId) return null;
    return draft;
  } catch {
    return null;
  }
}

export async function readWorkReceiptState(input: {
  database: SqlDatabase;
  batchId: string;
}): Promise<WorkExecutionReceiptState> {
  const row = await input.database.getFirstAsync<{ state: string; change_state: string | null }>(
    `SELECT r.state,c.state AS change_state FROM sync_batch_runtime r
     LEFT JOIN sync_change_convergence c ON c.batch_id=r.batch_id WHERE r.batch_id=?`,
    input.batchId,
  );
  if (!row) return 'QUARANTINED';
  if (row.state === 'QUEUED') return 'QUEUED';
  if (row.state === 'RETRYABLE') return 'RETRYABLE';
  if (row.state === 'ACCEPTED') return 'ACCEPTED';
  if (row.state === 'QUARANTINED' || row.state === 'FROZEN') return 'QUARANTINED';
  if (row.state === 'TERMINAL' && row.change_state === 'CONVERGED') return 'APPLIED';
  if (row.state === 'TERMINAL' && row.change_state === 'NEEDS_ACTION') return 'CONFLICT';
  if (row.state === 'TERMINAL') return 'ACCEPTED';
  return 'SYNCING';
}
