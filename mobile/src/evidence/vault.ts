import { sha256 } from '@noble/hashes/sha256';
import type { SqlDatabase } from '@/db/types';
import { EvidenceError, type EvidenceCrypto, type EvidenceKeyStore, type EvidenceScope } from './types';

const evidenceKeyLocks = new Map<string, Promise<void>>();

async function withEvidenceKeyLock<T>(scopeId: string, task: () => Promise<T>): Promise<T> {
  const previous = evidenceKeyLocks.get(scopeId) ?? Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>((resolve) => { release = resolve; });
  const queued = previous.catch(() => undefined).then(() => current);
  evidenceKeyLocks.set(scopeId, queued);
  await previous.catch(() => undefined);
  try {
    return await task();
  } finally {
    release();
    if (evidenceKeyLocks.get(scopeId) === queued) evidenceKeyLocks.delete(scopeId);
  }
}

function hex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export function evidenceScopeId(scope: Pick<EvidenceScope, 'companyId' | 'principalId'>): string {
  return hex(sha256(new TextEncoder().encode(
    `neryth-evidence-v1\u0000${scope.companyId.toLowerCase()}\u0000${scope.principalId.toLowerCase()}`,
  ))).slice(0, 32);
}

export async function loadOrCreateEvidenceKey(input: {
  database: SqlDatabase;
  keys: EvidenceKeyStore;
  crypto: EvidenceCrypto;
  scope: EvidenceScope;
}): Promise<Uint8Array> {
  const scopeId = evidenceScopeId(input.scope);
  return withEvidenceKeyLock(scopeId, async () => {
    const keyName = `neryth.evidence.key.v1.${scopeId}`;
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
  });
}
