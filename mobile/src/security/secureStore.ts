import * as Crypto from 'expo-crypto';
import * as SecureStore from 'expo-secure-store';
import { bytesToHex } from './encoding';

export type SecretClass = 'VAULT_KEY' | 'SIGNING_KEY' | 'REFRESH_TOKEN' | 'PROVISIONING_MARKER';

export type SecureSecretStore = {
  get(key: string, secretClass: SecretClass): Promise<string | null>;
  set(key: string, value: string, secretClass: SecretClass): Promise<void>;
  remove(key: string): Promise<void>;
};

function optionsFor(secretClass: SecretClass): SecureStore.SecureStoreOptions {
  return {
    keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
    requireAuthentication: secretClass === 'VAULT_KEY' || secretClass === 'SIGNING_KEY',
    authenticationPrompt: secretClass === 'SIGNING_KEY'
      ? 'Unlock Neryth to sign offline work'
      : 'Unlock Neryth offline data',
  };
}

export const expoSecureSecretStore: SecureSecretStore = {
  get: (key, secretClass) => SecureStore.getItemAsync(key, optionsFor(secretClass)),
  set: (key, value, secretClass) => SecureStore.setItemAsync(key, value, optionsFor(secretClass)),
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
