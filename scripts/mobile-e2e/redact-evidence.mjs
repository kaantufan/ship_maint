#!/usr/bin/env node
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const MAX_INPUT_BYTES = 8 * 1024 * 1024;
const SECRET_KEY = '(?:authorization|cookie|set-cookie|password|passphrase|token|access[_-]?token|refresh[_-]?token|challenge[_-]?token|workspace[_-]?token|lease[_-]?token|jwt|secret|signature|sig|cap(?:ability)?|api[_-]?key|uploadId)';
const JWT_PATTERN = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g;
const ENTROPY_PATTERN = /\b[A-Za-z0-9+/_=-]{40,512}\b/g;
const COMMIT_PATTERN = /^[0-9a-f]{40}$/i;
const SHA256_PATTERN = /^[0-9a-f]{64}$/i;
const IMAGE_PATTERN = /^sha256:([0-9a-f]{64})$/i;

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function entropy(value) {
  const counts = new Map();
  for (const character of value) counts.set(character, (counts.get(character) || 0) + 1);
  let result = 0;
  for (const count of counts.values()) {
    const probability = count / value.length;
    result -= probability * Math.log2(probability);
  }
  return result;
}

function isSafeEvidenceIdentifier(value, offset, source, safeRepositoryPaths, safeIdentifiers) {
  if (safeIdentifiers.has(value)) return true;
  const before = source.slice(Math.max(0, offset - 96), offset);
  const suffix = /^([A-Za-z0-9._()/-]*)"/.exec(source.slice(offset + value.length));
  const completePath = suffix ? `${value}${suffix[1]}` : '';
  if (/"path"\s*:\s*"$/.test(before) && safeRepositoryPaths.has(completePath)) return true;
  return /^[0-9a-f]{32,64}\/storage$/i.test(value)
    && /\/(?:private\/)?tmp\/neryth-mobile-e2e\.$/.test(before);
}

function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

function parseJsonObject(input, artifactName) {
  let value;
  try { value = JSON.parse(input); } catch {
    throw new Error(`${artifactName} evidence is not valid JSON`);
  }
  if (!value || Array.isArray(value) || typeof value !== 'object') {
    throw new Error(`${artifactName} evidence is not an object`);
  }
  return value;
}

function addCommit(identifiers, value, artifactName) {
  if (!COMMIT_PATTERN.test(value ?? '')) throw new Error(`${artifactName} evidence has an invalid commit identity`);
  identifiers.add(value);
}

function addSha256(identifiers, value, artifactName) {
  if (!SHA256_PATTERN.test(value ?? '')) throw new Error(`${artifactName} evidence has an invalid SHA-256 identity`);
  identifiers.add(value);
}

function validatedArtifactContext(inputPath, input) {
  const artifactName = path.basename(inputPath);
  const context = { paths: new Set(), identifiers: new Set() };
  if (artifactName === 'source-inventory.json') {
    const inventory = parseJsonObject(input, 'Source inventory');
    const { schemaVersion, sourceSha256, ...identity } = inventory;
    if (schemaVersion !== 1 || !SHA256_PATTERN.test(sourceSha256 ?? '')
        || crypto.createHash('sha256').update(canonical(identity)).digest('hex') !== sourceSha256
        || !Array.isArray(identity.files)) {
      throw new Error('Source inventory evidence failed its self-hash boundary');
    }
    addCommit(context.identifiers, identity.commit, artifactName);
    addCommit(context.identifiers, identity.tree, artifactName);
    addSha256(context.identifiers, sourceSha256, artifactName);
    for (const image of [identity.pgImage, identity.redisImage]) {
      const match = IMAGE_PATTERN.exec(image ?? '');
      if (!match) throw new Error('Source inventory evidence has an invalid image identity');
      context.identifiers.add(match[1]);
    }
    for (const file of identity.files) {
      if (!file || typeof file.path !== 'string'
          || !/^(?:backend|mobile|scripts|shared)\/[A-Za-z0-9._()/-]+$/.test(file.path)
          || path.posix.normalize(file.path) !== file.path
          || !Number.isSafeInteger(file.bytes) || file.bytes < 0
          || !/^(?:644|755)$/.test(file.mode ?? '')) {
        throw new Error('Source inventory evidence contains an unsafe file entry');
      }
      addSha256(context.identifiers, file.sha256, artifactName);
      context.paths.add(file.path);
    }
    return context;
  }

  if (artifactName === 'manifest.json') {
    const value = parseJsonObject(input, 'Fixture manifest');
    if (value.schemaVersion !== 1 || !/^[0-9a-f]{32,64}$/.test(value.runNonce ?? '')
        || typeof value.companyId !== 'string' || !value.fixture || typeof value.fixture !== 'object') {
      throw new Error('Fixture manifest evidence failed its schema boundary');
    }
    addSha256(context.identifiers, value.databaseFingerprint, artifactName);
    context.identifiers.add(value.runNonce);
    return context;
  }

  if (artifactName === 'config.json') {
    const value = parseJsonObject(input, 'Run configuration');
    if (value.schemaVersion !== 1 || !/^[0-9a-f]{32,64}$/.test(value.runNonce ?? '')
        || typeof value.gatewayPort !== 'number' || typeof value.backendPort !== 'number') {
      throw new Error('Run configuration evidence failed its schema boundary');
    }
    context.identifiers.add(value.runNonce);
    addCommit(context.identifiers, value.commit, artifactName);
    addCommit(context.identifiers, value.tree, artifactName);
    return context;
  }

  if (artifactName === 'native-summary.json') {
    const value = parseJsonObject(input, 'Native summary');
    if (value.schemaVersion !== 1 || value.status !== 'PASS' || value.platform !== 'IOS_SIMULATOR'
        || value.application?.bundleIdentifier !== 'com.neryth.cmms'
        || value.cameraFixture?.exifExpected !== false) {
      throw new Error('Native summary evidence failed its schema boundary');
    }
    addCommit(context.identifiers, value.sourceCommit, artifactName);
    for (const digest of [
      value.application.binarySha256,
      value.application.jsBundleSha256,
      value.application.privacyManifestSha256,
      value.cameraFixture.sourceSha256,
      value.cameraFixture.expectedSanitizedSha256,
    ]) addSha256(context.identifiers, digest, artifactName);
    return context;
  }

  if (artifactName === 'native-db-verification.json') {
    const value = parseJsonObject(input, 'Native database verification');
    if (value.schemaVersion !== 1 || value.status !== 'PASS' || value.attachment?.state !== 'AVAILABLE'
        || value.attachment?.scannerStatus !== 'CLEAN' || value.attachment?.exifPresent !== false) {
      throw new Error('Native database verification evidence failed its schema boundary');
    }
    addSha256(context.identifiers, value.attachment.sha256, artifactName);
    return context;
  }

  const maestro = /^maestro-(offline|relaunch|reconnect)-summary\.json$/.exec(artifactName);
  if (maestro) {
    const value = parseJsonObject(input, 'Maestro summary');
    const flows = {
      offline: 'P0 offline submit',
      relaunch: 'P0 durable relaunch recovery',
      reconnect: 'P0 reconnect to immutable applied receipt',
    };
    if (value.schemaVersion !== 1 || value.status !== 'PASS' || value.expectedFlow !== flows[maestro[1]]
        || !Number.isSafeInteger(value.tests) || value.tests < 1
        || value.failures !== 0 || value.errors !== 0 || value.skipped !== 0) {
      throw new Error('Maestro summary evidence failed its schema boundary');
    }
    addSha256(context.identifiers, value.junitSha256, artifactName);
  }
  return context;
}

function secretValues(secretFiles) {
  const values = new Set();
  for (const file of secretFiles) {
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 64 * 1024) throw new Error('Secret source file is unsafe');
    for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
      const value = line.trim();
      if (value.length >= 8) values.add(value);
    }
  }
  return [...values].sort((left, right) => right.length - left.length);
}

export function redactEvidence(input, knownSecrets = [], safeRepositoryPaths = new Set(), safeIdentifiers = new Set()) {
  let output = input;
  for (const secret of knownSecrets) {
    const variants = new Set([secret, encodeURIComponent(secret), Buffer.from(secret).toString('base64')]);
    for (const variant of variants) {
      if (variant.length >= 8) output = output.replace(new RegExp(escapeRegExp(variant), 'g'), '[REDACTED_KNOWN_SECRET]');
    }
  }
  output = output
    .replace(/(authorization\s*:\s*)(?:bearer\s+)?[^\s,;}\]]+/gi, '$1[REDACTED_AUTHORIZATION]')
    .replace(/(bearer\s+)[A-Za-z0-9._~+/-]+=*/gi, '$1[REDACTED_BEARER]')
    .replace(new RegExp(`("${SECRET_KEY}"\\s*:\\s*)"(?:\\\\.|[^"\\\\])*"`, 'gis'), '$1"[REDACTED_JSON]"')
    .replace(new RegExp(`('(?:${SECRET_KEY})'\\s*:\\s*)'(?:\\\\.|[^'\\\\])*'`, 'gis'), '$1\'[REDACTED_OBJECT]\'')
    .replace(new RegExp(`((?:^|[\\s,{])${SECRET_KEY}\\s*[=:]\\s*)(?:"(?:\\\\.|[^"\\\\])*"|'(?:\\\\.|[^'\\\\])*'|[^\\s,;}\\]]+)`, 'gim'), '$1[REDACTED_VALUE]')
    .replace(new RegExp(`([?&](?:${SECRET_KEY})=)[^&#\\s]*`, 'gi'), '$1[REDACTED_QUERY]')
    .replace(/-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----[\s\S]*?-----END (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/g, '[REDACTED_PRIVATE_KEY]')
    .replace(JWT_PATTERN, '[REDACTED_JWT]')
    .replace(ENTROPY_PATTERN, (candidate, offset, source) => {
      if (isSafeEvidenceIdentifier(candidate, offset, source, safeRepositoryPaths, safeIdentifiers) || /^\[REDACTED_[A-Z_]+\]$/.test(candidate)) return candidate;
      return /^[0-9a-f]{40,128}$/i.test(candidate) || entropy(candidate) >= 4
        ? '[REDACTED_HIGH_ENTROPY]'
        : candidate;
    });
  return output;
}

export function validateRedactedEvidence(output, knownSecrets = [], safeRepositoryPaths = new Set(), safeIdentifiers = new Set()) {
  for (const secret of knownSecrets) {
    for (const variant of [secret, encodeURIComponent(secret), Buffer.from(secret).toString('base64')]) {
      if (variant.length >= 8 && output.includes(variant)) throw new Error('Known secret remained after redaction');
    }
  }
  if (JWT_PATTERN.test(output)) throw new Error('JWT-like credential remained after redaction');
  JWT_PATTERN.lastIndex = 0;
  for (const line of output.split(/\r?\n/)) {
    const authorization = /authorization\s*:\s*(.*)$/i.exec(line);
    if (authorization?.[1] && !authorization[1].trim().startsWith('[REDACTED_')) {
      throw new Error('Authorization value remained after redaction');
    }
  }
  for (const match of output.matchAll(ENTROPY_PATTERN)) {
    const candidate = match[0];
    if (isSafeEvidenceIdentifier(candidate, match.index ?? 0, output, safeRepositoryPaths, safeIdentifiers) || candidate.startsWith('REDACTED_')) continue;
    if (/^[0-9a-f]{40,128}$/i.test(candidate) || entropy(candidate) >= 4) {
      throw new Error('High-entropy credential-like value remained after redaction');
    }
  }
}

export function redactEvidenceFile(inputPath, outputPath, secretFiles = []) {
  const inputStat = fs.lstatSync(inputPath);
  if (!inputStat.isFile() || inputStat.isSymbolicLink() || inputStat.size > MAX_INPUT_BYTES) {
    throw new Error('Evidence input is unsafe or exceeds the bounded size');
  }
  const outputParent = fs.lstatSync(path.dirname(outputPath));
  if (!outputParent.isDirectory() || outputParent.isSymbolicLink()) throw new Error('Evidence output directory is unsafe');
  const secrets = secretValues(secretFiles);
  const input = fs.readFileSync(inputPath, 'utf8');
  const artifact = validatedArtifactContext(inputPath, input);
  const redacted = redactEvidence(input, secrets, artifact.paths, artifact.identifiers);
  validateRedactedEvidence(redacted, secrets, artifact.paths, artifact.identifiers);
  const descriptor = fs.openSync(outputPath, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
  try {
    fs.writeFileSync(descriptor, redacted, 'utf8');
    fs.fsyncSync(descriptor);
  } finally {
    fs.closeSync(descriptor);
  }
  return crypto.createHash('sha256').update(redacted).digest('hex');
}

function optionValues(arguments_, name) {
  const values = [];
  for (let index = 0; index < arguments_.length; index += 1) {
    if (arguments_[index] === name) values.push(arguments_[index + 1]);
  }
  return values;
}

function requiredOption(arguments_, name) {
  const index = arguments_.indexOf(name);
  const value = index >= 0 ? arguments_[index + 1] : '';
  if (!value) throw new Error(`Missing ${name}`);
  return value;
}

const isMain = process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;
if (isMain) {
  try {
    const arguments_ = process.argv.slice(2);
    redactEvidenceFile(
      requiredOption(arguments_, '--input'),
      requiredOption(arguments_, '--output'),
      optionValues(arguments_, '--secret-file'),
    );
  } catch (error) {
    process.stderr.write(`mobile E2E evidence redaction failed: ${error instanceof Error ? error.message : 'unknown error'}\n`);
    process.exitCode = 1;
  }
}
