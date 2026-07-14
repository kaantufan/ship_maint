import { readFile, readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const defaultSourceDir = path.join(projectRoot, 'scripts/landing/public-src/img');
const defaultManifestPath = path.join(defaultSourceDir, 'media-provenance.json');
const NON_PHOTO_ASSETS = new Set(['neryth-mark.svg']);

export const MEDIA_BUDGETS = Object.freeze({
  'hero-field-1500.avif': { width: 1500, height: 938, maxBytes: 120 * 1024 },
  'hero-field-1500.webp': { width: 1500, height: 938, maxBytes: 160 * 1024 },
  'hero-field-960.avif': { width: 960, height: 600, maxBytes: 80 * 1024 },
  'hero-field-960.webp': { width: 960, height: 600, maxBytes: 110 * 1024 },
  'hero-field-mobile-768.avif': { width: 768, height: 960, maxBytes: 90 * 1024 },
  'hero-field-mobile-768.webp': { width: 768, height: 960, maxBytes: 120 * 1024 },
});

const REQUIRED_PROVENANCE = Object.freeze({
  kind: 'ai-atmospheric',
  source: 'openai-imagegen',
  containsCustomerData: false,
  containsEmbeddedText: false,
});

// These are metadata signatures, not content words. They catch accidental EXIF,
// GPS, XMP, ICC, or author payloads without making visual pixels a release gate.
const forbiddenMetadataMarkers = [
  Buffer.from('Exif', 'ascii'),
  Buffer.from('GPS', 'ascii'),
  Buffer.from('XMP', 'ascii'),
  Buffer.from('ICC_PROFILE', 'ascii'),
  Buffer.from('Software', 'ascii'),
  Buffer.from('Author', 'ascii'),
];

function findBoxDimensions(bytes) {
  const marker = Buffer.from('ispe', 'ascii');
  for (let index = 0; index <= bytes.length - marker.length; index += 1) {
    if (!bytes.subarray(index, index + marker.length).equals(marker)) continue;
    if (index < 4 || index + 16 > bytes.length) continue;
    const width = bytes.readUInt32BE(index + 8);
    const height = bytes.readUInt32BE(index + 12);
    if (width > 0 && height > 0) return { width, height };
  }
  return null;
}

function readWebpDimensions(bytes) {
  if (bytes.subarray(0, 4).toString('ascii') !== 'RIFF' || bytes.subarray(8, 12).toString('ascii') !== 'WEBP') return null;
  const chunk = bytes.subarray(12, 16).toString('ascii');
  if (chunk === 'VP8X' && bytes.length >= 30) {
    return {
      width: 1 + bytes.readUIntLE(24, 3),
      height: 1 + bytes.readUIntLE(27, 3),
    };
  }
  if (chunk === 'VP8 ' && bytes.length >= 30 && bytes[23] === 0x9d && bytes[24] === 0x01 && bytes[25] === 0x2a) {
    return { width: bytes.readUInt16LE(26) & 0x3fff, height: bytes.readUInt16LE(28) & 0x3fff };
  }
  if (chunk === 'VP8L' && bytes.length >= 25 && bytes[21] === 0x2f) {
    const bits = bytes.readUIntLE(22, 4);
    return { width: 1 + (bits & 0x3fff), height: 1 + ((bits >> 14) & 0x3fff) };
  }
  return null;
}

export function readImageDimensions(bytes, extension) {
  if (extension === '.webp') return readWebpDimensions(bytes);
  if (extension === '.avif') return findBoxDimensions(bytes);
  return null;
}

function hasForbiddenMetadata(bytes) {
  return forbiddenMetadataMarkers.some((marker) => bytes.includes(marker));
}

function assertManifestEntry(entry, file) {
  if (!entry || typeof entry !== 'object') throw new Error(`missing media provenance: ${file}`);
  for (const [key, expected] of Object.entries(REQUIRED_PROVENANCE)) {
    if (entry[key] !== expected) throw new Error(`invalid media provenance ${key}: ${file}`);
  }
  if (typeof entry.reviewedBy !== 'string' || entry.reviewedBy.trim().length < 3) throw new Error(`invalid media reviewer: ${file}`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(entry.reviewedAt)) throw new Error(`invalid media review date: ${file}`);
}

export async function checkMedia({ sourceDir = defaultSourceDir, manifestPath = defaultManifestPath } = {}) {
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  if (!Array.isArray(manifest.assets)) throw new Error('media provenance must contain an assets array');
  const entries = new Map();
  for (const entry of manifest.assets) {
    if (entries.has(entry?.file)) throw new Error(`duplicate media provenance: ${entry?.file}`);
    assertManifestEntry(entry, entry?.file ?? '<unknown>');
    entries.set(entry.file, entry);
  }

  const sourceFiles = (await readdir(sourceDir, { withFileTypes: true }))
    .filter((entry) => entry.isFile())
    .map((entry) => entry.name)
    .sort();
  const expectedFiles = Object.keys(MEDIA_BUDGETS).sort();
  const allowedFiles = new Set([...expectedFiles, 'media-provenance.json', ...NON_PHOTO_ASSETS]);
  const unexpectedFiles = sourceFiles.filter((file) => !allowedFiles.has(file));
  const missingFiles = [...expectedFiles, 'media-provenance.json'].filter((file) => !sourceFiles.includes(file));
  if (unexpectedFiles.length || missingFiles.length) {
    throw new Error(`unexpected landing media files: ${sourceFiles.join(', ')}`);
  }
  for (const [file, budget] of Object.entries(MEDIA_BUDGETS)) {
    const provenance = entries.get(file);
    if (!provenance) throw new Error(`missing media provenance: ${file}`);
    const bytes = await readFile(path.join(sourceDir, file));
    const size = (await stat(path.join(sourceDir, file))).size;
    if (size !== bytes.length) throw new Error(`media size mismatch: ${file}`);
    if (size > budget.maxBytes) throw new Error(`media budget exceeded: ${file}`);
    if (hasForbiddenMetadata(bytes)) throw new Error(`media metadata leak: ${file}`);
    const extension = path.extname(file);
    const dimensions = readImageDimensions(bytes, extension);
    if (!dimensions || dimensions.width !== budget.width || dimensions.height !== budget.height) {
      throw new Error(`media dimensions invalid: ${file}`);
    }
    if (provenance.bytes !== size || provenance.width !== dimensions.width || provenance.height !== dimensions.height) {
      throw new Error(`media provenance dimensions or bytes mismatch: ${file}`);
    }
  }
  for (const file of entries.keys()) {
    if (!Object.hasOwn(MEDIA_BUDGETS, file)) throw new Error(`media provenance references unknown file: ${file}`);
  }
  return { checked: expectedFiles.length, bytes: expectedFiles.reduce((total, file) => total + (entries.get(file)?.bytes ?? 0), 0) };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const result = await checkMedia();
  console.log(`Checked ${result.checked} landing media assets`);
}
