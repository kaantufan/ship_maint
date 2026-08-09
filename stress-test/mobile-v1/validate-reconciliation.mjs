#!/usr/bin/env node

import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { basename, dirname, resolve } from 'node:path';
import { readFile } from 'node:fs/promises';
import { parseCanonicalOrigin, validateDnsResolutionReceipt } from './target-guard.mjs';

const reconciliationPath = process.argv[2];
const collectorPath = process.argv[3];
const summaryPaths = process.argv.slice(4);
if (!reconciliationPath || !collectorPath || summaryPaths.length === 0) {
  console.error('Usage: validate-reconciliation.mjs RECONCILIATION.json COLLECTOR_EVIDENCE.json SUMMARY.json [SUMMARY.json ...]');
  process.exit(2);
}

const errors = [];
const exactKeys = (value, keys, path) => {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    errors.push(`${path} must be an object`);
    return false;
  }
  const actual = Object.keys(value).sort();
  const expected = [...keys].sort();
  if (actual.length !== expected.length || !expected.every((key, index) => actual[index] === key)) {
    errors.push(`${path} contains missing or unknown fields`);
    return false;
  }
  return true;
};
const integerAtLeast = (value, minimum, path) => {
  if (!Number.isInteger(value) || value < minimum) errors.push(`${path} must be an integer at least ${minimum}`);
};
const harnessContractFiles = [
  'stress-test/mobile-v1/mobile-capacity.js',
  'stress-test/mobile-v1/credential-contract.mjs',
  'stress-test/mobile-v1/credentials.schema.json',
  'stress-test/mobile-v1/run.sh',
  'stress-test/mobile-v1/analyze-summary.mjs',
  'stress-test/mobile-v1/validate-reconciliation.mjs',
  'stress-test/mobile-v1/reconciliation.schema.json',
  'stress-test/mobile-v1/target-guard.mjs',
  'stress-test/mobile-v1/dns-resolution-receipt.schema.json',
];
const repositoryRoot = resolve(new URL('../..', import.meta.url).pathname);
const committedHarnessDigest = (sourceCommit) => {
  if (!/^[0-9a-f]{40}$/u.test(sourceCommit ?? '')) return null;
  const hash = createHash('sha256');
  for (const [index, file] of harnessContractFiles.entries()) {
    const committed = spawnSync('git', ['-C', repositoryRoot, 'show', `${sourceCommit}:${file}`], {
      encoding: null,
      maxBuffer: 64 * 1024 * 1024,
    });
    if (committed.status !== 0 || !committed.stdout) {
      errors.push(`git show ${sourceCommit}:${file} is unavailable; sourceCommit cannot bind committed harness bytes`);
      return null;
    }
    if (index > 0) hash.update('\u0000');
    hash.update(committed.stdout);
  }
  return hash.digest('hex');
};

let reconciliation;
try {
  reconciliation = JSON.parse(await readFile(resolve(reconciliationPath), 'utf8'));
} catch (error) {
  console.error(`FAIL: reconciliation is not readable JSON: ${error.message}`);
  process.exit(1);
}

const rootKeys = [
  'schemaVersion', 'runId', 'profile', 'collectorComplete', 'sessionTarget', 'reconnectsPerMinute',
  'durationMinutes', 'websocketAccepted', 'subscribeAcks', 'expectedDeliveries',
  'reconnectWebsocketAccepted', 'reconnectSubscribeAcks', 'reconnectExpectedDeliveries',
  'observedUniqueDeliveries', 'duplicateDeliveries', 'crossScopeDeliveries', 'scopeViolations',
  'unexpectedRealtimeEvents', 'unexpectedResponses', 'malformedBackpressure', 'droppedIterations',
  'dnsResolutionReceipt', 'collectorEvidence', 'collectorProvenance',
  'steadyIntervalStartMs', 'steadyIntervalEndMs', 'peakSessionSockets',
  'steadySessionSocketsMin', 'steadySessionSocketsMax', 'peakReconnectSockets', 'segmentSummaries',
];
exactKeys(reconciliation, rootKeys, 'reconciliation');
if (reconciliation.schemaVersion !== 1) errors.push('schemaVersion must be 1');
if (!/^[A-Za-z0-9][A-Za-z0-9._-]{7,127}$/u.test(reconciliation.runId ?? '') || /T(?:ODO)|T(?:BD)|EX(?:AMPLE)|REPLACE/iu.test(reconciliation.runId ?? '')) errors.push('runId must be a non-placeholder retained run identifier');
if (reconciliation.profile !== 'distributed') errors.push('profile must be distributed');
if (reconciliation.collectorComplete !== true) errors.push('collectorComplete must be true');
if (reconciliation.sessionTarget !== 25000) errors.push('sessionTarget must be exactly 25000');
if (reconciliation.reconnectsPerMinute !== 5000) errors.push('reconnectsPerMinute must be exactly 5000');
if (reconciliation.durationMinutes !== 15) errors.push('durationMinutes must be exactly 15 for the immutable distributed profile');
const requiredReconnects = Number.isInteger(reconciliation.durationMinutes) && reconciliation.durationMinutes >= 15
  ? reconciliation.reconnectsPerMinute * reconciliation.durationMinutes
  : 75000;
const requiredSockets = 25000 + requiredReconnects;
integerAtLeast(reconciliation.websocketAccepted, requiredSockets, 'websocketAccepted');
integerAtLeast(reconciliation.subscribeAcks, requiredSockets, 'subscribeAcks');
integerAtLeast(reconciliation.reconnectWebsocketAccepted, requiredReconnects, 'reconnectWebsocketAccepted');
integerAtLeast(reconciliation.reconnectSubscribeAcks, requiredReconnects, 'reconnectSubscribeAcks');
integerAtLeast(reconciliation.reconnectExpectedDeliveries, requiredReconnects, 'reconnectExpectedDeliveries');
integerAtLeast(reconciliation.expectedDeliveries, requiredSockets, 'expectedDeliveries');
integerAtLeast(reconciliation.observedUniqueDeliveries, requiredSockets, 'observedUniqueDeliveries');
if (reconciliation.steadyIntervalStartMs !== 30000 || reconciliation.steadyIntervalEndMs !== 890000) errors.push('approved steady interval must be exactly 30000 through 890000 ms');
integerAtLeast(reconciliation.peakSessionSockets, 25000, 'peakSessionSockets');
if (reconciliation.steadySessionSocketsMin !== 25000 || reconciliation.steadySessionSocketsMax !== 25000) errors.push('steady session socket range must be exactly 25000');
integerAtLeast(reconciliation.peakReconnectSockets, 0, 'peakReconnectSockets');
if (reconciliation.observedUniqueDeliveries !== reconciliation.expectedDeliveries) errors.push('observedUniqueDeliveries must exactly match expectedDeliveries');
exactKeys(reconciliation.collectorEvidence, ['fileName', 'sha256'], 'collectorEvidence');
if (!/^[A-Za-z0-9][A-Za-z0-9._-]{1,127}\.json$/u.test(reconciliation.collectorEvidence?.fileName ?? '')) errors.push('collectorEvidence.fileName is invalid');
if (!/^[0-9a-f]{64}$/u.test(reconciliation.collectorEvidence?.sha256 ?? '')) errors.push('collectorEvidence.sha256 is invalid');
exactKeys(reconciliation.dnsResolutionReceipt, ['fileName', 'sha256'], 'dnsResolutionReceipt');
if (!/^[A-Za-z0-9][A-Za-z0-9._-]{1,127}\.json$/u.test(reconciliation.dnsResolutionReceipt?.fileName ?? '')) errors.push('dnsResolutionReceipt.fileName is invalid');
if (!/^[0-9a-f]{64}$/u.test(reconciliation.dnsResolutionReceipt?.sha256 ?? '')) errors.push('dnsResolutionReceipt.sha256 is invalid');
exactKeys(reconciliation.collectorProvenance, ['verificationState', 'owner', 'deploymentReceipt', 'verificationReceipt'], 'collectorProvenance');
if (reconciliation.collectorProvenance?.verificationState !== 'EXTERNAL_MANUAL_VERIFIED') errors.push('BLOCKED: collector provenance requires EXTERNAL_MANUAL_VERIFIED external review');
if (!/^[A-Za-z0-9][A-Za-z0-9._-]{7,127}$/u.test(reconciliation.collectorProvenance?.owner ?? '') || /T(?:ODO)|T(?:BD)|EX(?:AMPLE)|REPLACE/iu.test(reconciliation.collectorProvenance?.owner ?? '')) errors.push('collectorProvenance.owner must name the accountable external reviewer role');
for (const field of ['deploymentReceipt', 'verificationReceipt']) {
  exactKeys(reconciliation.collectorProvenance?.[field], ['fileName', 'sha256'], `collectorProvenance.${field}`);
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{1,127}\.json$/u.test(reconciliation.collectorProvenance?.[field]?.fileName ?? '')) errors.push(`collectorProvenance.${field}.fileName is invalid`);
  if (!/^[0-9a-f]{64}$/u.test(reconciliation.collectorProvenance?.[field]?.sha256 ?? '')) errors.push(`collectorProvenance.${field}.sha256 is invalid`);
}
for (const field of [
  'duplicateDeliveries',
  'crossScopeDeliveries',
  'scopeViolations',
  'unexpectedRealtimeEvents',
  'unexpectedResponses',
  'malformedBackpressure',
  'droppedIterations',
]) {
  if (reconciliation[field] !== 0) errors.push(`${field} must be zero`);
}

if (!Array.isArray(reconciliation.segmentSummaries) || reconciliation.segmentSummaries.length === 0) {
  errors.push('segmentSummaries must be nonempty');
} else {
  for (const [index, entry] of reconciliation.segmentSummaries.entries()) {
    exactKeys(entry, ['segmentId', 'executionSegment', 'executionSegmentSequence', 'sourceCommit', 'harnessContractSha256', 'credentialConfigSha256', 'dnsReceiptSha256', 'k6VersionSha256', 'targetOrigin', 'protocolVersion', 'reconnectPreallocatedVUs', 'reconnectMaxVUs', 'runIdentitySha256', 'fileName', 'sha256', 'minWsAccepted', 'minSubscribeAcks', 'minRealtimeDeliveries', 'minReconnectAttempts', 'minRunDurationMinutes'], `segmentSummaries[${index}]`);
    if (!/^[a-z][a-z0-9-]{2,31}$/u.test(entry.segmentId ?? '')) errors.push(`segmentSummaries[${index}].segmentId is invalid`);
    if (typeof entry.executionSegment !== 'string' || typeof entry.executionSegmentSequence !== 'string') errors.push(`segmentSummaries[${index}] execution segment fields are invalid`);
    if (!/^[0-9a-f]{40}$/u.test(entry.sourceCommit ?? '')) errors.push(`segmentSummaries[${index}].sourceCommit must be an immutable commit SHA`);
    for (const field of ['credentialConfigSha256', 'dnsReceiptSha256', 'k6VersionSha256', 'runIdentitySha256']) {
      if (!/^[0-9a-f]{64}$/u.test(entry[field] ?? '')) errors.push(`segmentSummaries[${index}].${field} is invalid`);
    }
    let targetOrigin;
    try { targetOrigin = new URL(entry.targetOrigin).origin; } catch { targetOrigin = ''; }
    if (targetOrigin !== entry.targetOrigin || !entry.targetOrigin?.startsWith('https://')) errors.push(`segmentSummaries[${index}].targetOrigin must be a canonical HTTPS origin`);
    if (entry.protocolVersion !== '2') errors.push(`segmentSummaries[${index}].protocolVersion must be 2`);
    integerAtLeast(entry.reconnectPreallocatedVUs, 1, `segmentSummaries[${index}].reconnectPreallocatedVUs`);
    integerAtLeast(entry.reconnectMaxVUs, entry.reconnectPreallocatedVUs ?? 1, `segmentSummaries[${index}].reconnectMaxVUs`);
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{1,127}\.json$/u.test(entry.fileName ?? '')) errors.push(`segmentSummaries[${index}].fileName is invalid`);
    if (!/^[0-9a-f]{64}$/u.test(entry.sha256 ?? '')) errors.push(`segmentSummaries[${index}].sha256 is invalid`);
    for (const field of ['minWsAccepted', 'minSubscribeAcks', 'minRealtimeDeliveries', 'minReconnectAttempts']) {
      integerAtLeast(entry[field], 1, `segmentSummaries[${index}].${field}`);
    }
    integerAtLeast(entry.minRunDurationMinutes, 15, `segmentSummaries[${index}].minRunDurationMinutes`);
    const executionDigest = createHash('sha256').update(`${entry.executionSegment}\u0000${entry.executionSegmentSequence}`).digest('hex');
    const expectedRunIdentity = createHash('sha256').update([
      reconciliation.runId,
      entry.sourceCommit,
      entry.harnessContractSha256,
      entry.credentialConfigSha256,
      entry.dnsReceiptSha256,
      entry.k6VersionSha256,
      entry.targetOrigin,
      executionDigest,
      entry.protocolVersion,
      String(entry.minWsAccepted),
      String(entry.minSubscribeAcks),
      String(entry.minRealtimeDeliveries),
      String(entry.minReconnectAttempts),
      String(entry.reconnectPreallocatedVUs),
      String(entry.reconnectMaxVUs),
    ].join('\u0000')).digest('hex');
    if (entry.runIdentitySha256 !== expectedRunIdentity) errors.push(`segmentSummaries[${index}].runIdentitySha256 does not bind code, config, target, tool, and segment identity`);
  }
  if (new Set(reconciliation.segmentSummaries.map((entry) => entry.segmentId)).size !== reconciliation.segmentSummaries.length) errors.push('segmentSummaries segmentId values must be unique');
  if (new Set(reconciliation.segmentSummaries.map((entry) => entry.fileName)).size !== reconciliation.segmentSummaries.length) errors.push('segmentSummaries fileName values must be unique');
  if (new Set(reconciliation.segmentSummaries.map((entry) => entry.sha256)).size !== reconciliation.segmentSummaries.length) errors.push('segmentSummaries SHA-256 values must be unique');
  for (const field of ['sourceCommit', 'harnessContractSha256', 'credentialConfigSha256', 'dnsReceiptSha256', 'k6VersionSha256', 'targetOrigin', 'protocolVersion', 'reconnectPreallocatedVUs', 'reconnectMaxVUs']) {
    if (new Set(reconciliation.segmentSummaries.map((entry) => entry[field])).size !== 1) errors.push(`segmentSummaries must share one ${field}`);
  }
  const sourceCommit = reconciliation.segmentSummaries[0]?.sourceCommit;
  const committedDigest = committedHarnessDigest(sourceCommit);
  if (committedDigest && reconciliation.segmentSummaries.some((entry) => entry.harnessContractSha256 !== committedDigest)) {
    errors.push('segmentSummaries harnessContractSha256 does not match git show <sourceCommit>:<contract file> committed bytes');
  }
  const sequences = new Set(reconciliation.segmentSummaries.map((entry) => entry.executionSegmentSequence));
  if (sequences.size !== 1) {
    errors.push('segmentSummaries must share one executionSegmentSequence');
  } else {
    const sequence = reconciliation.segmentSummaries[0].executionSegmentSequence.split(',');
    const fraction = (point) => {
      if (point === '0') return 0;
      if (point === '1') return 1;
      const match = point.match(/^([1-9][0-9]*)\/([1-9][0-9]*)$/u);
      return match ? Number(match[1]) / Number(match[2]) : Number.NaN;
    };
    const values = sequence.map(fraction);
    if (sequence[0] !== '0' || sequence.at(-1) !== '1' || values.some((value) => !Number.isFinite(value)) || values.some((value, index) => index > 0 && value <= values[index - 1])) {
      errors.push('executionSegmentSequence must be a strictly increasing canonical 0-to-1 sequence');
    } else {
      const expectedSegments = sequence.slice(0, -1).map((start, index) => `${start}:${sequence[index + 1]}`);
      const retainedSegments = reconciliation.segmentSummaries.map((entry) => entry.executionSegment);
      if (new Set(retainedSegments).size !== retainedSegments.length || expectedSegments.length !== retainedSegments.length || expectedSegments.some((segment) => !retainedSegments.includes(segment))) errors.push('executionSegment values must provide complete non-overlapping sequence coverage');
    }
  }
  for (const field of ['minWsAccepted', 'minSubscribeAcks', 'minRealtimeDeliveries']) {
    const retainedMinimum = reconciliation.segmentSummaries.reduce((total, entry) => total + Number(entry[field] ?? 0), 0);
    if (retainedMinimum < requiredSockets) errors.push(`segmentSummaries ${field} total ${retainedMinimum} is below derived target ${requiredSockets}`);
  }
  const retainedReconnectMinimum = reconciliation.segmentSummaries.reduce((total, entry) => total + Number(entry.minReconnectAttempts ?? 0), 0);
  if (retainedReconnectMinimum < requiredReconnects) errors.push(`segmentSummaries minReconnectAttempts total ${retainedReconnectMinimum} is below derived target ${requiredReconnects}`);
}

let collector;
let collectorRaw;
try {
  collectorRaw = await readFile(resolve(collectorPath));
  if (collectorRaw.byteLength > 100 * 1024 * 1024) throw new Error('collector evidence exceeds 100 MiB');
  collector = JSON.parse(collectorRaw.toString('utf8'));
} catch (error) {
  console.error(`FAIL: collector evidence is not readable bounded JSON: ${error.message}`);
  process.exit(1);
}
exactKeys(collector, [
  'schemaVersion', 'runId', 'collectorComplete', 'keyAlgorithm',
  'sourceCommit', 'harnessContractSha256', 'credentialConfigSha256', 'k6VersionSha256', 'targetOrigin',
  'dnsReceiptSha256',
  'collectorArtifactSha256', 'collectorSourceCommit', 'deploymentIdentitySha256',
  'concurrencySamples',
  'sessionExpectedKeys', 'sessionObservedKeys', 'reconnectExpectedKeys', 'reconnectObservedKeys',
], 'collector evidence');
if (collector.schemaVersion !== 1) errors.push('collector evidence schemaVersion must be 1');
if (collector.runId !== reconciliation.runId) errors.push('collector evidence runId must match reconciliation');
if (collector.collectorComplete !== true) errors.push('collector evidence must be complete');
if (collector.keyAlgorithm !== 'sha256(companyId\\0principalId\\0deviceId\\0connectionSequence\\0eventId)') errors.push('collector evidence keyAlgorithm is invalid');
for (const field of ['collectorArtifactSha256', 'deploymentIdentitySha256']) {
  if (!/^[0-9a-f]{64}$/u.test(collector[field] ?? '')) errors.push(`collector evidence ${field} is invalid`);
}
if (!/^[0-9a-f]{40}$/u.test(collector.collectorSourceCommit ?? '')) errors.push('collector evidence collectorSourceCommit is invalid');
const firstSegment = reconciliation.segmentSummaries?.[0];
for (const field of ['sourceCommit', 'harnessContractSha256', 'credentialConfigSha256', 'dnsReceiptSha256', 'k6VersionSha256', 'targetOrigin']) {
  if (collector[field] !== firstSegment?.[field]) errors.push(`collector evidence ${field} must match segment identity`);
}
if (!Array.isArray(collector.concurrencySamples) || collector.concurrencySamples.length < 91) {
  errors.push('collector concurrencySamples must cover the full run at no more than 10-second intervals');
} else {
  for (const [index, sample] of collector.concurrencySamples.entries()) {
    exactKeys(sample, ['offsetMs', 'activeSessionSockets', 'activeReconnectSockets'], `concurrencySamples[${index}]`);
    if (!Number.isInteger(sample.offsetMs) || sample.offsetMs < 0 || sample.offsetMs > 900000) errors.push(`concurrencySamples[${index}].offsetMs is invalid`);
    if (!Number.isInteger(sample.activeSessionSockets) || sample.activeSessionSockets < 0) errors.push(`concurrencySamples[${index}].activeSessionSockets is invalid`);
    if (!Number.isInteger(sample.activeReconnectSockets) || sample.activeReconnectSockets < 0) errors.push(`concurrencySamples[${index}].activeReconnectSockets is invalid`);
    if (index > 0 && (sample.offsetMs <= collector.concurrencySamples[index - 1].offsetMs || sample.offsetMs - collector.concurrencySamples[index - 1].offsetMs > 10000)) errors.push('concurrencySamples must be strictly ordered with gaps no greater than 10 seconds');
  }
  if (collector.concurrencySamples[0].offsetMs !== 0 || collector.concurrencySamples.at(-1).offsetMs !== 900000) errors.push('concurrencySamples must bind offsets 0 through 900000 exactly');
  const peakSession = Math.max(...collector.concurrencySamples.map((sample) => sample.activeSessionSockets));
  const peakReconnect = Math.max(...collector.concurrencySamples.map((sample) => sample.activeReconnectSockets));
  const steadySamples = collector.concurrencySamples.filter((sample) => sample.offsetMs >= reconciliation.steadyIntervalStartMs && sample.offsetMs <= reconciliation.steadyIntervalEndMs);
  const steadyMinimum = steadySamples.length > 0 ? Math.min(...steadySamples.map((sample) => sample.activeSessionSockets)) : 0;
  const steadyMaximum = steadySamples.length > 0 ? Math.max(...steadySamples.map((sample) => sample.activeSessionSockets)) : 0;
  if (peakSession !== reconciliation.peakSessionSockets) errors.push('peakSessionSockets does not match raw collector samples');
  if (peakReconnect !== reconciliation.peakReconnectSockets) errors.push('peakReconnectSockets does not match raw collector samples');
  if (steadyMinimum !== reconciliation.steadySessionSocketsMin || steadyMaximum !== reconciliation.steadySessionSocketsMax) errors.push('steady session socket range does not match raw collector samples');
  if (steadySamples.some((sample) => sample.activeSessionSockets !== 25000)) errors.push('collector must show exactly 25000 active session sockets throughout the approved steady interval; reconnect sockets cannot mask session loss');
}
const hashArray = (value, path) => {
  if (!Array.isArray(value) || value.some((hash) => !/^[0-9a-f]{64}$/u.test(hash))) {
    errors.push(`${path} must contain only lowercase SHA-256 composite keys`);
    return [];
  }
  return value;
};
const sessionExpected = hashArray(collector.sessionExpectedKeys, 'sessionExpectedKeys');
const sessionObserved = hashArray(collector.sessionObservedKeys, 'sessionObservedKeys');
const reconnectExpected = hashArray(collector.reconnectExpectedKeys, 'reconnectExpectedKeys');
const reconnectObserved = hashArray(collector.reconnectObservedKeys, 'reconnectObservedKeys');
const expectedKeys = [...sessionExpected, ...reconnectExpected];
const observedKeys = [...sessionObserved, ...reconnectObserved];
const expectedSet = new Set(expectedKeys);
const observedSet = new Set(observedKeys);
const collectorDuplicateCount = observedKeys.length - observedSet.size;
const collectorCrossScopeCount = [...observedSet].filter((hash) => !expectedSet.has(hash)).length;
const collectorMissingCount = [...expectedSet].filter((hash) => !observedSet.has(hash)).length;
if (new Set(sessionExpected).size !== sessionExpected.length || new Set(reconnectExpected).size !== reconnectExpected.length || expectedSet.size !== expectedKeys.length) errors.push('collector expected composite keys must be globally unique');
if (sessionExpected.length !== 25000) errors.push(`collector sessionExpectedKeys must contain exactly 25000 entries, received ${sessionExpected.length}`);
if (reconnectExpected.length !== requiredReconnects) errors.push(`collector reconnectExpectedKeys must contain exactly ${requiredReconnects} entries, received ${reconnectExpected.length}`);
const sessionExpectedSet = new Set(sessionExpected);
const sessionObservedSet = new Set(sessionObserved);
const reconnectExpectedSet = new Set(reconnectExpected);
const reconnectObservedSet = new Set(reconnectObserved);
if (sessionObserved.length !== sessionObservedSet.size || sessionObservedSet.size !== sessionExpectedSet.size || [...sessionExpectedSet].some((hash) => !sessionObservedSet.has(hash)) || [...sessionObservedSet].some((hash) => !sessionExpectedSet.has(hash))) errors.push('collector session observed keys must exactly and uniquely match session expected keys');
if (reconnectObserved.length !== reconnectObservedSet.size || reconnectObservedSet.size !== reconnectExpectedSet.size || [...reconnectExpectedSet].some((hash) => !reconnectObservedSet.has(hash)) || [...reconnectObservedSet].some((hash) => !reconnectExpectedSet.has(hash))) errors.push('collector reconnect observed keys must exactly and uniquely match reconnect expected keys');
if (collectorMissingCount !== 0) errors.push(`collector is missing ${collectorMissingCount} expected delivery key(s)`);
if (collectorDuplicateCount !== reconciliation.duplicateDeliveries) errors.push('duplicateDeliveries does not match collector evidence');
if (collectorCrossScopeCount !== reconciliation.crossScopeDeliveries) errors.push('crossScopeDeliveries does not match collector evidence');
if (expectedKeys.length !== reconciliation.expectedDeliveries) errors.push('expectedDeliveries does not match collector evidence');
if (reconnectExpected.length !== reconciliation.reconnectExpectedDeliveries) errors.push('reconnectExpectedDeliveries does not match collector reconnect evidence');
if (sessionExpected.length !== reconciliation.expectedDeliveries - reconciliation.reconnectExpectedDeliveries) errors.push('session expected delivery partition must be exactly 25000');
if (observedSet.size - collectorCrossScopeCount !== reconciliation.observedUniqueDeliveries) errors.push('observedUniqueDeliveries does not match collector evidence');
const collectorDigest = createHash('sha256').update(collectorRaw).digest('hex');
if (basename(resolve(collectorPath)) !== reconciliation.collectorEvidence?.fileName) errors.push('collector evidence filename does not match reconciliation');
if (collectorDigest !== reconciliation.collectorEvidence?.sha256) errors.push('collector evidence digest does not match reconciliation');

const evidenceDirectory = dirname(resolve(reconciliationPath));
if (dirname(resolve(collectorPath)) !== evidenceDirectory) errors.push('collector evidence must be retained beside the reconciliation record');
const readBoundReceipt = async (reference, label) => {
  if (!reference?.fileName) return { document: null, digest: '' };
  const path = resolve(evidenceDirectory, reference.fileName);
  if (dirname(path) !== evidenceDirectory) {
    errors.push(`${label} must remain inside the reconciliation evidence directory`);
    return { document: null, digest: '' };
  }
  try {
    const raw = await readFile(path);
    if (raw.byteLength > 1024 * 1024) throw new Error('receipt exceeds 1 MiB');
    const receiptDigest = createHash('sha256').update(raw).digest('hex');
    if (receiptDigest !== reference.sha256) errors.push(`${label} digest does not match reconciliation`);
    return { document: JSON.parse(raw.toString('utf8')), digest: receiptDigest };
  } catch (error) {
    errors.push(`${label} is not readable bounded JSON: ${error.message}`);
    return { document: null, digest: '' };
  }
};
const dnsResolution = await readBoundReceipt(reconciliation.dnsResolutionReceipt, 'DNS resolution receipt');
if (dnsResolution.digest !== firstSegment?.dnsReceiptSha256) errors.push('DNS resolution receipt digest must match every segment run identity');
try {
  const target = parseCanonicalOrigin(firstSegment?.targetOrigin ?? '');
  const receiptReviewInstant = Date.parse(dnsResolution.document?.reviewedAt ?? '') + 1;
  validateDnsResolutionReceipt(dnsResolution.document, target, receiptReviewInstant);
} catch (error) {
  errors.push(`DNS resolution receipt is invalid: ${error.message}`);
}
const deployment = await readBoundReceipt(reconciliation.collectorProvenance?.deploymentReceipt, 'collector deployment receipt');
const verification = await readBoundReceipt(reconciliation.collectorProvenance?.verificationReceipt, 'collector verification receipt');
exactKeys(deployment.document, ['schemaVersion', 'runId', 'collectorArtifactSha256', 'collectorSourceCommit', 'deploymentIdentitySha256', 'deploymentId', 'deployedAt'], 'collector deployment receipt');
if (deployment.document?.schemaVersion !== 1 || deployment.document?.runId !== reconciliation.runId) errors.push('collector deployment receipt must bind schema v1 and the exact runId');
for (const field of ['collectorArtifactSha256', 'collectorSourceCommit', 'deploymentIdentitySha256']) {
  if (deployment.document?.[field] !== collector[field]) errors.push(`collector deployment receipt ${field} must match collector evidence`);
}
if (!/^[A-Za-z0-9][A-Za-z0-9._-]{7,127}$/u.test(deployment.document?.deploymentId ?? '') || /T(?:ODO)|T(?:BD)|EX(?:AMPLE)|REPLACE/iu.test(deployment.document?.deploymentId ?? '')) errors.push('collector deployment receipt deploymentId is invalid');
if (Number.isNaN(Date.parse(deployment.document?.deployedAt ?? ''))) errors.push('collector deployment receipt deployedAt is invalid');
const requiredManualChecks = [
  'COLLECTOR_ARTIFACT_DIGEST_VERIFIED',
  'COLLECTOR_SOURCE_COMMIT_REVIEWED',
  'DEPLOYMENT_IDENTITY_VERIFIED',
  'COLLECTOR_ACCESS_SCOPE_REVIEWED',
  'COLLECTOR_CLOCK_AND_LOG_RETENTION_VERIFIED',
  'INDEPENDENT_REVIEW_COMPLETED',
];
exactKeys(verification.document, ['schemaVersion', 'decision', 'runId', 'owner', 'reviewedAt', 'collectorEvidenceSha256', 'deploymentReceiptSha256', 'collectorArtifactSha256', 'collectorSourceCommit', 'targetOrigin', 'reviewedRequirements'], 'collector verification receipt');
if (verification.document?.schemaVersion !== 1 || verification.document?.decision !== 'VERIFIED_FOR_RECONCILIATION') errors.push('collector verification receipt must record VERIFIED_FOR_RECONCILIATION');
if (verification.document?.runId !== reconciliation.runId || verification.document?.owner !== reconciliation.collectorProvenance?.owner) errors.push('collector verification receipt must bind runId and accountable owner');
if (Number.isNaN(Date.parse(verification.document?.reviewedAt ?? ''))) errors.push('collector verification receipt reviewedAt is invalid');
if (verification.document?.collectorEvidenceSha256 !== collectorDigest) errors.push('collector verification receipt must bind collector evidence SHA-256');
if (verification.document?.deploymentReceiptSha256 !== deployment.digest) errors.push('collector verification receipt must bind deployment receipt SHA-256');
if (verification.document?.collectorArtifactSha256 !== collector.collectorArtifactSha256 || verification.document?.collectorSourceCommit !== collector.collectorSourceCommit || verification.document?.targetOrigin !== collector.targetOrigin) errors.push('collector verification receipt must bind collector artifact, source, and target');
if (!Array.isArray(verification.document?.reviewedRequirements) || verification.document.reviewedRequirements.length !== requiredManualChecks.length || requiredManualChecks.some((value, index) => verification.document.reviewedRequirements[index] !== value)) errors.push('collector verification receipt must retain every ordered external-manual requirement');

const actualSummaries = [];
const retainedByName = new Map((reconciliation.segmentSummaries ?? []).map((entry) => [entry.fileName, entry]));
let aggregateWebsocketAccepted = 0;
let aggregateSubscribeAcks = 0;
let aggregateDeliveries = 0;
let aggregateReconnectAttempts = 0;
let aggregateReconnectWebsocketAccepted = 0;
let aggregateReconnectSubscribeAcks = 0;
let aggregateReconnectExpectedDeliveries = 0;
let aggregateDroppedIterations = 0;
let aggregateScopeViolations = 0;
let aggregateDuplicateDeliveries = 0;
let aggregateUnexpectedRealtimeEvents = 0;
let aggregateUnexpectedResponses = 0;
let aggregateMalformedBackpressure = 0;
const aggregateAttemptsByTenant = new Map();
const aggregateAcceptedByTenant = new Map();
const analyzer = resolve(new URL('analyze-summary.mjs', import.meta.url).pathname);
for (const path of summaryPaths) {
  try {
    const absolute = resolve(path);
    const raw = await readFile(absolute);
    const summary = JSON.parse(raw.toString('utf8'));
    const retained = retainedByName.get(basename(absolute));
    if (retained) {
      const analysis = spawnSync(process.execPath, [analyzer, absolute, 'distributed'], {
        encoding: 'utf8',
        env: {
          ...process.env,
          NERYTH_MIN_WS_ACCEPTED: String(retained.minWsAccepted),
          NERYTH_MIN_SUBSCRIBE_ACKS: String(retained.minSubscribeAcks),
          NERYTH_MIN_REALTIME_DELIVERIES: String(retained.minRealtimeDeliveries),
          NERYTH_MIN_RECONNECT_ATTEMPTS: String(retained.minReconnectAttempts),
          NERYTH_MIN_RUN_DURATION_MINUTES: String(retained.minRunDurationMinutes),
        },
      });
      if (analysis.status !== 0) errors.push(`raw summary analyzer failed for ${basename(absolute)}: ${(analysis.stderr || analysis.stdout).trim()}`);
      const markerName = `mobile_run_marker{run_id:${reconciliation.runId},run_identity:${retained.runIdentitySha256},segment_id:${retained.segmentId}}`;
      if (Number(summary?.metrics?.[markerName]?.values?.count ?? 0) <= 0) errors.push(`${basename(absolute)} is missing its exact run/segment marker`);
    }
    const count = (name) => Number(summary?.metrics?.[name]?.values?.count ?? 0);
    const durationMs = Number(summary?.state?.testRunDurationMs ?? Number.NaN);
    if (!Number.isFinite(durationMs) || durationMs < reconciliation.durationMinutes * 60_000) errors.push(`${basename(absolute)} does not cover reconciliation.durationMinutes`);
    aggregateWebsocketAccepted += count('mobile_ws_accepted');
    aggregateSubscribeAcks += count('mobile_ws_subscribe_acks');
    aggregateDeliveries += count('mobile_realtime_expected_events');
    aggregateReconnectAttempts += count('mobile_reconnect_attempts');
    aggregateReconnectWebsocketAccepted += count('mobile_reconnect_ws_accepted');
    aggregateReconnectSubscribeAcks += count('mobile_reconnect_subscribe_acks');
    aggregateReconnectExpectedDeliveries += count('mobile_reconnect_expected_events');
    aggregateDroppedIterations += count('dropped_iterations');
    aggregateScopeViolations += count('mobile_scope_violations');
    aggregateDuplicateDeliveries += count('mobile_duplicate_events');
    aggregateUnexpectedRealtimeEvents += count('mobile_unexpected_realtime_events');
    aggregateUnexpectedResponses += count('mobile_unexpected_responses');
    aggregateMalformedBackpressure += count('mobile_malformed_backpressure');
    for (const [name, metric] of Object.entries(summary?.metrics ?? {})) {
      let match = name.match(/^mobile_ws_attempts\{tenant:([^}]+)\}$/);
      if (match) aggregateAttemptsByTenant.set(match[1], (aggregateAttemptsByTenant.get(match[1]) ?? 0) + Number(metric.values?.count ?? 0));
      match = name.match(/^mobile_ws_accepted\{tenant:([^}]+)\}$/);
      if (match) aggregateAcceptedByTenant.set(match[1], (aggregateAcceptedByTenant.get(match[1]) ?? 0) + Number(metric.values?.count ?? 0));
    }
    actualSummaries.push({ fileName: basename(absolute), sha256: createHash('sha256').update(raw).digest('hex') });
  } catch (error) {
    errors.push(`summary is not readable JSON: ${path}: ${error.message}`);
  }
}

if (retainedByName.size !== actualSummaries.length) errors.push('summary file count does not match retained segmentSummaries');
for (const actual of actualSummaries) {
  if (retainedByName.get(actual.fileName)?.sha256 !== actual.sha256) errors.push(`summary digest mismatch for ${actual.fileName}`);
}
if (aggregateWebsocketAccepted !== reconciliation.websocketAccepted) errors.push('websocketAccepted does not match raw summary aggregate');
if (aggregateSubscribeAcks !== reconciliation.subscribeAcks) errors.push('subscribeAcks does not match raw summary aggregate');
if (aggregateDeliveries !== reconciliation.expectedDeliveries) errors.push('expectedDeliveries does not match raw summary aggregate');
if (aggregateReconnectAttempts < 75000) errors.push(`raw summaries contain only ${aggregateReconnectAttempts} reconnect attempts; 75000 required`);
if (aggregateReconnectWebsocketAccepted !== reconciliation.reconnectWebsocketAccepted) errors.push('reconnectWebsocketAccepted does not match raw summary aggregate');
if (aggregateReconnectSubscribeAcks !== reconciliation.reconnectSubscribeAcks) errors.push('reconnectSubscribeAcks does not match raw summary aggregate');
if (aggregateReconnectExpectedDeliveries !== reconciliation.reconnectExpectedDeliveries) errors.push('reconnectExpectedDeliveries does not match raw summary aggregate');
if (aggregateDeliveries - aggregateReconnectExpectedDeliveries !== 25000) errors.push('raw summaries must contain exactly 25000 session expected deliveries');
if (aggregateDroppedIterations !== reconciliation.droppedIterations) errors.push('droppedIterations does not match raw summary aggregate');
if (aggregateScopeViolations !== reconciliation.scopeViolations) errors.push('scopeViolations does not match raw summary aggregate');
if (aggregateDuplicateDeliveries !== reconciliation.duplicateDeliveries) errors.push('duplicateDeliveries does not match raw summary aggregate');
if (aggregateUnexpectedRealtimeEvents !== reconciliation.unexpectedRealtimeEvents) errors.push('unexpectedRealtimeEvents does not match raw summary aggregate');
if (aggregateUnexpectedResponses !== reconciliation.unexpectedResponses) errors.push('unexpectedResponses does not match raw summary aggregate');
if (aggregateMalformedBackpressure !== reconciliation.malformedBackpressure) errors.push('malformedBackpressure does not match raw summary aggregate');

const aggregateAttemptValues = [...aggregateAttemptsByTenant.values()];
const aggregateAcceptanceRatios = [...aggregateAttemptsByTenant].map(([tenant, attempts]) => (
  attempts > 0 ? (aggregateAcceptedByTenant.get(tenant) ?? 0) / attempts : 0
));
const aggregateAttemptSpread = aggregateAttemptValues.length > 0
  ? Math.max(...aggregateAttemptValues) / Math.max(1, Math.min(...aggregateAttemptValues)) - 1
  : Infinity;
const aggregateAcceptanceSpread = aggregateAcceptanceRatios.length > 0
  ? Math.max(...aggregateAcceptanceRatios) - Math.min(...aggregateAcceptanceRatios)
  : Infinity;
if (aggregateAttemptSpread > 0.05) errors.push(`aggregate tenant attempt spread ${aggregateAttemptSpread.toFixed(4)} exceeds 0.05`);
if (aggregateAcceptanceSpread > 0.10) errors.push(`aggregate tenant acceptance-ratio spread ${aggregateAcceptanceSpread.toFixed(4)} exceeds 0.10`);

if (errors.length > 0) {
  console.error(`FAIL: distributed reconciliation has ${errors.length} issue(s):`);
  for (const error of errors) console.error(`- ${error}`);
  process.exit(1);
}
console.log(`PASS: ${actualSummaries.length} bound summary file(s), 25k sessions, 5k reconnects/min for ${reconciliation.durationMinutes}m, exact subscribe/event reconciliation, zero duplicate/cross-scope/drop evidence`);
