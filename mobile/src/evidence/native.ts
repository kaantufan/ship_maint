import * as Crypto from 'expo-crypto';
import { Directory, File, Paths } from 'expo-file-system';
import { manipulateAsync, SaveFormat } from 'expo-image-manipulator';
import { Image } from 'react-native';
import { expoSecureSecretStore } from '@/security/secureStore';
import { isOwnedNativeCaptureUri } from './captureOwnership';
import {
  collectBoundedEvidenceBytes,
  deleteOwnedPlaintextWithRetry,
  importPdfDocumentToOwnedCache,
  sweepOwnedTransientPlaintext,
  type OwnedPdfDocument,
} from './document';
import { decodeSignaturePngBase64, persistCanonicalSignatureBytes } from './signature';
import { createEvidenceDiagnostics, type EvidenceDiagnosticSink } from './diagnostics';
import {
  EvidenceError,
  MAX_EVIDENCE_BYTES,
  type EvidenceCrypto,
  type EvidenceFile,
  type EvidenceFileStore,
  type EvidenceKeyStore,
} from './types';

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

// Evidence size for a ship's link: 1600 px on the long edge at JPEG quality 0.7 keeps nameplates and
// gauges legible and lands around 250-450 KB, one upload part that fits the server's 30 s part window.
export const EVIDENCE_PHOTO_MAX_EDGE = 1600;
export const EVIDENCE_PHOTO_QUALITY = 0.7;

export function evidencePhotoResize(width: number, height: number): { width: number } | { height: number } | null {
  if (!(width > 0 && height > 0) || Math.max(width, height) <= EVIDENCE_PHOTO_MAX_EDGE) return null;
  return width >= height ? { width: EVIDENCE_PHOTO_MAX_EDGE } : { height: EVIDENCE_PHOTO_MAX_EDGE };
}

export async function reencodeCapturedJpeg(uri: string): Promise<string> {
  const { width, height } = await Image.getSize(uri);
  const resize = evidencePhotoResize(width, height);
  const result = await manipulateAsync(uri, resize ? [{ resize }] : [], {
    base64: false,
    compress: EVIDENCE_PHOTO_QUALITY,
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
  if (!deleteOwnedPlaintextWithRetry(file).absent) {
    throw new EvidenceError('EVIDENCE_PLAINTEXT_CLEANUP_FAILED');
  }
}

export function sweepOwnedEvidenceTransients(): void {
  try {
    const root = transientImportRoot();
    if (!root.exists) return;
    const files = root.list().filter((entry): entry is File => entry instanceof File);
    const result = sweepOwnedTransientPlaintext(files);
    if (result.remaining > 0) throw new EvidenceError('EVIDENCE_PLAINTEXT_CLEANUP_FAILED');
  } catch {
    throw new EvidenceError('EVIDENCE_PLAINTEXT_CLEANUP_FAILED');
  }
}

async function* nativeEvidenceChunks(file: File): AsyncGenerator<Uint8Array> {
  const reader = file.readableStream().getReader();
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) return;
      if (value) yield value;
    }
  } finally {
    try { await reader.cancel(); } catch { /* source remains handled by the import cleanup boundary */ }
    reader.releaseLock();
  }
}

async function readBoundedNativeEvidence(sourceUri: string, declaredByteSize: number): Promise<Uint8Array> {
  const source = new File(sourceUri);
  if (!source.exists || !Number.isInteger(source.size) || source.size < 1) {
    throw new EvidenceError('EVIDENCE_FORMAT_INVALID');
  }
  if (source.size > MAX_EVIDENCE_BYTES) throw new EvidenceError('EVIDENCE_OVERSIZE');
  if (source.size !== declaredByteSize) throw new EvidenceError('EVIDENCE_FORMAT_INVALID');
  return collectBoundedEvidenceBytes(nativeEvidenceChunks(source), declaredByteSize, MAX_EVIDENCE_BYTES);
}

/** Returns null on explicit picker cancellation; provider URIs never escape this call. */
export async function pickOwnedPdfDocument(): Promise<OwnedPdfDocument | null> {
  sweepOwnedEvidenceTransients();
  const DocumentPicker = await import('expo-document-picker');
  const result = await DocumentPicker.getDocumentAsync({
    type: 'application/pdf',
    multiple: false,
    copyToCacheDirectory: false,
    base64: false,
  });
  if (result.canceled) return null;
  const asset = result.assets[0];
  if (!asset) throw new Error('DOCUMENT_PICKER_RESULT_INVALID');
  return importPdfDocumentToOwnedCache({
    asset,
    allocateOwnedUri: () => allocateTransientEvidenceFile('pdf').uri,
    copyImmediately: async (sourceUri, ownedUri, declaredByteSize) => {
      const bytes = await readBoundedNativeEvidence(sourceUri, declaredByteSize);
      const destination = new File(ownedUri);
      destination.write(bytes);
      if (!destination.exists || destination.size !== bytes.byteLength) {
        throw new EvidenceError('EVIDENCE_PERSISTENCE_FAILED');
      }
    },
    readOwnedBytes: (ownedUri) => new File(ownedUri).bytes(),
    isOwnedUri: isOwnedNativeCaptureUri,
    cleanupPickerCopy: async (uri) => { deleteOwnedTransient(uri); },
    deleteOwnedUri: async (uri) => { deleteOwnedTransient(uri); },
  });
}

/** Capture in memory, validate strictly, and persist only to app-owned transient storage. */
export async function captureOwnedSignaturePng(
  target: Parameters<typeof import('react-native-view-shot').captureRef>[0],
  diagnosticSink?: EvidenceDiagnosticSink,
): Promise<string> {
  const diagnostic = createEvidenceDiagnostics(diagnosticSink);
  let renderedBytes: Uint8Array | undefined;
  try {
    diagnostic.start('CLEANUP');
    sweepOwnedEvidenceTransients();
    diagnostic.start('SOURCE');
    const { captureRef } = await import('react-native-view-shot');
    const encoded = await captureRef(target, { format: 'png', quality: 1, result: 'base64' });
    diagnostic.start('READ');
    renderedBytes = decodeSignaturePngBase64(encoded);
    diagnostic.start('DIRECTORIES');
    let destination: File;
    try { destination = allocateTransientEvidenceFile('png'); } catch {
      throw new EvidenceError('EVIDENCE_PERSISTENCE_FAILED');
    }
    diagnostic.finish();
    return await persistCanonicalSignatureBytes({
      renderedBytes,
      destinationUri: destination.uri,
      isOwnedUri: isOwnedNativeCaptureUri,
      writeDestination: async (uri, bytes) => { new File(uri).write(bytes); },
      verifyDestination: async (uri, expectedByteSize) => {
        const output = new File(uri);
        return output.exists && output.size === expectedByteSize;
      },
      deleteDestination: async (uri) => { deleteOwnedTransient(uri); },
      ...(diagnosticSink ? { diagnostic: diagnosticSink } : {}),
    });
  } catch (error) {
    diagnostic.fail(error);
    throw error;
  } finally {
    renderedBytes?.fill(0);
  }
}
