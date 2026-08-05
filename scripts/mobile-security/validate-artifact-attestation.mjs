#!/usr/bin/env node

import { createHash } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { resolve } from 'node:path';

const [recordArg, artifactArg] = process.argv.slice(2);
if (!recordArg || !artifactArg) {
  console.error('Usage: validate-artifact-attestation.mjs RECORD.json ARTIFACT');
  process.exit(2);
}

const digest = async (path) => createHash('sha256').update(await readFile(path)).digest('hex');
const errors = [];
const assert = (condition, message) => { if (!condition) errors.push(message); };
const shaPattern = /^[0-9a-f]{64}$/u;
const commitPattern = /^[0-9a-f]{40}$/u;
const secretPattern = /(?:-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----|\bsk-(?:live|proj)-[A-Za-z0-9_-]{12,}|\bAKIA[0-9A-Z]{16}\b|\bgh[opsu]_[A-Za-z0-9]{30,})/u;
const placeholderPattern = /(?:\bTODO\b|\bTBD\b|\bFIXME\b|\bREPLACE(?:_ME| AT RUNTIME)?\b|lorem ipsum)/iu;

let record;
let raw;
try {
  raw = await readFile(resolve(recordArg), 'utf8');
  record = JSON.parse(raw);
} catch (error) {
  console.error(`FAIL: record is not readable JSON: ${error.message}`);
  process.exit(1);
}

assert(record.schemaVersion === 1, 'schemaVersion must be 1');
assert(['UNSIGNED_DRAFT', 'VERIFIED_SIGNED_ATTESTATION'].includes(record.recordState), 'invalid recordState');
assert(shaPattern.test(record?.subject?.sha256 ?? ''), 'subject SHA-256 is invalid');
assert(Number.isInteger(record?.subject?.sizeBytes) && record.subject.sizeBytes > 0, 'subject size must be a positive integer');
assert(commitPattern.test(record?.source?.commit ?? ''), 'source commit must be an immutable 40-character SHA');
assert(['CLEAN', 'DIRTY'].includes(record?.source?.treeState), 'invalid source treeState');
assert(['ios', 'android'].includes(record?.build?.platform), 'invalid build platform');
assert(!Number.isNaN(Date.parse(record?.build?.createdAt ?? '')), 'build.createdAt must be an ISO date-time');

for (const field of ['version', 'buildNumber', 'builderId', 'workflow', 'runId']) {
  assert(typeof record?.build?.[field] === 'string' && record.build[field].length > 0, `build.${field} is required`);
}

const digestFiles = [
  ...(record?.inputs?.lockfiles ?? []),
  record?.inputs?.sbom,
  record?.inputs?.storeMetadata,
  record?.inputs?.expectedPrivacyManifest,
  record?.inputs?.nativePrivacyManifest,
].filter(Boolean);
assert((record?.inputs?.lockfiles ?? []).length >= 1, 'at least one lockfile digest is required');
assert(digestFiles.length >= 5, 'all input digest records are required');
for (const item of digestFiles) {
  assert(typeof item?.path === 'string' && item.path.length > 0, 'input path is required');
  assert(shaPattern.test(item?.sha256 ?? ''), `invalid input digest for ${item?.path ?? 'unknown'}`);
}

assert(record?.provenance?.provider === 'github-artifact-attestation', 'unsupported provenance provider');
if (record.recordState === 'VERIFIED_SIGNED_ATTESTATION') {
  assert(record.source.treeState === 'CLEAN', 'verified record requires a clean source tree');
  assert(record.provenance.verificationState === 'VERIFIED', 'verified record requires VERIFIED provenance');
  assert(record.provenance.proof && shaPattern.test(record.provenance.proof.sha256 ?? ''), 'verified record requires a proof digest');
} else {
  assert(record.provenance.verificationState === 'NOT_VERIFIED', 'unsigned draft must remain NOT_VERIFIED');
  assert(record.provenance.proof === null, 'unsigned draft cannot carry a proof');
}
assert(!secretPattern.test(raw), 'record resembles a live secret');
assert(!placeholderPattern.test(raw), 'record contains placeholder text');

try {
  const artifactPath = resolve(artifactArg);
  const artifactStat = await stat(artifactPath);
  assert(artifactStat.size === record.subject.sizeBytes, 'artifact size does not match record');
  assert(await digest(artifactPath) === record.subject.sha256, 'artifact digest does not match record');
  for (const item of digestFiles) {
    assert(await digest(item.path) === item.sha256, `input digest drift: ${item.path}`);
  }
  if (record.provenance.proof) {
    assert(await digest(record.provenance.proof.path) === record.provenance.proof.sha256, 'verification proof digest drift');
  }
} catch (error) {
  errors.push(`file verification failed: ${error.message}`);
}

if (errors.length > 0) {
  console.error(`FAIL: artifact attestation validation found ${errors.length} issue(s):`);
  for (const error of errors) console.error(`- ${error}`);
  process.exit(1);
}

console.log(`PASS: ${record.recordState} record matches artifact and ${digestFiles.length} input digest(s)`);
if (record.recordState === 'UNSIGNED_DRAFT') console.log('NOTICE: unsigned inventory is not release authorization');
