#!/usr/bin/env node
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath, pathToFileURL } from 'node:url';

const scriptDirectory = path.dirname(fileURLToPath(import.meta.url));
const manifestPath = path.join(scriptDirectory, 'android-build-template-provenance.json');
const SHA256 = /^[0-9a-f]{64}$/;
const MAX_TARBALL_BYTES = 4 * 1024 * 1024;
const MAX_ARCHIVE_BYTES = 16 * 1024 * 1024;
const MAX_ENTRY_BYTES = 128 * 1024;

function sha256(bytes) {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

function exactKeys(value, keys, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || JSON.stringify(Object.keys(value).sort()) !== JSON.stringify([...keys].sort())) {
    throw new Error(`Android build provenance ${label} shape is invalid`);
  }
}

function readBoundedFile(file, maximumBytes) {
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size <= 0 || stat.size > maximumBytes) {
    throw new Error(`Android build provenance file is unsafe: ${file}`);
  }
  const bytes = fs.readFileSync(file);
  if (bytes.length !== stat.size) {
    throw new Error(`Android build provenance file changed while reading: ${file}`);
  }
  return bytes;
}

function parseOctal(field, label) {
  const text = field.toString('ascii').replace(/\0.*$/s, '').trim();
  if (!/^[0-7]+$/.test(text)) throw new Error(`Android build provenance tar ${label} is invalid`);
  const value = Number.parseInt(text, 8);
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new Error(`Android build provenance tar ${label} is out of range`);
  }
  return value;
}

function tarString(field) {
  const terminator = field.indexOf(0);
  return field.subarray(0, terminator === -1 ? field.length : terminator).toString('utf8');
}

function extractExactTarEntry(tarball, expectedEntry) {
  let archive;
  try {
    archive = zlib.gunzipSync(tarball, { maxOutputLength: MAX_ARCHIVE_BYTES });
  } catch (error) {
    throw new Error('Android build provenance Expo template archive is invalid', { cause: error });
  }
  const matches = [];
  let offset = 0;
  while (offset + 512 <= archive.length) {
    const header = archive.subarray(offset, offset + 512);
    if (header.every((byte) => byte === 0)) break;
    const name = tarString(header.subarray(0, 100));
    const prefix = tarString(header.subarray(345, 500));
    const entry = prefix ? `${prefix}/${name}` : name;
    const size = parseOctal(header.subarray(124, 136), 'entry size');
    const dataOffset = offset + 512;
    const nextOffset = dataOffset + (Math.ceil(size / 512) * 512);
    if (nextOffset > archive.length) {
      throw new Error('Android build provenance Expo template archive is truncated');
    }
    if (entry === expectedEntry) {
      const type = header[156];
      if (type !== 0 && type !== '0'.charCodeAt(0)) {
        throw new Error('Android build provenance template entry is not a regular file');
      }
      if (size <= 0 || size > MAX_ENTRY_BYTES) {
        throw new Error('Android build provenance template entry size is unsafe');
      }
      matches.push(Buffer.from(archive.subarray(dataOffset, dataOffset + size)));
    }
    offset = nextOffset;
  }
  if (matches.length !== 1) {
    throw new Error('Android build provenance template entry is not unique');
  }
  return matches[0];
}

function countOccurrences(value, needle) {
  let count = 0;
  let offset = 0;
  while (true) {
    const found = value.indexOf(needle, offset);
    if (found === -1) return count;
    count += 1;
    offset = found + needle.length;
  }
}

function loadManifest() {
  const bytes = readBoundedFile(manifestPath, 64 * 1024);
  const manifest = JSON.parse(bytes.toString('utf8'));
  exactKeys(manifest, ['schemaVersion', 'expo', 'cng', 'patch'], 'manifest');
  if (manifest.schemaVersion !== 1) throw new Error('Android build provenance schema is unsupported');
  exactKeys(manifest.expo, ['version', 'resolved', 'integrity', 'templateTarball'], 'Expo record');
  exactKeys(
    manifest.expo.templateTarball,
    ['relativePath', 'sha256', 'entry', 'entryBytes', 'entrySha256'],
    'template tarball record',
  );
  exactKeys(
    manifest.cng,
    ['command', 'environment', 'inputs', 'transformations', 'output'],
    'CNG record',
  );
  exactKeys(manifest.cng.environment, ['EXPO_NO_GIT_STATUS'], 'CNG environment');
  exactKeys(manifest.cng.output, ['bytes', 'sha256', 'reactOffset', 'openingBraceOffset'], 'CNG output');
  exactKeys(
    manifest.patch,
    ['insertAfter', 'bytesUtf8', 'bytes', 'marker', 'markerOffset', 'outputBytes', 'outputSha256'],
    'patch record',
  );
  for (const digest of [
    manifest.expo.templateTarball.sha256,
    manifest.expo.templateTarball.entrySha256,
    manifest.cng.output.sha256,
    manifest.patch.outputSha256,
    ...manifest.cng.inputs.map((input) => input.sha256),
  ]) {
    if (!SHA256.test(digest)) throw new Error('Android build provenance digest is invalid');
  }
  return manifest;
}

export function deriveAndroidBuildTemplate(repositoryRoot) {
  if (!path.isAbsolute(repositoryRoot) || fs.realpathSync(repositoryRoot) !== repositoryRoot) {
    throw new Error('Android build provenance repository root is not exact');
  }
  const manifest = loadManifest();
  if (JSON.stringify(manifest.cng.command) !== JSON.stringify([
    'npx', 'expo', 'prebuild', '--clean', '--platform', 'android', '--no-install',
  ]) || manifest.cng.environment.EXPO_NO_GIT_STATUS !== '1') {
    throw new Error('Android build provenance CNG invocation drifted');
  }

  const inputPaths = new Set();
  for (const input of manifest.cng.inputs) {
    exactKeys(input, ['relativePath', 'sha256'], 'CNG input');
    if (path.isAbsolute(input.relativePath)
      || input.relativePath.includes('..')
      || inputPaths.has(input.relativePath)) {
      throw new Error('Android build provenance CNG input path is unsafe or duplicated');
    }
    inputPaths.add(input.relativePath);
    const bytes = readBoundedFile(path.join(repositoryRoot, input.relativePath), 4 * 1024 * 1024);
    if (sha256(bytes) !== input.sha256) {
      throw new Error(`Android build provenance CNG input drifted: ${input.relativePath}`);
    }
  }

  const lock = JSON.parse(readBoundedFile(
    path.join(repositoryRoot, 'mobile/package-lock.json'),
    4 * 1024 * 1024,
  ).toString('utf8'));
  const expo = lock?.packages?.['node_modules/expo'];
  if (!expo || expo.version !== manifest.expo.version
    || expo.resolved !== manifest.expo.resolved
    || expo.integrity !== manifest.expo.integrity) {
    throw new Error('Android build provenance locked Expo package drifted');
  }

  const template = manifest.expo.templateTarball;
  if (path.isAbsolute(template.relativePath) || template.relativePath.includes('..')) {
    throw new Error('Android build provenance template tarball path is unsafe');
  }
  const tarball = readBoundedFile(path.join(repositoryRoot, template.relativePath), MAX_TARBALL_BYTES);
  if (sha256(tarball) !== template.sha256) {
    throw new Error('Android build provenance Expo template tarball drifted');
  }
  const entry = extractExactTarEntry(tarball, template.entry);
  if (entry.length !== template.entryBytes || sha256(entry) !== template.entrySha256) {
    throw new Error('Android build provenance Expo template entry drifted');
  }

  let generated = entry.toString('utf8');
  for (const transformation of manifest.cng.transformations) {
    exactKeys(transformation, ['from', 'to', 'occurrences'], 'CNG transformation');
    if (typeof transformation.from !== 'string' || transformation.from.length === 0
      || typeof transformation.to !== 'string'
      || transformation.occurrences !== 1
      || countOccurrences(generated, transformation.from) !== transformation.occurrences
      || countOccurrences(generated, transformation.to) !== 0) {
      throw new Error('Android build provenance CNG transformation is not exact');
    }
    generated = generated.replace(transformation.from, transformation.to);
  }
  const unmodified = Buffer.from(generated, 'utf8');
  const opening = Buffer.from(manifest.patch.insertAfter, 'utf8');
  const reactOffset = unmodified.indexOf(opening);
  if (unmodified.length !== manifest.cng.output.bytes
    || sha256(unmodified) !== manifest.cng.output.sha256
    || reactOffset !== manifest.cng.output.reactOffset
    || unmodified.indexOf(opening, reactOffset + 1) !== -1
    || reactOffset + opening.length - 1 !== manifest.cng.output.openingBraceOffset) {
    throw new Error('Android build provenance derived CNG output drifted');
  }

  const patchBytes = Buffer.from(manifest.patch.bytesUtf8, 'utf8');
  if (patchBytes.length !== manifest.patch.bytes
    || manifest.patch.bytesUtf8 !== `\n    ${manifest.patch.marker}`) {
    throw new Error('Android build provenance patch bytes drifted');
  }
  const insertionOffset = manifest.cng.output.openingBraceOffset + 1;
  const patched = Buffer.concat([
    unmodified.subarray(0, insertionOffset),
    patchBytes,
    unmodified.subarray(insertionOffset),
  ]);
  if (patched.length !== manifest.patch.outputBytes
    || sha256(patched) !== manifest.patch.outputSha256
    || patched.indexOf(Buffer.from(manifest.patch.marker, 'utf8')) !== manifest.patch.markerOffset) {
    throw new Error('Android build provenance derived patched output drifted');
  }
  return { manifest, entry, unmodified, patched };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const repositoryRoot = process.argv[2];
  if (!repositoryRoot || process.argv.length !== 3) {
    throw new Error('Usage: android-build-template-provenance.mjs <exact-repository-root>');
  }
  const derived = deriveAndroidBuildTemplate(repositoryRoot);
  process.stdout.write(`${JSON.stringify({
    schemaVersion: derived.manifest.schemaVersion,
    expoVersion: derived.manifest.expo.version,
    unmodifiedBytes: derived.unmodified.length,
    unmodifiedSha256: sha256(derived.unmodified),
    patchedBytes: derived.patched.length,
    patchedSha256: sha256(derived.patched),
  })}\n`);
}
