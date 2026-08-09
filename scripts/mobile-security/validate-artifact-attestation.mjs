#!/usr/bin/env node

import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { readFile, stat } from 'node:fs/promises';
import { dirname, isAbsolute, resolve } from 'node:path';
import { validateMobileSbom } from './validate-sbom.mjs';

const root = resolve(new URL('../..', import.meta.url).pathname);
const [recordArg, artifactArg, ...optionArgs] = process.argv.slice(2);
if (!recordArg || !artifactArg) {
  console.error('Usage: validate-artifact-attestation.mjs RECORD.json ARTIFACT [--verify-repo OWNER/REPO --signer-workflow OWNER/REPO/.github/workflows/FILE --source-ref REF]');
  process.exit(2);
}

const verificationOptions = { repository: '', signerWorkflow: '', sourceRef: '' };
for (let index = 0; index < optionArgs.length; index += 2) {
  const flag = optionArgs[index];
  const value = optionArgs[index + 1];
  if (!value) {
    console.error(`FAIL: missing value for ${flag ?? 'verification option'}`);
    process.exit(2);
  }
  if (flag === '--verify-repo') verificationOptions.repository = value;
  else if (flag === '--signer-workflow') verificationOptions.signerWorkflow = value;
  else if (flag === '--source-ref') verificationOptions.sourceRef = value;
  else {
    console.error(`FAIL: unsupported verification option ${flag}`);
    process.exit(2);
  }
}
const verificationOptionCount = Object.values(verificationOptions).filter(Boolean).length;
if (verificationOptionCount !== 0 && verificationOptionCount !== 3) {
  console.error('FAIL: verified mode requires --verify-repo, --signer-workflow, and --source-ref together');
  process.exit(2);
}

const digest = async (path) => createHash('sha256').update(await readFile(path)).digest('hex');
const errors = [];
const assert = (condition, message) => { if (!condition) errors.push(message); };
const assertExactKeys = (value, expected, label) => {
  assert(value && typeof value === 'object' && !Array.isArray(value), `${label} must be an object`);
  if (!value || typeof value !== 'object' || Array.isArray(value)) return;
  const actual = Object.keys(value).sort();
  const required = [...expected].sort();
  assert(JSON.stringify(actual) === JSON.stringify(required), `${label} contains missing or unknown fields`);
};
const shaPattern = /^[0-9a-f]{64}$/u;
const commitPattern = /^[0-9a-f]{40}$/u;
const repositoryPattern = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/u;
const signerWorkflowPattern = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/[.]github\/workflows\/[A-Za-z0-9_.-]+$/u;
const sourceRefPattern = /^refs\/(?:heads|tags)\/\S+$/u;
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

assertExactKeys(record, ['schemaVersion', 'recordState', 'subject', 'source', 'build', 'inputs', 'provenance'], 'record');
assertExactKeys(record.subject, ['name', 'sizeBytes', 'sha256'], 'subject');
assertExactKeys(record.source, ['repository', 'commit', 'treeState'], 'source');
assertExactKeys(record.build, ['verificationState', 'platform', 'version', 'buildNumber', 'builderId', 'workflow', 'runId', 'createdAt'], 'build');
assertExactKeys(record.inputs, ['lockfiles', 'sbom', 'storeMetadata', 'expectedPrivacyManifest', 'nativePrivacyManifest'], 'inputs');
assertExactKeys(record.provenance, ['provider', 'verificationState', 'proof', 'policy'], 'provenance');
if (record.provenance?.proof !== null) assertExactKeys(record.provenance?.proof, ['path', 'sha256'], 'provenance.proof');
if (record.provenance?.proof !== null) {
  assert(typeof record.provenance.proof.path === 'string' && !isAbsolute(record.provenance.proof.path) && !record.provenance.proof.path.split('/').includes('..'), 'provenance proof path must be a portable bundle-relative path');
}
if (record.provenance?.policy !== null) {
  assertExactKeys(record.provenance?.policy, [
    'repository', 'signerWorkflow', 'sourceRef', 'sourceDigest', 'predicateType', 'denySelfHostedRunners',
  ], 'provenance.policy');
}

assert(record.schemaVersion === 1, 'schemaVersion must be 1');
assert(['UNSIGNED_DRAFT', 'VERIFIED_SIGNED_ATTESTATION'].includes(record.recordState), 'invalid recordState');
assert(shaPattern.test(record?.subject?.sha256 ?? ''), 'subject SHA-256 is invalid');
assert(typeof record?.subject?.name === 'string' && record.subject.name.length > 0, 'subject name is required');
assert(Number.isInteger(record?.subject?.sizeBytes) && record.subject.sizeBytes > 0, 'subject size must be a positive integer');
assert(commitPattern.test(record?.source?.commit ?? ''), 'source commit must be an immutable 40-character SHA');
assert(typeof record?.source?.repository === 'string' && record.source.repository.length > 0, 'source repository is required');
assert(['CLEAN', 'DIRTY'].includes(record?.source?.treeState), 'invalid source treeState');
assert(['ios', 'android'].includes(record?.build?.platform), 'invalid build platform');
assert(record?.build?.verificationState === 'UNVERIFIED_LABELS', 'build metadata must remain explicitly unverified labels');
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
  assertExactKeys(item, ['path', 'sha256'], 'input digest');
  assert(typeof item?.path === 'string' && item.path.length > 0, 'input path is required');
  assert(typeof item?.path === 'string' && !isAbsolute(item.path) && !item.path.split('/').includes('..'), 'input paths must be portable relative logical paths');
  assert(shaPattern.test(item?.sha256 ?? ''), `invalid input digest for ${item?.path ?? 'unknown'}`);
}

const expectedInputPaths = {
  lockfiles: ['package-lock.json', 'shared/package-lock.json', 'mobile/package-lock.json'].sort(),
  storeMetadata: 'docs/mobile-v1/store/metadata.json',
  expectedPrivacyManifest: 'docs/mobile-v1/privacy/PrivacyInfo.expected.xcprivacy',
  nativePrivacyManifest: 'mobile/ios/NerythCMMS/PrivacyInfo.xcprivacy',
};
const recordedLockfiles = (record?.inputs?.lockfiles ?? []).map((item) => item.path ?? '').sort();
assert(recordedLockfiles.length === 3, 'exactly the root, shared, and mobile lockfiles are required');
assert(JSON.stringify(recordedLockfiles) === JSON.stringify(expectedInputPaths.lockfiles), 'lockfile paths do not match the release contract');
for (const field of ['storeMetadata', 'expectedPrivacyManifest', 'nativePrivacyManifest']) {
  assert(record?.inputs?.[field]?.path === expectedInputPaths[field], `${field} path does not match the release contract`);
}

const recordDirectory = dirname(resolve(recordArg));
const resolvedDigestFiles = [
  ...(record?.inputs?.lockfiles ?? []).map((item) => ({ ...item, actualPath: resolve(root, item.path ?? '') })),
  { ...record?.inputs?.sbom, actualPath: resolve(recordDirectory, record?.inputs?.sbom?.path ?? '') },
  { ...record?.inputs?.storeMetadata, actualPath: resolve(root, record?.inputs?.storeMetadata?.path ?? '') },
  { ...record?.inputs?.expectedPrivacyManifest, actualPath: resolve(root, record?.inputs?.expectedPrivacyManifest?.path ?? '') },
  { ...record?.inputs?.nativePrivacyManifest, actualPath: resolve(root, record?.inputs?.nativePrivacyManifest?.path ?? '') },
];
const gitHead = spawnSync('git', ['-C', root, 'rev-parse', 'HEAD'], { encoding: 'utf8' });
assert(gitHead.status === 0 && gitHead.stdout.trim() === record.source.commit, 'record source commit must match the current checkout HEAD');
if (record.recordState === 'VERIFIED_SIGNED_ATTESTATION') {
  const gitStatus = spawnSync('git', ['-C', root, 'status', '--porcelain', '--untracked-files=all'], { encoding: 'utf8' });
  assert(gitStatus.status === 0 && gitStatus.stdout.length === 0, 'verified record requires the current checkout to remain clean');
  for (const item of [
    ...(record?.inputs?.lockfiles ?? []),
    record?.inputs?.storeMetadata,
    record?.inputs?.expectedPrivacyManifest,
  ]) {
    const committed = spawnSync('git', ['-C', root, 'show', `${record.source.commit}:${item.path}`], { encoding: null, maxBuffer: 64 * 1024 * 1024 });
    if (committed.status !== 0 || !committed.stdout) {
      errors.push(`committed input is unavailable: ${item.path}`);
    } else {
      const committedDigest = createHash('sha256').update(committed.stdout).digest('hex');
      assert(committedDigest === item.sha256, `input digest is not from the attested commit: ${item.path}`);
    }
  }
}

if (record.recordState === 'VERIFIED_SIGNED_ATTESTATION') {
  assert(verificationOptionCount === 3, 'verified record requires exactly three live GitHub verification policy arguments');
  assert(repositoryPattern.test(verificationOptions.repository), 'verified repository argument must be OWNER/REPO');
  assert(signerWorkflowPattern.test(verificationOptions.signerWorkflow), 'verified signer workflow argument is invalid');
  assert(sourceRefPattern.test(verificationOptions.sourceRef), 'verified source ref argument is invalid');
  assert(record.source.treeState === 'CLEAN', 'verified record requires a clean source tree');
  assert(record.provenance.provider === 'github-artifact-attestation', 'verified record requires GitHub artifact attestation provenance');
  assert(record.provenance.verificationState === 'VERIFIED', 'verified record requires VERIFIED provenance');
  assert(record.provenance.proof && shaPattern.test(record.provenance.proof.sha256 ?? ''), 'verified record requires a proof digest');
  assert(record.provenance.policy?.repository === verificationOptions.repository, 'verified repository policy must be supplied and match the record');
  assert(record.provenance.policy?.signerWorkflow === verificationOptions.signerWorkflow, 'verified signer workflow policy must be supplied and match the record');
  assert(record.provenance.policy?.sourceRef === verificationOptions.sourceRef, 'verified source ref policy must be supplied and match the record');
  assert(record.provenance.policy?.sourceDigest === record.source.commit, 'verified source digest must match the immutable record commit');
  assert(record.provenance.policy?.predicateType === 'https://slsa.dev/provenance/v1', 'verified predicate policy must require SLSA provenance v1');
  assert(record.provenance.policy?.denySelfHostedRunners === true, 'verified policy must deny self-hosted runners');
} else {
  assert(record.provenance.provider === 'none', 'unsigned draft cannot name a provenance provider');
  assert(record.provenance.verificationState === 'NOT_VERIFIED', 'unsigned draft must remain NOT_VERIFIED');
  assert(record.provenance.proof === null, 'unsigned draft cannot carry a proof');
  assert(record.provenance.policy === null, 'unsigned draft cannot carry a verification policy');
  assert(verificationOptionCount === 0, 'verification options cannot be used with an unsigned draft');
}
assert(!secretPattern.test(raw), 'record resembles a live secret');
assert(!placeholderPattern.test(raw), 'record contains placeholder text');

try {
  const artifactPath = resolve(artifactArg);
  const artifactStat = await stat(artifactPath);
  assert(artifactStat.size === record.subject.sizeBytes, 'artifact size does not match record');
  assert(await digest(artifactPath) === record.subject.sha256, 'artifact digest does not match record');
  for (const item of resolvedDigestFiles) {
    assert(await digest(item.actualPath) === item.sha256, `input digest drift: ${item.path}`);
  }
  if (record.provenance.proof) {
    assert(await digest(resolve(recordDirectory, record.provenance.proof.path)) === record.provenance.proof.sha256, 'verification proof digest drift');
  }
} catch (error) {
  errors.push(`file verification failed: ${error.message}`);
}

try {
  await validateMobileSbom(resolve(recordDirectory, record?.inputs?.sbom?.path ?? ''));
} catch (error) {
  errors.push(`SBOM validation failed: ${error.message}`);
}

if (record.recordState === 'VERIFIED_SIGNED_ATTESTATION' && verificationOptionCount === 3) {
  const privacyParity = spawnSync('bash', [resolve(root, 'scripts/mobile-security/privacy-diff.sh')], { encoding: 'utf8' });
  if (privacyParity.error || privacyParity.status !== 0) errors.push('generated native privacy manifest does not match the committed expected manifest');
  const verifySubject = async (path, label) => {
    const result = spawnSync('gh', [
      'attestation', 'verify', path,
      '--repo', verificationOptions.repository,
      '--signer-workflow', verificationOptions.signerWorkflow,
      '--source-ref', verificationOptions.sourceRef,
      '--source-digest', record.source.commit,
      '--deny-self-hosted-runners',
      '--predicate-type', 'https://slsa.dev/provenance/v1',
      '--format', 'json',
    ], { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 });
    if (result.error || result.status !== 0) {
      errors.push(`GitHub ${label} attestation verification failed or was unavailable`);
      return;
    }
    try {
      const verified = JSON.parse(result.stdout);
      const subjectDigest = await digest(path);
      const exactSubject = Array.isArray(verified) && verified.some((entry) => {
        const statement = entry?.verificationResult?.statement;
        return statement?.predicateType === 'https://slsa.dev/provenance/v1'
          && Array.isArray(statement.subject)
          && statement.subject.some((subject) => subject?.digest?.sha256 === subjectDigest);
      });
      assert(exactSubject, `GitHub verification did not bind the exact ${label} SHA-256`);
    } catch {
      errors.push(`GitHub ${label} verification output was invalid or did not contain an exact subject binding`);
    }
  };
  await verifySubject(resolve(artifactArg), 'artifact');
  await verifySubject(resolve(recordDirectory, record.inputs.sbom.path), 'SBOM');
}

if (errors.length > 0) {
  console.error(`FAIL: artifact attestation validation found ${errors.length} issue(s):`);
  for (const error of errors) console.error(`- ${error}`);
  process.exit(1);
}

console.log(`PASS: ${record.recordState} record matches artifact and ${digestFiles.length} input digest(s)`);
if (record.recordState === 'UNSIGNED_DRAFT') console.log('NOTICE: unsigned inventory is not release authorization');
