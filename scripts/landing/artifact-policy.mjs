import path from 'node:path';

export const GENERATED_MARKER = '.generated-by-neryth-landing';

export const PUBLIC_ARTIFACT_EXTENSIONS = Object.freeze(new Set([
  '.html', '.css', '.js', '.avif', '.webp', '.jpg', '.png', '.svg',
  '.woff2', '.ico', '.webmanifest', '.xml', '.txt',
]));

const PUBLIC_TEXT_EXTENSIONS = new Set([
  '.html', '.css', '.js', '.svg', '.webmanifest', '.xml', '.txt',
]);
const AUTHORING_EXTENSIONS = new Set([...PUBLIC_ARTIFACT_EXTENSIONS, '.mjs', '.json']);
const AUTHORING_TEXT_EXTENSIONS = new Set([...PUBLIC_TEXT_EXTENSIONS, '.mjs', '.json']);
const PRIVATE_PUBLIC_SOURCE_FILES = new Set(['js/package.json']);
const BINARY_EXTENSIONS = new Set(['.avif', '.webp', '.jpg', '.png', '.woff2', '.ico']);
const MEDIA_IDS = [
  'home-hero', 'product-field', 'sector-default', 'sector-maritime', 'sector-aviation',
  'sector-manufacturing', 'sector-facility', 'sector-transportation', 'sector-energy',
  'sector-telecommunications', 'sector-agriculture', 'sector-construction', 'sector-water',
];
const MEDIA_ID_PATTERN = MEDIA_IDS.join('|');
const SOURCE_BINARY_PATTERNS = Object.freeze([
  new RegExp(`(?:^|/)media/(?:${MEDIA_ID_PATTERN})-(?:480|768|1200|1500)\\.(?:avif|webp|jpg)$`),
  /(?:^|\/)meta\/social-card\.jpg$/,
  /(?:^|\/)fonts\/neryth-(?:display|mono|sans)-latin-ext\.woff2$/,
]);
const PUBLIC_BINARY_PATTERNS = Object.freeze([
  new RegExp(`^assets/(?:${MEDIA_ID_PATTERN})-(?:480|768|1200|1500)\\.[a-f0-9]{10}\\.(?:avif|webp|jpg)$`),
  /^assets\/social-card\.[a-f0-9]{10}\.jpg$/,
  /^assets\/neryth-(?:display|mono|sans)-latin-ext\.[a-f0-9]{10}\.woff2$/,
  /^favicon-(?:192|512)\.png$/,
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
  if (normalized.split('/').some((segment) => segment.startsWith('.'))) {
    throw new Error(`Forbidden landing dotfile: ${normalized}`);
  }
}

function assertApprovedBinary(normalized, patterns, context) {
  const extension = path.posix.extname(normalized).toLowerCase();
  if (!BINARY_EXTENSIONS.has(extension)) return;
  if (!patterns.some((pattern) => pattern.test(normalized))) {
    throw new Error(`Forbidden landing ${context} binary path: ${normalized}`);
  }
}

export function assertPublicArtifactPath(file) {
  const normalized = normalizedPath(file);
  if (normalized === GENERATED_MARKER) return normalized;
  assertNoDotfile(normalized);
  const extension = path.posix.extname(normalized).toLowerCase();
  if (!PUBLIC_ARTIFACT_EXTENSIONS.has(extension)) {
    throw new Error(`forbidden extension: public artifact ${normalized}`);
  }
  assertApprovedBinary(normalized, PUBLIC_BINARY_PATTERNS, 'public');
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
  return normalized === GENERATED_MARKER || PUBLIC_TEXT_EXTENSIONS.has(path.posix.extname(normalized).toLowerCase());
}

export function isSourceTextArtifact(file) {
  const normalized = normalizedPath(file);
  return AUTHORING_TEXT_EXTENSIONS.has(path.posix.extname(normalized).toLowerCase());
}
