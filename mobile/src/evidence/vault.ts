import { sha256 } from '@noble/hashes/sha256';
import type { SqlDatabase } from '@/db/types';
import { EvidenceError, type EvidenceCrypto, type EvidenceKeyStore, type EvidenceScope } from './types';
import { withEvidenceScopeMutex } from './scopeMutex';

function hex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export function evidenceScopeId(scope: Pick<EvidenceScope, 'companyId' | 'principalId'>): string {
  return hex(sha256(new TextEncoder().encode(
    `neryth-evidence-v1\u0000${scope.companyId.toLowerCase()}\u0000${scope.principalId.toLowerCase()}`,
  ))).slice(0, 32);
}

export function evidenceKeyName(scope: Pick<EvidenceScope, 'companyId' | 'principalId'>): string {
  return `neryth.evidence.key.v1.${evidenceScopeId(scope)}`;
}

export async function loadOrCreateEvidenceKey(input: {
  database: SqlDatabase;
  keys: EvidenceKeyStore;
  crypto: EvidenceCrypto;
  scope: EvidenceScope;
}): Promise<Uint8Array> {
  const scopeId = evidenceScopeId(input.scope);
  return withEvidenceScopeMutex(scopeId, () => loadOrCreateEvidenceKeyWithinScopeLock(input));
}

export async function loadOrCreateEvidenceKeyWithinScopeLock(input: {
  database: SqlDatabase;
  keys: EvidenceKeyStore;
  crypto: EvidenceCrypto;
  scope: EvidenceScope;
}): Promise<Uint8Array> {
    const keyName = evidenceKeyName(input.scope);
    let encoded = await input.keys.get(keyName);
    if (!encoded) {
      const existing = await input.database.getFirstAsync<{ count: number }>(
        `SELECT count(*) AS count FROM evidence_metadata
         WHERE company_id=? AND principal_id=? AND tombstone=0`,
        input.scope.companyId, input.scope.principalId,
      );
      if ((existing?.count ?? 0) > 0) throw new EvidenceError('EVIDENCE_KEY_MISSING');
      encoded = hex(await input.crypto.randomBytes(32));
      await input.keys.set(keyName, encoded);
      const confirmed = await input.keys.get(keyName);
      if (confirmed !== encoded) throw new EvidenceError('EVIDENCE_KEY_MISSING');
    }
    if (!/^[a-f0-9]{64}$/.test(encoded)) throw new EvidenceError('EVIDENCE_KEY_INVALID');
    return Uint8Array.from(encoded.match(/../g)!, (value) => Number.parseInt(value, 16));
}
