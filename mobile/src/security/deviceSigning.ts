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
  type SecureSecretStore,
} from './secureStore';

ed25519.etc.sha512Sync = (...messages) => sha512(ed25519.etc.concatBytes(...messages));

const ED25519_SPKI_PREFIX = hexToBytes('302a300506032b6570032100');
const SIGNING_KEY_MARKER = 'neryth-signing-v1';
const SIGNING_ENROLLMENT_ALIAS_PATTERN = /^neryth\.signing-enrollment\.[a-f0-9]{64}$/;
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
      v: 1;
      state: 'STAGED';
      privateKeyHex: string;
      publicKeySpkiBase64Url: string;
    }>
  | Readonly<{
      v: 1;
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

export function publicKeyFromPrivateHex(privateKeyHex: string): string {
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
  if (!SIGNING_ENROLLMENT_ALIAS_PATTERN.test(enrollmentAlias)) {
    return invalidSigningAdoptionJournal();
  }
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

export type SigningTargetAliasState = Readonly<{
  keyName: string;
  markerName: string;
  key: string | null;
  marker: string | null;
}>;

/** Reads the target key and its marker without repairing either alias. */
export async function readTargetSigningAliases(input: {
  secretStore: SecureSecretStore;
  companyId: string;
  principalId: string;
}): Promise<SigningTargetAliasState> {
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

/** Validates the ordinary target alias pair before an adoption mutation. */
export function assertTargetAliasState(key: string | null, marker: string | null): void {
  if (key === null && marker !== null) throw new Error('SIGNING_KEY_SCOPE_CONFLICT');
  if (key !== null && !HEX_32_BYTES.test(key)) throw new Error('SIGNING_KEY_INVALIDATED');
  if (marker !== null && marker !== SIGNING_KEY_MARKER) throw new Error('SIGNING_KEY_SCOPE_CONFLICT');
}

/** Writes a missing target key and requires exact readback. */
export async function writeTargetKeyAndReadback(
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

/** Writes the final ordinary marker and requires exact readback. */
export async function writeTargetMarkerAndReadback(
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

/** The marker expected by the normal signing-key loader. */
export const SIGNING_KEY_PROVISIONED_MARKER = SIGNING_KEY_MARKER;

/** Writes a provisional adoption marker and requires exact readback. */
export async function writeSigningAdoptionProvisionalMarkerAndReadback(
  secretStore: SecureSecretStore,
  markerName: string,
  adoptionId: string,
): Promise<void> {
  const marker = signingAdoptionProvisionalMarker(adoptionId);
  await secretStore.set(markerName, marker, 'PROVISIONING_MARKER', { requireAuthentication: false });
  let readback: string | null;
  try {
    readback = await secretStore.get(markerName, 'PROVISIONING_MARKER', { requireAuthentication: false });
  } catch {
    throw new Error('SIGNING_KEY_ADOPTION_READBACK_FAILED');
  }
  if (readback !== marker) throw new Error('SIGNING_KEY_ADOPTION_READBACK_FAILED');
}

/** Re-reads a target key and requires the exact expected private bytes. */
export async function readTargetSigningKeyReadback(
  secretStore: SecureSecretStore,
  keyName: string,
  expectedKey: string,
): Promise<void> {
  let readback: string | null;
  try {
    readback = await secretStore.get(keyName, 'SIGNING_KEY', { requireAuthentication: false });
  } catch {
    throw new Error('SIGNING_KEY_ADOPTION_READBACK_FAILED');
  }
  if (readback !== expectedKey) throw new Error('SIGNING_KEY_ADOPTION_READBACK_FAILED');
}

/** Re-reads a marker and requires exact adoption marker bytes. */
export async function readSigningAdoptionMarkerReadback(
  secretStore: SecureSecretStore,
  markerName: string,
  expectedMarker: string,
): Promise<void> {
  let readback: string | null;
  try {
    readback = await secretStore.get(markerName, 'PROVISIONING_MARKER', { requireAuthentication: false });
  } catch {
    throw new Error('SIGNING_KEY_ADOPTION_READBACK_FAILED');
  }
  if (readback !== expectedMarker) throw new Error('SIGNING_KEY_ADOPTION_READBACK_FAILED');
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

  static fromPrivateKeyHex(privateKeyHex: string): DeviceSigningKey {
    const privateKey = hexToBytes(privateKeyHex);
    return new DeviceSigningKey(privateKey, publicKeyFromPrivateHex(privateKeyHex));
  }

  /** Creates a public-only signer after strict enrollment validation. */
  static fromPublicKey(publicKey: string): DeviceSigningKey {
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

/** Creates a signer from a previously validated private key during adoption. */
export function createDeviceSigningKeyFromPrivateHex(privateKeyHex: string): DeviceSigningKey {
  if (!HEX_32_BYTES.test(privateKeyHex)) throw new Error('SIGNING_KEY_INVALIDATED');
  return DeviceSigningKey.fromPrivateKeyHex(privateKeyHex);
}
