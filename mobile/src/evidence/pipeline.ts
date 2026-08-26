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
import { withEvidenceScopeMutex } from './scopeMutex';
import { evidenceScopeId, loadOrCreateEvidenceKey, loadOrCreateEvidenceKeyWithinScopeLock } from './vault';

function deleteOwnedFile(file: { exists: boolean; delete(): void }): { absent: boolean; removed: boolean } {
  try {
    const existed = file.exists;
    if (existed) file.delete();
    return { absent: !file.exists, removed: existed && !file.exists };
  } catch {
    return { absent: false, removed: false };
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
const RUNTIME_GENERATION_STALE = 'MOBILE_RUNTIME_GENERATION_STALE';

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
  isRuntimeCurrent?: () => boolean;
}): Promise<EvidenceRecord> {
  return withEvidenceScopeMutex(
    evidenceScopeId(input.scope),
    () => protectCapturedEvidenceWithinScopeLock(input),
  );
}

async function persistPlaintextCleanupRetry(input: {
  database: EvidenceDependencies['database'];
  scope: EvidenceScope;
  localId: string;
  cleanupUris: readonly string[];
  protectedRecord: EvidenceRecord | null;
  now: Date;
  isRuntimeCurrent?: () => boolean;
}): Promise<void> {
  const payload = {
    ...(input.protectedRecord ?? { ...input.scope, localId: input.localId, state: 'PLAINTEXT_CLEANUP' }),
    cleanupKind: 'PLAINTEXT',
    cleanupState: 'RETRYABLE',
    cleanupUris: input.cleanupUris,
    cleanupDueAt: new Date(input.now.getTime() + 2_000).toISOString(),
    restoreSyncState: input.protectedRecord ? 'LOCAL_DRAFT' : 'DELETED',
  };
  const isCurrent = () => !input.isRuntimeCurrent || input.isRuntimeCurrent();
  const persist = async (state: 'RETRYABLE' | 'QUARANTINED', requireCurrent: boolean): Promise<void> => {
    await input.database.withExclusiveTransactionAsync(async (transaction) => {
      if (requireCurrent && !isCurrent()) throw new Error(RUNTIME_GENERATION_STALE);
      const persisted = await transaction.runAsync(
        `INSERT INTO evidence_metadata(company_id,principal_id,facility_id,local_id,server_id,base_version,
           server_version,tombstone,sync_state,payload_json,updated_at)
         VALUES (?,?,?,?,NULL,NULL,NULL,0,?,?,?)
         ON CONFLICT(company_id,principal_id,facility_id,local_id) DO UPDATE SET
           sync_state=CASE
             WHEN evidence_metadata.sync_state IN ('FROZEN','QUARANTINED') THEN 'QUARANTINED'
             ELSE excluded.sync_state
           END,
           payload_json=excluded.payload_json,updated_at=excluded.updated_at
         WHERE evidence_metadata.tombstone=0`,
        input.scope.companyId, input.scope.principalId, input.scope.facilityId, input.localId,
        state, JSON.stringify(payload), input.now.toISOString(),
      );
      if (persisted.changes !== 1) throw new EvidenceError('EVIDENCE_PERSISTENCE_FAILED');
      if (requireCurrent && !isCurrent()) throw new Error(RUNTIME_GENERATION_STALE);
    });
  };
  if (!isCurrent()) {
    await persist('QUARANTINED', false);
    return;
  }
  try {
    await persist('RETRYABLE', true);
  } catch (error) {
    if (!(error instanceof Error) || error.message !== RUNTIME_GENERATION_STALE) throw error;
    await persist('QUARANTINED', false);
  }
}

async function persistStagingCleanupState(input: {
  database: EvidenceDependencies['database'];
  scope: EvidenceScope;
  localId: string;
  now: Date;
  isRuntimeCurrent?: () => boolean;
}): Promise<void> {
  const isCurrent = () => !input.isRuntimeCurrent || input.isRuntimeCurrent();
  const persist = async (state: 'RETRYABLE' | 'QUARANTINED', requireCurrent: boolean): Promise<void> => {
    await input.database.withExclusiveTransactionAsync(async (transaction) => {
      if (requireCurrent && !isCurrent()) throw new Error(RUNTIME_GENERATION_STALE);
      await transaction.runAsync(
        `UPDATE evidence_metadata SET sync_state=?,
           payload_json=json_set(payload_json,'$.cleanupState','RETRYABLE','$.cleanupDueAt',?),updated_at=?
         WHERE company_id=? AND principal_id=? AND facility_id=? AND local_id=?
           AND sync_state IN ('STAGING','RETRYABLE')`,
        state, new Date(input.now.getTime() + 2_000).toISOString(), input.now.toISOString(),
        input.scope.companyId, input.scope.principalId, input.scope.facilityId, input.localId,
      );
      if (requireCurrent && !isCurrent()) throw new Error(RUNTIME_GENERATION_STALE);
    });
  };
  if (!isCurrent()) {
    await persist('QUARANTINED', false);
    return;
  }
  try {
    await persist('RETRYABLE', true);
  } catch (error) {
    if (!(error instanceof Error) || error.message !== RUNTIME_GENERATION_STALE) throw error;
    await persist('QUARANTINED', false);
  }
}

async function protectCapturedEvidenceWithinScopeLock(input: EvidenceDependencies & {
  sourceUri: string;
  scope: EvidenceScope;
  isRuntimeCurrent?: () => boolean;
}): Promise<EvidenceRecord> {
  const assertCurrent = () => {
    if (input.isRuntimeCurrent && !input.isRuntimeCurrent()) {
      throw new Error('MOBILE_RUNTIME_GENERATION_STALE');
    }
  };
  assertCurrent();
  const localId = input.randomId?.() ?? Crypto.randomUUID();
  if (!input.files.isOwnedCaptureUri(input.sourceUri)) throw new EvidenceError('EVIDENCE_PERSISTENCE_FAILED');
  const source = input.files.source(input.sourceUri);
  let reencoded: ReturnType<EvidenceDependencies['files']['source']> | null = null;
  let reencodedUri: string | null = null;
  let staging: ReturnType<EvidenceDependencies['files']['staging']> | null = null;
  let committed: ReturnType<EvidenceDependencies['files']['committed']> | null = null;
  let protectedRecord: EvidenceRecord | null = null;
  let manifestPersisted = false;

  try {
    if (!source.exists) throw new EvidenceError('CAMERA_CACHE_MISSING');
    if (source.size < 1 || source.size > MAX_EVIDENCE_BYTES * 2) {
      throw new EvidenceError(source.size > MAX_EVIDENCE_BYTES * 2 ? 'EVIDENCE_OVERSIZE' : 'EVIDENCE_FORMAT_INVALID');
    }
    if (input.files.availableDiskSpace() < MIN_FREE_STORAGE_RESERVE_BYTES + source.size * 3) {
      throw new EvidenceError('EVIDENCE_LOW_STORAGE');
    }

    reencodedUri = await input.reencodeJpeg(input.sourceUri);
    assertCurrent();
    if (!input.files.isOwnedCaptureUri(reencodedUri)) throw new EvidenceError('EVIDENCE_PERSISTENCE_FAILED');
    reencoded = input.files.source(reencodedUri);
    if (!reencoded.exists) throw new EvidenceError('CAMERA_CACHE_MISSING');
    const scopeId = evidenceScopeId(input.scope);
    const opaqueFileName = `${localId}.bin`;
    const temporaryName = `${localId}.tmp`;
    input.files.ensurePrivateDirectories(scopeId);
    staging = input.files.staging(scopeId, temporaryName);
    committed = input.files.committed(scopeId, opaqueFileName);
    const createdAt = (input.now?.() ?? new Date()).toISOString();
    const plaintext = await reencoded.bytes();
    assertCurrent();
    const inspected = inspectSanitizedJpeg(plaintext);
    const key = await loadOrCreateEvidenceKeyWithinScopeLock({
      database: input.database, keys: input.keys, crypto: input.crypto, scope: input.scope,
    });
    assertCurrent();
    const nonce = await input.crypto.randomBytes(12);
    assertCurrent();
    if (nonce.byteLength !== 12) throw new EvidenceError('EVIDENCE_ENCRYPTION_FAILED');
    const aad = evidenceAdditionalData({
      ...input.scope, localId, plaintextSha256: inspected.sha256,
    });
    let ciphertext: Uint8Array;
    try {
      ciphertext = await input.crypto.encryptAesGcm({ plaintext, key, nonce, additionalData: aad });
      assertCurrent();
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
      assertCurrent();
      await transaction.runAsync(
        `INSERT INTO evidence_metadata(company_id,principal_id,facility_id,local_id,server_id,base_version,
          server_version,tombstone,sync_state,payload_json,updated_at)
         VALUES (?,?,?,?,NULL,NULL,NULL,0,'STAGING',?,?)`,
        input.scope.companyId, input.scope.principalId, input.scope.facilityId, localId,
        JSON.stringify({ ...record, state: 'STAGING', temporaryName }), createdAt,
      );
      assertCurrent();
    });
    assertCurrent();
    manifestPersisted = true;
    await input.checkpoint?.('evidence-manifest-durable');
    assertCurrent();

    assertCurrent();
    staging.write(ciphertext);
    if (!staging.exists || staging.size !== ciphertext.byteLength) {
      throw new EvidenceError('EVIDENCE_PERSISTENCE_FAILED');
    }
    await input.checkpoint?.('evidence-staging-durable');
    assertCurrent();

    await input.database.withExclusiveTransactionAsync(async (transaction) => {
      assertCurrent();
      await staging!.move(committed!);
      assertCurrent();
      if (!committed!.exists || committed!.size !== ciphertext.byteLength) {
        throw new EvidenceError('EVIDENCE_PERSISTENCE_FAILED');
      }
      await input.checkpoint?.('evidence-ciphertext-promoted');
      assertCurrent();
      const promoted = await transaction.runAsync(
        `UPDATE evidence_metadata SET sync_state='LOCAL_DRAFT',payload_json=?,updated_at=?
         WHERE company_id=? AND principal_id=? AND facility_id=? AND local_id=? AND sync_state='STAGING'`,
        JSON.stringify(record), createdAt, input.scope.companyId, input.scope.principalId,
        input.scope.facilityId, localId,
      );
      if (promoted.changes !== 1) throw new EvidenceError('EVIDENCE_PERSISTENCE_FAILED');
      assertCurrent();
    });
    assertCurrent();
    protectedRecord = record;
    return record;
  } catch (error) {
    const stagingCleanup = staging ? deleteOwnedFile(staging) : { absent: true, removed: false };
    const committedCleanup = committed ? deleteOwnedFile(committed) : { absent: true, removed: false };
    if (manifestPersisted) {
      try {
        const cleanupComplete = stagingCleanup.absent && committedCleanup.absent;
        const now = new Date();
        if (cleanupComplete) {
          await input.database.runAsync(
            `UPDATE evidence_metadata SET sync_state='QUARANTINED',updated_at=?
             WHERE company_id=? AND principal_id=? AND facility_id=? AND local_id=? AND sync_state='STAGING'`,
            now.toISOString(), input.scope.companyId, input.scope.principalId, input.scope.facilityId, localId,
          );
        } else {
          await persistStagingCleanupState({
            database: input.database,
            scope: input.scope,
            localId,
            now,
            ...(input.isRuntimeCurrent ? { isRuntimeCurrent: input.isRuntimeCurrent } : {}),
          });
        }
      } catch {
        // A later scoped recovery pass handles the still-durable STAGING manifest.
      }
    }
    if (error instanceof EvidenceError) throw error;
    throw persistenceError(error);
  } finally {
    const encodedCleanup = reencoded && reencodedUri !== input.sourceUri
      ? deleteOwnedFile(reencoded) : { absent: true, removed: false };
    const sourceCleanup = deleteOwnedFile(source);
    if (!encodedCleanup.absent || !sourceCleanup.absent) {
      const cleanupUris = [
        ...(!sourceCleanup.absent ? [input.sourceUri] : []),
        ...(!encodedCleanup.absent && reencodedUri ? [reencodedUri] : []),
      ];
      try {
        await persistPlaintextCleanupRetry({
          database: input.database, scope: input.scope, localId, cleanupUris,
          protectedRecord, now: input.now?.() ?? new Date(),
          ...(input.isRuntimeCurrent ? { isRuntimeCurrent: input.isRuntimeCurrent } : {}),
        });
      } catch (error) {
        throw new EvidenceError('EVIDENCE_PLAINTEXT_CLEANUP_FAILED', error);
      }
      throw new EvidenceError('EVIDENCE_PLAINTEXT_CLEANUP_FAILED');
    }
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
  now?: () => Date;
  isRuntimeCurrent?: () => boolean;
}): Promise<{ removed: number; quarantined: number; retryable: number }> {
  const assertRuntimeCurrent = () => {
    if (input.isRuntimeCurrent && !input.isRuntimeCurrent()) throw new Error('MOBILE_RUNTIME_GENERATION_STALE');
  };
  assertRuntimeCurrent();
  const scopeId = evidenceScopeId(input.scope);
  const owned = await input.database.getAllAsync<{ local_id: string; payload_json: string; sync_state: string }>(
    `SELECT local_id,payload_json,sync_state FROM evidence_metadata
     WHERE company_id=? AND principal_id=? AND facility_id=? AND sync_state IN ('STAGING','RETRYABLE')`,
    input.scope.companyId, input.scope.principalId, input.scope.facilityId,
  );
  let quarantined = 0;
  let retryable = 0;
  let removed = 0;
  for (const row of owned) {
    assertRuntimeCurrent();
    let cleanupComplete = true;
    let terminalState: 'DELETED' | 'QUARANTINED' | 'LOCAL_DRAFT' = 'QUARANTINED';
    try {
      const payload = JSON.parse(row.payload_json) as {
        cleanupKind?: unknown;
        cleanupUris?: unknown;
        temporaryName?: unknown;
        opaqueFileName?: unknown;
        restoreSyncState?: unknown;
      };
      const expectedTemporaryName = `${row.local_id}.tmp`;
      const expectedCommittedName = `${row.local_id}.bin`;
      if (payload.cleanupKind === 'PLAINTEXT') {
        if (!Array.isArray(payload.cleanupUris) || payload.cleanupUris.length < 1
          || payload.cleanupUris.some((uri) => typeof uri !== 'string' || !input.files.isOwnedCaptureUri(uri))) {
          cleanupComplete = false;
        } else {
          for (const uri of payload.cleanupUris) {
            const outcome = deleteOwnedFile(input.files.source(uri as string));
            cleanupComplete &&= outcome.absent;
            if (outcome.removed) removed += 1;
          }
        }
        terminalState = payload.restoreSyncState === 'LOCAL_DRAFT' ? 'LOCAL_DRAFT' : 'DELETED';
      } else if (payload.cleanupKind === 'READY_DELETE') {
        if (typeof payload.opaqueFileName !== 'string'
          || payload.opaqueFileName !== expectedCommittedName
          || !COMMITTED_NAME.test(payload.opaqueFileName)) {
          cleanupComplete = false;
        } else {
          const outcome = deleteOwnedFile(input.files.committed(scopeId, payload.opaqueFileName));
          cleanupComplete &&= outcome.absent;
          if (outcome.removed) removed += 1;
        }
        terminalState = 'DELETED';
      } else {
        let temporaryRecognized = false;
        let committedRecognized = false;
        if (typeof payload.temporaryName === 'string'
          && payload.temporaryName === expectedTemporaryName
          && TEMPORARY_NAME.test(payload.temporaryName)) {
          temporaryRecognized = true;
          const file = input.files.staging(scopeId, payload.temporaryName);
          const outcome = deleteOwnedFile(file);
          cleanupComplete &&= outcome.absent;
          if (outcome.removed) removed += 1;
        }
        if (typeof payload.opaqueFileName === 'string'
          && payload.opaqueFileName === expectedCommittedName
          && COMMITTED_NAME.test(payload.opaqueFileName)) {
          committedRecognized = true;
          const file = input.files.committed(scopeId, payload.opaqueFileName);
          const outcome = deleteOwnedFile(file);
          cleanupComplete &&= outcome.absent;
          if (outcome.removed) removed += 1;
        }
        cleanupComplete &&= temporaryRecognized && committedRecognized;
      }
    } catch {
      cleanupComplete = false;
    }
    const now = (input.now?.() ?? new Date());
    assertRuntimeCurrent();
    if (cleanupComplete) {
      const tombstone = terminalState === 'DELETED' ? 1 : 0;
      await input.database.withExclusiveTransactionAsync(async (transaction) => {
        assertRuntimeCurrent();
        const finalized = await transaction.runAsync(
          `UPDATE evidence_metadata SET tombstone=?,sync_state=?,
             payload_json=json_remove(payload_json,'$.cleanupKind','$.cleanupState','$.cleanupDueAt','$.cleanupUris','$.restoreSyncState'),updated_at=?
           WHERE company_id=? AND principal_id=? AND facility_id=? AND local_id=? AND sync_state IN ('STAGING','RETRYABLE')`,
          tombstone, terminalState, now.toISOString(), input.scope.companyId,
          input.scope.principalId, input.scope.facilityId, row.local_id,
        );
        assertRuntimeCurrent();
        if (finalized.changes !== 1) throw new EvidenceError('EVIDENCE_PERSISTENCE_FAILED');
      });
      quarantined += 1;
    } else {
      await input.database.withExclusiveTransactionAsync(async (transaction) => {
        assertRuntimeCurrent();
        const retried = await transaction.runAsync(
          `UPDATE evidence_metadata SET sync_state='RETRYABLE',
             payload_json=json_set(payload_json,'$.cleanupState','RETRYABLE','$.cleanupDueAt',?),updated_at=?
           WHERE company_id=? AND principal_id=? AND facility_id=? AND local_id=? AND sync_state IN ('STAGING','RETRYABLE')`,
          new Date(now.getTime() + 2_000).toISOString(), now.toISOString(), input.scope.companyId,
          input.scope.principalId, input.scope.facilityId, row.local_id,
        );
        assertRuntimeCurrent();
        if (retried.changes !== 1) throw new EvidenceError('EVIDENCE_PERSISTENCE_FAILED');
      });
      retryable += 1;
    }
  }
  return { removed, quarantined, retryable };
}

export async function discardOwnedReadyEvidence(input: Pick<EvidenceDependencies, 'database' | 'files'> & {
  scope: EvidenceScope;
  record: EvidenceRecord;
  reason: 'REPLACED' | 'CANCELLED';
  now?: () => Date;
  isRuntimeCurrent?: () => boolean;
}): Promise<{ state: 'DELETED' | 'RETRYABLE' }> {
  const assertRuntimeCurrent = () => {
    if (input.isRuntimeCurrent && !input.isRuntimeCurrent()) throw new Error('MOBILE_RUNTIME_GENERATION_STALE');
  };
  assertRuntimeCurrent();
  if (input.record.companyId !== input.scope.companyId
    || input.record.principalId !== input.scope.principalId
    || input.record.facilityId !== input.scope.facilityId
    || input.record.workOrderId !== input.scope.workOrderId
    || input.record.opaqueFileName !== `${input.record.localId}.bin`
    || !COMMITTED_NAME.test(input.record.opaqueFileName)) {
    throw new EvidenceError('EVIDENCE_PERSISTENCE_FAILED');
  }
  const now = input.now?.() ?? new Date();
  const file = input.files.committed(evidenceScopeId(input.scope), input.record.opaqueFileName);
  const outcome = deleteOwnedFile(file);
  assertRuntimeCurrent();
  if (!outcome.absent) {
    await input.database.withExclusiveTransactionAsync(async (transaction) => {
      assertRuntimeCurrent();
      const retried = await transaction.runAsync(
        `UPDATE evidence_metadata SET sync_state='RETRYABLE',
           payload_json=json_set(payload_json,'$.cleanupKind','READY_DELETE','$.opaqueFileName',?,
             '$.cleanupState','RETRYABLE','$.cleanupDueAt',?,'$.cleanupReason',?),updated_at=?
         WHERE company_id=? AND principal_id=? AND facility_id=? AND local_id=? AND tombstone=0 AND sync_state='LOCAL_DRAFT'`,
        input.record.opaqueFileName, new Date(now.getTime() + 2_000).toISOString(),
        `EVIDENCE_DELETE_${input.reason}`, now.toISOString(),
        input.scope.companyId, input.scope.principalId, input.scope.facilityId, input.record.localId,
      );
      assertRuntimeCurrent();
      if (retried.changes !== 1) throw new EvidenceError('EVIDENCE_PERSISTENCE_FAILED');
    });
    return { state: 'RETRYABLE' };
  }
  await input.database.withExclusiveTransactionAsync(async (transaction) => {
    assertRuntimeCurrent();
    const deleted = await transaction.runAsync(
      `UPDATE evidence_metadata SET tombstone=1,sync_state='DELETED',
         payload_json=json_set(payload_json,'$.cleanupState','DELETED','$.cleanupReason',?),updated_at=?
       WHERE company_id=? AND principal_id=? AND facility_id=? AND local_id=? AND tombstone=0 AND sync_state='LOCAL_DRAFT'`,
      `EVIDENCE_DELETE_${input.reason}`, now.toISOString(), input.scope.companyId,
      input.scope.principalId, input.scope.facilityId, input.record.localId,
    );
    assertRuntimeCurrent();
    if (deleted.changes !== 1) throw new EvidenceError('EVIDENCE_PERSISTENCE_FAILED');
  });
  return { state: 'DELETED' };
}
