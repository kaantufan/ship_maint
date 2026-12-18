import path from 'node:path';

export const PUBLIC_ARTIFACT_EXTENSIONS = Object.freeze(new Set([
  '.html', '.css', '.js', '.avif', '.webp', '.jpg', '.png', '.svg',
  '.woff2', '.ico', '.webmanifest', '.xml', '.txt',
]));

const PUBLIC_TEXT_EXTENSIONS = new Set([
  '.html', '.css', '.js', '.svg', '.webmanifest', '.xml', '.txt',
]);
// Extra public types, allowed only for files the opening-experience manifest pins by sha256 (scripts/landing/experience.mjs).
const PINNED_ONLY_EXTENSIONS = new Set(['.hdr']);
const AUTHORING_EXTENSIONS = new Set([...PUBLIC_ARTIFACT_EXTENSIONS, '.mjs', '.json']);
const AUTHORING_TEXT_EXTENSIONS = new Set([...PUBLIC_TEXT_EXTENSIONS, '.mjs', '.json']);
const PRIVATE_PUBLIC_SOURCE_FILES = new Set();
const APPROVED_PUBLIC_DOT_PATHS = new Set(['.well-known/security.txt']);
const BINARY_EXTENSIONS = new Set(['.avif', '.webp', '.jpg', '.png', '.woff2', '.ico']);
const SOURCE_BINARY_PATTERNS = Object.freeze([
  /(?:^|\/)img\/(?:hero|manifesto|end-frame)\.jpg$/,
  /(?:^|\/)img\/roles\/(?:product-engineering|product-strategy)\.jpg$/,
  /(?:^|\/)img\/sectors\/denizcilik\.jpg$/,
  /(?:^|\/)fonts\/neryth-(?:display|mono|sans)-latin-ext\.woff2$/,
]);
const PUBLIC_BINARY_PATTERNS = Object.freeze([
  /^assets\/(?:hero|manifesto|end-frame|product-engineering|product-strategy|denizcilik)\.[a-f0-9]{10}\.jpg$/,
  /^assets\/neryth-(?:display|mono|sans)-latin-ext\.[a-f0-9]{10}\.woff2$/,
  /^assets\/favicon-(?:192|512)\.[a-f0-9]{10}\.png$/,
  /^assets\/favicon\.[a-f0-9]{10}\.ico$/,
  /^favicon\.ico$/,
]);

function normalizedPath(file) {
  if (typeof file !== 'string') throw new TypeError('Landing artifact path must be a string');
  const normalized = file.replaceAll('\\', '/');
  if (!normalized || normalized.startsWith('/') || normalized.split('/').includes('..')) {
    throw new Error(`Invalid landing artifact path: ${file}`);
  }
  return normalized;
}

function assertNoDotfile(normalized) {
  if (normalized.split('/').some((segment) => segment.startsWith('.'))
    && !APPROVED_PUBLIC_DOT_PATHS.has(normalized)) {
    throw new Error(`Forbidden landing dotfile: ${normalized}`);
  }
}

export function isApprovedPublicDotDirectory(file) {
  return normalizedPath(file) === '.well-known';
}

function assertApprovedBinary(normalized, patterns, context) {
  const extension = path.posix.extname(normalized).toLowerCase();
  if (!BINARY_EXTENSIONS.has(extension)) return;
  if (!patterns.some((pattern) => pattern.test(normalized))) {
    throw new Error(`Forbidden landing ${context} binary path: ${normalized}`);
  }
}

export function assertPublicArtifactPath(file, { pinned = false } = {}) {
  const normalized = normalizedPath(file);
  assertNoDotfile(normalized);
  const extension = path.posix.extname(normalized).toLowerCase();
  if (!PUBLIC_ARTIFACT_EXTENSIONS.has(extension) && !(pinned && PINNED_ONLY_EXTENSIONS.has(extension))) {
    throw new Error(`forbidden extension: public artifact ${normalized}`);
  }
  // A pinned file's bytes are fixed by its sha256, so the name patterns for approved binaries do not apply to it.
  if (!pinned) assertApprovedBinary(normalized, PUBLIC_BINARY_PATTERNS, 'public');
  return normalized;
}

export function assertPublicSourceAssetPath(file) {
  const normalized = normalizedPath(file);
  if (PRIVATE_PUBLIC_SOURCE_FILES.has(normalized)) {
    return Object.freeze({ path: normalized, private: true });
  }
  assertNoDotfile(normalized);
  const extension = path.posix.extname(normalized).toLowerCase();
  if (!PUBLIC_ARTIFACT_EXTENSIONS.has(extension)) {
    throw new Error(`Forbidden landing source extension: ${normalized}`);
  }
  assertApprovedBinary(normalized, SOURCE_BINARY_PATTERNS, 'source');
  return Object.freeze({ path: normalized, private: false });
}

export function assertAuditableSourcePath(file) {
  const normalized = normalizedPath(file);
  assertNoDotfile(normalized);
  const extension = path.posix.extname(normalized).toLowerCase();
  if (!AUTHORING_EXTENSIONS.has(extension)) {
    throw new Error(`Forbidden landing source extension: ${normalized}`);
  }
  assertApprovedBinary(normalized, SOURCE_BINARY_PATTERNS, 'source');
  return normalized;
}

export function isPublicTextArtifact(file) {
  const normalized = normalizedPath(file);
  return PUBLIC_TEXT_EXTENSIONS.has(path.posix.extname(normalized).toLowerCase());
}

export function isSourceTextArtifact(file) {
  const normalized = normalizedPath(file);
  return AUTHORING_TEXT_EXTENSIONS.has(path.posix.extname(normalized).toLowerCase());
}
