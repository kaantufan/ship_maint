import * as ed25519 from '@noble/ed25519';
import { sha256 } from '@noble/hashes/sha256';
import { sha512 } from '@noble/hashes/sha512';
import {
  assertRawEd25519Signature,
  bytesToUnpaddedBase64Url,
  canonicalMobileJson,
  mobileOperationSigningBytes,
  type CanonicalJsonValue,
} from '@neryth/shared/mobile';
import {
  base64UrlToBytes,
  hexToBytes,
} from './encoding';
import {
  createRandomHex,
  scopedSecretName,
  type SecretAccessOptions,
  type SecureSecretStore,
} from './secureStore';

ed25519.etc.sha512Sync = (...messages) => sha512(ed25519.etc.concatBytes(...messages));

const ED25519_SPKI_PREFIX = hexToBytes('302a300506032b6570032100');
const SIGNING_KEY_MARKER = 'neryth-signing-v1';
const SIGNING_ENROLLMENT_VERSION = 1 as const;
const SIGNING_ENROLLMENT_STAGED_MARKER = 'STAGED';
const SIGNING_ENROLLMENT_ADOPTED_MARKER = 'ADOPTED_PUBLIC';
const HEX_32_BYTES = /^[a-f0-9]{64}$/;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const SIGNING_ADOPTION_PROVISIONAL_MARKER_PREFIX = 'neryth-signing-adopting-v1:';
const SIGNING_ADOPTION_PROVISIONAL_MARKER_PATTERN = new RegExp(
  `^${SIGNING_ADOPTION_PROVISIONAL_MARKER_PREFIX}([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$`,
);
const SIGNING_ADOPTION_JOURNAL_NAMESPACE = 'neryth-mobile-signing-adoption-journal-v1';
const SIGNING_ADOPTION_JOURNAL_ALIAS_PREFIX = 'neryth.signing-adoption-journal.';
export const SIGNING_ADOPTION_JOURNAL_VERSION = 1 as const;
const SIGNING_ADOPTION_JOURNAL_MAX_LENGTH = 4096;
const SIGNING_ADOPTION_JOURNAL_INVALID = 'SIGNING_ADOPTION_JOURNAL_INVALID';

export type SigningEnrollmentState = 'STAGED' | 'ADOPTED_PUBLIC';

export type SigningEnrollmentRecord =
  | Readonly<{
      v: typeof SIGNING_ENROLLMENT_VERSION;
      state: 'STAGED';
      privateKeyHex: string;
      publicKeySpkiBase64Url: string;
    }>
  | Readonly<{
      v: typeof SIGNING_ENROLLMENT_VERSION;
      state: 'ADOPTED_PUBLIC';
      publicKeySpkiBase64Url: string;
    }>;

export type SigningAdoptionJournalState =
  | 'AWAITING_VAULT_PROOF'
  | 'TARGET_VERIFIED'
  | 'ENROLLMENT_PUBLIC_ONLY'
  | 'COMMITTED';

type SigningAdoptionJournalBase = Readonly<{
  v: typeof SIGNING_ADOPTION_JOURNAL_VERSION;
  state: SigningAdoptionJournalState;
  adoptionId: string;
  enrollmentAlias: string;
  publicKeySpkiBase64Url: string;
  companyId: string;
  principalId: string;
  installationId: string;
  deviceId: string;
}>;

export type SigningAdoptionJournalRecord =
  | Readonly<SigningAdoptionJournalBase & {
      state: 'AWAITING_VAULT_PROOF';
    }>
  | Readonly<SigningAdoptionJournalBase & {
      state: Exclude<SigningAdoptionJournalState, 'AWAITING_VAULT_PROOF'>;
      vaultSlot: string;
    }>;

/** Compatibility name for callers that model the persisted value as data. */
export type SigningAdoptionJournalData = SigningAdoptionJournalRecord;

export type SigningAdoptionJournalScope = Readonly<{
  companyId: string;
  principalId: string;
  installationId: string;
}>;

export type SigningAdoptionJournalStoreInput = Readonly<SigningAdoptionJournalScope & {
  secretStore: SecureSecretStore;
}>;

/**
 * The enrollment path must not receive the application's general secret
 * store. This deliberately exposes only the two operations needed by the
 * staged public-auth ceremony; target signing aliases are adopted separately
 * by the biometric vault controller.
 */
export type SigningEnrollmentSecretStore = {
  get(
    key: string,
    secretClass: 'SIGNING_ENROLLMENT_KEY',
    options?: SecretAccessOptions,
  ): Promise<string | null>;
  set(
    key: string,
    value: string,
    secretClass: 'SIGNING_ENROLLMENT_KEY',
    options?: SecretAccessOptions,
  ): Promise<void>;
};

function enrollmentSecretNames(workspace: string, identifier: string): { key: string } {
  const digest = Array.from(
    sha256(new TextEncoder().encode(
      `neryth-mobile-enrollment-v1\u0000${workspace.trim().toLowerCase()}\u0000${identifier.trim().toLowerCase()}`,
    )),
    (byte) => byte.toString(16).padStart(2, '0'),
  ).join('');
  return { key: `neryth.signing-enrollment.${digest}` };
}

/** Returns the opaque enrollment alias without exposing its inputs in storage. */
export function signingEnrollmentSecretName(workspace: string, identifier: string): string {
  return enrollmentSecretNames(workspace, identifier).key;
}

function encodePublicKey(rawPublicKey: Uint8Array): string {
  return bytesToUnpaddedBase64Url(ed25519.etc.concatBytes(ED25519_SPKI_PREFIX, rawPublicKey));
}

function publicKeyFromPrivateHex(privateKeyHex: string): string {
  if (!HEX_32_BYTES.test(privateKeyHex)) throw new Error('SIGNING_ENROLLMENT_INVALIDATED');
  return encodePublicKey(ed25519.getPublicKey(hexToBytes(privateKeyHex)));
}

function isCanonicalPublicKey(value: string): boolean {
  try {
    const decoded = base64UrlToBytes(value);
    if (decoded.length !== ED25519_SPKI_PREFIX.length + 32) return false;
    for (let index = 0; index < ED25519_SPKI_PREFIX.length; index += 1) {
      if (decoded[index] !== ED25519_SPKI_PREFIX[index]) return false;
    }
    return bytesToUnpaddedBase64Url(decoded) === value;
  } catch {
    return false;
  }
}

function invalidSigningAdoptionJournal(): never {
  throw new Error(SIGNING_ADOPTION_JOURNAL_INVALID);
}

function normalizedJournalString(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0
    || value.trim() !== value || value.normalize('NFC') !== value) {
    return invalidSigningAdoptionJournal();
  }
  return value;
}

function normalizedJournalUuid(value: unknown): string {
  const normalized = normalizedJournalString(value);
  if (!UUID_PATTERN.test(normalized) || normalized !== normalized.toLowerCase()) {
    return invalidSigningAdoptionJournal();
  }
  return normalized;
}

function assertExactJournalKeys(record: Record<string, unknown>, expected: readonly string[]): void {
  const actual = Object.keys(record).sort();
  const sortedExpected = [...expected].sort();
  if (actual.length !== sortedExpected.length
    || actual.some((key, index) => key !== sortedExpected[index])) {
    invalidSigningAdoptionJournal();
  }
}

function validateSigningAdoptionJournal(value: unknown): SigningAdoptionJournalRecord {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return invalidSigningAdoptionJournal();
  }
  const record = value as Record<string, unknown>;
  if (record.v !== SIGNING_ADOPTION_JOURNAL_VERSION || typeof record.state !== 'string') {
    return invalidSigningAdoptionJournal();
  }

  const adoptionId = normalizedJournalUuid(record.adoptionId);
  const enrollmentAlias = normalizedJournalString(record.enrollmentAlias);
  const publicKeySpkiBase64Url = record.publicKeySpkiBase64Url;
  if (typeof publicKeySpkiBase64Url !== 'string' || !isCanonicalPublicKey(publicKeySpkiBase64Url)) {
    return invalidSigningAdoptionJournal();
  }

  const base = {
    v: SIGNING_ADOPTION_JOURNAL_VERSION,
    adoptionId,
    enrollmentAlias,
    publicKeySpkiBase64Url,
    companyId: normalizedJournalString(record.companyId),
    principalId: normalizedJournalString(record.principalId),
    installationId: normalizedJournalString(record.installationId),
    deviceId: normalizedJournalString(record.deviceId),
  } as const;
  if (record.state === 'AWAITING_VAULT_PROOF') {
    assertExactJournalKeys(record, [
      'adoptionId', 'companyId', 'deviceId', 'enrollmentAlias', 'installationId',
      'principalId', 'publicKeySpkiBase64Url', 'state', 'v',
    ]);
    return {
      ...base,
      state: 'AWAITING_VAULT_PROOF',
    };
  }
  if (record.state !== 'TARGET_VERIFIED'
    && record.state !== 'ENROLLMENT_PUBLIC_ONLY'
    && record.state !== 'COMMITTED') {
    return invalidSigningAdoptionJournal();
  }

  assertExactJournalKeys(record, [
    'adoptionId', 'companyId', 'deviceId', 'enrollmentAlias', 'installationId',
    'principalId', 'publicKeySpkiBase64Url', 'state', 'v', 'vaultSlot',
  ]);
  return {
    ...base,
    state: record.state,
    vaultSlot: normalizedJournalString(record.vaultSlot),
  } as SigningAdoptionJournalRecord;
}

/** Serializes one canonical, state-dependent signing adoption journal record. */
export function encodeSigningAdoptionJournal(record: SigningAdoptionJournalRecord): string {
  const validated = validateSigningAdoptionJournal(record);
  const encoded = JSON.stringify(validated);
  if (encoded.length > SIGNING_ADOPTION_JOURNAL_MAX_LENGTH) {
    return invalidSigningAdoptionJournal();
  }
  return encoded;
}

/** Parses and strictly validates a persisted signing adoption journal record. */
export function decodeSigningAdoptionJournal(value: string): SigningAdoptionJournalRecord {
  if (typeof value !== 'string' || value.length === 0 || value.length > SIGNING_ADOPTION_JOURNAL_MAX_LENGTH) {
    return invalidSigningAdoptionJournal();
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    return invalidSigningAdoptionJournal();
  }
  return validateSigningAdoptionJournal(parsed);
}

/** Builds the provisional marker used while an adoption is not committed. */
export function signingAdoptionProvisionalMarker(adoptionId: string): string {
  return `${SIGNING_ADOPTION_PROVISIONAL_MARKER_PREFIX}${normalizedJournalUuid(adoptionId)}`;
}

/** Returns true only for a canonical provisional signing marker. */
export function isSigningAdoptionProvisionalMarker(value: unknown): value is string {
  return typeof value === 'string' && SIGNING_ADOPTION_PROVISIONAL_MARKER_PATTERN.test(value);
}

function normalizedJournalScope(input: SigningAdoptionJournalScope): SigningAdoptionJournalScope {
  if (!input || typeof input !== 'object') return invalidSigningAdoptionJournal();
  return {
    companyId: normalizedJournalString(input.companyId),
    principalId: normalizedJournalString(input.principalId),
    installationId: normalizedJournalString(input.installationId),
  };
}

function signingAdoptionJournalDigest(scope: SigningAdoptionJournalScope): string {
  const digestInput = [
    SIGNING_ADOPTION_JOURNAL_NAMESPACE,
    scope.companyId.toLowerCase(),
    scope.principalId.toLowerCase(),
    scope.installationId.toLowerCase(),
  ].join('\u0000');
  return Array.from(
    sha256(new TextEncoder().encode(digestInput)),
    (byte) => byte.toString(16).padStart(2, '0'),
  ).join('');
}

/** Returns the opaque journal alias derived only from company, principal, and installation scope. */
export function signingAdoptionJournalSecretName(
  companyId: string,
  principalId: string,
  installationId: string,
): string {
  return `${SIGNING_ADOPTION_JOURNAL_ALIAS_PREFIX}${signingAdoptionJournalDigest(
    normalizedJournalScope({ companyId, principalId, installationId }),
  )}`;
}

function assertJournalScope(
  record: SigningAdoptionJournalRecord,
  scope: SigningAdoptionJournalScope,
): void {
  if (record.companyId !== scope.companyId
    || record.principalId !== scope.principalId
    || record.installationId !== scope.installationId) {
    throw new Error('SIGNING_ADOPTION_JOURNAL_SCOPE_MISMATCH');
  }
}

function journalStoreError(code: string): Error {
  return new Error(code);
}

/** Reads the exact scope-derived journal alias without creating or repairing it. */
export async function readSigningAdoptionJournal(
  input: SigningAdoptionJournalStoreInput,
): Promise<SigningAdoptionJournalRecord | null> {
  const scope = normalizedJournalScope(input);
  const keyName = signingAdoptionJournalSecretName(scope.companyId, scope.principalId, scope.installationId);
  let stored: string | null;
  try {
    stored = await input.secretStore.get(keyName, 'SIGNING_ADOPTION_JOURNAL', { requireAuthentication: false });
  } catch {
    throw journalStoreError('SIGNING_ADOPTION_JOURNAL_READ_FAILED');
  }
  if (stored === null) return null;
  const record = decodeSigningAdoptionJournal(stored);
  assertJournalScope(record, scope);
  return record;
}

/** Writes the exact scope-derived journal alias and verifies both bytes and schema on readback. */
export async function writeSigningAdoptionJournal(input: SigningAdoptionJournalStoreInput & {
  record: SigningAdoptionJournalRecord;
}): Promise<void> {
  const scope = normalizedJournalScope(input);
  const record = validateSigningAdoptionJournal(input.record);
  assertJournalScope(record, scope);
  const keyName = signingAdoptionJournalSecretName(scope.companyId, scope.principalId, scope.installationId);
  const encoded = encodeSigningAdoptionJournal(record);
  try {
    await input.secretStore.set(
      keyName,
      encoded,
      'SIGNING_ADOPTION_JOURNAL',
      { requireAuthentication: false },
    );
  } catch {
    throw journalStoreError('SIGNING_ADOPTION_JOURNAL_WRITE_FAILED');
  }
  let readback: string | null;
  try {
    readback = await input.secretStore.get(keyName, 'SIGNING_ADOPTION_JOURNAL', { requireAuthentication: false });
  } catch {
    throw journalStoreError('SIGNING_ADOPTION_JOURNAL_WRITE_READBACK_FAILED');
  }
  if (readback !== encoded) throw journalStoreError('SIGNING_ADOPTION_JOURNAL_WRITE_READBACK_FAILED');
  try {
    assertJournalScope(decodeSigningAdoptionJournal(readback), scope);
  } catch {
    throw journalStoreError('SIGNING_ADOPTION_JOURNAL_WRITE_READBACK_FAILED');
  }
}

/** Removes the exact scope-derived journal alias and requires a null readback. */
export async function removeSigningAdoptionJournal(
  input: SigningAdoptionJournalStoreInput,
): Promise<void> {
  const scope = normalizedJournalScope(input);
  const keyName = signingAdoptionJournalSecretName(scope.companyId, scope.principalId, scope.installationId);
  try {
    await input.secretStore.remove(keyName);
  } catch {
    throw journalStoreError('SIGNING_ADOPTION_JOURNAL_REMOVE_FAILED');
  }
  let readback: string | null;
  try {
    readback = await input.secretStore.get(keyName, 'SIGNING_ADOPTION_JOURNAL', { requireAuthentication: false });
  } catch {
    throw journalStoreError('SIGNING_ADOPTION_JOURNAL_REMOVE_FAILED');
  }
  if (readback !== null) throw journalStoreError('SIGNING_ADOPTION_JOURNAL_REMOVE_FAILED');
}

function serializeEnrollmentRecord(record: SigningEnrollmentRecord): string {
  return JSON.stringify(record);
}

function parseEnrollmentRecord(value: string): SigningEnrollmentRecord {
  if (value.length > 1024) throw new Error('SIGNING_ENROLLMENT_INVALIDATED');
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    throw new Error('SIGNING_ENROLLMENT_INVALIDATED');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('SIGNING_ENROLLMENT_INVALIDATED');
  }
  const record = parsed as Record<string, unknown>;
  if (record.v !== SIGNING_ENROLLMENT_VERSION || typeof record.state !== 'string') {
    throw new Error('SIGNING_ENROLLMENT_INVALIDATED');
  }
  if (record.state === 'STAGED') {
    const keys = Object.keys(record).sort().join(',');
    if (keys !== 'privateKeyHex,publicKeySpkiBase64Url,state,v'
      || typeof record.privateKeyHex !== 'string'
      || typeof record.publicKeySpkiBase64Url !== 'string'
      || !HEX_32_BYTES.test(record.privateKeyHex)
      || !isCanonicalPublicKey(record.publicKeySpkiBase64Url)
      || publicKeyFromPrivateHex(record.privateKeyHex) !== record.publicKeySpkiBase64Url) {
      throw new Error('SIGNING_ENROLLMENT_INVALIDATED');
    }
    return record as SigningEnrollmentRecord;
  }
  if (record.state === 'ADOPTED_PUBLIC') {
    const keys = Object.keys(record).sort().join(',');
    if (keys !== 'publicKeySpkiBase64Url,state,v'
      || typeof record.publicKeySpkiBase64Url !== 'string'
      || !isCanonicalPublicKey(record.publicKeySpkiBase64Url)) {
      throw new Error('SIGNING_ENROLLMENT_INVALIDATED');
    }
    return record as SigningEnrollmentRecord;
  }
  throw new Error('SIGNING_ENROLLMENT_INVALIDATED');
}

async function readEnrollmentRecord(
  secretStore: SigningEnrollmentSecretStore,
  keyName: string,
): Promise<SigningEnrollmentRecord | null> {
  let stored: string | null;
  try {
    stored = await secretStore.get(keyName, 'SIGNING_ENROLLMENT_KEY');
  } catch {
    throw new Error('SIGNING_ENROLLMENT_INVALIDATED');
  }
  return stored === null ? null : parseEnrollmentRecord(stored);
}

export async function readSigningEnrollmentState(input: {
  workspace: string;
  identifier: string;
  secretStore: SigningEnrollmentSecretStore;
}): Promise<SigningEnrollmentState | null> {
  const keyName = enrollmentSecretNames(input.workspace, input.identifier).key;
  const record = await readEnrollmentRecord(input.secretStore, keyName);
  return record?.state ?? null;
}

async function writeEnrollmentRecord(
  secretStore: SigningEnrollmentSecretStore,
  keyName: string,
  record: SigningEnrollmentRecord,
): Promise<void> {
  const serialized = serializeEnrollmentRecord(record);
  await secretStore.set(keyName, serialized, 'SIGNING_ENROLLMENT_KEY', { requireAuthentication: false });
  let readback: string | null;
  try {
    readback = await secretStore.get(keyName, 'SIGNING_ENROLLMENT_KEY', { requireAuthentication: false });
  } catch {
    throw new Error('SIGNING_ENROLLMENT_READBACK_FAILED');
  }
  if (readback !== serialized) throw new Error('SIGNING_ENROLLMENT_READBACK_FAILED');
  parseEnrollmentRecord(readback);
}

async function readValidatedSigningSecret(input: {
  secretStore: SecureSecretStore;
  keyName: string;
  markerName: string;
  expectedMarker: string;
  allowCreate: boolean;
}): Promise<string> {
  let stored: string | null;
  let marker: string | null;
  try {
    [stored, marker] = await Promise.all([
      input.secretStore.get(input.keyName, 'SIGNING_KEY'),
      input.secretStore.get(input.markerName, 'PROVISIONING_MARKER'),
    ]);
  } catch {
    throw new Error('SIGNING_KEY_INVALIDATED');
  }
  if (stored === null) {
    if (marker !== null) throw new Error('SIGNING_KEY_INVALIDATED');
    if (!input.allowCreate) throw new Error('SIGNING_KEY_MISSING');
    stored = await createRandomHex(32);
    await input.secretStore.set(input.keyName, stored, 'SIGNING_KEY');
    let keyReadback: string | null;
    try {
      keyReadback = await input.secretStore.get(input.keyName, 'SIGNING_KEY');
    } catch {
      throw new Error('SIGNING_KEY_INVALIDATED');
    }
    if (keyReadback !== stored) throw new Error('SIGNING_KEY_INVALIDATED');
    await input.secretStore.set(input.markerName, input.expectedMarker, 'PROVISIONING_MARKER');
    let markerReadback: string | null;
    try {
      markerReadback = await input.secretStore.get(input.markerName, 'PROVISIONING_MARKER');
    } catch {
      throw new Error('SIGNING_KEY_INVALIDATED');
    }
    if (markerReadback !== input.expectedMarker) throw new Error('SIGNING_KEY_INVALIDATED');
  } else {
    if (!HEX_32_BYTES.test(stored)) throw new Error('SIGNING_KEY_INVALIDATED');
    if (marker === null) throw new Error('SIGNING_KEY_INCOMPLETE');
    if (marker !== input.expectedMarker) throw new Error('SIGNING_KEY_INVALIDATED');
  }
  return stored;
}

async function readTargetSigningAliases(input: {
  secretStore: SecureSecretStore;
  companyId: string;
  principalId: string;
}): Promise<{ keyName: string; markerName: string; key: string | null; marker: string | null }> {
  const keyName = await scopedSecretName('SIGNING_KEY', input.companyId, input.principalId);
  const markerName = await scopedSecretName('PROVISIONING_MARKER', input.companyId, input.principalId);
  let key: string | null;
  let marker: string | null;
  try {
    [key, marker] = await Promise.all([
      input.secretStore.get(keyName, 'SIGNING_KEY'),
      input.secretStore.get(markerName, 'PROVISIONING_MARKER'),
    ]);
  } catch {
    throw new Error('SIGNING_KEY_INVALIDATED');
  }
  return { keyName, markerName, key, marker };
}

function assertTargetAliasState(key: string | null, marker: string | null): void {
  if (key === null && marker !== null) throw new Error('SIGNING_KEY_SCOPE_CONFLICT');
  if (key !== null && !HEX_32_BYTES.test(key)) throw new Error('SIGNING_KEY_INVALIDATED');
  if (marker !== null && marker !== SIGNING_KEY_MARKER) throw new Error('SIGNING_KEY_SCOPE_CONFLICT');
}

async function writeTargetKeyAndReadback(
  secretStore: SecureSecretStore,
  keyName: string,
  key: string,
): Promise<void> {
  await secretStore.set(keyName, key, 'SIGNING_KEY', { requireAuthentication: false });
  let readback: string | null;
  try {
    readback = await secretStore.get(keyName, 'SIGNING_KEY', { requireAuthentication: false });
  } catch {
    throw new Error('SIGNING_KEY_ADOPTION_READBACK_FAILED');
  }
  if (readback !== key) throw new Error('SIGNING_KEY_ADOPTION_READBACK_FAILED');
}

async function writeTargetMarkerAndReadback(
  secretStore: SecureSecretStore,
  markerName: string,
): Promise<void> {
  await secretStore.set(markerName, SIGNING_KEY_MARKER, 'PROVISIONING_MARKER', { requireAuthentication: false });
  let readback: string | null;
  try {
    readback = await secretStore.get(markerName, 'PROVISIONING_MARKER', { requireAuthentication: false });
  } catch {
    throw new Error('SIGNING_KEY_ADOPTION_READBACK_FAILED');
  }
  if (readback !== SIGNING_KEY_MARKER) throw new Error('SIGNING_KEY_ADOPTION_READBACK_FAILED');
}

export function computeCanonicalPayloadHash(payload: CanonicalJsonValue): string {
  return computeUtf8Sha256(canonicalMobileJson(payload));
}

export function computeUtf8Sha256(value: string): string {
  return Array.from(
    sha256(new TextEncoder().encode(value)),
    (byte) => byte.toString(16).padStart(2, '0'),
  ).join('');
}

export class DeviceSigningKey {
  private destroyed = false;

  private constructor(
    private readonly privateKey: Uint8Array | null,
    private readonly publicKey: string,
  ) {}

  static async loadOrCreate(input: {
    companyId: string;
    principalId: string;
    secretStore: SecureSecretStore;
    allowCreate: boolean;
  }): Promise<DeviceSigningKey> {
    const keyName = await scopedSecretName('SIGNING_KEY', input.companyId, input.principalId);
    const markerName = await scopedSecretName('PROVISIONING_MARKER', input.companyId, input.principalId);
    const stored = await readValidatedSigningSecret({
      secretStore: input.secretStore,
      keyName,
      markerName,
      expectedMarker: SIGNING_KEY_MARKER,
      allowCreate: input.allowCreate,
    });
    return DeviceSigningKey.fromPrivateKeyHex(stored);
  }

  /**
   * Creates or resumes a strict enrollment record before the server discloses
   * an authoritative company/principal scope. The alias is one-way and never
   * becomes an authorization source.
   */
  static async loadOrCreateEnrollment(input: {
    workspace: string;
    identifier: string;
    secretStore: SigningEnrollmentSecretStore;
  }): Promise<DeviceSigningKey> {
    const keyName = enrollmentSecretNames(input.workspace, input.identifier).key;
    const existing = await readEnrollmentRecord(input.secretStore, keyName);
    if (existing === null) {
      const privateKeyHex = await createRandomHex(32);
      const record: SigningEnrollmentRecord = {
        v: SIGNING_ENROLLMENT_VERSION,
        state: SIGNING_ENROLLMENT_STAGED_MARKER,
        privateKeyHex,
        publicKeySpkiBase64Url: publicKeyFromPrivateHex(privateKeyHex),
      };
      await writeEnrollmentRecord(input.secretStore, keyName, record);
      return DeviceSigningKey.fromPrivateKeyHex(privateKeyHex);
    }
    if (existing.state === 'STAGED') return DeviceSigningKey.fromPrivateKeyHex(existing.privateKeyHex);
    // After adoption only the public half remains in the enrollment record.
    // The public key is sufficient for the pre-challenge request; signing is
    // intentionally unavailable until the authoritative target is loaded.
    return DeviceSigningKey.fromPublicKey(existing.publicKeySpkiBase64Url);
  }

  /** Reads the public half without creating a second enrollment record. */
  static async loadEnrollmentPublicKey(input: {
    workspace: string;
    identifier: string;
    secretStore: SigningEnrollmentSecretStore;
  }): Promise<string | null> {
    const keyName = enrollmentSecretNames(input.workspace, input.identifier).key;
    const record = await readEnrollmentRecord(input.secretStore, keyName);
    return record?.publicKeySpkiBase64Url ?? null;
  }

  /**
   * Adopts the staged private key into the server-confirmed scope. The target
   * key is written/read back before its marker, and the staged private half is
   * replaced by ADOPTED_PUBLIC only after both target proofs succeed.
   */
  static async adoptEnrollment(input: {
    workspace: string;
    identifier: string;
    companyId: string;
    principalId: string;
    /** Exact enrollment capability. Target aliases are never read through it. */
    enrollmentStore: SigningEnrollmentSecretStore;
    /** Target store; the controller supplies itself to preserve biometric routing. */
    secretStore: SecureSecretStore;
  }): Promise<DeviceSigningKey> {
    const enrollmentName = enrollmentSecretNames(input.workspace, input.identifier).key;
    const enrollmentStore = input.enrollmentStore;
    const enrollment = await readEnrollmentRecord(enrollmentStore, enrollmentName);
    if (enrollment === null) throw new Error('SIGNING_ENROLLMENT_MISSING');

    const target = await readTargetSigningAliases({ ...input, secretStore: input.secretStore });
    assertTargetAliasState(target.key, target.marker);

    if (enrollment.state === 'ADOPTED_PUBLIC') {
      if (target.key === null) throw new Error('SIGNING_KEY_MISSING');
      if (publicKeyFromPrivateHex(target.key) !== enrollment.publicKeySpkiBase64Url) {
        throw new Error('SIGNING_KEY_SCOPE_CONFLICT');
      }
      const targetReadback = await input.secretStore.get(target.keyName, 'SIGNING_KEY', { requireAuthentication: false });
      if (targetReadback !== target.key) throw new Error('SIGNING_KEY_ADOPTION_READBACK_FAILED');
      if (target.marker === null) await writeTargetMarkerAndReadback(input.secretStore, target.markerName);
      return DeviceSigningKey.fromPrivateKeyHex(target.key);
    }

    const stagedPrivateKey = enrollment.privateKeyHex;
    if (target.key !== null && target.key !== stagedPrivateKey) {
      throw new Error('SIGNING_KEY_SCOPE_CONFLICT');
    }
    if (target.key === null) {
      await writeTargetKeyAndReadback(input.secretStore, target.keyName, stagedPrivateKey);
    } else {
      // A retry after a process death must prove the already-present target
      // again before advancing the enrollment state.
      const keyReadback = await input.secretStore.get(target.keyName, 'SIGNING_KEY', { requireAuthentication: false });
      if (keyReadback !== stagedPrivateKey) throw new Error('SIGNING_KEY_ADOPTION_READBACK_FAILED');
    }
    if (target.marker === null) {
      await writeTargetMarkerAndReadback(input.secretStore, target.markerName);
    } else {
      const markerReadback = await input.secretStore.get(target.markerName, 'PROVISIONING_MARKER', { requireAuthentication: false });
      if (markerReadback !== SIGNING_KEY_MARKER) throw new Error('SIGNING_KEY_ADOPTION_READBACK_FAILED');
    }

    const adopted: SigningEnrollmentRecord = {
      v: SIGNING_ENROLLMENT_VERSION,
      state: SIGNING_ENROLLMENT_ADOPTED_MARKER,
      publicKeySpkiBase64Url: enrollment.publicKeySpkiBase64Url,
    };
    await writeEnrollmentRecord(enrollmentStore, enrollmentName, adopted);
    return DeviceSigningKey.fromPrivateKeyHex(stagedPrivateKey);
  }

  private static fromPrivateKeyHex(privateKeyHex: string): DeviceSigningKey {
    const privateKey = hexToBytes(privateKeyHex);
    return new DeviceSigningKey(privateKey, publicKeyFromPrivateHex(privateKeyHex));
  }

  private static fromPublicKey(publicKey: string): DeviceSigningKey {
    if (!isCanonicalPublicKey(publicKey)) throw new Error('SIGNING_ENROLLMENT_INVALIDATED');
    return new DeviceSigningKey(null, publicKey);
  }

  publicKeySpkiBase64Url(): string {
    this.assertActive();
    return this.publicKey;
  }

  signOperation(operation: Record<string, unknown>): string {
    this.assertActive();
    if (!this.privateKey) throw new Error('SIGNING_KEY_PRIVATE_MISSING');
    const signature = ed25519.sign(mobileOperationSigningBytes(operation), this.privateKey);
    assertRawEd25519Signature(signature);
    return bytesToUnpaddedBase64Url(signature);
  }

  destroy(): void {
    this.privateKey?.fill(0);
    this.destroyed = true;
  }

  private assertActive(): void {
    if (this.destroyed) throw new Error('SIGNING_KEY_LOCKED');
  }
}
