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

export function computeCanonicalPayloadHash(payload: CanonicalJsonValue): string {
  return Array.from(
    sha256(new TextEncoder().encode(canonicalMobileJson(payload))),
    (byte) => byte.toString(16).padStart(2, '0'),
  ).join('');
}

export class DeviceSigningKey {
  private constructor(private readonly privateKey: Uint8Array) {}

  static async loadOrCreate(input: {
    companyId: string;
    principalId: string;
    secretStore: SecureSecretStore;
    allowCreate: boolean;
  }): Promise<DeviceSigningKey> {
    const keyName = await scopedSecretName('SIGNING_KEY', input.companyId, input.principalId);
    let stored = await input.secretStore.get(keyName, 'SIGNING_KEY');
    if (!stored) {
      if (!input.allowCreate) throw new Error('SIGNING_KEY_MISSING');
      stored = await createRandomHex(32);
      await input.secretStore.set(keyName, stored, 'SIGNING_KEY');
    }
    if (!/^[a-f0-9]{64}$/.test(stored)) throw new Error('SIGNING_KEY_INVALIDATED');
    return new DeviceSigningKey(hexToBytes(stored));
  }

  publicKeySpkiBase64Url(): string {
    const rawPublicKey = ed25519.getPublicKey(this.privateKey);
    return bytesToUnpaddedBase64Url(ed25519.etc.concatBytes(ED25519_SPKI_PREFIX, rawPublicKey));
  }

  signOperation(operation: Record<string, unknown>): string {
    const signature = ed25519.sign(mobileOperationSigningBytes(operation), this.privateKey);
    assertRawEd25519Signature(signature);
    return bytesToUnpaddedBase64Url(signature);
  }
}
