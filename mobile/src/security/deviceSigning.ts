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
import { createRandomHex, scopedSecretName, type SecureSecretStore } from './secureStore';
import { hexToBytes } from './encoding';

ed25519.etc.sha512Sync = (...messages) => sha512(ed25519.etc.concatBytes(...messages));

const ED25519_SPKI_PREFIX = hexToBytes('302a300506032b6570032100');

function enrollmentSecretNames(workspace: string, identifier: string): { key: string; marker: string } {
  const digest = Array.from(
    sha256(new TextEncoder().encode(
      `neryth-mobile-enrollment-v1\u0000${workspace.trim().toLowerCase()}\u0000${identifier.trim().toLowerCase()}`,
    )),
    (byte) => byte.toString(16).padStart(2, '0'),
  ).join('');
  return {
    key: `neryth.signing-enrollment.${digest}`,
    marker: `neryth.signing-enrollment-marker.${digest}`,
  };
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
  if (!stored) {
    if (marker !== null) throw new Error('SIGNING_KEY_INVALIDATED');
    if (!input.allowCreate) throw new Error('SIGNING_KEY_MISSING');
    stored = await createRandomHex(32);
    await input.secretStore.set(input.keyName, stored, 'SIGNING_KEY');
    await input.secretStore.set(input.markerName, input.expectedMarker, 'PROVISIONING_MARKER');
  } else if (marker === null) {
    await input.secretStore.set(input.markerName, input.expectedMarker, 'PROVISIONING_MARKER');
  } else if (marker !== input.expectedMarker) {
    throw new Error('SIGNING_KEY_INVALIDATED');
  }
  if (!/^[a-f0-9]{64}$/.test(stored)) throw new Error('SIGNING_KEY_INVALIDATED');
  return stored;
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
  private constructor(private readonly privateKey: Uint8Array) {}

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
      expectedMarker: 'neryth-signing-v1',
      allowCreate: input.allowCreate,
    });
    return new DeviceSigningKey(hexToBytes(stored));
  }

  /**
   * Creates the device key before the server has disclosed an authoritative
   * company/principal scope. The alias is a one-way digest and never becomes
   * an authorization source.
   */
  static async loadOrCreateEnrollment(input: {
    workspace: string;
    identifier: string;
    secretStore: SecureSecretStore;
  }): Promise<DeviceSigningKey> {
    const names = enrollmentSecretNames(input.workspace, input.identifier);
    const stored = await readValidatedSigningSecret({
      secretStore: input.secretStore,
      keyName: names.key,
      markerName: names.marker,
      expectedMarker: 'neryth-signing-enrollment-v1',
      allowCreate: true,
    });
    return new DeviceSigningKey(hexToBytes(stored));
  }

  /** Copies the enrolled key into the server-confirmed scope without rotation. */
  static async adoptEnrollment(input: {
    workspace: string;
    identifier: string;
    companyId: string;
    principalId: string;
    secretStore: SecureSecretStore;
  }): Promise<DeviceSigningKey> {
    const enrollmentNames = enrollmentSecretNames(input.workspace, input.identifier);
    const enrolled = await readValidatedSigningSecret({
      secretStore: input.secretStore,
      keyName: enrollmentNames.key,
      markerName: enrollmentNames.marker,
      expectedMarker: 'neryth-signing-enrollment-v1',
      allowCreate: false,
    });
    const keyName = await scopedSecretName('SIGNING_KEY', input.companyId, input.principalId);
    const markerName = await scopedSecretName('PROVISIONING_MARKER', input.companyId, input.principalId);
    const existing = await input.secretStore.get(keyName, 'SIGNING_KEY');
    const marker = await input.secretStore.get(markerName, 'PROVISIONING_MARKER');
    if ((existing !== null && existing !== enrolled)
      || (marker !== null && marker !== 'neryth-signing-v1')) {
      throw new Error('SIGNING_KEY_SCOPE_CONFLICT');
    }
    if (existing === null) await input.secretStore.set(keyName, enrolled, 'SIGNING_KEY');
    if (marker === null) await input.secretStore.set(markerName, 'neryth-signing-v1', 'PROVISIONING_MARKER');
    return new DeviceSigningKey(hexToBytes(enrolled));
  }

  publicKeySpkiBase64Url(): string {
    this.assertActive();
    const rawPublicKey = ed25519.getPublicKey(this.privateKey);
    return bytesToUnpaddedBase64Url(ed25519.etc.concatBytes(ED25519_SPKI_PREFIX, rawPublicKey));
  }

  signOperation(operation: Record<string, unknown>): string {
    this.assertActive();
    const signature = ed25519.sign(mobileOperationSigningBytes(operation), this.privateKey);
    assertRawEd25519Signature(signature);
    return bytesToUnpaddedBase64Url(signature);
  }

  destroy(): void {
    this.privateKey.fill(0);
    this.destroyed = true;
  }

  private assertActive(): void {
    if (this.destroyed) throw new Error('SIGNING_KEY_LOCKED');
  }
}
