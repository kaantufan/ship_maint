#!/usr/bin/env node

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import test from 'node:test';
import { assertAliasCompanyBijection, assertGloballyUniqueExpectedEventIds, requiredReconnectEventsPerAccount } from './credential-contract.mjs';

const root = resolve(new URL('../..', import.meta.url).pathname);
const analyzer = join(root, 'stress-test/mobile-v1/analyze-summary.mjs');
const reconciliationValidator = join(root, 'stress-test/mobile-v1/validate-reconciliation.mjs');
const executionDigest = createHash('sha256').update('0:1\u00000,1').digest('hex');
const sourceCommit = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).stdout.trim();
const committedContractFiles = [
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
const committedContractHash = createHash('sha256');
for (const [index, file] of committedContractFiles.entries()) {
  const committed = spawnSync('git', ['show', `${sourceCommit}:${file}`], { cwd: root, encoding: null });
  if (committed.status !== 0 || !committed.stdout) throw new Error(`test requires committed contract file: ${file}`);
  if (index > 0) committedContractHash.update('\u0000');
  committedContractHash.update(committed.stdout);
}
const harnessContractSha256 = committedContractHash.digest('hex');
const credentialConfigSha256 = '1'.repeat(64);
const dnsResolutionReceipt = {
  schemaVersion: 1,
  decision: 'APPROVED_SYNTHETIC_NON_PRODUCTION_TARGET',
  owner: 'mobile-load-security-owner',
  reviewedAt: '2026-08-05T11:00:00.000Z',
  expiresAt: '2026-08-05T13:00:00.000Z',
  targetOrigin: 'https://mobile-load.invalid',
  hostname: 'mobile-load.invalid',
  cnameChain: ['mobile-load.invalid'],
  resolvedAddresses: ['192.0.2.44'],
  reviewedRequirements: [
    'DNS_AND_CNAME_RESOLVED_EXTERNALLY',
    'RESOLVED_ADDRESSES_MATCH_ISOLATED_ENVIRONMENT',
    'PRODUCTION_DOMAINS_AND_ADDRESSES_DENIED',
    'TARGET_OWNERSHIP_VERIFIED',
    'INDEPENDENT_REVIEW_COMPLETED',
  ],
};
const dnsReceiptRaw = `${JSON.stringify(dnsResolutionReceipt)}\n`;
const dnsReceiptSha256 = createHash('sha256').update(dnsReceiptRaw).digest('hex');
const k6VersionSha256 = '2'.repeat(64);
const targetOrigin = 'https://mobile-load.invalid';
const protocolVersion = '2';
const reconnectPreallocatedVUs = 1000;
const reconnectMaxVUs = 5000;
const runIdentitySha256 = createHash('sha256').update([
  'mobile-capacity-20260805',
  sourceCommit,
  harnessContractSha256,
  credentialConfigSha256,
  dnsReceiptSha256,
  k6VersionSha256,
  targetOrigin,
  executionDigest,
  protocolVersion,
  '100000',
  '100000',
  '100000',
  '75000',
  String(reconnectPreallocatedVUs),
  String(reconnectMaxVUs),
].join('\u0000')).digest('hex');

function metric(count) {
  return { values: { count } };
}

function validSummary(overrides = {}) {
  return {
    state: { testRunDurationMs: 900000 },
    metrics: {
      mobile_scope_violations: metric(0),
      mobile_duplicate_events: metric(0),
      mobile_malformed_backpressure: metric(0),
      mobile_unexpected_responses: metric(0),
      mobile_unexpected_realtime_events: metric(0),
      mobile_ws_accepted: metric(3),
      mobile_ws_subscribe_acks: metric(3),
      mobile_realtime_expected_events: metric(3),
      mobile_reconnect_attempts: metric(2),
      mobile_reconnect_ws_accepted: metric(2),
      mobile_reconnect_subscribe_acks: metric(2),
      mobile_reconnect_expected_events: metric(2),
      mobile_http_accepted: { values: { rate: 1 } },
      mobile_ws_subscribe_success: { values: { rate: 1 } },
      dropped_iterations: metric(0),
      'http_req_duration{endpoint:mobile_me}': { values: { 'p(95)': 100 } },
      'http_req_duration{endpoint:mobile_changes}': { values: { 'p(95)': 100 } },
      mobile_ws_connect_latency: { values: { 'p(95)': 100 } },
      mobile_session_ws_duration: { values: { min: 900000, 'p(95)': 900000 } },
      mobile_reconnect_ws_duration: { values: { min: 1900, 'p(95)': 2100 } },
      'mobile_ws_attempts{tenant:tenant-a}': metric(1),
      'mobile_ws_accepted{tenant:tenant-a}': metric(1),
      'mobile_ws_subscribe_acks{tenant:tenant-a}': metric(1),
      'mobile_realtime_expected_events{tenant:tenant-a}': metric(1),
      'mobile_reconnect_attempts{tenant:tenant-a}': metric(2),
      'mobile_reconnect_ws_accepted{tenant:tenant-a}': metric(2),
      'mobile_reconnect_subscribe_acks{tenant:tenant-a}': metric(2),
      'mobile_reconnect_expected_events{tenant:tenant-a}': metric(2),
      [`mobile_run_marker{run_id:mobile-capacity-20260805,run_identity:${runIdentitySha256},segment_id:segment-one}`]: metric(1),
      ...overrides,
    },
  };
}

test('tenant alias and company identity are a strict bijection', () => {
  const base = {
    tenantAlias: 'tenant-a',
    companyId: '11111111-1111-4111-8111-111111111111',
  };
  assert.doesNotThrow(() => assertAliasCompanyBijection([base, { ...base }]));
  assert.throws(
    () => assertAliasCompanyBijection([base, { ...base, companyId: '22222222-2222-4222-8222-222222222222' }]),
    /tenantAlias must map to exactly one companyId/u,
  );
  assert.throws(
    () => assertAliasCompanyBijection([base, { ...base, tenantAlias: 'tenant-b' }]),
    /companyId must map to exactly one tenantAlias/u,
  );
});

test('expected realtime event IDs cannot be reused across principals or tenants', () => {
  const eventId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const account = { realtimeProbe: { expectedEventIds: [eventId] } };
  assert.doesNotThrow(() => assertGloballyUniqueExpectedEventIds([account]));
  assert.throws(
    () => assertGloballyUniqueExpectedEventIds([account, { realtimeProbe: { expectedEventIds: [eventId] } }]),
    /globally unique/u,
  );
});

test('segmented distributed reconnect credentials still cover the full immutable schedule', () => {
  assert.equal(requiredReconnectEventsPerAccount(true, 5000, 18750), 15);
  assert.equal(requiredReconnectEventsPerAccount(false, 1, 2), 2);
});

test('summary analyzer accepts evidence-complete dry metrics and rejects all-backpressure false green', () => {
  const temporary = mkdtempSync(join(tmpdir(), 'neryth-load-summary-test-'));
  try {
    const validPath = join(temporary, 'valid.json');
    writeFileSync(validPath, `${JSON.stringify(validSummary())}\n`, { mode: 0o600 });
    const valid = spawnSync('node', [analyzer, validPath, 'dry-run'], { encoding: 'utf8' });
    assert.equal(valid.status, 0, valid.stderr || valid.stdout);

    const rejectedPath = join(temporary, 'all-backpressure.json');
    writeFileSync(rejectedPath, `${JSON.stringify(validSummary({
      mobile_ws_accepted: metric(0),
      mobile_http_accepted: { values: { rate: 0 } },
      'mobile_ws_accepted{tenant:tenant-a}': metric(0),
    }))}\n`, { mode: 0o600 });
    const rejected = spawnSync('node', [analyzer, rejectedPath, 'dry-run'], { encoding: 'utf8' });
    assert.notEqual(rejected.status, 0);
    assert.match(rejected.stderr, /mobile_http_accepted rate must be at least 0\.99/u);
    assert.match(rejected.stderr, /received no accepted websocket/u);
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
});

test('distributed reconciliation binds raw summaries and rejects duplicate delivery claims', () => {
  const temporary = mkdtempSync(join(tmpdir(), 'neryth-load-reconciliation-test-'));
  try {
    const summaryPath = join(temporary, 'segment-1.json');
    const dnsReceiptPath = join(temporary, 'dns-resolution-receipt.json');
    writeFileSync(dnsReceiptPath, dnsReceiptRaw, { mode: 0o600 });
    const summary = validSummary({
      mobile_ws_accepted: metric(100000),
      mobile_ws_subscribe_acks: metric(100000),
      mobile_realtime_expected_events: metric(100000),
      mobile_reconnect_attempts: metric(75000),
      mobile_reconnect_ws_accepted: metric(75000),
      mobile_reconnect_subscribe_acks: metric(75000),
      mobile_reconnect_expected_events: metric(75000),
    });
    const rawSummary = `${JSON.stringify(summary)}\n`;
    writeFileSync(summaryPath, rawSummary, { mode: 0o600 });
    const sessionExpectedKeys = Array.from({ length: 25000 }, (_, index) => (index + 1).toString(16).padStart(64, '0'));
    const reconnectExpectedKeys = Array.from({ length: 75000 }, (_, index) => (index + 25001).toString(16).padStart(64, '0'));
    const collector = {
      schemaVersion: 1,
      runId: 'mobile-capacity-20260805',
      collectorComplete: true,
      keyAlgorithm: 'sha256(companyId\\0principalId\\0deviceId\\0connectionSequence\\0eventId)',
      sourceCommit,
      harnessContractSha256,
      credentialConfigSha256,
      dnsReceiptSha256,
      k6VersionSha256,
      targetOrigin,
      collectorArtifactSha256: '3'.repeat(64),
      collectorSourceCommit: sourceCommit,
      deploymentIdentitySha256: '4'.repeat(64),
      concurrencySamples: Array.from({ length: 91 }, (_, index) => ({ offsetMs: index * 10000, activeSessionSockets: 25000, activeReconnectSockets: index % 3 })),
      sessionExpectedKeys,
      sessionObservedKeys: sessionExpectedKeys,
      reconnectExpectedKeys,
      reconnectObservedKeys: reconnectExpectedKeys,
    };
    const collectorPath = join(temporary, 'collector-evidence.json');
    const collectorRaw = `${JSON.stringify(collector)}\n`;
    writeFileSync(collectorPath, collectorRaw, { mode: 0o600 });
    const deploymentReceipt = {
      schemaVersion: 1,
      runId: 'mobile-capacity-20260805',
      collectorArtifactSha256: collector.collectorArtifactSha256,
      collectorSourceCommit: collector.collectorSourceCommit,
      deploymentIdentitySha256: collector.deploymentIdentitySha256,
      deploymentId: 'collector-deployment-20260805',
      deployedAt: '2026-08-05T12:00:00.000Z',
    };
    const deploymentReceiptPath = join(temporary, 'collector-deployment-receipt.json');
    const deploymentReceiptRaw = `${JSON.stringify(deploymentReceipt)}\n`;
    writeFileSync(deploymentReceiptPath, deploymentReceiptRaw, { mode: 0o600 });
    const collectorOwner = 'mobile-release-security-owner';
    const verificationReceipt = {
      schemaVersion: 1,
      decision: 'VERIFIED_FOR_RECONCILIATION',
      runId: 'mobile-capacity-20260805',
      owner: collectorOwner,
      reviewedAt: '2026-08-05T12:30:00.000Z',
      collectorEvidenceSha256: createHash('sha256').update(collectorRaw).digest('hex'),
      deploymentReceiptSha256: createHash('sha256').update(deploymentReceiptRaw).digest('hex'),
      collectorArtifactSha256: collector.collectorArtifactSha256,
      collectorSourceCommit: collector.collectorSourceCommit,
      targetOrigin,
      reviewedRequirements: [
        'COLLECTOR_ARTIFACT_DIGEST_VERIFIED',
        'COLLECTOR_SOURCE_COMMIT_REVIEWED',
        'DEPLOYMENT_IDENTITY_VERIFIED',
        'COLLECTOR_ACCESS_SCOPE_REVIEWED',
        'COLLECTOR_CLOCK_AND_LOG_RETENTION_VERIFIED',
        'INDEPENDENT_REVIEW_COMPLETED',
      ],
    };
    const verificationReceiptPath = join(temporary, 'collector-verification-receipt.json');
    const verificationReceiptRaw = `${JSON.stringify(verificationReceipt)}\n`;
    writeFileSync(verificationReceiptPath, verificationReceiptRaw, { mode: 0o600 });
    const baseRecord = {
      schemaVersion: 1,
      runId: 'mobile-capacity-20260805',
      profile: 'distributed',
      collectorComplete: true,
      sessionTarget: 25000,
      reconnectsPerMinute: 5000,
      durationMinutes: 15,
      websocketAccepted: 100000,
      subscribeAcks: 100000,
      expectedDeliveries: 100000,
      observedUniqueDeliveries: 100000,
      duplicateDeliveries: 0,
      crossScopeDeliveries: 0,
      scopeViolations: 0,
      unexpectedRealtimeEvents: 0,
      unexpectedResponses: 0,
      malformedBackpressure: 0,
      reconnectWebsocketAccepted: 75000,
      reconnectSubscribeAcks: 75000,
      reconnectExpectedDeliveries: 75000,
      droppedIterations: 0,
      dnsResolutionReceipt: {
        fileName: basename(dnsReceiptPath),
        sha256: dnsReceiptSha256,
      },
      steadyIntervalStartMs: 30000,
      steadyIntervalEndMs: 890000,
      peakSessionSockets: 25000,
      steadySessionSocketsMin: 25000,
      steadySessionSocketsMax: 25000,
      peakReconnectSockets: 2,
      collectorEvidence: {
        fileName: basename(collectorPath),
        sha256: createHash('sha256').update(collectorRaw).digest('hex'),
      },
      collectorProvenance: {
        verificationState: 'EXTERNAL_MANUAL_VERIFIED',
        owner: collectorOwner,
        deploymentReceipt: {
          fileName: basename(deploymentReceiptPath),
          sha256: createHash('sha256').update(deploymentReceiptRaw).digest('hex'),
        },
        verificationReceipt: {
          fileName: basename(verificationReceiptPath),
          sha256: createHash('sha256').update(verificationReceiptRaw).digest('hex'),
        },
      },
      segmentSummaries: [{
        segmentId: 'segment-one',
        executionSegment: '0:1',
        executionSegmentSequence: '0,1',
        sourceCommit,
        harnessContractSha256,
        credentialConfigSha256,
        dnsReceiptSha256,
        k6VersionSha256,
        targetOrigin,
        protocolVersion,
        reconnectPreallocatedVUs,
        reconnectMaxVUs,
        runIdentitySha256,
        fileName: basename(summaryPath),
        sha256: createHash('sha256').update(rawSummary).digest('hex'),
        minWsAccepted: 100000,
        minSubscribeAcks: 100000,
        minRealtimeDeliveries: 100000,
        minReconnectAttempts: 75000,
        minRunDurationMinutes: 15,
      }],
    };
    const recordPath = join(temporary, 'reconciliation.json');
    writeFileSync(recordPath, `${JSON.stringify(baseRecord)}\n`, { mode: 0o600 });
    const valid = spawnSync('node', [reconciliationValidator, recordPath, collectorPath, summaryPath], { encoding: 'utf8' });
    assert.equal(valid.status, 0, valid.stderr || valid.stdout);

    const blockedProvenancePath = join(temporary, 'blocked-provenance.json');
    writeFileSync(blockedProvenancePath, `${JSON.stringify({
      ...baseRecord,
      collectorProvenance: { ...baseRecord.collectorProvenance, verificationState: 'EXTERNAL_MANUAL_GATE' },
    })}\n`, { mode: 0o600 });
    const blockedProvenance = spawnSync('node', [reconciliationValidator, blockedProvenancePath, collectorPath, summaryPath], { encoding: 'utf8' });
    assert.notEqual(blockedProvenance.status, 0);
    assert.match(blockedProvenance.stderr, /BLOCKED: collector provenance requires EXTERNAL_MANUAL_VERIFIED/u);

    const wrongCommittedHashPath = join(temporary, 'wrong-committed-hash.json');
    const wrongCommittedHashRecord = {
      ...baseRecord,
      segmentSummaries: [{ ...baseRecord.segmentSummaries[0], harnessContractSha256: '9'.repeat(64) }],
    };
    wrongCommittedHashRecord.segmentSummaries[0].runIdentitySha256 = createHash('sha256').update([
      baseRecord.runId,
      sourceCommit,
      '9'.repeat(64),
      credentialConfigSha256,
      dnsReceiptSha256,
      k6VersionSha256,
      targetOrigin,
      executionDigest,
      protocolVersion,
      '100000',
      '100000',
      '100000',
      '75000',
      String(reconnectPreallocatedVUs),
      String(reconnectMaxVUs),
    ].join('\u0000')).digest('hex');
    writeFileSync(wrongCommittedHashPath, `${JSON.stringify(wrongCommittedHashRecord)}\n`, { mode: 0o600 });
    const wrongCommittedHash = spawnSync('node', [reconciliationValidator, wrongCommittedHashPath, collectorPath, summaryPath], { encoding: 'utf8' });
    assert.notEqual(wrongCommittedHash.status, 0);
    assert.match(wrongCommittedHash.stderr, /does not match git show <sourceCommit>:<contract file> committed bytes/u);

    const duplicatePath = join(temporary, 'duplicate.json');
    writeFileSync(duplicatePath, `${JSON.stringify({ ...baseRecord, duplicateDeliveries: 1 })}\n`, { mode: 0o600 });
    const duplicate = spawnSync('node', [reconciliationValidator, duplicatePath, collectorPath, summaryPath], { encoding: 'utf8' });
    assert.notEqual(duplicate.status, 0);
    assert.match(duplicate.stderr, /duplicateDeliveries must be zero/u);

    const digestPath = join(temporary, 'digest.json');
    writeFileSync(digestPath, `${JSON.stringify({
      ...baseRecord,
      segmentSummaries: [{ ...baseRecord.segmentSummaries[0], sha256: '0'.repeat(64) }],
    })}\n`, { mode: 0o600 });
    const digest = spawnSync('node', [reconciliationValidator, digestPath, collectorPath, summaryPath], { encoding: 'utf8' });
    assert.notEqual(digest.status, 0);
    assert.match(digest.stderr, /summary digest mismatch/u);

    const hostileSummaryPath = join(temporary, 'hostile-segment.json');
    const hostileSummary = validSummary({
      mobile_ws_accepted: metric(100000),
      mobile_ws_subscribe_acks: metric(100000),
      mobile_realtime_expected_events: metric(100000),
      mobile_reconnect_attempts: metric(75000),
      mobile_reconnect_ws_accepted: metric(75000),
      mobile_reconnect_subscribe_acks: metric(75000),
      mobile_reconnect_expected_events: metric(75000),
      mobile_scope_violations: metric(1),
    });
    const hostileRaw = `${JSON.stringify(hostileSummary)}\n`;
    writeFileSync(hostileSummaryPath, hostileRaw, { mode: 0o600 });
    const hostileRecordPath = join(temporary, 'hostile-record.json');
    writeFileSync(hostileRecordPath, `${JSON.stringify({
      ...baseRecord,
      segmentSummaries: [{
        ...baseRecord.segmentSummaries[0],
        fileName: basename(hostileSummaryPath),
        sha256: createHash('sha256').update(hostileRaw).digest('hex'),
      }],
    })}\n`, { mode: 0o600 });
    const hostile = spawnSync('node', [reconciliationValidator, hostileRecordPath, collectorPath, hostileSummaryPath], { encoding: 'utf8' });
    assert.notEqual(hostile.status, 0);
    assert.match(hostile.stderr, /raw summary analyzer failed|scopeViolations does not match/u);

    const tamperedCollectorPath = join(temporary, 'tampered-collector.json');
    const tamperedCollectorRaw = `${JSON.stringify({
      ...collector,
      reconnectObservedKeys: [...reconnectExpectedKeys.slice(0, -1), 'f'.repeat(64)],
    })}\n`;
    writeFileSync(tamperedCollectorPath, tamperedCollectorRaw, { mode: 0o600 });
    const tamperedRecordPath = join(temporary, 'tampered-collector-record.json');
    writeFileSync(tamperedRecordPath, `${JSON.stringify({
      ...baseRecord,
      collectorEvidence: {
        fileName: basename(tamperedCollectorPath),
        sha256: createHash('sha256').update(tamperedCollectorRaw).digest('hex'),
      },
    })}\n`, { mode: 0o600 });
    const tampered = spawnSync('node', [reconciliationValidator, tamperedRecordPath, tamperedCollectorPath, summaryPath], { encoding: 'utf8' });
    assert.notEqual(tampered.status, 0);
    assert.match(tampered.stderr, /collector is missing|crossScopeDeliveries does not match/u);

    const maskingCollector = {
      ...collector,
      concurrencySamples: collector.concurrencySamples.map((sample, index) => (
        index === 4 ? { ...sample, activeSessionSockets: 24000, activeReconnectSockets: 1000 } : sample
      )),
    };
    const maskingCollectorPath = join(temporary, 'masking-collector.json');
    const maskingCollectorRaw = `${JSON.stringify(maskingCollector)}\n`;
    writeFileSync(maskingCollectorPath, maskingCollectorRaw, { mode: 0o600 });
    const maskingVerificationReceipt = {
      ...verificationReceipt,
      collectorEvidenceSha256: createHash('sha256').update(maskingCollectorRaw).digest('hex'),
    };
    const maskingVerificationPath = join(temporary, 'masking-verification-receipt.json');
    const maskingVerificationRaw = `${JSON.stringify(maskingVerificationReceipt)}\n`;
    writeFileSync(maskingVerificationPath, maskingVerificationRaw, { mode: 0o600 });
    const maskingRecordPath = join(temporary, 'masking-record.json');
    writeFileSync(maskingRecordPath, `${JSON.stringify({
      ...baseRecord,
      collectorEvidence: {
        fileName: basename(maskingCollectorPath),
        sha256: createHash('sha256').update(maskingCollectorRaw).digest('hex'),
      },
      collectorProvenance: {
        ...baseRecord.collectorProvenance,
        verificationReceipt: {
          fileName: basename(maskingVerificationPath),
          sha256: createHash('sha256').update(maskingVerificationRaw).digest('hex'),
        },
      },
    })}\n`, { mode: 0o600 });
    const masking = spawnSync('node', [reconciliationValidator, maskingRecordPath, maskingCollectorPath, summaryPath], { encoding: 'utf8' });
    assert.notEqual(masking.status, 0);
    assert.match(masking.stderr, /exactly 25000 active session sockets.*reconnect sockets cannot mask session loss/u);

    const sessionOnlyPath = join(temporary, 'session-only-realtime.json');
    writeFileSync(sessionOnlyPath, `${JSON.stringify(validSummary({
      mobile_ws_accepted: metric(100000),
      mobile_ws_subscribe_acks: metric(100000),
      mobile_realtime_expected_events: metric(100000),
      mobile_reconnect_attempts: metric(75000),
      mobile_reconnect_ws_accepted: metric(75000),
      mobile_reconnect_subscribe_acks: metric(75000),
      mobile_reconnect_expected_events: metric(0),
      'mobile_reconnect_expected_events{tenant:tenant-a}': metric(0),
    }))}\n`, { mode: 0o600 });
    const sessionOnly = spawnSync('node', [analyzer, sessionOnlyPath, 'distributed'], { encoding: 'utf8' });
    assert.notEqual(sessionOnly.status, 0);
    assert.match(sessionOnly.stderr, /mobile_reconnect_expected_events must be at least 75000/u);

    const durationMaskPath = join(temporary, 'duration-mask.json');
    writeFileSync(durationMaskPath, `${JSON.stringify(validSummary({
      mobile_ws_accepted: metric(100000),
      mobile_ws_subscribe_acks: metric(100000),
      mobile_realtime_expected_events: metric(100000),
      mobile_reconnect_attempts: metric(75000),
      mobile_reconnect_ws_accepted: metric(75000),
      mobile_reconnect_subscribe_acks: metric(75000),
      mobile_reconnect_expected_events: metric(75000),
      mobile_session_ws_duration: { values: { min: 2000, 'p(95)': 900000 } },
      mobile_reconnect_ws_duration: { values: { min: 1900, 'p(95)': 2100 } },
    }))}\n`, { mode: 0o600 });
    const durationMask = spawnSync('node', [analyzer, durationMaskPath, 'distributed'], { encoding: 'utf8' });
    assert.notEqual(durationMask.status, 0);
    assert.match(durationMask.stderr, /mobile_session_ws_duration min must exceed 899000 ms/u);
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
});
