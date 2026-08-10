#!/usr/bin/env node
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const BUNDLE_CONFIG = 'debuggableVariants = [] // NERYTH_DISPOSABLE_ANDROID_EMBEDDED_BUNDLE';
const PATCH_BYTES = Buffer.from(`\n    ${BUNDLE_CONFIG}`, 'utf8');
const REACT_OPENING = Buffer.from('react {', 'utf8');

// Generated twice from the locked Expo 57 CNG inputs. Template drift is a hard
// stop: this control deliberately does not interpret or rewrite arbitrary Groovy.
const EXPO_57_TEMPLATE = Object.freeze({
  unmodifiedBytes: 8192,
  unmodifiedSha256: 'a110a28b5fde94f5a971c5cf7bb8d10dabe80f0b909b1e6888e955f8e29ddbe4',
  patchedBytes: 8265,
  patchedSha256: '507b02cfe39324d99194ec4f1b2bff767419300d220857c6928c2b3e7688e136',
  reactOffset: 379,
  openingBraceOffset: 385,
  markerOffset: 391,
});

function sha256(bytes) {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

function assertPinnedSemantics(bytes, patched) {
  const expectedBytes = patched ? EXPO_57_TEMPLATE.patchedBytes : EXPO_57_TEMPLATE.unmodifiedBytes;
  if (bytes.length !== expectedBytes) {
    throw new Error('Android build.gradle does not match the pinned Expo 57 template size');
  }
  if (!bytes.subarray(
    EXPO_57_TEMPLATE.reactOffset,
    EXPO_57_TEMPLATE.reactOffset + REACT_OPENING.length,
  ).equals(REACT_OPENING)) {
    throw new Error('Android build.gradle does not match the pinned Expo 57 React extension offset');
  }
  if (bytes.indexOf(REACT_OPENING) !== EXPO_57_TEMPLATE.reactOffset
    || bytes.indexOf(REACT_OPENING, EXPO_57_TEMPLATE.reactOffset + 1) !== -1) {
    throw new Error('Android build.gradle does not contain the single pinned Expo 57 React extension');
  }
  if (bytes[EXPO_57_TEMPLATE.openingBraceOffset] !== '{'.charCodeAt(0)) {
    throw new Error('Android build.gradle does not match the pinned Expo 57 insertion point');
  }

  const marker = Buffer.from(BUNDLE_CONFIG, 'utf8');
  const observedMarker = bytes.indexOf(marker);
  if (patched) {
    if (observedMarker !== EXPO_57_TEMPLATE.markerOffset
      || bytes.indexOf(marker, EXPO_57_TEMPLATE.markerOffset + 1) !== -1) {
      throw new Error('Android build.gradle does not contain the single pinned embedded Debug marker');
    }
  } else if (observedMarker !== -1) {
    throw new Error('Unmodified Android build.gradle unexpectedly contains the embedded Debug marker');
  }
}

export function enableEmbeddedDebugBundle(buildGradlePath) {
  if (!path.isAbsolute(buildGradlePath)) throw new Error('Android build.gradle path must be absolute');
  const stat = fs.lstatSync(buildGradlePath);
  if (!stat.isFile() || stat.isSymbolicLink()
    || ![EXPO_57_TEMPLATE.unmodifiedBytes, EXPO_57_TEMPLATE.patchedBytes].includes(stat.size)) {
    throw new Error('Android build.gradle is unsafe or has an unexpected size');
  }

  const source = fs.readFileSync(buildGradlePath);
  const sourceDigest = sha256(source);
  if (sourceDigest === EXPO_57_TEMPLATE.patchedSha256) {
    assertPinnedSemantics(source, true);
    return { status: 'ALREADY_PATCHED' };
  }
  if (sourceDigest !== EXPO_57_TEMPLATE.unmodifiedSha256) {
    throw new Error('Android build.gradle digest does not match the pinned Expo 57 template');
  }
  assertPinnedSemantics(source, false);

  const insertionOffset = EXPO_57_TEMPLATE.openingBraceOffset + 1;
  const patched = Buffer.concat([
    source.subarray(0, insertionOffset),
    PATCH_BYTES,
    source.subarray(insertionOffset),
  ]);
  if (patched.length !== EXPO_57_TEMPLATE.patchedBytes
    || sha256(patched) !== EXPO_57_TEMPLATE.patchedSha256) {
    throw new Error('Pinned Android build.gradle patch did not produce the expected digest');
  }
  assertPinnedSemantics(patched, true);

  fs.writeFileSync(buildGradlePath, patched);
  const persisted = fs.readFileSync(buildGradlePath);
  if (persisted.length !== EXPO_57_TEMPLATE.patchedBytes
    || sha256(persisted) !== EXPO_57_TEMPLATE.patchedSha256) {
    throw new Error('Persisted Android build.gradle patch failed verification');
  }
  return { status: 'PATCHED' };
}

try {
  if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    const [command, buildGradlePath] = process.argv.slice(2);
    if (command !== 'enable-embedded-debug') {
      throw new Error('Usage: android-build-control.mjs enable-embedded-debug <absolute-build.gradle>');
    }
    process.stdout.write(`${JSON.stringify(enableEmbeddedDebugBundle(buildGradlePath))}\n`);
  }
} catch (error) {
  process.stderr.write(`mobile E2E Android build control failed: ${error instanceof Error ? error.message : 'unknown error'}\n`);
  process.exitCode = 1;
}
