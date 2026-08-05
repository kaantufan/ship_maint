import * as Crypto from 'expo-crypto';
import { inspectSanitizedJpeg } from './jpeg';
import {
  EvidenceError,
  MAX_EVIDENCE_BYTES,
  MIN_FREE_STORAGE_RESERVE_BYTES,
  type EvidenceDependencies,
  type EvidenceRecord,
  type EvidenceScope,
} from './types';
import { evidenceScopeId, loadOrCreateEvidenceKey } from './vault';

function safeDelete(file: { exists: boolean; delete(): void }): void {
  try {
    if (file.exists) file.delete();
  } catch {
    // Cleanup is retried from the owned staging manifest. Never mask the primary failure.
  }
}

function persistenceError(error: unknown): EvidenceError {
  const message = error instanceof Error ? error.message : String(error);
  if (/SQLITE_FULL|ENOSPC|disk.*full/i.test(message)) return new EvidenceError('EVIDENCE_LOW_STORAGE', error);
  return new EvidenceError('EVIDENCE_PERSISTENCE_FAILED', error);
}

const OPAQUE_ID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const TEMPORARY_NAME = new RegExp(`^${OPAQUE_ID}\\.tmp$`, 'i');
const COMMITTED_NAME = new RegExp(`^${OPAQUE_ID}\\.bin$`, 'i');

function evidenceAdditionalData(record: Pick<EvidenceRecord,
  'companyId' | 'principalId' | 'facilityId' | 'workOrderId' | 'localId' | 'plaintextSha256'>): Uint8Array {
  return new TextEncoder().encode(JSON.stringify({
    version: 1,
    companyId: record.companyId,
    principalId: record.principalId,
    facilityId: record.facilityId,
    workOrderId: record.workOrderId,
    localId: record.localId,
    sha256: record.plaintextSha256,
  }));
}

export async function protectCapturedEvidence(input: EvidenceDependencies & {
  sourceUri: string;
  scope: EvidenceScope;
}): Promise<EvidenceRecord> {
  const source = input.files.source(input.sourceUri);
  if (!source.exists) throw new EvidenceError('CAMERA_CACHE_MISSING');
  if (source.size < 1 || source.size > MAX_EVIDENCE_BYTES * 2) {
    throw new EvidenceError(source.size > MAX_EVIDENCE_BYTES * 2 ? 'EVIDENCE_OVERSIZE' : 'EVIDENCE_FORMAT_INVALID');
  }
  if (input.files.availableDiskSpace() < MIN_FREE_STORAGE_RESERVE_BYTES + source.size * 3) {
    throw new EvidenceError('EVIDENCE_LOW_STORAGE');
  }

  const reencodedUri = await input.reencodeJpeg(input.sourceUri);
  const reencoded = input.files.source(reencodedUri);
  if (!reencoded.exists) throw new EvidenceError('CAMERA_CACHE_MISSING');
  const scopeId = evidenceScopeId(input.scope);
  const localId = input.randomId?.() ?? Crypto.randomUUID();
  const opaqueFileName = `${localId}.bin`;
  const temporaryName = `${localId}.tmp`;
  input.files.ensurePrivateDirectories(scopeId);
  const staging = input.files.staging(scopeId, temporaryName);
  const committed = input.files.committed(scopeId, opaqueFileName);
  const createdAt = (input.now?.() ?? new Date()).toISOString();
  let manifestPersisted = false;

  try {
    const plaintext = await reencoded.bytes();
    const inspected = inspectSanitizedJpeg(plaintext);
    const key = await loadOrCreateEvidenceKey({
      database: input.database, keys: input.keys, crypto: input.crypto, scope: input.scope,
    });
    const nonce = await input.crypto.randomBytes(12);
    if (nonce.byteLength !== 12) throw new EvidenceError('EVIDENCE_ENCRYPTION_FAILED');
    const aad = evidenceAdditionalData({
      ...input.scope, localId, plaintextSha256: inspected.sha256,
    });
    let ciphertext: Uint8Array;
    try {
      ciphertext = await input.crypto.encryptAesGcm({ plaintext, key, nonce, additionalData: aad });
    } catch (error) {
      throw new EvidenceError('EVIDENCE_ENCRYPTION_FAILED', error);
    }
    if (ciphertext.byteLength <= plaintext.byteLength) throw new EvidenceError('EVIDENCE_ENCRYPTION_FAILED');

    const record: EvidenceRecord = {
      ...input.scope,
      localId,
      clientEvidenceId: localId,
      idempotencyKey: localId,
      opaqueFileName,
      mimeType: inspected.mimeType,
      plaintextSha256: inspected.sha256,
      plaintextByteSize: inspected.byteSize,
      ciphertextByteSize: ciphertext.byteLength,
      state: 'READY',
      createdAt,
    };
    await input.database.withExclusiveTransactionAsync(async (transaction) => {
      await transaction.runAsync(
        `INSERT INTO evidence_metadata(company_id,principal_id,facility_id,local_id,server_id,base_version,
          server_version,tombstone,sync_state,payload_json,updated_at)
         VALUES (?,?,?,?,NULL,NULL,NULL,0,'STAGING',?,?)`,
        input.scope.companyId, input.scope.principalId, input.scope.facilityId, localId,
        JSON.stringify({ ...record, state: 'STAGING', temporaryName }), createdAt,
      );
    });
    manifestPersisted = true;
    await input.checkpoint?.('evidence-manifest-durable');

    staging.write(ciphertext);
    if (!staging.exists || staging.size !== ciphertext.byteLength) {
      throw new EvidenceError('EVIDENCE_PERSISTENCE_FAILED');
    }
    await input.checkpoint?.('evidence-staging-durable');

    await input.database.withExclusiveTransactionAsync(async (transaction) => {
      await staging.move(committed);
      if (!committed.exists || committed.size !== ciphertext.byteLength) {
        throw new EvidenceError('EVIDENCE_PERSISTENCE_FAILED');
      }
      await input.checkpoint?.('evidence-ciphertext-promoted');
      await transaction.runAsync(
        `UPDATE evidence_metadata SET sync_state='LOCAL_DRAFT',payload_json=?,updated_at=?
         WHERE company_id=? AND principal_id=? AND facility_id=? AND local_id=? AND sync_state='STAGING'`,
        JSON.stringify(record), createdAt, input.scope.companyId, input.scope.principalId,
        input.scope.facilityId, localId,
      );
    });
    return record;
  } catch (error) {
    safeDelete(staging);
    safeDelete(committed);
    if (manifestPersisted) {
      try {
        await input.database.runAsync(
          `UPDATE evidence_metadata SET sync_state='QUARANTINED',updated_at=?
           WHERE company_id=? AND principal_id=? AND facility_id=? AND local_id=? AND sync_state='STAGING'`,
          new Date().toISOString(), input.scope.companyId, input.scope.principalId,
          input.scope.facilityId, localId,
        );
      } catch {
        // A later scoped recovery pass handles the still-durable STAGING manifest.
      }
    }
    if (error instanceof EvidenceError) throw error;
    throw persistenceError(error);
  } finally {
    safeDelete(reencoded);
    if (reencodedUri !== input.sourceUri) safeDelete(source);
  }
}

export async function readProtectedEvidence(input: Pick<EvidenceDependencies, 'database' | 'files' | 'keys' | 'crypto'> & {
  scope: EvidenceScope;
  record: EvidenceRecord;
}): Promise<Uint8Array> {
  if (input.record.companyId !== input.scope.companyId
    || input.record.principalId !== input.scope.principalId
    || input.record.facilityId !== input.scope.facilityId
    || input.record.workOrderId !== input.scope.workOrderId
    || input.record.state !== 'READY') {
    throw new EvidenceError('EVIDENCE_PERSISTENCE_FAILED');
  }
  const file = input.files.committed(evidenceScopeId(input.scope), input.record.opaqueFileName);
  if (!file.exists || file.size !== input.record.ciphertextByteSize) {
    throw new EvidenceError('EVIDENCE_PERSISTENCE_FAILED');
  }
  const key = await loadOrCreateEvidenceKey({
    database: input.database, keys: input.keys, crypto: input.crypto, scope: input.scope,
  });
  let plaintext: Uint8Array;
  try {
    plaintext = await input.crypto.decryptAesGcm({
      sealed: await file.bytes(), key, additionalData: evidenceAdditionalData(input.record),
    });
  } catch (error) {
    throw new EvidenceError('EVIDENCE_ENCRYPTION_FAILED', error);
  }
  const inspected = inspectSanitizedJpeg(plaintext);
  if (inspected.sha256 !== input.record.plaintextSha256 || inspected.byteSize !== input.record.plaintextByteSize) {
    throw new EvidenceError('EVIDENCE_ENCRYPTION_FAILED');
  }
  return plaintext;
}

export async function cleanupOwnedEvidenceStaging(input: Pick<EvidenceDependencies, 'database' | 'files'> & {
  scope: EvidenceScope;
}): Promise<{ removed: number; quarantined: number }> {
  const scopeId = evidenceScopeId(input.scope);
  const owned = await input.database.getAllAsync<{ local_id: string; payload_json: string }>(
    `SELECT local_id,payload_json FROM evidence_metadata
     WHERE company_id=? AND principal_id=? AND facility_id=? AND sync_state='STAGING'`,
    input.scope.companyId, input.scope.principalId, input.scope.facilityId,
  );
  let quarantined = 0;
  let removed = 0;
  for (const row of owned) {
    try {
      const payload = JSON.parse(row.payload_json) as { temporaryName?: unknown; opaqueFileName?: unknown };
      const expectedTemporaryName = `${row.local_id}.tmp`;
      const expectedCommittedName = `${row.local_id}.bin`;
      if (typeof payload.temporaryName === 'string'
        && payload.temporaryName === expectedTemporaryName
        && TEMPORARY_NAME.test(payload.temporaryName)) {
        const file = input.files.staging(scopeId, payload.temporaryName);
        if (file.exists) {
          safeDelete(file);
          removed += 1;
        }
      }
      if (typeof payload.opaqueFileName === 'string'
        && payload.opaqueFileName === expectedCommittedName
        && COMMITTED_NAME.test(payload.opaqueFileName)) {
        const file = input.files.committed(scopeId, payload.opaqueFileName);
        if (file.exists) {
          safeDelete(file);
          removed += 1;
        }
      }
    } catch {
      // The row is quarantined below; arbitrary file paths are never accepted.
    }
    await input.database.runAsync(
      `UPDATE evidence_metadata SET sync_state='QUARANTINED',updated_at=?
       WHERE company_id=? AND principal_id=? AND facility_id=? AND local_id=? AND sync_state='STAGING'`,
      new Date().toISOString(), input.scope.companyId, input.scope.principalId, input.scope.facilityId, row.local_id,
    );
    quarantined += 1;
  }
  return { removed, quarantined };
}
