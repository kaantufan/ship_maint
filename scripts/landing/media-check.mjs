import { createHash } from 'node:crypto';
import { readFile, readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { MEDIA_CONTRACT, MEDIA_WIDTHS } from './config.mjs';
import { MEDIA_SELECTION_CONTRACT, MEDIA_SELECTION_RUBRIC } from './private-media/media-selection-contract.mjs';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const defaultSourceDir = path.join(projectRoot, 'scripts/landing/public-src');
const defaultManifestPath = path.join(projectRoot, 'scripts/landing/private-media/media-provenance.json');
const defaultMastersDir = path.join(projectRoot, 'scripts/landing/private-media/masters');
const allowedSupportingMedia = new Set(['img/neryth-mark.svg']);
const formatExtensions = Object.freeze({ avif: 'avif', webp: 'webp', jpeg: 'jpg' });

function expectedDimensions(asset, width) {
  return asset.id === 'home-hero'
    ? { width, height: Math.round(width * 9 / 16) }
    : { width, height: Math.round(width * 3 / 4) };
}

function mediaBudget(asset, width, format) {
  if (asset.id === 'home-hero') return 120 * 1024;
  if (width === 1500 && format === 'jpeg') return 180 * 1024;
  if (width === 1500) return 120 * 1024;
  if (width === 1200 && format === 'jpeg') return 150 * 1024;
  return 120 * 1024;
}

function createBudgets() {
  const budgets = {};
  for (const asset of MEDIA_CONTRACT.filter((entry) => entry.id !== 'social-card')) {
    for (const width of MEDIA_WIDTHS) {
      for (const [format, extension] of Object.entries(formatExtensions)) {
        const file = `media/${asset.id}-${width}.${extension}`;
        budgets[file] = Object.freeze({ ...expectedDimensions(asset, width), format, maxBytes: mediaBudget(asset, width, format), assetId: asset.id });
      }
    }
  }
  budgets['meta/social-card.jpg'] = Object.freeze({ width: 1200, height: 630, format: 'jpeg', maxBytes: 120 * 1024, assetId: 'social-card' });
  return Object.freeze(budgets);
}

export const MEDIA_BUDGETS = createBudgets();

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

async function collectFiles(dir, prefix = '') {
  const entries = await readdir(dir, { withFileTypes: true });
  const files = [];
  for (const entry of entries.sort((left, right) => left.name.localeCompare(right.name))) {
    const relative = path.posix.join(prefix, entry.name);
    const absolute = path.join(dir, entry.name);
    if (entry.isDirectory()) files.push(...await collectFiles(absolute, relative));
    else if (entry.isFile()) files.push({ relative, absolute });
    else throw new Error(`Unsupported media source entry: ${relative}`);
  }
  return files;
}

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
  if (chunk === 'VP8X' && bytes.length >= 30) return { width: 1 + bytes.readUIntLE(24, 3), height: 1 + bytes.readUIntLE(27, 3) };
  if (chunk === 'VP8 ' && bytes.length >= 30 && bytes[23] === 0x9d && bytes[24] === 0x01 && bytes[25] === 0x2a) return { width: bytes.readUInt16LE(26) & 0x3fff, height: bytes.readUInt16LE(28) & 0x3fff };
  if (chunk === 'VP8L' && bytes.length >= 25 && bytes[21] === 0x2f) {
    const bits = bytes.readUIntLE(22, 4);
    return { width: 1 + (bits & 0x3fff), height: 1 + ((bits >> 14) & 0x3fff) };
  }
  return null;
}

function readJpegDimensions(bytes) {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  let offset = 2;
  const sofMarkers = new Set([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf]);
  while (offset + 3 < bytes.length) {
    if (bytes[offset] !== 0xff) {
      offset += 1;
      continue;
    }
    while (bytes[offset] === 0xff) offset += 1;
    const marker = bytes[offset];
    offset += 1;
    if (marker === 0xd8 || marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (marker === 0xda) break;
    if (offset + 2 > bytes.length) return null;
    const length = bytes.readUInt16BE(offset);
    if (length < 2 || offset + length > bytes.length) return null;
    if (sofMarkers.has(marker) && length >= 7) return { width: bytes.readUInt16BE(offset + 5), height: bytes.readUInt16BE(offset + 3) };
    offset += length;
  }
  return null;
}

export function readImageDimensions(bytes, extension) {
  if (extension === '.webp') return readWebpDimensions(bytes);
  if (extension === '.avif') return findBoxDimensions(bytes);
  if (extension === '.jpg' || extension === '.jpeg') return readJpegDimensions(bytes);
  return null;
}

function jpegHasMetadata(bytes) {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return true;
  let offset = 2;
  while (offset + 3 < bytes.length) {
    if (bytes[offset] !== 0xff) {
      offset += 1;
      continue;
    }
    while (bytes[offset] === 0xff) offset += 1;
    const marker = bytes[offset];
    offset += 1;
    if (marker === 0xda || marker === 0xd9) break;
    if (marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (offset + 2 > bytes.length) return true;
    const length = bytes.readUInt16BE(offset);
    if (length < 2 || offset + length > bytes.length) return true;
    if (marker === 0xe1 || marker === 0xe2 || marker === 0xfe) return true;
    offset += length;
  }
  return false;
}

function readRiffChunks(bytes) {
  if (bytes.length < 12 || bytes.subarray(0, 4).toString('ascii') !== 'RIFF' || bytes.subarray(8, 12).toString('ascii') !== 'WEBP') return null;
  const declaredEnd = 8 + bytes.readUInt32LE(4);
  if (declaredEnd !== bytes.length) return null;
  const chunks = [];
  let offset = 12;
  while (offset < declaredEnd) {
    if (offset + 8 > declaredEnd) return null;
    const type = bytes.subarray(offset, offset + 4).toString('ascii');
    const size = bytes.readUInt32LE(offset + 4);
    const payloadStart = offset + 8;
    const payloadEnd = payloadStart + size;
    if (payloadEnd > declaredEnd) return null;
    chunks.push({ type, payload: bytes.subarray(payloadStart, payloadEnd) });
    offset = payloadEnd + (size % 2);
  }
  return offset === declaredEnd ? chunks : null;
}

function webpHasMetadata(bytes) {
  const chunks = readRiffChunks(bytes);
  if (!chunks) return true;
  for (const chunk of chunks) {
    if (chunk.type === 'EXIF' || chunk.type === 'XMP ' || chunk.type === 'ICCP') return true;
    if (chunk.type === 'VP8X' && chunk.payload.length >= 1 && (chunk.payload[0] & 0x2c) !== 0) return true;
  }
  return false;
}

function readBmffBoxes(bytes, start = 0, end = bytes.length) {
  const boxes = [];
  let offset = start;
  while (offset < end) {
    if (offset + 8 > end) return null;
    let size = bytes.readUInt32BE(offset);
    const type = bytes.subarray(offset + 4, offset + 8).toString('latin1');
    let headerSize = 8;
    if (size === 1) {
      if (offset + 16 > end) return null;
      const largeSize = bytes.readBigUInt64BE(offset + 8);
      if (largeSize > BigInt(Number.MAX_SAFE_INTEGER)) return null;
      size = Number(largeSize);
      headerSize = 16;
    } else if (size === 0) size = end - offset;
    if (size < headerSize || offset + size > end) return null;
    boxes.push({ type, payloadStart: offset + headerSize, payloadEnd: offset + size });
    offset += size;
  }
  return offset === end ? boxes : null;
}

const bmffContainers = new Set(['moov', 'trak', 'mdia', 'minf', 'stbl', 'dinf', 'edts', 'iprp', 'ipco']);
const forbiddenBmffBoxes = new Set(['Exif', 'xml ', 'XMP_', 'uuid', 'udta', '©cmt', '©ART', '©aut', 'auth', 'desc']);

function avifBoxesHaveMetadata(bytes, boxes) {
  if (!boxes) return true;
  for (const box of boxes) {
    const payload = bytes.subarray(box.payloadStart, box.payloadEnd);
    if (forbiddenBmffBoxes.has(box.type)) return true;
    if (box.type === 'colr' && payload.length >= 4 && ['prof', 'rICC'].includes(payload.subarray(0, 4).toString('ascii'))) return true;
    if (box.type === 'infe' && payload.length >= 12) {
      const version = payload[0];
      const typeOffset = version === 2 ? 8 : version === 3 ? 10 : -1;
      if (typeOffset >= 0 && payload.length >= typeOffset + 4) {
        const itemType = payload.subarray(typeOffset, typeOffset + 4).toString('ascii');
        if (itemType === 'Exif') return true;
        if (itemType === 'mime' && /(?:rdf\+xml|xmp)/i.test(payload.subarray(typeOffset + 4).toString('utf8'))) return true;
      }
    }
    let childStart = box.payloadStart;
    if (box.type === 'meta') childStart += 4;
    else if (box.type === 'iinf') {
      if (payload.length < 6) return true;
      childStart += payload[0] === 0 ? 6 : 8;
    } else if (box.type === 'iref') childStart += 4;
    else if (!bmffContainers.has(box.type)) continue;
    if (childStart > box.payloadEnd || avifBoxesHaveMetadata(bytes, readBmffBoxes(bytes, childStart, box.payloadEnd))) return true;
  }
  return false;
}

function avifHasMetadata(bytes) {
  return avifBoxesHaveMetadata(bytes, readBmffBoxes(bytes));
}

export function hasForbiddenMetadata(bytes, extension) {
  if (extension === '.jpg' || extension === '.jpeg') return jpegHasMetadata(bytes);
  if (extension === '.webp') return webpHasMetadata(bytes);
  if (extension === '.avif') return avifHasMetadata(bytes);
  return true;
}

function exactKeys(value, expected, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${label} must be an object`);
  const actual = Object.keys(value).sort();
  const wanted = [...expected].sort();
  if (actual.length !== wanted.length || actual.some((key, index) => key !== wanted[index])) throw new Error(`${label} field set drift`);
}

function requireNonempty(value, label) {
  if (typeof value !== 'string' || value.trim().length === 0) throw new Error(`${label} must be nonempty`);
}

function assertSelectionContract(selectionContract) {
  if (!Array.isArray(selectionContract) || selectionContract.length !== 13) throw new Error('selection contract requires exact 13 assets');
  const ids = new Set();
  const expectedRubricKeys = Object.keys(MEDIA_SELECTION_RUBRIC);
  const expectedFields = ['id', 'originalGeneratedFile', 'selectedVariant', 'masterSha256', 'generationPrompt', 'selectionRationale', 'selectionRubric', 'alt', 'aspectRatio', 'safeCrop', 'reviewStatus', 'reviewedBy', 'reviewedAt'];
  for (const selection of selectionContract) {
    exactKeys(selection, expectedFields, `selection contract ${selection?.id ?? '<unknown>'}`);
    requireNonempty(selection.id, 'selection contract id');
    if (ids.has(selection.id)) throw new Error(`duplicate selection contract id: ${selection.id}`);
    ids.add(selection.id);
    requireNonempty(selection.originalGeneratedFile, `selection contract filename:${selection.id}`);
    if (selection.originalGeneratedFile.includes('/') || selection.originalGeneratedFile.includes('\\') || !/^exec-[a-z0-9-]+\.png$/.test(selection.originalGeneratedFile)) throw new Error(`selection contract filename drift: ${selection.id}`);
    if (selection.selectedVariant !== 'A' && selection.selectedVariant !== 'B') throw new Error(`selection contract variant drift: ${selection.id}`);
    if (!/^[a-f0-9]{64}$/.test(selection.masterSha256)) throw new Error(`selection contract master SHA-256 drift: ${selection.id}`);
    if (selection.aspectRatio !== (selection.id === 'home-hero' ? '16:9' : '4:3')) throw new Error(`selection contract aspect ratio drift: ${selection.id}`);
    requireNonempty(selection.safeCrop, `selection contract safeCrop:${selection.id}`);
    requireNonempty(selection.selectionRationale, `selection contract selectionRationale:${selection.id}`);
    exactKeys(selection.generationPrompt, ['shared', 'subject'], `selection contract generationPrompt:${selection.id}`);
    requireNonempty(selection.generationPrompt.shared, `selection contract shared prompt:${selection.id}`);
    requireNonempty(selection.generationPrompt.subject, `selection contract subject prompt:${selection.id}`);
    exactKeys(selection.alt, ['tr', 'en'], `selection contract alt:${selection.id}`);
    requireNonempty(selection.alt.tr, `selection contract alt tr:${selection.id}`);
    requireNonempty(selection.alt.en, `selection contract alt en:${selection.id}`);
    exactKeys(selection.selectionRubric, expectedRubricKeys, `selection contract rubric:${selection.id}`);
    for (const [key, expected] of Object.entries(MEDIA_SELECTION_RUBRIC)) if (selection.selectionRubric[key] !== expected) throw new Error(`selection contract rubric result drift: ${selection.id}:${key}`);
    if (selection.reviewStatus !== 'approved') throw new Error(`selection contract review status drift: ${selection.id}`);
    requireNonempty(selection.reviewedBy, `selection contract reviewer:${selection.id}`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(selection.reviewedAt)) throw new Error(`selection contract review date drift: ${selection.id}`);
  }
  return new Map(selectionContract.map((selection) => [selection.id, selection]));
}

function assertPrivateManifestEntry(entry, contract, selection) {
  if (!entry || typeof entry !== 'object') throw new Error(`missing media provenance: ${contract.id}`);
  exactKeys(entry, ['id', 'source', 'kind', 'originalGeneratedFile', 'generationPrompt', 'selectedVariant', 'selectionRationale', 'selectionRubric', 'alt', 'aspectRatio', 'safeCrop', 'masterSha256', 'containsCustomerData', 'containsEmbeddedText', 'reviewStatus', 'reviewedBy', 'reviewedAt', 'derivatives'], `media provenance ${contract.id}`);
  if (entry.id !== contract.id || entry.source !== 'openai-imagegen' || entry.kind !== 'ai-representative') throw new Error(`invalid media provenance source: ${contract.id}`);
  if (entry.containsCustomerData !== false || entry.containsEmbeddedText !== false) throw new Error(`unsafe media provenance flags: ${contract.id}`);
  if (!entry.alt || entry.alt.tr !== contract.alt.tr || entry.alt.en !== contract.alt.en) throw new Error(`media alt contract drift: ${contract.id}`);
  for (const field of ['originalGeneratedFile', 'selectedVariant', 'masterSha256', 'aspectRatio', 'safeCrop', 'selectionRationale', 'reviewStatus', 'reviewedBy', 'reviewedAt']) if (entry[field] !== selection[field]) throw new Error(`media selection provenance drift: ${contract.id}:${field}`);
  for (const field of ['generationPrompt', 'selectionRubric', 'alt']) if (JSON.stringify(entry[field]) !== JSON.stringify(selection[field])) throw new Error(`media selection provenance drift: ${contract.id}:${field}`);
  if (!Array.isArray(entry.derivatives) || entry.derivatives.length !== MEDIA_WIDTHS.length * 3) throw new Error(`invalid derivative provenance set: ${contract.id}`);
}

async function assertMaster({ entry, selection, mastersDir }) {
  const masterPath = path.join(mastersDir, `${selection.id}.png`);
  const masterBytes = await readFile(masterPath);
  const actual = sha256(masterBytes);
  if (actual !== selection.masterSha256 || actual !== entry.masterSha256) throw new Error(`master SHA-256 mismatch: ${selection.id}`);
}

function findDerivativeEntry(entry, file) {
  const matches = entry.derivatives.filter((candidate) => candidate.file === file);
  if (matches.length !== 1) throw new Error(`missing or duplicate derivative provenance: ${file}`);
  return matches[0];
}

function assertNoPrivatePublicFiles(files) {
  const leak = files.find(({ relative }) => /(?:provenance|prompt|master|\.png$)/i.test(relative));
  if (leak) throw new Error(`private media leaked into public source: ${leak.relative}`);
}

export async function checkMedia({ sourceDir = defaultSourceDir, manifestPath = defaultManifestPath, mastersDir = defaultMastersDir, selectionContract = MEDIA_SELECTION_CONTRACT } = {}) {
  const manifestText = await readFile(manifestPath, 'utf8');
  if (/\/Users\/|\\Users\\|file:\/\//i.test(manifestText)) throw new Error('absolute local path in media provenance');
  const manifest = JSON.parse(manifestText);
  if (!Array.isArray(manifest.assets)) throw new Error('media provenance must contain an assets array');
  const expectedContracts = MEDIA_CONTRACT.filter((entry) => entry.id !== 'social-card');
  const selections = assertSelectionContract(selectionContract);
  if (selections.size !== expectedContracts.length || expectedContracts.some((contract) => !selections.has(contract.id))) throw new Error('selection contract does not match public media IDs');
  if (manifest.assets.length !== expectedContracts.length) throw new Error('missing or extra media provenance asset');
  const entries = new Map();
  for (const entry of manifest.assets) {
    if (entries.has(entry?.id)) throw new Error(`duplicate media provenance: ${entry?.id}`);
    entries.set(entry.id, entry);
  }

  const masterFiles = (await readdir(mastersDir, { withFileTypes: true })).filter((entry) => entry.isFile()).map((entry) => entry.name).sort();
  const expectedMasters = [...selections.keys()].map((id) => `${id}.png`).sort();
  if (JSON.stringify(masterFiles) !== JSON.stringify(expectedMasters)) throw new Error(`private master set mismatch: ${masterFiles.join(', ')}`);

  for (const contract of expectedContracts) {
    const entry = entries.get(contract.id);
    const selection = selections.get(contract.id);
    assertPrivateManifestEntry(entry, contract, selection);
    await assertMaster({ entry, selection, mastersDir });
  }

  const mediaRoots = ['media', 'img', 'meta'];
  const publicFiles = [];
  for (const root of mediaRoots) {
    const absolute = path.join(sourceDir, root);
    try {
      publicFiles.push(...await collectFiles(absolute, root));
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error;
    }
  }
  assertNoPrivatePublicFiles(publicFiles);
  const actualFiles = publicFiles.map(({ relative }) => relative).sort();
  const expectedFiles = [...Object.keys(MEDIA_BUDGETS), ...allowedSupportingMedia].sort();
  if (JSON.stringify(actualFiles) !== JSON.stringify(expectedFiles)) throw new Error(`public media set mismatch: ${actualFiles.join(', ')}`);

  let totalBytes = 0;
  for (const [file, budget] of Object.entries(MEDIA_BUDGETS)) {
    const absolute = path.join(sourceDir, file);
    const bytes = await readFile(absolute);
    const size = (await stat(absolute)).size;
    if (size !== bytes.length) throw new Error(`media size mismatch: ${file}`);
    if (size > budget.maxBytes) throw new Error(`media budget exceeded: ${file}`);
    const extension = path.extname(file);
    if (hasForbiddenMetadata(bytes, extension)) throw new Error(`media metadata leak: ${file}`);
    const dimensions = readImageDimensions(bytes, extension);
    if (!dimensions || dimensions.width !== budget.width || dimensions.height !== budget.height) throw new Error(`media dimensions invalid: ${file}`);
    const derivative = budget.assetId === 'social-card'
      ? manifest.social
      : findDerivativeEntry(entries.get(budget.assetId), file);
    if (!derivative || derivative.file !== file || derivative.bytes !== size || derivative.width !== budget.width || derivative.height !== budget.height || derivative.sha256 !== sha256(bytes)) throw new Error(`media provenance linkage mismatch: ${file}`);
    if (budget.assetId === 'social-card' && (derivative.sourceAssetId !== 'home-hero' || derivative.containsEmbeddedText !== false)) throw new Error('invalid social-card provenance');
    totalBytes += size;
  }

  const provenanceDerivativeFiles = manifest.assets.flatMap((entry) => entry.derivatives.map((derivative) => derivative.file)).sort();
  const expectedDerivativeFiles = Object.keys(MEDIA_BUDGETS).filter((file) => file.startsWith('media/')).sort();
  if (JSON.stringify(provenanceDerivativeFiles) !== JSON.stringify(expectedDerivativeFiles)) throw new Error('extra or missing derivative provenance');
  return { checked: Object.keys(MEDIA_BUDGETS).length, assets: expectedContracts.length, bytes: totalBytes };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const result = await checkMedia();
  console.log(`Checked ${result.checked} derivatives for ${result.assets} landing media assets (${result.bytes} bytes)`);
}
