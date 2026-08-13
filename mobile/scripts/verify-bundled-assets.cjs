#!/usr/bin/env node

'use strict';

const { createHash } = require('node:crypto');
const {
  lstatSync,
  readFileSync,
  readdirSync,
  realpathSync,
} = require('node:fs');
const { dirname, extname, isAbsolute, join, relative, resolve, sep } = require('node:path');
const { TextDecoder } = require('node:util');

const MANIFEST_RELATIVE_PATH = 'scripts/bundled-assets.manifest.json';
const ASSET_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg', '.ttf', '.otf', '.mp3', '.mp4', '.pdf']);
const SOURCE_EXTENSIONS = new Set(['.js', '.jsx', '.ts', '.tsx', '.cjs', '.mjs']);
const MAX_ASSET_BYTES = 50 * 1024 * 1024;
const MAX_SVG_BYTES = 1024 * 1024;

function fail(path, rule) {
  throw new Error(`ASSET_GUARD: ${path}: ${rule}`);
}

function exactKeys(value, keys, path) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) fail(path, 'must be an object');
  const actual = Object.keys(value).sort();
  const expected = [...keys].sort();
  if (actual.length !== expected.length || actual.some((key, index) => key !== expected[index])) fail(path, 'contains missing or unknown fields');
}

function canonicalRelative(root, candidate, label) {
  if (typeof candidate !== 'string' || candidate.length === 0 || candidate.includes('\0') || isAbsolute(candidate)) fail(label, 'path must be a nonempty relative path');
  const absolute = resolve(root, candidate);
  const relativePath = relative(root, absolute).split(sep).join('/');
  if (relativePath === '..' || relativePath.startsWith('../') || relativePath === '') fail(label, 'path escapes the mobile root');
  if (relativePath !== candidate.replace(/^\.\//u, '')) fail(label, 'path must use canonical forward-slash form');
  return { absolute, relativePath };
}

function walkRegularFiles(root, directory, files = []) {
  const state = lstatSync(directory);
  if (state.isSymbolicLink()) fail(relative(root, directory), 'symlinks are forbidden');
  if (!state.isDirectory()) fail(relative(root, directory), 'expected a directory');
  for (const entry of readdirSync(directory, { withFileTypes: true }).sort((left, right) => left.name.localeCompare(right.name))) {
    const path = join(directory, entry.name);
    const child = lstatSync(path);
    const display = relative(root, path).split(sep).join('/');
    if (child.isSymbolicLink()) fail(display, 'symlinks are forbidden');
    if (child.isDirectory()) walkRegularFiles(root, path, files);
    else if (child.isFile()) files.push(path);
    else fail(display, 'only regular files and directories are allowed');
  }
  return files;
}

function startsWith(buffer, bytes, offset = 0) {
  return bytes.every((byte, index) => buffer[offset + index] === byte);
}

function assertNoDisabledMagic(buffer, path) {
  if (startsWith(buffer, [0x69, 0x63, 0x6e, 0x73])) fail(path, 'ICNS magic is forbidden even under an allowlisted extension');
  if (startsWith(buffer, [0xff, 0x0a])) fail(path, 'JXL stream magic is forbidden even under an allowlisted extension');
  if (startsWith(buffer, [0x00, 0x00, 0x00, 0x0c, 0x4a, 0x58, 0x4c, 0x20, 0x0d, 0x0a, 0x87, 0x0a])) fail(path, 'JXL container magic is forbidden even under an allowlisted extension');
  if (buffer.length >= 12 && buffer.toString('ascii', 4, 8) === 'ftyp') {
    const brand = buffer.toString('ascii', 8, 12);
    if (new Set(['mif1', 'heic', 'heix', 'hevc', 'hevx', 'jxl ']).has(brand)) fail(path, `forbidden ISO-BMFF ${brand.trim()} brand`);
  }
}

function verifyMagic(extension, buffer, path) {
  assertNoDisabledMagic(buffer, path);
  if (buffer.length === 0) fail(path, 'empty assets are forbidden');
  if (buffer.length > MAX_ASSET_BYTES) fail(path, 'asset exceeds the 50 MiB bound');
  if (extension === '.png' && !startsWith(buffer, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) fail(path, 'PNG extension does not match PNG magic');
  if (['.jpg', '.jpeg'].includes(extension) && !startsWith(buffer, [0xff, 0xd8, 0xff])) fail(path, 'JPEG extension does not match JPEG magic');
  if (extension === '.gif' && !['GIF87a', 'GIF89a'].includes(buffer.toString('ascii', 0, 6))) fail(path, 'GIF extension does not match GIF magic');
  if (extension === '.webp' && !(buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WEBP')) fail(path, 'WebP extension does not match RIFF/WEBP magic');
  if (extension === '.svg') {
    if (buffer.length > MAX_SVG_BYTES) fail(path, 'SVG exceeds the 1 MiB bound');
    let text;
    try { text = new TextDecoder('utf-8', { fatal: true }).decode(buffer); } catch { fail(path, 'SVG must be valid UTF-8'); }
    if (!/^\uFEFF?\s*(?:<\?xml[^>]*>\s*)?<svg\b/iu.test(text)) fail(path, 'SVG extension does not contain a leading SVG document');
  }
  if (extension === '.ttf' && !startsWith(buffer, [0x00, 0x01, 0x00, 0x00])) fail(path, 'TTF extension does not match TrueType magic');
  if (extension === '.otf' && buffer.toString('ascii', 0, 4) !== 'OTTO') fail(path, 'OTF extension does not match OpenType magic');
  if (extension === '.mp3' && !(buffer.toString('ascii', 0, 3) === 'ID3' || (buffer[0] === 0xff && (buffer[1] & 0xe0) === 0xe0))) fail(path, 'MP3 extension does not match MPEG audio magic');
  if (extension === '.mp4' && !(buffer.length >= 12 && buffer.toString('ascii', 4, 8) === 'ftyp')) fail(path, 'MP4 extension does not match ISO-BMFF magic');
  if (extension === '.pdf' && buffer.toString('ascii', 0, 5) !== '%PDF-') fail(path, 'PDF extension does not match PDF magic');
}

function configuredAssetPaths(root) {
  const app = JSON.parse(readFileSync(join(root, 'app.json'), 'utf8'));
  const paths = new Set();
  const visit = (value) => {
    if (typeof value === 'string' && value.startsWith('./assets/')) paths.add(value.slice(2));
    else if (Array.isArray(value)) value.forEach(visit);
    else if (value && typeof value === 'object') Object.values(value).forEach(visit);
  };
  visit(app);
  return paths;
}

function staticallyReferencedAssets(root) {
  const paths = new Set();
  for (const directoryName of ['src', 'plugins']) {
    const directory = join(root, directoryName);
    for (const file of walkRegularFiles(root, directory)) {
      if (!SOURCE_EXTENSIONS.has(extname(file).toLowerCase())) continue;
      const source = readFileSync(file, 'utf8');
      const matcher = /(?:require\(\s*|from\s+|import\s+)(?:[^'"\n]*?from\s+)?['"]([^'"]+\.(?:png|jpe?g|gif|webp|svg|ttf|otf|mp3|mp4|pdf))['"]/giu;
      for (const match of source.matchAll(matcher)) {
        if (!match[1].startsWith('.')) fail(relative(root, file), `asset import ${match[1]} must be repository-relative and manifest-bound`);
        paths.add(canonicalRelative(root, relative(root, resolve(dirname(file), match[1])).split(sep).join('/'), relative(root, file)).relativePath);
      }
    }
  }
  return paths;
}

function verifyBundledAssets(root = resolve(__dirname, '..'), options = {}) {
  const mobileRoot = realpathSync(root);
  const manifestPath = options.manifestPath ? resolve(options.manifestPath) : join(mobileRoot, MANIFEST_RELATIVE_PATH);
  const manifestState = lstatSync(manifestPath);
  if (!manifestState.isFile() || manifestState.isSymbolicLink()) fail(relative(mobileRoot, manifestPath), 'manifest must be a regular non-symlink file');
  const manifestRaw = readFileSync(manifestPath);
  const manifest = JSON.parse(manifestRaw.toString('utf8'));
  exactKeys(manifest, ['schemaVersion', 'assets'], 'asset manifest');
  if (manifest.schemaVersion !== 1 || !Array.isArray(manifest.assets) || manifest.assets.length === 0) fail('asset manifest', 'schemaVersion 1 requires a nonempty assets array');

  const manifestEntries = new Map();
  for (const [index, entry] of manifest.assets.entries()) {
    exactKeys(entry, ['path', 'sha256', 'usage'], `asset manifest entry ${index}`);
    const { relativePath } = canonicalRelative(mobileRoot, entry.path, `asset manifest entry ${index}`);
    if (!relativePath.startsWith('assets/')) fail(relativePath, 'manifest assets must remain under assets/');
    if (manifestEntries.has(relativePath)) fail(relativePath, 'manifest paths must be unique');
    if (!/^[0-9a-f]{64}$/u.test(entry.sha256)) fail(relativePath, 'manifest SHA-256 is invalid');
    if (!['app-config', 'source-only', 'static-import'].includes(entry.usage)) fail(relativePath, 'manifest usage is invalid');
    manifestEntries.set(relativePath, entry);
  }

  const discovered = walkRegularFiles(mobileRoot, join(mobileRoot, 'assets'))
    .map((path) => relative(mobileRoot, path).split(sep).join('/'));
  for (const path of discovered) if (!manifestEntries.has(path)) fail(path, 'asset exists outside the reviewed manifest');
  for (const path of manifestEntries.keys()) if (!discovered.includes(path)) fail(path, 'manifest entry is missing from the asset tree');

  const configured = configuredAssetPaths(mobileRoot);
  const staticallyReferenced = staticallyReferencedAssets(mobileRoot);
  for (const path of configured) if (manifestEntries.get(path)?.usage !== 'app-config') fail(path, 'app-config asset must have app-config usage');
  for (const [path, entry] of manifestEntries) if (entry.usage === 'app-config' && !configured.has(path)) fail(path, 'app-config manifest entry is not referenced by app.json');
  for (const path of staticallyReferenced) if (manifestEntries.get(path)?.usage !== 'static-import') fail(path, 'static asset import must have static-import usage');
  for (const [path, entry] of manifestEntries) if (entry.usage === 'static-import' && !staticallyReferenced.has(path)) fail(path, 'static-import manifest entry is not referenced by source');

  for (const [path, entry] of manifestEntries) {
    const { absolute } = canonicalRelative(mobileRoot, path, path);
    const state = lstatSync(absolute);
    if (!state.isFile() || state.isSymbolicLink()) fail(path, 'asset must be a regular non-symlink file');
    const extension = extname(path).toLowerCase();
    if (!ASSET_EXTENSIONS.has(extension)) fail(path, 'extension is not allowlisted for Metro');
    const buffer = readFileSync(absolute);
    verifyMagic(extension, buffer, path);
    const digest = createHash('sha256').update(buffer).digest('hex');
    if (digest !== entry.sha256) fail(path, 'SHA-256 differs from the reviewed manifest');
  }
  return Object.freeze({
    assets: manifestEntries.size,
    appConfigAssets: configured.size,
    staticImports: staticallyReferenced.size,
    manifestSha256: createHash('sha256').update(manifestRaw).digest('hex'),
  });
}

if (require.main === module) {
  const result = verifyBundledAssets();
  process.stdout.write(`PASS: ${result.assets} manifest-bound assets; ${result.appConfigAssets} app-config; ${result.staticImports} static imports; manifest ${result.manifestSha256}\n`);
}

module.exports = { verifyBundledAssets, verifyMagic };
