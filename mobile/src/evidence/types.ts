import type { EvidenceDiagnosticSink } from './diagnostics';
import type { SqlDatabase } from '@/db/types';

export const MAX_EVIDENCE_BYTES = 10 * 1024 * 1024;
export const MAX_EVIDENCE_ITEMS = 10;
export const MIN_FREE_STORAGE_RESERVE_BYTES = 32 * 1024 * 1024;

export type EvidenceKind = 'PHOTO' | 'FILE' | 'SIGNATURE';
export type EvidenceMimeType = 'image/jpeg' | 'image/png' | 'application/pdf';
export type EvidenceProtectionVersion = 1 | 2;
export type EvidenceMetadataProtection =
  | 'PHOTO_REENCODED_METADATA_REMOVED'
  | 'PDF_EXACT_BYTES_NO_METADATA_CLEAN_CLAIM'
  | 'SIGNATURE_PNG_ANCILLARY_STRIPPED';

export type EvidenceScope = {
  companyId: string;
  principalId: string;
  authzVersion: number;
  facilityId: string;
  workOrderId: string;
};

export type EvidenceState =
  | 'STAGING'
  | 'READY'
  | 'LOW_STORAGE'
  | 'PARTIAL'
  | 'KEY_UNAVAILABLE'
  | 'DELETE_RETRYABLE'
  | 'DELETED'
  | 'QUARANTINED';

export type EvidenceRecord = EvidenceScope & {
  localId: string;
  clientEvidenceId: string;
  idempotencyKey: string;
  opaqueFileName: string;
  mimeType: EvidenceMimeType;
  /** Missing only on records written by the legacy single-photo pipeline. */
  kind?: EvidenceKind;
  /** Missing only on records written by the legacy single-photo pipeline. */
  displayName?: string;
  /** Missing only on records encrypted with legacy v1 additional data. */
  protectionVersion?: EvidenceProtectionVersion;
  /** Honest transform claim; PDF deliberately carries no metadata-clean claim. */
  metadataProtection?: EvidenceMetadataProtection;
  plaintextSha256: string;
  plaintextByteSize: number;
  ciphertextByteSize: number;
  state: EvidenceState;
  createdAt: string;
};

export type EvidenceFile = {
  uri: string;
  exists: boolean;
  size: number;
  bytes(): Promise<Uint8Array>;
  write(bytes: Uint8Array): void;
  move(destination: EvidenceFile): Promise<void>;
  delete(): void;
};

export type EvidenceFileStore = {
  availableDiskSpace(): number;
  ensurePrivateDirectories(scopeId: string): void;
  isOwnedCaptureUri(uri: string): boolean;
  source(uri: string): EvidenceFile;
  staging(scopeId: string, opaqueFileName: string): EvidenceFile;
  committed(scopeId: string, opaqueFileName: string): EvidenceFile;
  listStaging(scopeId: string): readonly EvidenceFile[];
};

export type EvidenceKeyStore = {
  get(name: string): Promise<string | null>;
  set(name: string, value: string): Promise<void>;
  remove?(name: string): Promise<void>;
};

export type EvidenceCrypto = {
  randomBytes(length: number): Promise<Uint8Array>;
  encryptAesGcm(input: {
    plaintext: Uint8Array;
    key: Uint8Array;
    nonce: Uint8Array;
    additionalData: Uint8Array;
  }): Promise<Uint8Array>;
  decryptAesGcm(input: {
    sealed: Uint8Array;
    key: Uint8Array;
    additionalData: Uint8Array;
  }): Promise<Uint8Array>;
};

export type EvidenceDependencies = {
  database: SqlDatabase;
  files: EvidenceFileStore;
  keys: EvidenceKeyStore;
  crypto: EvidenceCrypto;
  reencodeJpeg(uri: string): Promise<string>;
  now?: () => Date;
  randomId?: () => string;
  checkpoint?: (name: string) => Promise<void>;
  diagnostic?: EvidenceDiagnosticSink;
};

export type CanonicalEvidenceInspection = {
  mimeType: EvidenceMimeType;
  byteSize: number;
  sha256: string;
  metadataProtection: EvidenceMetadataProtection;
};

export class EvidenceError extends Error {
  constructor(
    public readonly code:
      | 'CAMERA_CACHE_MISSING'
      | 'EVIDENCE_FORMAT_INVALID'
      | 'EVIDENCE_METADATA_PRESENT'
      | 'EVIDENCE_DISPLAY_NAME_INVALID'
      | 'EVIDENCE_OVERSIZE'
      | 'EVIDENCE_LIMIT_REACHED'
      | 'EVIDENCE_LOW_STORAGE'
      | 'EVIDENCE_KEY_MISSING'
      | 'EVIDENCE_KEY_INVALID'
      | 'EVIDENCE_ENCRYPTION_FAILED'
      | 'EVIDENCE_PLAINTEXT_CLEANUP_FAILED'
      | 'EVIDENCE_PERSISTENCE_FAILED',
    cause?: unknown,
  ) {
    super(code, cause === undefined ? undefined : { cause });
    this.name = 'EvidenceError';
  }
}
