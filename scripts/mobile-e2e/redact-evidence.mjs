#!/usr/bin/env node
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const MAX_INPUT_BYTES = 8 * 1024 * 1024;
const SECRET_KEY = '(?:authorization|cookie|set-cookie|password|passphrase|token|access[_-]?token|refresh[_-]?token|challenge[_-]?token|workspace[_-]?token|lease[_-]?token|jwt|secret|signature|sig|cap(?:ability)?|api[_-]?key|uploadId)';
const JWT_PATTERN = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g;
const ENTROPY_PATTERN = /\b[A-Za-z0-9+/_=-]{40,512}\b/g;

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

function isSafeEvidenceIdentifier(value) {
  return /^[0-9a-f]{40,128}$/i.test(value)
    || /^[0-9a-f]{32,64}(?:\/[A-Za-z0-9._-]{1,64})+$/i.test(value)
    || /^(?:backend|mobile|scripts|shared)\/[A-Za-z0-9._()/-]+$/.test(value);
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

export function redactEvidence(input, knownSecrets = []) {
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
    .replace(ENTROPY_PATTERN, (candidate) => {
      if (isSafeEvidenceIdentifier(candidate) || /^\[REDACTED_[A-Z_]+\]$/.test(candidate)) return candidate;
      return entropy(candidate) >= 4 ? '[REDACTED_HIGH_ENTROPY]' : candidate;
    });
  return output;
}

export function validateRedactedEvidence(output, knownSecrets = []) {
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
    if (isSafeEvidenceIdentifier(candidate) || candidate.startsWith('REDACTED_')) continue;
    if (entropy(candidate) >= 4) throw new Error('High-entropy credential-like value remained after redaction');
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
  const redacted = redactEvidence(fs.readFileSync(inputPath, 'utf8'), secrets);
  validateRedactedEvidence(redacted, secrets);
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
