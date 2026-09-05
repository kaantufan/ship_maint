import * as Crypto from 'expo-crypto';
import { createEvidenceDiagnostics } from './diagnostics';
import { canonicalEvidenceDisplayName } from './document';
import { inspectSanitizedJpeg } from './jpeg';
import { stripReencodedJpegMetadata } from './jpegMetadata';
import { inspectExactPdf } from './pdf';
import { inspectCanonicalSignaturePng } from './png';
import {
  EvidenceError,
  MAX_EVIDENCE_BYTES,
  MAX_EVIDENCE_ITEMS,
  MIN_FREE_STORAGE_RESERVE_BYTES,
  type EvidenceDependencies,
  type EvidenceKind,
  type EvidenceMetadataProtection,
  type EvidenceMimeType,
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
const CANONICAL_UUID = new RegExp(`^${OPAQUE_ID}$`);
const TEMPORARY_NAME = new RegExp(`^${OPAQUE_ID}\\.tmp$`, 'i');
const COMMITTED_NAME = new RegExp(`^${OPAQUE_ID}\\.bin$`, 'i');
const RUNTIME_GENERATION_STALE = 'MOBILE_RUNTIME_GENERATION_STALE';

type NormalizedEvidenceRecord = EvidenceRecord & Required<Pick<EvidenceRecord,
  'kind' | 'displayName' | 'protectionVersion' | 'metadataProtection'>>;

const EXPECTED_EVIDENCE_FORMAT: Readonly<Record<EvidenceKind, {
  mimeType: EvidenceMimeType;
  metadataProtection: EvidenceMetadataProtection;
}>> = Object.freeze({
  PHOTO: { mimeType: 'image/jpeg', metadataProtection: 'PHOTO_REENCODED_METADATA_REMOVED' },
  FILE: { mimeType: 'application/pdf', metadataProtection: 'PDF_EXACT_BYTES_NO_METADATA_CLEAN_CLAIM' },
  SIGNATURE: { mimeType: 'image/png', metadataProtection: 'SIGNATURE_PNG_ANCILLARY_STRIPPED' },
});

export function normalizeEvidenceRecord(record: EvidenceRecord): NormalizedEvidenceRecord {
  const legacyFieldsMissing = record.kind === undefined
    && record.displayName === undefined
    && record.protectionVersion === undefined
    && record.metadataProtection === undefined;
  if (legacyFieldsMissing) {
    if (record.mimeType !== 'image/jpeg') throw new EvidenceError('EVIDENCE_FORMAT_INVALID');
    return {
      ...record,
      kind: 'PHOTO',
      displayName: 'evidence.jpg',
      protectionVersion: 1,
      metadataProtection: 'PHOTO_REENCODED_METADATA_REMOVED',
    };
  }
  if (record.kind === undefined || record.displayName === undefined
    || record.protectionVersion !== 2 || record.metadataProtection === undefined) {
    throw new EvidenceError('EVIDENCE_FORMAT_INVALID');
  }
  const expected = EXPECTED_EVIDENCE_FORMAT[record.kind];
  if (!expected || record.mimeType !== expected.mimeType
    || record.metadataProtection !== expected.metadataProtection
    || canonicalEvidenceDisplayName(record.kind, record.displayName) !== record.displayName) {
    throw new EvidenceError('EVIDENCE_FORMAT_INVALID');
  }
  return record as NormalizedEvidenceRecord;
}

function evidenceAdditionalDataV1(record: Pick<EvidenceRecord,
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

function evidenceAdditionalDataV2(record: NormalizedEvidenceRecord): Uint8Array {
  return new TextEncoder().encode(JSON.stringify({
    version: 2,
    companyId: record.companyId,
    principalId: record.principalId,
    facilityId: record.facilityId,
    workOrderId: record.workOrderId,
    localId: record.localId,
    kind: record.kind,
    mimeType: record.mimeType,
    displayName: record.displayName,
    plaintextByteSize: record.plaintextByteSize,
    sha256: record.plaintextSha256,
  }));
}

function evidenceAdditionalData(record: NormalizedEvidenceRecord): Uint8Array {
  return record.protectionVersion === 1
    ? evidenceAdditionalDataV1(record)
    : evidenceAdditionalDataV2(record);
}

export function inspectEvidencePlaintext(input: {
  kind: EvidenceKind;
  mimeType: EvidenceMimeType;
  bytes: Uint8Array;
}) {
  if (input.kind === 'PHOTO' && input.mimeType === 'image/jpeg') return inspectSanitizedJpeg(input.bytes);
  if (input.kind === 'FILE' && input.mimeType === 'application/pdf') return inspectExactPdf(input.bytes);
  if (input.kind === 'SIGNATURE' && input.mimeType === 'image/png') return inspectCanonicalSignaturePng(input.bytes);
  throw new EvidenceError('EVIDENCE_FORMAT_INVALID');
}

export async function protectCapturedEvidence(input: EvidenceDependencies & {
  sourceUri: string;
  scope: EvidenceScope;
  isRuntimeCurrent?: () => boolean;
}): Promise<EvidenceRecord> {
  const legacyInput: ProtectOwnedEvidenceInput = {
    database: input.database,
    files: input.files,
    keys: input.keys,
    crypto: input.crypto,
    reencodeJpeg: input.reencodeJpeg,
    sourceUri: input.sourceUri,
    scope: input.scope,
    kind: 'PHOTO',
    mimeType: 'image/jpeg',
    displayName: 'evidence.jpg',
    ...(input.now ? { now: input.now } : {}),
    ...(input.randomId ? { randomId: input.randomId } : {}),
    ...(input.checkpoint ? { checkpoint: input.checkpoint } : {}),
    ...(input.diagnostic ? { diagnostic: input.diagnostic } : {}),
    ...(input.isRuntimeCurrent ? { isRuntimeCurrent: input.isRuntimeCurrent } : {}),
  };
  return withEvidenceScopeMutex(
    evidenceScopeId(input.scope),
    () => protectOwnedEvidenceWithinScopeLock({ ...legacyInput, writeProtectionVersion: 1 }),
  );
}

export type ProtectOwnedEvidenceInput = Omit<EvidenceDependencies, 'reencodeJpeg'> & {
  sourceUri: string;
  scope: EvidenceScope;
  kind: EvidenceKind;
  mimeType: EvidenceMimeType;
  displayName: string;
  reencodeJpeg?: EvidenceDependencies['reencodeJpeg'];
  isRuntimeCurrent?: () => boolean;
};

export async function protectOwnedEvidence(input: ProtectOwnedEvidenceInput): Promise<EvidenceRecord> {
  const displayName = canonicalEvidenceDisplayName(input.kind, input.displayName);
  return withEvidenceScopeMutex(
    evidenceScopeId(input.scope),
    () => protectOwnedEvidenceWithinScopeLock({ ...input, displayName, writeProtectionVersion: 2 }),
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

type ProtectEvidenceWithinScopeLockInput = ProtectOwnedEvidenceInput & {
  writeProtectionVersion: 1 | 2;
};

async function protectOwnedEvidenceWithinScopeLock(input: ProtectEvidenceWithinScopeLockInput): Promise<EvidenceRecord> {
  const assertCurrent = () => {
    if (input.isRuntimeCurrent && !input.isRuntimeCurrent()) {
      throw new Error('MOBILE_RUNTIME_GENERATION_STALE');
    }
  };
  const diagnostic = createEvidenceDiagnostics(input.diagnostic);
  diagnostic.start('SOURCE');
  let localId: string;
  let source: ReturnType<EvidenceDependencies['files']['source']>;
  try {
    localId = input.randomId?.() ?? Crypto.randomUUID();
    if (!input.files.isOwnedCaptureUri(input.sourceUri)) throw new EvidenceError('EVIDENCE_PERSISTENCE_FAILED');
    source = input.files.source(input.sourceUri);
  } catch (error) {
    diagnostic.fail(error);
    throw error;
  }
  let prepared: ReturnType<EvidenceDependencies['files']['source']> | null = null;
  let preparedUri: string | null = null;
  let staging: ReturnType<EvidenceDependencies['files']['staging']> | null = null;
  let committed: ReturnType<EvidenceDependencies['files']['committed']> | null = null;
  let protectedRecord: EvidenceRecord | null = null;
  let manifestPersisted = false;

  try {
    // The stale-generation check belongs inside the cleanup boundary. A native
    // picker or signature capture can return an owned plaintext after logout
    // fenced the runtime; that file still has to be removed before rejecting.
    if (!CANONICAL_UUID.test(localId)) throw new EvidenceError('EVIDENCE_PERSISTENCE_FAILED');
    assertCurrent();
    if (!source.exists) throw new EvidenceError('CAMERA_CACHE_MISSING');
    const sourceLimit = input.kind === 'PHOTO' ? MAX_EVIDENCE_BYTES * 2 : MAX_EVIDENCE_BYTES;
    if (source.size < 1 || source.size > sourceLimit) {
      throw new EvidenceError(source.size > sourceLimit ? 'EVIDENCE_OVERSIZE' : 'EVIDENCE_FORMAT_INVALID');
    }
    if (input.files.availableDiskSpace() < MIN_FREE_STORAGE_RESERVE_BYTES + source.size * 3) {
      throw new EvidenceError('EVIDENCE_LOW_STORAGE');
    }

    if (input.kind === 'PHOTO') {
      if (!input.reencodeJpeg) throw new EvidenceError('EVIDENCE_PERSISTENCE_FAILED');
      diagnostic.start('REENCODE');
      preparedUri = await input.reencodeJpeg(input.sourceUri);
      assertCurrent();
      diagnostic.start('PREPARED_URI');
      if (!input.files.isOwnedCaptureUri(preparedUri)) throw new EvidenceError('EVIDENCE_PERSISTENCE_FAILED');
      prepared = input.files.source(preparedUri);
      if (!prepared.exists) throw new EvidenceError('CAMERA_CACHE_MISSING');
    } else {
      preparedUri = input.sourceUri;
      prepared = source;
    }
    diagnostic.start('DIRECTORIES');
    const scopeId = evidenceScopeId(input.scope);
    const opaqueFileName = `${localId}.bin`;
    const temporaryName = `${localId}.tmp`;
    input.files.ensurePrivateDirectories(scopeId);
    staging = input.files.staging(scopeId, temporaryName);
    committed = input.files.committed(scopeId, opaqueFileName);
    const createdAt = (input.now?.() ?? new Date()).toISOString();
    diagnostic.start('READ');
    const preparedBytes = await prepared.bytes();
    assertCurrent();
    diagnostic.start('INSPECT');
    // Native JPEG encoders can retain APP metadata after pixel normalization.
    // Remove it before inspection so the hash, AAD and ciphertext bind the same bytes.
    const plaintext = input.kind === 'PHOTO' && input.mimeType === 'image/jpeg'
      ? stripReencodedJpegMetadata(preparedBytes) : preparedBytes;
    const inspected = input.kind === 'PHOTO' && input.mimeType === 'image/jpeg'
      ? inspectSanitizedJpeg(plaintext)
      : inspectEvidencePlaintext({ kind: input.kind, mimeType: input.mimeType, bytes: plaintext });
    diagnostic.start('KEY');
    const key = await loadOrCreateEvidenceKeyWithinScopeLock({
      database: input.database, keys: input.keys, crypto: input.crypto, scope: input.scope,
    });
    assertCurrent();
    diagnostic.start('NONCE');
    const nonce = await input.crypto.randomBytes(12);
    assertCurrent();
    if (nonce.byteLength !== 12) throw new EvidenceError('EVIDENCE_ENCRYPTION_FAILED');
    const recordBase = {
      ...input.scope,
      localId,
      clientEvidenceId: localId,
      idempotencyKey: localId,
      opaqueFileName,
      mimeType: inspected.mimeType,
      plaintextSha256: inspected.sha256,
      plaintextByteSize: inspected.byteSize,
      state: 'READY',
      createdAt,
    } as const;
    const protectedFields = {
      kind: input.kind,
      displayName: input.displayName,
      protectionVersion: 2,
      metadataProtection: inspected.metadataProtection,
    } as const;
    const aad = input.writeProtectionVersion === 1
      ? evidenceAdditionalDataV1(recordBase)
      : evidenceAdditionalDataV2({ ...recordBase, ...protectedFields, ciphertextByteSize: 0 });
    diagnostic.start('ENCRYPT');
    let ciphertext: Uint8Array;
    try {
      ciphertext = await input.crypto.encryptAesGcm({ plaintext, key, nonce, additionalData: aad });
      assertCurrent();
    } catch (error) {
      throw new EvidenceError('EVIDENCE_ENCRYPTION_FAILED', error);
    }
    if (ciphertext.byteLength <= plaintext.byteLength) throw new EvidenceError('EVIDENCE_ENCRYPTION_FAILED');

    diagnostic.start('MANIFEST');
    const record: EvidenceRecord = input.writeProtectionVersion === 1
      ? { ...recordBase, ciphertextByteSize: ciphertext.byteLength }
      : { ...recordBase, ...protectedFields, ciphertextByteSize: ciphertext.byteLength };
    await input.database.withExclusiveTransactionAsync(async (transaction) => {
      assertCurrent();
      const existing = await transaction.getFirstAsync<{ count: number }>(
        `SELECT count(*) AS count FROM evidence_metadata
         WHERE company_id=? AND principal_id=? AND facility_id=?
           AND json_extract(payload_json,'$.workOrderId')=?
           AND tombstone=0 AND sync_state<>'DELETED'`,
        input.scope.companyId, input.scope.principalId, input.scope.facilityId, input.scope.workOrderId,
      );
      if (!existing || !Number.isInteger(existing.count) || existing.count < 0) {
        throw new EvidenceError('EVIDENCE_PERSISTENCE_FAILED');
      }
      if (existing.count >= MAX_EVIDENCE_ITEMS) throw new EvidenceError('EVIDENCE_LIMIT_REACHED');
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
    diagnostic.start('WRITE');
    staging.write(ciphertext);
    if (!staging.exists || staging.size !== ciphertext.byteLength) {
      throw new EvidenceError('EVIDENCE_PERSISTENCE_FAILED');
    }
    await input.checkpoint?.('evidence-staging-durable');
    assertCurrent();

    diagnostic.start('PROMOTE');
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
    diagnostic.finish();
    protectedRecord = record;
    return record;
  } catch (error) {
    diagnostic.fail(error);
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
    if (error instanceof Error && error.message === RUNTIME_GENERATION_STALE) throw error;
    throw persistenceError(error);
  } finally {
    diagnostic.start('CLEANUP');
    const encodedCleanup = prepared && preparedUri !== input.sourceUri
      ? deleteOwnedFile(prepared) : { absent: true, removed: false };
    const sourceCleanup = deleteOwnedFile(source);
    if (!encodedCleanup.absent || !sourceCleanup.absent) {
      const cleanupUris = [
        ...(!sourceCleanup.absent ? [input.sourceUri] : []),
        ...(!encodedCleanup.absent && preparedUri ? [preparedUri] : []),
      ];
      try {
        await persistPlaintextCleanupRetry({
          database: input.database, scope: input.scope, localId, cleanupUris,
          protectedRecord, now: input.now?.() ?? new Date(),
          ...(input.isRuntimeCurrent ? { isRuntimeCurrent: input.isRuntimeCurrent } : {}),
        });
      } catch (error) {
        diagnostic.fail(new EvidenceError('EVIDENCE_PLAINTEXT_CLEANUP_FAILED'));
        throw new EvidenceError('EVIDENCE_PLAINTEXT_CLEANUP_FAILED', error);
      }
      diagnostic.fail(new EvidenceError('EVIDENCE_PLAINTEXT_CLEANUP_FAILED'));
      throw new EvidenceError('EVIDENCE_PLAINTEXT_CLEANUP_FAILED');
    }
    diagnostic.finish();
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
  const normalized = normalizeEvidenceRecord(input.record);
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
      sealed: await file.bytes(), key, additionalData: evidenceAdditionalData(normalized),
    });
  } catch (error) {
    throw new EvidenceError('EVIDENCE_ENCRYPTION_FAILED', error);
  }
  const inspected = inspectEvidencePlaintext({
    kind: normalized.kind,
    mimeType: normalized.mimeType,
    bytes: plaintext,
  });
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
