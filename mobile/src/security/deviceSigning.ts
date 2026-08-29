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
    if (marker !== null && marker !== input.expectedMarker) {
      throw new Error('SIGNING_KEY_INVALIDATED');
    }
    if (marker === null) {
      await input.secretStore.set(input.markerName, input.expectedMarker, 'PROVISIONING_MARKER');
      let markerReadback: string | null;
      try {
        markerReadback = await input.secretStore.get(input.markerName, 'PROVISIONING_MARKER');
      } catch {
        throw new Error('SIGNING_KEY_INVALIDATED');
      }
      if (markerReadback !== input.expectedMarker) throw new Error('SIGNING_KEY_INVALIDATED');
    }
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
