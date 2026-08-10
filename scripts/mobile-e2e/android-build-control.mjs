#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const BUNDLE_CONFIG = 'debuggableVariants = [] // NERYTH_DISPOSABLE_ANDROID_EMBEDDED_BUNDLE';

export function enableEmbeddedDebugBundle(buildGradlePath) {
  if (!path.isAbsolute(buildGradlePath)) throw new Error('Android build.gradle path must be absolute');
  const stat = fs.lstatSync(buildGradlePath);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 512 * 1024) {
    throw new Error('Android build.gradle is unsafe');
  }
  const source = fs.readFileSync(buildGradlePath, 'utf8');
  const embeddedBundleLines = source.split(/\r?\n/)
    .filter((line) => /^[ \t]*debuggableVariants = \[\] \/\/ NERYTH_DISPOSABLE_ANDROID_EMBEDDED_BUNDLE[ \t]*$/.test(line));
  const embeddedBundleBlocks = [...source.matchAll(
    /^react[ \t]*\{[ \t]*\r?\n[ \t]*debuggableVariants = \[\] \/\/ NERYTH_DISPOSABLE_ANDROID_EMBEDDED_BUNDLE[ \t]*$/gm,
  )];
  if (embeddedBundleLines.length > 0) {
    if (embeddedBundleLines.length === 1 && embeddedBundleBlocks.length === 1) {
      return { status: 'ALREADY_PATCHED' };
    }
    throw new Error('Android build.gradle embedded bundle marker is not exact');
  }
  const activeVariantAssignment = source.split(/\r?\n/).some((line) => {
    const trimmed = line.trimStart();
    return !trimmed.startsWith('//') && /\bdebuggableVariants\s*=/.test(line);
  });
  if (activeVariantAssignment) {
    throw new Error('Android build.gradle already owns debuggableVariants');
  }
  const matches = [...source.matchAll(/^react\s*\{\s*$/gm)];
  if (matches.length !== 1) throw new Error('Expected exactly one React Gradle extension');
  const opening = matches[0].index + matches[0][0].length;
  const patched = `${source.slice(0, opening)}\n    ${BUNDLE_CONFIG}${source.slice(opening)}`;
  fs.writeFileSync(buildGradlePath, patched);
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
