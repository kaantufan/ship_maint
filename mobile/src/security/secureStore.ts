import * as Crypto from 'expo-crypto';
import * as SecureStore from 'expo-secure-store';
import { bytesToHex } from './encoding';

export type SecretClass =
  | 'VAULT_KEY'
  | 'SIGNING_KEY'
  | 'SIGNING_ENROLLMENT_KEY'
  | 'BIOMETRIC_VAULT_KEY'
  | 'BIOMETRIC_SIGNING_KEY'
  | 'REFRESH_TOKEN'
  | 'DELETION_RECEIPT'
  | 'PRIVACY_STATUS_TOKEN'
  | 'PROVISIONING_MARKER'
  | 'SIGNING_ADOPTION_JOURNAL';

export type SecretAccessOptions = {
  requireAuthentication?: boolean;
  authenticationPrompt?: string;
};

export type SecureSecretStore = {
  get(key: string, secretClass: SecretClass, options?: SecretAccessOptions): Promise<string | null>;
  set(key: string, value: string, secretClass: SecretClass, options?: SecretAccessOptions): Promise<void>;
  remove(key: string): Promise<void>;
};

function optionsFor(
  secretClass: SecretClass,
  access: SecretAccessOptions | undefined,
): SecureStore.SecureStoreOptions {
  const biometricAlias = secretClass === 'BIOMETRIC_VAULT_KEY'
    || secretClass === 'BIOMETRIC_SIGNING_KEY';
  return {
    keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
    requireAuthentication: access?.requireAuthentication ?? biometricAlias,
    ...(access?.authenticationPrompt ? { authenticationPrompt: access.authenticationPrompt } : {}),
  };
}

export const expoSecureSecretStore: SecureSecretStore = {
  get: (key, secretClass, access) => SecureStore.getItemAsync(key, optionsFor(secretClass, access)),
  set: (key, value, secretClass, access) => SecureStore.setItemAsync(key, value, optionsFor(secretClass, access)),
  remove: (key) => SecureStore.deleteItemAsync(key),
};

export async function scopedSecretName(
  secretClass: SecretClass,
  companyId: string,
  principalId: string,
): Promise<string> {
  const digest = await Crypto.digestStringAsync(
    Crypto.CryptoDigestAlgorithm.SHA256,
    `neryth-mobile-v1\u0000${companyId.toLowerCase()}\u0000${principalId.toLowerCase()}`,
    { encoding: Crypto.CryptoEncoding.HEX },
  );
  return `neryth.${secretClass.toLowerCase()}.${digest}`;
}

export async function createRandomHex(byteLength: number): Promise<string> {
  if (!Number.isInteger(byteLength) || byteLength < 1) throw new TypeError('Invalid random byte length');
  return bytesToHex(await Crypto.getRandomBytesAsync(byteLength));
}
