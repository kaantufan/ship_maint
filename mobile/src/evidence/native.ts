import * as Crypto from 'expo-crypto';
import { Directory, File, Paths } from 'expo-file-system';
import { manipulateAsync, SaveFormat } from 'expo-image-manipulator';
import { expoSecureSecretStore } from '@/security/secureStore';
import { isOwnedNativeCaptureUri } from './captureOwnership';
import { importPdfDocumentToOwnedCache, type OwnedPdfDocument } from './document';
import { sanitizeSignaturePng } from './signature';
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
  isOwnedCaptureUri: isOwnedNativeCaptureUri,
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
  // Evidence keys use the same biometric-gated, ThisDeviceOnly secret class as
  // the SQLCipher vault key. Biometrics unlock local ciphertext, never server auth.
  get: (name) => expoSecureSecretStore.get(name, 'VAULT_KEY'),
  set: (name, value) => expoSecureSecretStore.set(name, value, 'VAULT_KEY'),
  remove: (name) => expoSecureSecretStore.remove(name),
};

export function deleteCapturedPlaintext(uri: string): void {
  const file = new File(uri);
  if (file.exists) file.delete();
  if (file.exists) throw new Error('CAPTURE_PLAINTEXT_DELETE_FAILED');
}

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

function transientImportRoot(): Directory {
  return new Directory(Paths.document, 'NerythEvidence', 'transient');
}

function allocateTransientEvidenceFile(extension: 'pdf' | 'png'): File {
  const root = transientImportRoot();
  root.create({ idempotent: true, intermediates: true });
  return new File(root, `${Crypto.randomUUID()}.${extension}`);
}

function deleteOwnedTransient(uri: string): void {
  if (!isOwnedNativeCaptureUri(uri)) return;
  const file = new File(uri);
  if (file.exists) file.delete();
  if (file.exists) throw new Error('TRANSIENT_EVIDENCE_DELETE_FAILED');
}

/** Returns null on explicit picker cancellation; provider URIs never escape this call. */
export async function pickOwnedPdfDocument(): Promise<OwnedPdfDocument | null> {
  const DocumentPicker = await import('expo-document-picker');
  const result = await DocumentPicker.getDocumentAsync({
    type: 'application/pdf',
    multiple: false,
    copyToCacheDirectory: true,
    base64: false,
  });
  if (result.canceled) return null;
  const asset = result.assets[0];
  if (!asset) throw new Error('DOCUMENT_PICKER_RESULT_INVALID');
  return importPdfDocumentToOwnedCache({
    asset,
    allocateOwnedUri: () => allocateTransientEvidenceFile('pdf').uri,
    copyImmediately: async (sourceUri, ownedUri) => {
      await new File(sourceUri).copy(new File(ownedUri), { overwrite: false });
    },
    readOwnedBytes: (ownedUri) => new File(ownedUri).bytes(),
    isOwnedUri: isOwnedNativeCaptureUri,
    cleanupPickerCopy: async (uri) => { deleteOwnedTransient(uri); },
    deleteOwnedUri: async (uri) => { deleteOwnedTransient(uri); },
  });
}

/**
 * Captures the in-memory SVG surface through view-shot, strips every ancillary
 * PNG chunk, and returns only an app-owned transient URI for encryption.
 */
export async function captureOwnedSignaturePng(
  target: Parameters<typeof import('react-native-view-shot').captureRef>[0],
): Promise<string> {
  const { captureRef } = await import('react-native-view-shot');
  const renderedUri = await captureRef(target, {
    format: 'png',
    quality: 1,
    result: 'tmpfile',
  });
  const destination = allocateTransientEvidenceFile('png');
  try {
    if (!isOwnedNativeCaptureUri(renderedUri)) throw new Error('SIGNATURE_CAPTURE_NOT_OWNED');
    destination.write(sanitizeSignaturePng(await new File(renderedUri).bytes()));
    if (!destination.exists || destination.size < 1) throw new Error('SIGNATURE_CAPTURE_WRITE_FAILED');
    return destination.uri;
  } catch (error) {
    if (destination.exists) destination.delete();
    throw error;
  } finally {
    deleteOwnedTransient(renderedUri);
  }
}
