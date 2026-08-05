import type { SqlDatabase } from '@/db/types';
import { EvidenceError, type EvidenceKeyStore, type EvidenceScope } from './types';
import { withEvidenceScopeMutex } from './scopeMutex';
import { evidenceKeyName, evidenceScopeId } from './vault';

export type EvidenceCredentialPurgeReason = 'LOGOUT' | 'DEVICE_REVOKED';

export async function prepareEvidenceCredentialPurge(input: {
  database: SqlDatabase;
  keys: EvidenceKeyStore;
  scope: Pick<EvidenceScope, 'companyId' | 'principalId'>;
  reason: EvidenceCredentialPurgeReason;
  isGenerationCurrent?: () => boolean;
}): Promise<{ keyPurged: boolean; pendingPreserved: boolean }> {
  return withEvidenceScopeMutex(evidenceScopeId(input.scope), async () => {
    const generationCurrent = input.isGenerationCurrent ?? (() => true);
    if (!generationCurrent()) throw new Error('EVIDENCE_SESSION_GENERATION_CHANGED');
    let count = 0;
    const reasonCode = input.reason === 'LOGOUT'
      ? 'EVIDENCE_LOGOUT_PENDING_PRESERVED'
      : 'EVIDENCE_REVOKE_PENDING_PRESERVED';
    const now = new Date().toISOString();
    await input.database.withExclusiveTransactionAsync(async (transaction) => {
      if (!generationCurrent()) throw new Error('EVIDENCE_SESSION_GENERATION_CHANGED');
      const pending = await transaction.getFirstAsync<{ count: number }>(
        `SELECT count(*) AS count FROM evidence_metadata
         WHERE company_id=? AND principal_id=? AND tombstone=0`,
        input.scope.companyId, input.scope.principalId,
      );
      count = pending?.count ?? 0;
      if (count > 0) {
        const result = await transaction.runAsync(
          `UPDATE evidence_metadata
           SET sync_state='FROZEN',payload_json=json_set(payload_json,'$.lifecycleState','FROZEN','$.lifecycleReason',?),updated_at=?
           WHERE company_id=? AND principal_id=? AND tombstone=0`,
          reasonCode, now, input.scope.companyId, input.scope.principalId,
        );
        if (result.changes !== count) throw new EvidenceError('EVIDENCE_PERSISTENCE_FAILED');
      }
      if (!generationCurrent()) throw new Error('EVIDENCE_SESSION_GENERATION_CHANGED');
    });
    if (count > 0 || input.reason === 'LOGOUT') {
      return { keyPurged: false, pendingPreserved: true };
    }
    if (!input.keys.remove) throw new EvidenceError('EVIDENCE_KEY_MISSING');
    const keyName = evidenceKeyName(input.scope);
    const encoded = await input.keys.get(keyName);
    if (!encoded) return { keyPurged: false, pendingPreserved: true };
    if (!generationCurrent()) throw new Error('EVIDENCE_SESSION_GENERATION_CHANGED');
    await input.keys.remove(keyName);
    if (!generationCurrent()) {
      await input.keys.set(keyName, encoded);
      throw new Error('EVIDENCE_SESSION_GENERATION_CHANGED');
    }
    return { keyPurged: true, pendingPreserved: true };
  });
}
