import type { MobileChangePage } from '@neryth/shared/mobile';
import type { SqlDatabase } from '@/db/types';

export async function applyChangePageAtomically(input: {
  database: SqlDatabase;
  companyId: string;
  principalId: string;
  facilityId: string;
  page: MobileChangePage;
  checkpoint?: (name: string) => Promise<void>;
}): Promise<void> {
  await input.database.withExclusiveTransactionAsync(async (transaction) => {
    const stored = await transaction.getFirstAsync<{ cursor: string | null }>(
      `SELECT cursor FROM change_cursor WHERE company_id=? AND principal_id=? AND facility_id=?`,
      input.companyId, input.principalId, input.facilityId,
    );
    if ((stored?.cursor ?? null) !== input.page.cursor) throw new Error('CHANGE_CURSOR_MISMATCH');
    for (const change of input.page.changes) {
      if (change.companyId !== input.companyId || change.facilityId !== input.facilityId) {
        throw new Error('FOREIGN_SCOPE_CHANGE');
      }
      const pending = await transaction.getFirstAsync<{ op_id: string }>(
        `SELECT e.op_id FROM operation_envelope e JOIN operation_status s ON s.op_id=e.op_id
         WHERE e.company_id=? AND e.principal_id=? AND e.facility_id=? AND e.entity_type=? AND e.entity_id=?
           AND s.state IN ('QUEUED','ACCEPTED','RETRYABLE') LIMIT 1`,
        input.companyId, input.principalId, input.facilityId, change.entityType, change.entityId,
      );
      if (pending && change.tombstone) {
        await transaction.runAsync(
          `UPDATE operation_status SET state='CONFLICT',last_error_code='SERVER_TOMBSTONE_WITH_PENDING_LOCAL',updated_at=?
           WHERE op_id IN (SELECT op_id FROM operation_envelope WHERE company_id=? AND principal_id=? AND facility_id=? AND entity_type=? AND entity_id=?)
             AND state IN ('QUEUED','ACCEPTED','RETRYABLE')`,
          new Date().toISOString(), input.companyId, input.principalId, input.facilityId, change.entityType, change.entityId,
        );
      }
      await transaction.runAsync(
        `INSERT INTO server_shadow(company_id,principal_id,facility_id,entity_type,entity_id,server_version,tombstone,payload_json,changed_at)
         VALUES (?,?,?,?,?,?,?,?,?)
         ON CONFLICT(company_id,principal_id,facility_id,entity_type,entity_id) DO UPDATE SET
          server_version=excluded.server_version,tombstone=excluded.tombstone,payload_json=excluded.payload_json,changed_at=excluded.changed_at`,
        input.companyId, input.principalId, input.facilityId, change.entityType, change.entityId,
        change.serverVersion, change.tombstone ? 1 : 0, JSON.stringify(change.payload), change.changedAt,
      );
    }
    await input.checkpoint?.('change-page-before-cursor');
    await transaction.runAsync(
      `INSERT INTO change_cursor(company_id,principal_id,facility_id,cursor,updated_at) VALUES (?,?,?,?,?)
       ON CONFLICT(company_id,principal_id,facility_id) DO UPDATE SET cursor=excluded.cursor,updated_at=excluded.updated_at`,
      input.companyId, input.principalId, input.facilityId, input.page.nextCursor, new Date().toISOString(),
    );
  });
}
