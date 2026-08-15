#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { createRequire } = require('node:module');

const {
  BlockedExternalInputError,
  GuardError,
  assertPathAbsent,
  assertPrivateDirectory,
  canonicalBytes,
  fsyncPrivateDirectory,
  invariant,
  readBoundFile,
  sameMetadata,
  sha256,
  validateSourceMapArtifact,
  writeExclusivePrivateFile,
} = require('../lib/staging-gate-contract.cjs');

const ARGUMENT_NAMES = Object.freeze([
  '--run-id', '--source-sha', '--project-root', '--git-executable',
  '--node-executable', '--docker-executable', '--docker-executable-sha256',
  '--docker-context', '--build-directory', '--served-directory',
  '--vite-env-directory', '--frontend-image-digest', '--artifact-output',
  '--manifest-output',
]);
const RUN_ID = /^[0-9]{8}T[0-9]{6}Z-[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const HEX40 = /^[0-9a-f]{40}$/;
const HEX64 = /^[0-9a-f]{64}$/;
const IMAGE_DIGEST = /^sha256:[0-9a-f]{64}$/;
const SOURCE_NAME = /^[A-Za-z0-9@_+./~-]{1,512}$/;
const PROBE_NAME = /^[A-Za-z_$][A-Za-z0-9_$.:<>-]{0,255}$/;
const MAX_COMMAND_BYTES = 512 * 1024 * 1024;
const MAX_ARTIFACT_BYTES = 64 * 1024 * 1024;
const IMAGE_APP_ROOT = 'srv/app/';
const SOURCE_MAPPING_URL = /(?:\/\*[#@]\s*sourceMappingURL\s*=|\/\/[#@]\s*sourceMappingURL\s*=)/i;

function camel(name) {
  return name.slice(2).replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());
}

function canonicalAbsolute(value, label) {
  invariant(path.isAbsolute(value) && path.normalize(value) === value, `${label} must be canonical absolute syntax`);
  return value;
}

function parseFixedArguments(argv) {
  invariant(Array.isArray(argv) && argv.length === ARGUMENT_NAMES.length * 2,
    'source-map producer must receive the exact fixed argument vector');
  const values = {};
  ARGUMENT_NAMES.forEach((name, index) => {
    invariant(argv[index * 2] === name, 'source-map producer must receive the exact fixed argument vector');
    const value = argv[(index * 2) + 1];
    invariant(typeof value === 'string' && value.length > 0 && !value.includes('\0'), `${name} value is invalid`);
    values[camel(name)] = value;
  });
  invariant(RUN_ID.test(values.runId), 'source-map producer run ID is invalid');
  invariant(HEX40.test(values.sourceSha), 'source-map producer source SHA is invalid');
  invariant(HEX64.test(values.dockerExecutableSha256), 'Docker executable hash is invalid');
  invariant(values.dockerContext === 'colima-neryth-staging', 'source-map producer requires the exact staging Docker context');
  invariant(IMAGE_DIGEST.test(values.frontendImageDigest), 'frontend image digest is invalid');
  for (const key of [
    'projectRoot', 'gitExecutable', 'nodeExecutable', 'dockerExecutable',
    'buildDirectory', 'servedDirectory', 'viteEnvDirectory', 'artifactOutput',
    'manifestOutput',
  ]) canonicalAbsolute(values[key], key);
  const unique = [values.buildDirectory, values.servedDirectory, values.viteEnvDirectory,
    values.artifactOutput, values.manifestOutput];
  invariant(new Set(unique).size === unique.length, 'source-map producer output paths must be distinct');
  for (const candidate of unique) {
    invariant(candidate !== values.projectRoot && !candidate.startsWith(`${values.projectRoot}${path.sep}`),
      'source-map producer state and outputs must be outside the exact source tree');
  }
  return Object.freeze(values);
}

function defaultRun(executable, args, {
  env = { LANG: 'C', LC_ALL: 'C', PATH: '/usr/bin:/bin', TZ: 'UTC' },
  input = null,
  cwd = undefined,
  timeoutMs = 120_000,
  maxBuffer = MAX_COMMAND_BYTES,
} = {}) {
  const result = spawnSync(executable, args, {
    env, input, cwd, encoding: null, timeout: timeoutMs, maxBuffer,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  if (result.error?.code === 'ENOENT') throw new BlockedExternalInputError('bound source-map tool is unavailable');
  if (result.error) throw new GuardError(`source-map command failed closed: ${result.error.code || 'spawn_failure'}`);
  return Object.freeze({
    status: result.status,
    stdout: Buffer.isBuffer(result.stdout) ? result.stdout : Buffer.from(result.stdout || ''),
    stderr: Buffer.isBuffer(result.stderr) ? result.stderr : Buffer.from(result.stderr || ''),
  });
}

function runChecked(run, executable, args, label, options = {}, allowedStatuses = [0]) {
  const result = run(executable, args, options);
  invariant(result && Number.isInteger(result.status) && Buffer.isBuffer(result.stdout)
    && Buffer.isBuffer(result.stderr), `${label} runner result is invalid`);
  invariant(allowedStatuses.includes(result.status), `${label} failed closed with status ${result.status}`);
  return result;
}

function singleLine(bytes, label) {
  const value = bytes.toString('utf8').trim();
  invariant(value.length > 0 && !value.includes('\n') && !value.includes('\r'), `${label} output is invalid`);
  return value;
}

function attestExecutable(file, expectedSha256, label) {
  const resolved = fs.realpathSync.native(file);
  invariant(resolved === file, `${label} path must be real and canonical`);
  const binding = readBoundFile(file, { label, maxBytes: 128 * 1024 * 1024, executable: true, allowRootOwner: true });
  if (expectedSha256) invariant(binding.sha256 === expectedSha256, `${label} hash binding changed`);
  return binding;
}

function assertExactSource(args, run) {
  const root = fs.realpathSync.native(args.projectRoot);
  invariant(root === args.projectRoot, 'project root must be real and canonical');
  const head = singleLine(runChecked(run, args.gitExecutable,
    ['-C', root, 'rev-parse', '--verify', 'HEAD'], 'Git HEAD readback').stdout, 'Git HEAD readback');
  invariant(head === args.sourceSha, 'working tree HEAD does not equal the exact source SHA');
  const status = runChecked(run, args.gitExecutable,
    ['-C', root, 'status', '--porcelain=v1', '--untracked-files=all'], 'Git worktree readback').stdout;
  invariant(status.length === 0, 'exact source worktree is not clean');
}

function createPrivateDirectory(directory, label) {
  assertPathAbsent(directory, label);
  assertPrivateDirectory(path.dirname(directory), `${label} parent`);
  fs.mkdirSync(directory, { mode: 0o700 });
  assertPrivateDirectory(directory, label);
  fsyncPrivateDirectory(path.dirname(directory), `${label} parent`);
}

function runViteBuild(args, run) {
  const frontendRoot = path.join(args.projectRoot, 'frontend');
  invariant(fs.realpathSync.native(frontendRoot) === frontendRoot, 'frontend root must be real and canonical');
  const viteExecutable = path.join(frontendRoot, 'node_modules', 'vite', 'bin', 'vite.js');
  readBoundFile(viteExecutable, { label: 'locked Vite executable', maxBytes: 2 * 1024 * 1024 });
  const version = singleLine(runChecked(run, args.nodeExecutable, ['--version'], 'Node version readback').stdout,
    'Node version readback');
  invariant(version === 'v22.13.0', 'source-map producer requires exact Node v22.13.0');
  const environment = {
    LANG: 'C', LC_ALL: 'C', PATH: '/usr/bin:/bin', TZ: 'UTC', NODE_ENV: 'production',
    NERYTH_RELEASE_VITE_ENV_DIR: args.viteEnvDirectory,
    VITE_API_URL: '', VITE_SOCKET_URL: '', VITE_SENTRY_DSN: '',
    VITE_NERYTH_RELEASE_SHA: args.sourceSha, VITE_TURNSTILE_SITE_KEY: '',
    VITE_ENABLE_BRANDING: 'false', VITE_ENABLE_CUSTOM_DOMAINS: 'false',
  };
  runChecked(run, args.nodeExecutable, [
    viteExecutable, 'build', '--mode', 'production', '--outDir', args.buildDirectory,
    '--emptyOutDir', '--sourcemap', 'hidden',
  ], 'production hidden-source-map Vite build', {
    env: environment, cwd: frontendRoot, timeoutMs: 15 * 60_000, maxBuffer: 64 * 1024 * 1024,
  });
}

function walkTree(root) {
  const output = [];
  function visit(directory, relative) {
    for (const name of fs.readdirSync(directory).sort()) {
      const absolute = path.join(directory, name);
      const childRelative = relative ? path.posix.join(relative, name) : name;
      const stat = fs.lstatSync(absolute);
      invariant(!stat.isSymbolicLink(), 'Vite build output must not contain symbolic links');
      invariant(stat.isDirectory() || stat.isFile(), 'Vite build output must contain only directories and regular files');
      output.push(Object.freeze({ absolute, relative: childRelative, stat }));
      if (stat.isDirectory()) visit(absolute, childRelative);
    }
  }
  visit(root, '');
  return output;
}

function stripSourceMappingUrl(bytes) {
  const text = bytes.toString('utf8');
  const stripped = text
    .replace(/\/\*[#@]\s*sourceMappingURL\s*=\s*[^*\r\n]*\*\//gi, '')
    .replace(/\/\/[#@]\s*sourceMappingURL\s*=\s*[^\r\n]*(?:\r?\n|$)/gi, '');
  invariant(!SOURCE_MAPPING_URL.test(stripped), 'served JavaScript retained a sourceMappingURL directive');
  return Buffer.from(stripped, 'utf8');
}

function canonicalSourceName(value, index) {
  const input = typeof value === 'string' ? value : '';
  const base = path.posix.basename(input.replaceAll('\\', '/')).replace(/[^A-Za-z0-9@_+.-]/g, '_').slice(-160) || 'source';
  const name = `sources/${String(index).padStart(3, '0')}-${sha256(Buffer.from(input)).slice(0, 12)}-${base}`;
  invariant(SOURCE_NAME.test(name) && !name.split('/').includes('..'), 'canonical source name is invalid');
  return name;
}

function normalizeMap(bytes, minifiedName) {
  let value;
  try { value = JSON.parse(bytes.toString('utf8')); } catch { throw new GuardError('Vite source map is not valid JSON'); }
  invariant(value && value.version === 3 && Array.isArray(value.sources)
    && Array.isArray(value.sourcesContent) && value.sourcesContent.length === value.sources.length
    && value.sourcesContent.every((source) => typeof source === 'string')
    && Array.isArray(value.names) && typeof value.mappings === 'string',
  'Vite source map is incomplete');
  if (value.sources.length === 0) {
    invariant(value.sourcesContent.length === 0 && value.names.length === 0 && value.mappings === '',
      'sourceless Vite map must be exactly unmapped');
    value = {
      version: 3,
      file: path.posix.basename(minifiedName),
      sources: [],
      sourcesContent: [],
      names: [],
      mappings: '',
    };
    return Object.freeze({ value, bytes: Buffer.from(JSON.stringify(value), 'utf8'), sourceless: true });
  }
  invariant(value.mappings.length > 0, 'mapped Vite source map has empty mappings');
  value.file = path.posix.basename(minifiedName);
  value.sources = value.sources.map(canonicalSourceName);
  delete value.sourceRoot;
  return Object.freeze({ value, bytes: Buffer.from(JSON.stringify(value), 'utf8'), sourceless: false });
}

function sourceLineContainsName(map, source, line, column, name) {
  const index = map.sources.indexOf(source);
  if (index < 0) return false;
  const lines = map.sourcesContent[index].split(/\r?\n/);
  const text = lines[line - 1];
  if (typeof text !== 'string' || column > text.length) return false;
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?:function|class)\\s+${escaped}\\b|\\b${escaped}\\s*(?:=|\\()`).test(text);
}

function selectProbe(traceMapping, map, minifiedBytes) {
  const trace = new traceMapping.TraceMap(map);
  const candidates = [];
  traceMapping.eachMapping(trace, (mapping) => {
    if (Number.isSafeInteger(mapping.generatedLine) && mapping.generatedLine >= 1
      && Number.isSafeInteger(mapping.generatedColumn) && mapping.generatedColumn >= 0
      && typeof mapping.source === 'string' && SOURCE_NAME.test(mapping.source)
      && !mapping.source.split('/').includes('..')
      && Number.isSafeInteger(mapping.originalLine) && mapping.originalLine >= 1
      && Number.isSafeInteger(mapping.originalColumn) && mapping.originalColumn >= 0
      && typeof mapping.name === 'string' && PROBE_NAME.test(mapping.name)
      && sourceLineContainsName(map, mapping.source, mapping.originalLine, mapping.originalColumn, mapping.name)) {
      candidates.push(mapping);
    }
  });
  invariant(candidates.length > 0, 'source map has no verifiable named original probe');
  const generatedLines = minifiedBytes.toString('utf8').split(/\r?\n/);
  const candidate = candidates.find((mapping) => mapping.generatedColumn <= (generatedLines[mapping.generatedLine - 1]?.length ?? -1));
  invariant(candidate, 'source-map probe points outside the minified JavaScript');
  const readback = traceMapping.originalPositionFor(trace, {
    line: candidate.generatedLine, column: candidate.generatedColumn,
    bias: traceMapping.GREATEST_LOWER_BOUND,
  });
  invariant(readback.source === candidate.source && readback.line === candidate.originalLine
    && readback.column === candidate.originalColumn && readback.name === candidate.name,
  'source-map named probe did not survive exact trace readback');
  return Object.freeze({
    minifiedLine: candidate.generatedLine,
    minifiedColumn: candidate.generatedColumn,
    originalSource: candidate.source,
    originalLine: candidate.originalLine,
    originalColumn: candidate.originalColumn,
    originalFunction: candidate.name,
  });
}

function buildArtifacts(args, traceMapping) {
  const tree = walkTree(args.buildDirectory);
  const assets = tree.filter((entry) => entry.stat.isFile() && /^assets\/[A-Za-z0-9._-]+\.js$/.test(entry.relative));
  const mapNames = new Set(tree.filter((entry) => entry.stat.isFile()
    && /^assets\/[A-Za-z0-9._-]+\.js\.map$/.test(entry.relative)).map((entry) => entry.relative));
  invariant(assets.length >= 1 && assets.length <= 256, 'Vite asset JavaScript inventory is outside its bound');
  invariant(mapNames.size === assets.length
    && assets.every((asset) => mapNames.has(`${asset.relative}.map`)),
  'Vite JavaScript/source-map inventory is not one-to-one');
  const servedFiles = new Map();
  for (const entry of tree) {
    if (entry.stat.isDirectory()) {
      fs.mkdirSync(path.join(args.servedDirectory, entry.relative), { mode: 0o700 });
      continue;
    }
    if (entry.relative.endsWith('.map')) continue;
    const original = fs.readFileSync(entry.absolute);
    const bytes = entry.relative.endsWith('.js') ? stripSourceMappingUrl(original) : original;
    const destination = path.join(args.servedDirectory, entry.relative);
    fs.writeFileSync(destination, bytes, { flag: 'wx', mode: 0o600 });
    servedFiles.set(entry.relative, bytes);
  }
  const files = [];
  let decodedBytes = 0;
  for (const asset of assets) {
    const minifiedName = `~/${asset.relative}`;
    const minifiedBytes = servedFiles.get(asset.relative);
    invariant(Buffer.isBuffer(minifiedBytes) && minifiedBytes.length > 0, 'served JavaScript is empty or missing');
    const normalized = normalizeMap(fs.readFileSync(`${asset.absolute}.map`), minifiedName);
    const probe = normalized.sourceless ? null : selectProbe(traceMapping, normalized.value, minifiedBytes);
    decodedBytes += minifiedBytes.length + normalized.bytes.length;
    invariant(decodedBytes <= MAX_ARTIFACT_BYTES, 'source-map artifact decoded bytes exceed 64 MiB');
    files.push({
      minifiedName,
      minifiedSha256: sha256(minifiedBytes),
      minifiedBytesBase64: minifiedBytes.toString('base64'),
      sourceMapName: `${minifiedName}.map`,
      sourceMapSha256: sha256(normalized.bytes),
      sourceMapBytesBase64: normalized.bytes.toString('base64'),
      probe,
    });
  }
  files.sort((left, right) => (left.minifiedName < right.minifiedName ? -1 : left.minifiedName > right.minifiedName ? 1 : 0));
  const servedJsSetSha256 = sha256(canonicalBytes(files.map((file) => [file.minifiedName, file.minifiedSha256])));
  const hiddenSourceMapSetSha256 = sha256(canonicalBytes(files.map((file) => [file.sourceMapName, file.sourceMapSha256])));
  const artifact = {
    schemaVersion: 2,
    sourceSha: args.sourceSha,
    servedJsSetSha256,
    hiddenSourceMapSetSha256,
    files,
  };
  validateSourceMapArtifact(artifact, { sourceSha: args.sourceSha, servedJsSetSha256, hiddenSourceMapSetSha256 });
  return Object.freeze({ artifact, servedFiles });
}

function parseTarNumber(field, label) {
  invariant((field[0] & 0x80) === 0, `${label} uses unsupported base-256 encoding`);
  const text = field.toString('ascii').replace(/\0.*$/s, '').trim();
  invariant(/^[0-7]*$/.test(text), `${label} is not octal`);
  const value = text === '' ? 0 : Number.parseInt(text, 8);
  invariant(Number.isSafeInteger(value) && value >= 0, `${label} is outside its safe bound`);
  return value;
}

function tarString(field) {
  return field.toString('utf8').replace(/\0.*$/s, '');
}

function parsePax(data) {
  const values = {};
  let offset = 0;
  while (offset < data.length) {
    const separator = data.indexOf(0x20, offset);
    invariant(separator > offset, 'PAX record length is invalid');
    const length = Number(data.subarray(offset, separator).toString('ascii'));
    invariant(Number.isSafeInteger(length) && length > separator - offset + 2 && offset + length <= data.length,
      'PAX record is outside its byte bound');
    const record = data.subarray(separator + 1, offset + length - 1).toString('utf8');
    const equals = record.indexOf('=');
    invariant(equals > 0, 'PAX record is malformed');
    values[record.slice(0, equals)] = record.slice(equals + 1);
    offset += length;
  }
  return values;
}

function normalizeTarPath(value) {
  invariant(typeof value === 'string' && value.length > 0 && !value.includes('\0')
    && !value.includes('\\') && !value.startsWith('/'), 'tar path is unsafe');
  const trimmed = value.replace(/^(?:\.\/)+/, '').replace(/\/$/, '');
  invariant(trimmed.length > 0 && path.posix.normalize(trimmed) === trimmed
    && !trimmed.split('/').includes('..'), 'tar path is not canonical relative syntax');
  return trimmed;
}

function parseTar(bytes) {
  invariant(Buffer.isBuffer(bytes) && bytes.length >= 1024 && bytes.length <= MAX_COMMAND_BYTES
    && bytes.length % 512 === 0, 'frontend rootfs export tar size is invalid');
  const entries = new Map();
  let offset = 0;
  let zeroBlocks = 0;
  let longName = null;
  let globalPax = {};
  let nextPax = null;
  while (offset + 512 <= bytes.length) {
    const header = bytes.subarray(offset, offset + 512);
    offset += 512;
    if (header.every((byte) => byte === 0)) {
      zeroBlocks += 1;
      if (zeroBlocks === 2) break;
      continue;
    }
    invariant(zeroBlocks === 0, 'frontend rootfs tar has data after a zero block');
    const expectedChecksum = parseTarNumber(header.subarray(148, 156), 'tar checksum');
    let actualChecksum = 0;
    for (let index = 0; index < 512; index += 1) actualChecksum += index >= 148 && index < 156 ? 0x20 : header[index];
    invariant(actualChecksum === expectedChecksum, 'frontend rootfs tar checksum is invalid');
    const size = parseTarNumber(header.subarray(124, 136), 'tar entry size');
    invariant(offset + size <= bytes.length, 'frontend rootfs tar entry is truncated');
    const data = bytes.subarray(offset, offset + size);
    offset += Math.ceil(size / 512) * 512;
    const type = String.fromCharCode(header[156] || 0x30);
    let name = tarString(header.subarray(0, 100));
    const prefix = tarString(header.subarray(345, 500));
    if (prefix) name = `${prefix}/${name}`;
    if (type === 'L') {
      longName = data.toString('utf8').replace(/\0.*$/s, '');
      continue;
    }
    if (type === 'x' || type === 'g') {
      const parsed = parsePax(data);
      if (type === 'g') {
        invariant(parsed.path === undefined && parsed.size === undefined,
          'global PAX headers must not redefine entry paths or sizes');
        globalPax = { ...globalPax, ...parsed };
      } else nextPax = parsed;
      continue;
    }
    const effectivePax = { ...globalPax, ...(nextPax || {}) };
    if (effectivePax.size !== undefined) invariant(Number(effectivePax.size) === size,
      'PAX entry size differs from its tar header');
    name = effectivePax.path || longName || name;
    nextPax = null;
    longName = null;
    const normalized = normalizeTarPath(name);
    invariant(!entries.has(normalized), 'frontend rootfs tar contains duplicate paths');
    entries.set(normalized, Object.freeze({ type, bytes: Buffer.from(data) }));
  }
  invariant(zeroBlocks === 2, 'frontend rootfs tar is not terminated');
  return entries;
}

function inspectImageExport(entries, expectedFiles) {
  const imageJs = new Map();
  for (const [name, entry] of entries) {
    if (!name.startsWith(IMAGE_APP_ROOT)) continue;
    invariant(entry.type === '0' || entry.type === '\0' || entry.type === '5',
      'frontend application root contains a non-regular, non-directory entry');
    invariant(!/\.map$/i.test(name), 'frontend image leaked a source-map file');
    if ((entry.type === '0' || entry.type === '\0') && name.endsWith('.js')) {
      invariant(!SOURCE_MAPPING_URL.test(entry.bytes.toString('utf8')),
        'frontend image JavaScript leaked a sourceMappingURL directive');
      const relative = name.slice(IMAGE_APP_ROOT.length);
      imageJs.set(relative, sha256(entry.bytes));
    }
  }
  const expected = [...expectedFiles.entries()]
    .filter(([name]) => name.endsWith('.js'))
    .map(([name, bytes]) => [name, sha256(bytes)]).sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  const actual = [...imageJs.entries()].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  invariant(canonicalBytes(actual).equals(canonicalBytes(expected)),
    'frontend image served JavaScript hashes differ from the stripped Vite build');
}

function parseJson(bytes, label) {
  try { return JSON.parse(bytes.toString('utf8')); } catch { throw new GuardError(`${label} returned invalid JSON`); }
}

function imageDigestMatches(inspect, digest) {
  if (inspect?.Id === digest) return true;
  return Array.isArray(inspect?.RepoDigests)
    && inspect.RepoDigests.some((value) => typeof value === 'string' && value.endsWith(`@${digest}`));
}

function dockerArgs(args, ...tail) {
  return ['--context', args.dockerContext, ...tail];
}

function exportFrontendImage(args, run) {
  const inspectResult = runChecked(run, args.dockerExecutable,
    dockerArgs(args, 'image', 'inspect', args.frontendImageDigest), 'frontend image inspect');
  const inspected = parseJson(inspectResult.stdout, 'frontend image inspect');
  const image = Array.isArray(inspected) ? inspected[0] : inspected;
  invariant((!Array.isArray(inspected) || inspected.length === 1) && imageDigestMatches(image, args.frontendImageDigest),
    'frontend image inspect did not bind the exact requested digest');
  const name = `neryth-sourcemap-${args.runId.toLowerCase().replace(/[^a-z0-9_.-]/g, '-')}`;
  invariant(name.length <= 128, 'source-map verification container name is too long');
  const absent = runChecked(run, args.dockerExecutable,
    dockerArgs(args, 'container', 'inspect', name), 'source-map container absence preflight', {}, [1]);
  invariant(absent.status === 1, 'source-map verification container already exists');
  let containerId = null;
  let createAttempted = false;
  let primaryError = null;
  let cleanupFailure = null;
  let exported = null;
  try {
    createAttempted = true;
    const created = runChecked(run, args.dockerExecutable, dockerArgs(args,
      'container', 'create', '--name', name,
      '--label', `com.neryth.staging.source-map-run=${args.runId}`,
      '--label', `com.neryth.source-sha=${args.sourceSha}`,
      args.frontendImageDigest), 'source-map verification container create');
    containerId = singleLine(created.stdout, 'source-map verification container create');
    invariant(/^[0-9a-f]{64}$/.test(containerId), 'source-map verification container ID is invalid');
    const containerInspect = parseJson(runChecked(run, args.dockerExecutable,
      dockerArgs(args, 'container', 'inspect', containerId), 'source-map verification container inspect').stdout,
    'source-map verification container inspect');
    const container = Array.isArray(containerInspect) ? containerInspect[0] : containerInspect;
    invariant((!Array.isArray(containerInspect) || containerInspect.length === 1)
      && container?.Id === containerId && container?.Image === image.Id
      && container?.Config?.Labels?.['com.neryth.staging.source-map-run'] === args.runId
      && container?.Config?.Labels?.['com.neryth.source-sha'] === args.sourceSha,
    'source-map verification container identity is invalid');
    exported = runChecked(run, args.dockerExecutable,
      dockerArgs(args, 'container', 'export', containerId), 'frontend container export', {
        timeoutMs: 5 * 60_000, maxBuffer: MAX_COMMAND_BYTES,
      }).stdout;
  } catch (error) {
    primaryError = error;
  } finally {
    if (createAttempted) {
      try {
        const cleanupInspect = runChecked(run, args.dockerExecutable,
          dockerArgs(args, 'container', 'inspect', name), 'source-map verification container cleanup lookup', {}, [0, 1]);
        if (cleanupInspect.status === 0) {
          const cleanupValues = parseJson(cleanupInspect.stdout, 'source-map verification container cleanup lookup');
          const cleanupContainer = Array.isArray(cleanupValues) ? cleanupValues[0] : cleanupValues;
          invariant((!Array.isArray(cleanupValues) || cleanupValues.length === 1)
            && /^[0-9a-f]{64}$/.test(cleanupContainer?.Id || '')
            && cleanupContainer?.Image === image.Id
            && cleanupContainer?.Config?.Labels?.['com.neryth.staging.source-map-run'] === args.runId
            && cleanupContainer?.Config?.Labels?.['com.neryth.source-sha'] === args.sourceSha,
          'source-map cleanup lookup found a container outside run ownership');
          if (containerId) invariant(cleanupContainer.Id === containerId,
            'source-map verification container identity changed before cleanup');
          containerId = cleanupContainer.Id;
          runChecked(run, args.dockerExecutable,
            dockerArgs(args, 'container', 'rm', '--force', containerId), 'source-map verification container cleanup');
        }
        runChecked(run, args.dockerExecutable,
          dockerArgs(args, 'container', 'inspect', name), 'source-map verification container name cleanup readback', {}, [1]);
        if (containerId) runChecked(run, args.dockerExecutable,
          dockerArgs(args, 'container', 'inspect', containerId), 'source-map verification container ID cleanup readback', {}, [1]);
      } catch (cleanupError) {
        cleanupFailure = cleanupError;
      }
    }
  }
  if (cleanupFailure) {
    if (primaryError) {
      throw new GuardError(`${primaryError.message}; container cleanup failed closed: ${cleanupFailure.message}`);
    }
    throw cleanupFailure;
  }
  if (primaryError) throw primaryError;
  invariant(Buffer.isBuffer(exported) && exported.length > 0, 'frontend container export is empty');
  return exported;
}

function loadTraceMapping(projectRoot) {
  const frontendRequire = createRequire(path.join(projectRoot, 'frontend', 'package.json'));
  let dependency;
  try { dependency = frontendRequire('@jridgewell/trace-mapping'); } catch {
    throw new BlockedExternalInputError('@jridgewell/trace-mapping is unavailable from the locked frontend install');
  }
  invariant(typeof dependency.TraceMap === 'function' && typeof dependency.eachMapping === 'function'
    && typeof dependency.originalPositionFor === 'function', 'trace-mapping dependency API is invalid');
  return dependency;
}

function removePublishedBinding(binding, label) {
  const current = fs.lstatSync(binding.path, { bigint: true });
  invariant(sameMetadata(current, binding.metadata), `${label} identity changed before rollback`);
  const readback = readBoundFile(binding.path, binding.options);
  invariant(readback.sha256 === binding.sha256, `${label} bytes changed before rollback`);
  fs.unlinkSync(binding.path);
  fsyncPrivateDirectory(path.dirname(binding.path), `${label} rollback parent`);
}

function publishArtifacts(args, artifact) {
  const artifactBytes = canonicalBytes(artifact);
  invariant(artifactBytes.length <= MAX_ARTIFACT_BYTES, 'canonical source-map artifact exceeds 64 MiB');
  assertPathAbsent(args.artifactOutput, 'canonical source-map artifact');
  assertPathAbsent(args.manifestOutput, 'source-map manifest');
  let artifactBinding = null;
  try {
    artifactBinding = writeExclusivePrivateFile(args.artifactOutput, artifactBytes, 'canonical source-map artifact');
    const manifest = {
      schemaVersion: 3,
      sourceSha: args.sourceSha,
      frontendImageDigest: args.frontendImageDigest,
      servedJsSetSha256: artifact.servedJsSetSha256,
      hiddenSourceMapSetSha256: artifact.hiddenSourceMapSetSha256,
      sourceMapArtifact: { path: artifactBinding.path, sha256: artifactBinding.sha256 },
      mapsExcludedFromImage: true,
    };
    const manifestBinding = writeExclusivePrivateFile(args.manifestOutput, canonicalBytes(manifest), 'source-map manifest');
    return Object.freeze({ artifact: artifactBinding, manifest: manifestBinding, value: Object.freeze(manifest) });
  } catch (error) {
    if (artifactBinding) {
      try { removePublishedBinding(artifactBinding, 'canonical source-map artifact'); } catch (rollbackError) {
        throw new GuardError(`${error.message}; source-map publication rollback failed closed: ${rollbackError.message}`);
      }
    }
    throw error;
  }
}

function produceSourceMapArtifacts(args, dependencies = {}) {
  const run = dependencies.run || defaultRun;
  attestExecutable(args.gitExecutable, null, 'Git executable');
  attestExecutable(args.nodeExecutable, null, 'Node executable');
  const dockerBinding = attestExecutable(args.dockerExecutable, args.dockerExecutableSha256, 'Docker executable');
  assertExactSource(args, run);
  createPrivateDirectory(args.buildDirectory, 'private Vite build directory');
  createPrivateDirectory(args.servedDirectory, 'private stripped served directory');
  createPrivateDirectory(args.viteEnvDirectory, 'private Vite environment directory');
  runViteBuild(args, run);
  assertPrivateDirectory(args.buildDirectory, 'private Vite build directory');
  assertPrivateDirectory(args.servedDirectory, 'private stripped served directory');
  assertPrivateDirectory(args.viteEnvDirectory, 'private Vite environment directory');
  assertExactSource(args, run);
  const traceMapping = dependencies.traceMapping || loadTraceMapping(args.projectRoot);
  const built = buildArtifacts(args, traceMapping);
  const rootfs = exportFrontendImage(args, run);
  inspectImageExport(parseTar(rootfs), built.servedFiles);
  const dockerReadback = readBoundFile(dockerBinding.path, dockerBinding.options);
  invariant(dockerReadback.sha256 === dockerBinding.sha256
    && sameMetadata(dockerReadback.metadata, dockerBinding.metadata), 'Docker executable binding changed after image verification');
  assertExactSource(args, run);
  return publishArtifacts(args, built.artifact);
}

function main(argv = process.argv.slice(2), dependencies = {}) {
  try {
    const args = parseFixedArguments(argv);
    produceSourceMapArtifacts(args, dependencies);
    return 0;
  } catch (error) {
    const blocked = error instanceof BlockedExternalInputError || error?.exitCode === 78;
    process.stderr.write(`${blocked ? 'EXTERNAL_PREREQUISITE_UNAVAILABLE' : 'SOURCE_MAP_ARTIFACT_FAILED'}: ${String(error?.message || 'unknown failure')}\n`);
    return blocked ? 78 : 1;
  }
}

if (require.main === module) process.exitCode = main();

module.exports = {
  ARGUMENT_NAMES,
  buildArtifacts,
  exportFrontendImage,
  inspectImageExport,
  main,
  parseFixedArguments,
  parseTar,
  produceSourceMapArtifacts,
  stripSourceMappingUrl,
};
