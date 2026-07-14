import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import sharp from '../../frontend/node_modules/sharp/lib/index.js';
import { MEDIA_SELECTION_CONTRACT } from './private-media/media-selection-contract.mjs';

const landingRoot = path.dirname(fileURLToPath(import.meta.url));
const mastersDir = path.join(landingRoot, 'private-media/masters');
const committedProvenancePath = path.join(landingRoot, 'private-media/media-provenance.json');
const committedOutputDir = path.join(landingRoot, 'public-src/media');
const committedSocialOutput = path.join(landingRoot, 'public-src/meta/social-card.jpg');
const widths = Object.freeze([480, 768, 1200, 1500]);
const formats = Object.freeze(['avif', 'webp', 'jpg']);

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function dimensionsFor(asset, width) {
  return asset.aspectRatio === '16:9'
    ? { width, height: Math.round(width * 9 / 16) }
    : { width, height: Math.round(width * 3 / 4) };
}

function derivativeFile(id, width, format) {
  return `${id}-${width}.${format}`;
}

async function encodeDerivative({ masterPath, outputPath, width, height, format }) {
  let pipeline = sharp(masterPath, { failOn: 'warning' })
    .rotate()
    .resize(width, height, { fit: 'cover', position: 'centre', kernel: sharp.kernel.lanczos3 })
    .removeAlpha();

  if (format === 'avif') pipeline = pipeline.avif({ quality: 40, effort: 6, chromaSubsampling: '4:2:0' });
  else if (format === 'webp') pipeline = pipeline.webp({ quality: 56, effort: 6, smartSubsample: true });
  else pipeline = pipeline.jpeg({ quality: 58, chromaSubsampling: '4:2:0', progressive: true, optimiseCoding: true });

  await pipeline.toFile(outputPath);
}

async function assertExactMasters() {
  const files = (await readdir(mastersDir, { withFileTypes: true }))
    .filter((entry) => entry.isFile())
    .map((entry) => entry.name)
    .sort();
  const expected = MEDIA_SELECTION_CONTRACT.map((asset) => `${asset.id}.png`).sort();
  if (JSON.stringify(files) !== JSON.stringify(expected)) throw new Error(`Private media master set mismatch: ${files.join(', ')}`);
}

async function collectRelativeFiles(root, prefix = '') {
  const entries = await readdir(root, { withFileTypes: true });
  const files = [];
  for (const entry of entries.sort((left, right) => left.name.localeCompare(right.name))) {
    const relative = path.posix.join(prefix, entry.name);
    const absolute = path.join(root, entry.name);
    if (entry.isDirectory()) files.push(...await collectRelativeFiles(absolute, relative));
    else if (entry.isFile()) files.push(relative);
    else throw new Error(`Unsupported generated media entry: ${relative}`);
  }
  return files;
}

export async function generateMedia({
  outputDir = committedOutputDir,
  socialOutput = committedSocialOutput,
  provenancePath = committedProvenancePath,
} = {}) {
  await assertExactMasters();
  await rm(outputDir, { recursive: true, force: true });
  await mkdir(outputDir, { recursive: true });
  await mkdir(path.dirname(socialOutput), { recursive: true });
  await mkdir(path.dirname(provenancePath), { recursive: true });

  const manifestAssets = [];
  for (const asset of MEDIA_SELECTION_CONTRACT) {
    const masterPath = path.join(mastersDir, `${asset.id}.png`);
    const masterBytes = await readFile(masterPath);
    const masterSha256 = sha256(masterBytes);
    if (masterSha256 !== asset.masterSha256) throw new Error(`Selection contract master SHA-256 mismatch: ${asset.id}`);
    const derivatives = [];
    for (const width of widths) {
      const dimensions = dimensionsFor(asset, width);
      for (const format of formats) {
        const file = derivativeFile(asset.id, width, format);
        const outputPath = path.join(outputDir, file);
        await encodeDerivative({ masterPath, outputPath, ...dimensions, format });
        const bytes = await readFile(outputPath);
        derivatives.push({ file: `media/${file}`, format: format === 'jpg' ? 'jpeg' : format, ...dimensions, bytes: bytes.length, sha256: sha256(bytes) });
      }
    }

    manifestAssets.push({
      id: asset.id,
      source: 'openai-imagegen',
      kind: 'ai-representative',
      originalGeneratedFile: asset.originalGeneratedFile,
      generationPrompt: asset.generationPrompt,
      selectedVariant: asset.selectedVariant,
      selectionRationale: asset.selectionRationale,
      selectionRubric: asset.selectionRubric,
      alt: asset.alt,
      aspectRatio: asset.aspectRatio,
      safeCrop: asset.safeCrop,
      masterSha256,
      containsCustomerData: false,
      containsEmbeddedText: false,
      reviewStatus: asset.reviewStatus,
      reviewedBy: asset.reviewedBy,
      reviewedAt: asset.reviewedAt,
      derivatives,
    });
  }

  const socialMaster = path.join(mastersDir, 'home-hero.png');
  await sharp(socialMaster, { failOn: 'warning' })
    .rotate()
    .resize(1200, 630, { fit: 'cover', position: 'centre', kernel: sharp.kernel.lanczos3 })
    .removeAlpha()
    .jpeg({ quality: 58, chromaSubsampling: '4:2:0', progressive: true, optimiseCoding: true })
    .toFile(socialOutput);
  const socialBytes = await readFile(socialOutput);
  const social = { id: 'social-card', sourceAssetId: 'home-hero', file: 'meta/social-card.jpg', format: 'jpeg', width: 1200, height: 630, bytes: socialBytes.length, sha256: sha256(socialBytes), containsEmbeddedText: false };
  const manifest = { schemaVersion: 2, generatedBy: 'scripts/landing/generate-media.mjs', derivativeWidths: widths, assets: manifestAssets, social };
  await writeFile(provenancePath, `${JSON.stringify(manifest, null, 2)}\n`);

  return {
    assets: manifestAssets.length,
    derivatives: manifestAssets.reduce((total, asset) => total + asset.derivatives.length, 0),
    bytes: (await Promise.all((await readdir(outputDir)).map(async (file) => (await stat(path.join(outputDir, file))).size))).reduce((sum, size) => sum + size, 0) + socialBytes.length,
  };
}

async function assertByteIdentical(expectedPath, actualPath, label) {
  const [expected, actual] = await Promise.all([readFile(expectedPath), readFile(actualPath)]);
  if (!expected.equals(actual)) throw new Error(`Generated media verification mismatch: ${label}`);
}

export async function verifyGeneratedMedia() {
  const verifyRoot = await mkdtemp(path.join(tmpdir(), 'neryth-media-verify-'));
  const outputDir = path.join(verifyRoot, 'public-src/media');
  const socialOutput = path.join(verifyRoot, 'public-src/meta/social-card.jpg');
  const provenancePath = path.join(verifyRoot, 'private-media/media-provenance.json');
  try {
    const result = await generateMedia({ outputDir, socialOutput, provenancePath });
    const [expectedFiles, actualFiles] = await Promise.all([collectRelativeFiles(committedOutputDir), collectRelativeFiles(outputDir)]);
    if (JSON.stringify(expectedFiles) !== JSON.stringify(actualFiles)) throw new Error('Generated media verification file set mismatch');
    for (const file of expectedFiles) await assertByteIdentical(path.join(committedOutputDir, file), path.join(outputDir, file), `media/${file}`);
    await assertByteIdentical(committedSocialOutput, socialOutput, 'meta/social-card.jpg');
    await assertByteIdentical(committedProvenancePath, provenancePath, 'private-media/media-provenance.json');
    return result;
  } finally {
    await rm(verifyRoot, { recursive: true, force: true });
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const verify = process.argv.includes('--verify');
  const result = verify ? await verifyGeneratedMedia() : await generateMedia();
  console.log(`${verify ? 'Verified' : 'Generated'} ${result.derivatives} derivatives for ${result.assets} landing media assets (${result.bytes} bytes)`);
}
