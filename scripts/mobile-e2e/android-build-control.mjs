#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const BUNDLE_CONFIG = 'debuggableVariants = [] // NERYTH_DISPOSABLE_ANDROID_EMBEDDED_BUNDLE';
const ASSIGNMENT_OPERATOR = /^(?:>>>=|>>=|<<=|\*\*=|\+=|-=|\*=|\/=|%=|&=|\|=|\^=|\?=|=)/;
const EXPO_PACKAGING_OPTIONS_BLOCK = [
  '["pickFirsts", "excludes", "merges", "doNotStrip"].each { prop ->',
  "    // Split option: 'foo,bar' -> ['foo', 'bar']",
  '    def options = (findProperty("android.packagingOptions.$prop") ?: "").split(",");',
  '    // Trim all elements in place.',
  '    for (i in 0..<options.size()) options[i] = options[i].trim();',
  '    // `[] - ""` is essentially `[""].filter(Boolean)` removing all empty strings.',
  '    options -= ""',
  '',
  '    if (options.length > 0) {',
  '        println "android.packagingOptions.$prop += $options ($options.length)"',
  "        // Ex: android.packagingOptions.pickFirsts += '**/SCCS/**'",
  '        options.each {',
  '            android.packagingOptions[prop] += it',
  '        }',
  '    }',
  '}',
].join('\n');
const EXPO_PACKAGING_WRITES = [
  'options[i] = options[i].trim();',
  'android.packagingOptions[prop] += it',
];

function hasAssignmentOperator(source, index) {
  return ASSIGNMENT_OPERATOR.test(source.slice(index, index + 4));
}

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
  const slashyStartsExpression = () => {
    let previous = index - 1;
    while (previous >= 0 && /\s/.test(source[previous])) previous -= 1;
    return previous < 0 || '=([{,:;!?&|+-*%^~<>'.includes(source[previous]);
  };
  const previousActiveCharacter = (from) => {
    let previous = from - 1;
    while (previous >= 0 && /\s/.test(masked[previous])) previous -= 1;
    return previous >= 0 ? masked[previous] : '';
  };
  const skipForwardTrivia = (from) => {
    let cursor = from;
    while (cursor < length) {
      while (cursor < length && /\s/.test(source[cursor])) cursor += 1;
      if (source.startsWith('//', cursor)) {
        cursor += 2;
        while (cursor < length && source[cursor] !== '\n') cursor += 1;
      } else if (source.startsWith('/*', cursor)) {
        const closing = source.indexOf('*/', cursor + 2);
        if (closing === -1) {
          throw new Error(`Android build.gradle has an unterminated block comment at ${cursor}`);
        }
        cursor = closing + 2;
      } else {
        break;
      }
    }
    return cursor;
  };
  const literalOwnsDynamicProperty = (start, end) => {
    const previous = previousActiveCharacter(start);
    let next = skipForwardTrivia(end);
    if (previous === '.' && hasAssignmentOperator(source, next)) return true;
    if (previous !== '[' || source[next] !== ']') return false;
    next = skipForwardTrivia(next + 1);
    return hasAssignmentOperator(source, next);
  };
  const consumeLiteral = (opening, closing, escape, label) => {
    const start = index;
    index += opening.length;
    const contentStart = index;
    while (index < length) {
      if (source[index] === escape) {
        index += 1;
        if (index < length) index += 1;
        continue;
      }
      if (source.startsWith(closing, index)) {
        const content = source.slice(contentStart, index);
        const end = index + closing.length;
        if (literalOwnsDynamicProperty(start, end)) {
          throw new Error(`Android build.gradle ${label} forms an active dynamic property assignment at ${start}`);
        }
        if (content.includes('debuggableVariants')) {
          throw new Error(`Android build.gradle ${label} contains the protected ownership token at ${start}`);
        }
        index = end;
        return;
      }
      index += 1;
    }
    throw new Error(`Android build.gradle has an unterminated ${label} at ${start}`);
  };

  while (index < length) {
    if (source.startsWith('//', index)) {
      consumeLineComment();
    } else if (source.startsWith('/*', index)) {
      consumeBlockComment();
    } else if (source.startsWith('$/', index)) {
      consumeLiteral('$/', '/$', '$', 'dollar-slashy string');
    } else if (source[index] === '/') {
      if (!slashyStartsExpression()) {
        throw new Error(`Android build.gradle has an unsupported active slash operator at ${index}`);
      }
      consumeLiteral('/', '/', '\\', 'slashy string');
    } else if (source.startsWith("'''", index)) {
      consumeLiteral("'''", "'''", '\\', 'triple-single string');
    } else if (source.startsWith('"""', index)) {
      consumeLiteral('"""', '"""', '\\', 'triple-double string');
    } else if (source[index] === "'") {
      consumeLiteral("'", "'", '\\', 'single-quoted string');
    } else if (source[index] === '"') {
      consumeLiteral('"', '"', '\\', 'double-quoted string');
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

function expoPackagingWriteAllowlist(source, masked) {
  const activeStarts = [];
  let cursor = 0;
  while (cursor < source.length) {
    const start = source.indexOf(EXPO_PACKAGING_OPTIONS_BLOCK, cursor);
    if (start === -1) break;
    if (masked[start] === '[') activeStarts.push(start);
    cursor = start + 1;
  }
  if (activeStarts.length > 1) {
    throw new Error('Android build.gradle has multiple active Expo packagingOptions traversals');
  }
  if (activeStarts.length === 0) return new Set();
  const blockStart = activeStarts[0];
  const allowed = new Set();
  for (const write of EXPO_PACKAGING_WRITES) {
    const relativeWrite = EXPO_PACKAGING_OPTIONS_BLOCK.indexOf(write);
    if (relativeWrite === -1 || EXPO_PACKAGING_OPTIONS_BLOCK.indexOf(write, relativeWrite + 1) !== -1) {
      throw new Error('Pinned Expo packagingOptions write inventory is invalid');
    }
    const relativeClosing = write.indexOf(']');
    const closing = blockStart + relativeWrite + relativeClosing;
    if (relativeClosing === -1 || masked[closing] !== ']') {
      throw new Error('Pinned Expo packagingOptions traversal is not active');
    }
    allowed.add(closing);
  }
  if (allowed.size !== EXPO_PACKAGING_WRITES.length) {
    throw new Error('Pinned Expo packagingOptions write inventory is ambiguous');
  }
  return allowed;
}

function assertNoBracketPropertyAssignment(source, masked) {
  const allowedClosings = expoPackagingWriteAllowlist(source, masked);
  const observedAllowedClosings = new Set();
  const brackets = [];
  for (let index = 0; index < masked.length; index += 1) {
    if (masked[index] === '[') {
      brackets.push(index);
    } else if (masked[index] === ']') {
      if (brackets.length === 0) {
        throw new Error('Android build.gradle React extension has unbalanced brackets');
      }
      brackets.pop();
      let next = index + 1;
      while (next < masked.length && /\s/.test(masked[next])) next += 1;
      if (hasAssignmentOperator(masked, next)) {
        if (allowedClosings.has(index)) {
          observedAllowedClosings.add(index);
        } else {
          throw new Error(`Android build.gradle has an active bracket property assignment at ${index}`);
        }
      }
    }
  }
  if (brackets.length > 0) {
    throw new Error('Android build.gradle React extension has unbalanced brackets');
  }
  if (observedAllowedClosings.size !== allowedClosings.size) {
    throw new Error('Pinned Expo packagingOptions traversal write inventory is incomplete');
  }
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
  assertNoBracketPropertyAssignment(source, masked);
  const assignments = [...masked.matchAll(
    /\bdebuggableVariants[ \t\r\n]*(?:>>>=|>>=|<<=|\*\*=|\+=|-=|\*=|\/=|%=|&=|\|=|\^=|\?=|=)/g,
  )];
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
      && assignmentDepth === 1
      && assignment.index === reactBlock.opening + 6
      && source.startsWith(`\n    ${BUNDLE_CONFIG}`, reactBlock.opening + 1);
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
