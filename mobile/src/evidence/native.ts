import * as Crypto from 'expo-crypto';
import * as SecureStore from 'expo-secure-store';
import { Directory, File, Paths } from 'expo-file-system';
import { manipulateAsync, SaveFormat } from 'expo-image-manipulator';
import type { EvidenceCrypto, EvidenceFile, EvidenceFileStore, EvidenceKeyStore } from './types';

function asEvidenceFile(file: File): EvidenceFile {
  return {
    get uri() { return file.uri; },
    get exists() { return file.exists; },
    get size() { return file.size; },
    bytes: () => file.bytes(),
    write: (bytes) => file.write(bytes),
    move: async (destination) => file.move(new File(destination.uri), { overwrite: false }),
    delete: () => file.delete(),
  };
}

function scopeRoot(scopeId: string): Directory {
  return new Directory(Paths.document, 'NerythEvidence', 'v1', scopeId);
}

export const nativeEvidenceFiles: EvidenceFileStore = {
  availableDiskSpace: () => Paths.availableDiskSpace,
  ensurePrivateDirectories: (scopeId) => {
    new Directory(scopeRoot(scopeId), 'staging').create({ idempotent: true, intermediates: true });
    new Directory(scopeRoot(scopeId), 'committed').create({ idempotent: true, intermediates: true });
  },
  source: (uri) => asEvidenceFile(new File(uri)),
  staging: (scopeId, name) => asEvidenceFile(new File(scopeRoot(scopeId), 'staging', name)),
  committed: (scopeId, name) => asEvidenceFile(new File(scopeRoot(scopeId), 'committed', name)),
  listStaging: (scopeId) => {
    const directory = new Directory(scopeRoot(scopeId), 'staging');
    if (!directory.exists) return [];
    return directory.list().filter((entry): entry is File => entry instanceof File).map(asEvidenceFile);
  },
};

export const nativeEvidenceKeys: EvidenceKeyStore = {
  get: (name) => SecureStore.getItemAsync(name, {
    keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
  }),
  set: (name, value) => SecureStore.setItemAsync(name, value, {
    keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
  }),
};

export const nativeEvidenceCrypto: EvidenceCrypto = {
  randomBytes: (length) => Crypto.getRandomBytesAsync(length),
  encryptAesGcm: async ({ plaintext, key, nonce, additionalData }) => {
    const importedKey = await Crypto.AESEncryptionKey.import(key);
    const sealed = await Crypto.aesEncryptAsync(plaintext, importedKey, {
      nonce: { bytes: nonce }, tagLength: 16, additionalData,
    });
    return sealed.combined();
  },
  decryptAesGcm: async ({ sealed, key, additionalData }) => {
    const importedKey = await Crypto.AESEncryptionKey.import(key);
    const sealedData = Crypto.AESSealedData.fromCombined(sealed, { ivLength: 12, tagLength: 16 });
    return Crypto.aesDecryptAsync(sealedData, importedKey, { output: 'bytes', additionalData });
  },
};

export async function reencodeCapturedJpeg(uri: string): Promise<string> {
  const result = await manipulateAsync(uri, [], {
    base64: false,
    compress: 0.9,
    format: SaveFormat.JPEG,
  });
  return result.uri;
}
