#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const BUNDLE_CONFIG = 'debuggableVariants = [] // NERYTH_DISPOSABLE_ANDROID_EMBEDDED_BUNDLE';

function maskGroovy(source) {
  const masked = source.split('').map((character) => (character === '\n' || character === '\r' ? character : ' '));
  const length = source.length;
  let index = 0;

  const copyCode = () => {
    masked[index] = source[index];
    index += 1;
  };
  const consumeLineComment = () => {
    index += 2;
    while (index < length && source[index] !== '\n') index += 1;
  };
  const consumeBlockComment = () => {
    const start = index;
    index += 2;
    while (index < length && !source.startsWith('*/', index)) index += 1;
    if (index >= length) throw new Error(`Android build.gradle has an unterminated block comment at ${start}`);
    index += 2;
  };
  const consumeString = (delimiter) => {
    const start = index;
    index += delimiter.length;
    const contentStart = index;
    while (index < length) {
      if (source[index] === '\\') {
        index += 1;
        if (index < length) index += 1;
        continue;
      }
      if (source.startsWith(delimiter, index)) {
        const content = source.slice(contentStart, index);
        if ((delimiter === '"' || delimiter === '"""')
            && content.includes('${') && /\bdebuggableVariants\b/.test(content)
            && content.includes('=')) {
          throw new Error(`Android build.gradle has an ambiguous executable interpolation at ${start}`);
        }
        index += delimiter.length;
        return;
      }
      index += 1;
    }
    throw new Error(`Android build.gradle has an unterminated string at ${start}`);
  };

  while (index < length) {
    if (source.startsWith('//', index)) {
      consumeLineComment();
    } else if (source.startsWith('/*', index)) {
      consumeBlockComment();
    } else if (source.startsWith("'''", index)) {
      consumeString("'''");
    } else if (source.startsWith('"""', index)) {
      consumeString('"""');
    } else if (source[index] === "'") {
      consumeString("'");
    } else if (source[index] === '"') {
      consumeString('"');
    } else {
      copyCode();
    }
  }
  return masked.join('');
}

function activeReactBlock(masked) {
  const blocks = [...masked.matchAll(/^[ \t]*react[ \t]*\{[ \t]*$/gm)];
  if (blocks.length !== 1) throw new Error('Expected exactly one active React Gradle extension');
  const opening = blocks[0].index + blocks[0][0].lastIndexOf('{');
  let depth = 0;
  for (let index = opening; index < masked.length; index += 1) {
    if (masked[index] === '{') depth += 1;
    if (masked[index] === '}') depth -= 1;
    if (depth === 0) return { opening, closing: index };
    if (depth < 0) break;
  }
  throw new Error('Android build.gradle React extension is unbalanced');
}

export function enableEmbeddedDebugBundle(buildGradlePath) {
  if (!path.isAbsolute(buildGradlePath)) throw new Error('Android build.gradle path must be absolute');
  const stat = fs.lstatSync(buildGradlePath);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 512 * 1024) {
    throw new Error('Android build.gradle is unsafe');
  }
  const source = fs.readFileSync(buildGradlePath, 'utf8');
  const masked = maskGroovy(source);
  const reactBlock = activeReactBlock(masked);
  const assignments = [...masked.matchAll(/\bdebuggableVariants[ \t\r\n]*=/g)];
  if (assignments.length > 0) {
    const assignment = assignments[0];
    const lineStart = source.lastIndexOf('\n', assignment.index - 1) + 1;
    const nextNewline = source.indexOf('\n', assignment.index);
    const lineEnd = nextNewline === -1 ? source.length : nextNewline;
    let assignmentDepth = 0;
    for (let index = reactBlock.opening; index < assignment.index; index += 1) {
      if (masked[index] === '{') assignmentDepth += 1;
      if (masked[index] === '}') assignmentDepth -= 1;
    }
    const markerExact = assignments.length === 1
      && source.slice(lineStart, lineEnd).trim() === BUNDLE_CONFIG
      && assignment.index > reactBlock.opening && assignment.index < reactBlock.closing
      && assignmentDepth === 1;
    if (markerExact) return { status: 'ALREADY_PATCHED' };
    throw new Error('Android build.gradle already owns debuggableVariants');
  }
  const opening = reactBlock.opening + 1;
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
