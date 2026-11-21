#!/usr/bin/env node
'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { validateManifest } = require('./guarded-audit-sidecar.cjs');
const { structuredClone, fetch, AbortSignal } = globalThis;

const PHASE = 'full';
const PROVIDER_FLAGS = {
  SENDGRID_INVITATION_SMTP_ENABLED: 'false',
  SENDGRID_EVENT_WEBHOOK_ENABLED: 'false',
  EMAIL_DELIVERY_WEBHOOK_ENABLED: 'false',
};

function digest(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function readPrivateFile(file) {
  const before = fs.lstatSync(file);
  assert.ok(before.isFile() && !before.isSymbolicLink(), 'Evidence must be a regular file.');
  const descriptor = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    const opened = fs.fstatSync(descriptor);
    assert.equal(opened.dev, before.dev, 'Evidence device changed.');
    assert.equal(opened.ino, before.ino, 'Evidence inode changed.');
    assert.ok(opened.isFile(), 'Opened evidence is not a regular file.');
    assert.equal(opened.mode & 0o777, 0o600, 'Evidence must be owner-only.');
    if (typeof process.getuid === 'function') assert.equal(opened.uid, process.getuid(), 'Evidence owner mismatch.');
    const bytes = fs.readFileSync(descriptor);
    const after = fs.fstatSync(descriptor);
    const visible = fs.lstatSync(file);
    for (const key of ['dev', 'ino', 'uid', 'mode', 'size', 'mtimeMs', 'ctimeMs'])
      assert.equal(after[key], opened[key], `Evidence changed while reading: ${key}`);
    assert.ok(!visible.isSymbolicLink(), 'Evidence became a symlink.');
    for (const key of ['dev', 'ino', 'uid', 'mode']) assert.equal(visible[key], opened[key], 'Evidence path identity changed.');
    return bytes;
  } finally { fs.closeSync(descriptor); }
}

function readPrivateJson(file) {
  return JSON.parse(readPrivateFile(file).toString('utf8'));
}

function ownedRunDir(directory) {
  const root = fs.realpathSync(directory);
  const stat = fs.lstatSync(root);
  assert.ok(stat.isDirectory() && !stat.isSymbolicLink(), 'Run directory is not owned.');
  assert.equal(stat.mode & 0o777, 0o700, 'Run directory must be private.');
  if (typeof process.getuid === 'function') assert.equal(stat.uid, process.getuid(), 'Run directory owner mismatch.');
  return root;
}

function ownedPath(file, runDir, expectedName) {
  const parent = fs.realpathSync(path.dirname(path.resolve(file)));
  assert.equal(parent, runDir, 'Evidence path is outside its owned run directory.');
  assert.equal(path.basename(file), expectedName, 'Unexpected evidence filename.');
  return path.join(parent, expectedName);
}

function writePrivateJson(file, value) {
  const descriptor = fs.openSync(file, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
  try { fs.writeFileSync(descriptor, `${JSON.stringify(value)}\n`); } finally { fs.closeSync(descriptor); }
}

function assertOutputDir(config, runDir, stem) {
  assert.equal(config.projects?.[0]?.outputDir, path.join(runDir, `playwright-${stem}`), 'Playwright output directory is outside the owned batch.');
}

function attestSource(repoRoot, expectedSha) {
  assert.match(expectedSha, /^[a-f0-9]{40}$/, 'Expected SHA must be immutable.');
  const sha = execFileSync('git', ['-C', repoRoot, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  const status = execFileSync('git', ['-C', repoRoot, 'status', '--porcelain', '--untracked-files=all'], { encoding: 'utf8' });
  assert.equal(sha, expectedSha, 'Source SHA changed.');
  assert.equal(status, '', 'Source worktree changed.');
  return { sha, treeClean: true };
}

function normalizeFile(repoRoot, reporterRoot, file) {
  assert.equal(typeof file, 'string', 'Test file is missing.');
  const absolute = path.isAbsolute(file) ? file : path.resolve(reporterRoot, file);
  const normalized = path.relative(repoRoot, absolute).split(path.sep).join('/');
  assert.match(normalized, /^tests\/e2e\/[^/]+\.spec\.ts$/, 'Test file is outside the full-suite boundary.');
  return normalized;
}

function flatten(report, repoRoot) {
  assert.ok(Array.isArray(report.suites), 'Playwright suites are missing.');
  const tests = [];
  const reporterRoot = report.config?.rootDir;
  assert.equal(reporterRoot, path.join(repoRoot, 'tests/e2e'), 'Reporter root directory mismatch.');
  const visit = (suite, ancestors = [], inheritedFile = '') => {
    const file = suite.file || inheritedFile;
    const title = typeof suite.title === 'string' ? suite.title : '';
    const fileContainer = Boolean(file) && (title === path.basename(file) || title.endsWith('.spec.ts'));
    const next = title && !fileContainer ? [...ancestors, title] : ancestors;
    for (const spec of suite.specs || []) {
      assert.ok(Array.isArray(spec.tests) && spec.tests.length > 0, 'Collected spec has no project test.');
      for (const test of spec.tests) {
        const repoRelativeFile = normalizeFile(repoRoot, reporterRoot, spec.file || file);
        const fullTitlePath = [...next, spec.title].filter(Boolean).join(' > ');
        const project = test.projectName;
        assert.equal(project, 'chromium', 'Unexpected full-suite project.');
        tests.push({ identity: [PHASE, 'playwright', project, repoRelativeFile, fullTitlePath].join('|'), repoRelativeFile, fullTitlePath, project, specId: spec.id, test });
      }
    }
    for (const child of suite.suites || []) visit(child, next, file);
  };
  for (const suite of report.suites) visit(suite);
  return tests;
}

function approvedIdentities(manifest) {
  assert.equal(manifest.schemaVersion, 1, 'Unsupported release manifest.');
  const entries = [...(manifest.tests || []), ...(manifest.groups || []).flatMap((group) =>
    (group.fullTitlePaths || []).map((fullTitlePath) => ({ ...group, fullTitlePath })))].filter((entry) => entry.phase === PHASE);
  const ids = entries.map((entry) => {
    assert.equal(entry.runner, 'playwright', 'Unexpected full-suite runner.');
    assert.equal(entry.project, 'chromium', 'Unexpected manifest project.');
    assert.equal(entry.expectedStatus, 'passed', 'Full-suite expected status was weakened.');
    assert.match(entry.repoRelativeFile, /^tests\/e2e\/[^/]+\.spec\.ts$/, 'Manifest file is outside the suite.');
    return [entry.phase, entry.runner, entry.project, entry.repoRelativeFile, entry.fullTitlePath].join('|');
  });
  assert.equal(new Set(ids).size, ids.length, 'Duplicate approved identity.');
  assert.ok(ids.length > 0, 'No full-suite identities.');
  return ids;
}

function comparableConfig(config, repoRoot) {
  assert.ok(config && typeof config === 'object', 'Playwright configuration is missing.');
  assert.equal(config.configFile, path.join(repoRoot, 'playwright.config.ts'), 'Configuration file mismatch.');
  assert.equal(config.rootDir, path.join(repoRoot, 'tests/e2e'), 'Configuration test directory mismatch.');
  assert.equal(config.workers, 1, 'Worker count was weakened.');
  assert.equal(config.forbidOnly, true, 'forbid-only was disabled.');
  assert.equal(config.fullyParallel, false, 'Serial file semantics changed.');
  assert.equal(config.shard, null, 'Full suite cannot be sharded.');
  assert.equal(config.maxFailures, 0, 'Full suite cannot stop after a failure quota.');
  assert.equal(config.projects?.length, 1, 'Unexpected project count.');
  const project = config.projects[0];
  assert.equal(project.name, 'chromium');
  assert.equal(project.testDir, config.rootDir);
  assert.equal(project.retries, 0, 'Retries were enabled.');
  assert.equal(project.repeatEach, 1, 'Repeated tests are forbidden.');
  const comparable = structuredClone(config);
  delete comparable.projects[0].outputDir;
  // Playwright adds observed executor counts only during execution. They are
  // runtime evidence, so attest one worker before comparing collection config.
  for (const metadata of [comparable.metadata, comparable.projects[0].metadata]) {
    if (metadata?.actualWorkers !== undefined) {
      assert.equal(metadata.actualWorkers, 1, 'Actual worker count mismatch.');
      delete metadata.actualWorkers;
    }
  }
  return comparable;
}

function planCollection({ collection, manifest, repoRoot, expectedSha, collectionDigest, source, runDir }) {
  assertOutputDir(collection.config, runDir, 'full-collection');
  assert.deepEqual(collection.errors, [], 'Collection reported runner errors.');
  const config = comparableConfig(collection.config, repoRoot);
  const tests = flatten(collection, repoRoot);
  const expected = approvedIdentities(manifest);
  const actual = tests.map((test) => test.identity);
  assert.equal(new Set(actual).size, actual.length, 'Duplicate collected identity.');
  assert.deepEqual([...actual].sort(), [...expected].sort(), 'Full collection does not match the release manifest.');
  for (const { test, specId } of tests) {
    assert.ok(typeof specId === 'string' && specId.length > 0, 'Collected spec identifier is missing.');
    assert.deepEqual(test.results, [], 'Collection unexpectedly ran tests.');
    assert.equal(test.expectedStatus, 'passed', 'Collected test is disabled or expects failure.');
    assert.ok(!(test.annotations || []).some((entry) => entry.type === 'skip'), 'Collected test is skipped.');
  }
  const files = [...new Set(tests.map((test) => test.repoRelativeFile))].sort();
  return { schemaVersion: 1, phase: PHASE, expectedSha, repoRoot, source, collectionDigest, config, runDir, collectionConfig: structuredClone(collection.config),
    tests: tests.map((entry) => ({ identity: entry.identity, repoRelativeFile: entry.repoRelativeFile, fullTitlePath: entry.fullTitlePath, project: entry.project, specId: entry.specId })), files };
}

async function captureRuntime({ manifest, sidecarUrl, fixtureDigest, source }) {
  assert.ok(validateManifest(manifest, 0o600), 'Audit launch manifest is invalid or stale.');
  assert.equal(manifest.expectedSha, source.sha, 'Runtime SHA mismatch.');
  assert.deepEqual(manifest.providerFlags, PROVIDER_FLAGS, 'Provider delivery boundary changed.');
  const url = new URL(sidecarUrl);
  assert.equal(url.protocol, 'http:');
  assert.equal(url.hostname, '127.0.0.1');
  assert.ok(Number(url.port) > 1023 && Number(url.port) < 65536);
  assert.equal(url.pathname, '/attest');
  assert.ok(!url.username && !url.password && !url.search && !url.hash, 'Sidecar endpoint is not owned loopback.');
  const marker = () => digest(execFileSync('ps', ['-p', String(manifest.backendPid), '-o', 'lstart=', '-o', 'command='], { encoding: 'utf8' }).trim().replace(/\s+/g, ' '));
  const pidMarker = marker();
  const response = await fetch(url, {
    redirect: 'error', signal: AbortSignal.timeout(10_000),
    headers: { 'x-neryth-audit-run-nonce': manifest.runNonce, 'x-neryth-audit-db-fingerprint': manifest.databaseFingerprint },
  });
  assert.equal(response.status, 200, 'Owned runtime attestation was rejected.');
  const proof = await response.json();
  assert.deepEqual(proof, { success: true, data: { kind: 'guarded-audit-runtime', databaseFingerprintVerified: true,
    tenantOwnershipVerified: true, providerDeliveryDisabled: true, backendListenerLineageVerified: true } }, 'Runtime proof is incomplete.');
  assert.equal(marker(), pidMarker, 'Runtime process identity changed during attestation.');
  return { sha: source.sha, backendPid: manifest.backendPid, pidMarker, createdAt: manifest.createdAt,
    backendHost: manifest.backendHost, backendPort: manifest.backendPort,
    frontendHost: manifest.frontendHost, frontendPort: manifest.frontendPort,
    companyId: manifest.companyId, nonceDigest: digest(manifest.runNonce), databaseFingerprint: manifest.databaseFingerprint,
    fixtureDigest, providerFlags: manifest.providerFlags, proof: proof.data };
}

function mergeReports({ plan, batches, expectedSha, repoRoot }) {
  const errors = [];
  const reject = (message) => errors.push({ message: `Isolated full suite: ${message}` });
  const attempt = (operation) => { try { operation(); } catch (error) { reject(error.message); } };
  attempt(() => {
    assert.equal(plan.schemaVersion, 1); assert.equal(plan.phase, PHASE);
    assert.equal(plan.expectedSha, expectedSha, 'Plan SHA mismatch.'); assert.equal(plan.repoRoot, repoRoot, 'Plan root mismatch.');
    assert.deepEqual(plan.source, { sha: expectedSha, treeClean: true }, 'Plan source attestation mismatch.');
  });
  const report = { config: structuredClone(plan.collectionConfig), suites: [], errors: [], stats: { startTime: '', duration: 0, expected: 0, skipped: 0, unexpected: 0, flaky: 0 },
    releaseIsolation: { schemaVersion: 1, scope: 'independent-file-fixtures', expectedSha, collectionDigest: plan.collectionDigest, batches: [] } };
  const files = new Set(); const identities = new Set(); const runtimes = new Set(); const fixtures = new Set();
  const approved = new Map(plan.tests.map((entry) => [entry.identity, entry]));
  let firstRuntime; let firstStart = Infinity; let finalEnd = -Infinity;
  for (const batch of batches) {
    const { receipt, raw } = batch;
    report.releaseIsolation.batches.push(receipt);
    if (Array.isArray(raw?.suites)) report.suites.push(...raw.suites);
    if (Array.isArray(raw?.errors)) report.errors.push(...raw.errors);
    // Keep the reporter's failure/skip totals even when validation rejects a batch.
    for (const key of ['expected', 'skipped', 'unexpected', 'flaky']) {
      const count = raw?.stats?.[key];
      if (Number.isInteger(count) && count >= 0) report.stats[key] += count;
      else reject(`Invalid child statistics for ${receipt.file}: ${key}.`);
    }
    const start = Date.parse(raw?.stats?.startTime); const duration = raw?.stats?.duration;
    if (Number.isFinite(start) && Number.isFinite(duration) && duration >= 0) {
      firstStart = Math.min(firstStart, start); finalEnd = Math.max(finalEnd, start + duration);
    } else reject(`Invalid child timing for ${receipt.file}.`);
    attempt(() => {
      assert.equal(receipt.schemaVersion, 1); assert.equal(receipt.stage, 'after');
      assert.equal(receipt.phase, PHASE); assert.equal(receipt.sha, expectedSha, 'Batch SHA mismatch.');
      assert.equal(receipt.collectionDigest, plan.collectionDigest, 'Collection digest mismatch.');
      assert.ok(plan.files.includes(receipt.file), 'Unapproved file batch.');
      assert.ok(!files.has(receipt.file), 'Duplicate file batch.'); files.add(receipt.file);
      assert.deepEqual(receipt.before.source, plan.source, 'Before-batch source mismatch.');
      assert.deepEqual(receipt.source, plan.source, 'After-batch source mismatch.');
      assert.deepEqual(receipt.before.runtime, receipt.runtime, 'Runtime changed within the file batch.');
      assert.equal(receipt.runtime.sha, expectedSha, 'Batch runtime SHA mismatch.');
      assert.deepEqual(receipt.runtime.providerFlags, PROVIDER_FLAGS, 'Batch provider boundary mismatch.');
      assert.deepEqual(receipt.runtime.proof, { kind: 'guarded-audit-runtime', databaseFingerprintVerified: true,
        tenantOwnershipVerified: true, providerDeliveryDisabled: true, backendListenerLineageVerified: true }, 'Batch runtime proof mismatch.');
      for (const key of ['pidMarker', 'nonceDigest', 'databaseFingerprint', 'fixtureDigest'])
        assert.match(receipt.runtime[key], /^[a-f0-9]{64}$/, `Batch runtime digest is invalid: ${key}`);
      const runtimeId = `${receipt.runtime.backendPid}|${receipt.runtime.pidMarker}`;
      assert.ok(!runtimes.has(runtimeId), 'Backend was reused between file batches.'); runtimes.add(runtimeId);
      assert.ok(!fixtures.has(receipt.runtime.fixtureDigest), 'Fixture was reused between file batches.'); fixtures.add(receipt.runtime.fixtureDigest);
      if (!firstRuntime) firstRuntime = receipt.runtime;
      for (const key of ['sha', 'backendHost', 'backendPort', 'frontendHost', 'frontendPort', 'companyId', 'nonceDigest', 'databaseFingerprint'])
        assert.equal(receipt.runtime[key], firstRuntime[key], `Owned runtime boundary changed: ${key}`);
      assert.equal(batch.rawDigest, receipt.rawDigest, 'Raw result digest mismatch.');
      const batchIndex = plan.files.indexOf(receipt.file) + 1;
      assert.equal(receipt.rawPath, path.join(plan.runDir, `full-file-${batchIndex}-playwright-raw.json`), 'Batch raw path mismatch.');
      assertOutputDir(raw.config, plan.runDir, `full-file-${batchIndex}`);
      assert.deepEqual(comparableConfig(raw.config, repoRoot), plan.config, 'Batch configuration mismatch.');
      const tests = flatten(raw, repoRoot);
      const selected = plan.tests.filter((entry) => entry.repoRelativeFile === receipt.file);
      assert.deepEqual(tests.map((entry) => entry.identity).sort(), selected.map((entry) => entry.identity).sort(), 'Batch collection is incomplete or contains extra tests.');
      const counts = { expected: 0, skipped: 0, unexpected: 0, flaky: 0 };
      for (const entry of tests) {
        assert.ok(!identities.has(entry.identity), 'Duplicate executed test identity.'); identities.add(entry.identity);
        assert.equal(entry.specId, approved.get(entry.identity)?.specId, 'Executed spec does not match collection.');
        assert.equal(entry.test.expectedStatus, 'passed', 'Expected test status was weakened.');
        assert.ok(Array.isArray(entry.test.results) && entry.test.results.length <= 1, 'Retry or repeated execution detected.');
        for (const result of entry.test.results) assert.equal(result.retry, 0, 'Retry attempt detected.');
        const final = entry.test.results.at(-1)?.status;
        assert.ok(!(entry.test.annotations || []).some((annotation) => annotation.type === 'skip'), 'Skipped annotation detected.');
        assert.equal(entry.test.status, final === 'passed' ? 'expected' : final === 'skipped' || !final ? 'skipped' : 'unexpected', 'Test outcome classification mismatch.');
        if (final === 'passed') counts.expected += 1;
        else if (final === 'skipped' || (entry.test.results.length === 0 && entry.test.status === 'skipped')) counts.skipped += 1;
        else { counts.unexpected += 1; assert.ok(['failed', 'timedOut', 'interrupted'].includes(final), 'Non-terminal or missing executed test result.'); }
      }
      for (const key of Object.keys(counts)) {
        assert.equal(raw.stats?.[key], counts[key], `Batch statistics mismatch: ${key}`);
      }
      assert.equal(receipt.exitCode, 0, `Child runner failed for ${receipt.file} (exit ${receipt.exitCode}).`);
      assert.deepEqual(raw.errors, [], 'Child runner reported top-level errors.');
      assert.equal(counts.unexpected, 0, 'Child runner reported failed tests.');
      assert.equal(counts.skipped, 0, 'Child runner reported skipped tests.');
    });
  }
  attempt(() => {
    assert.deepEqual([...files].sort(), [...plan.files].sort(), 'Missing or extra file batches.');
    assert.deepEqual([...identities].sort(), [...approved.keys()].sort(), 'Complete full suite was not executed exactly once.');
  });
  report.errors.push(...errors);
  if (Number.isFinite(firstStart)) { report.stats.startTime = new Date(firstStart).toISOString(); report.stats.duration = Math.max(0, finalEnd - firstStart); }
  return { report, errors: report.errors };
}

function parseArgs(argv) {
  const [operation, ...rest] = argv;
  assert.ok(['plan', 'record', 'merge'].includes(operation), 'Unknown isolation operation.');
  const args = {};
  for (let index = 0; index < rest.length; index += 2) {
    const key = rest[index]; const value = rest[index + 1];
    assert.ok(key?.startsWith('--') && value && !Object.hasOwn(args, key.slice(2)), 'Invalid isolation argument.');
    args[key.slice(2)] = value;
  }
  return { operation, args };
}

async function main() {
  const { operation, args } = parseArgs(process.argv.slice(2));
  const repoRoot = fs.realpathSync(args['repo-root']);
  const expectedSha = args['expected-sha'];
  const source = attestSource(repoRoot, expectedSha);
  const runDir = ownedRunDir(path.dirname(path.resolve(operation === 'plan' ? args.output : args.plan)));
  if (operation === 'plan') {
    const collectionPath = ownedPath(args.collection, runDir, 'full-collection-playwright-raw.json');
    const collectionBytes = readPrivateFile(collectionPath);
    const collection = JSON.parse(collectionBytes.toString('utf8'));
    assert.equal(path.resolve(args.manifest), path.join(repoRoot, 'tests/e2e/release-suite-manifest.json'), 'Manifest path mismatch.');
    const manifestStat = fs.lstatSync(args.manifest);
    assert.ok(manifestStat.isFile() && !manifestStat.isSymbolicLink(), 'Manifest must be a tracked regular file.');
    const manifest = JSON.parse(fs.readFileSync(args.manifest, 'utf8'));
    const plan = planCollection({ collection, manifest, repoRoot, expectedSha, source, runDir, collectionDigest: digest(collectionBytes) });
    writePrivateJson(ownedPath(args.output, runDir, 'full-file-plan.json'), plan);
    const filesOutput = ownedPath(args['files-output'], runDir, 'full-file-list.txt');
    fs.writeFileSync(filesOutput, `${plan.files.join('\n')}\n`, { flag: 'wx', mode: 0o600 });
    console.log(`RELEASE_FULL_COLLECTION_VERIFIED expected=${plan.tests.length} files=${plan.files.length} sha=${expectedSha}`);
    return;
  }
  const plan = readPrivateJson(ownedPath(args.plan, runDir, 'full-file-plan.json'));
  assert.equal(plan.expectedSha, expectedSha); assert.equal(plan.repoRoot, repoRoot); assert.equal(plan.runDir, runDir);
  if (operation === 'record') {
    assert.ok(['before', 'after'].includes(args.stage));
    assert.ok(plan.files.includes(args.file), 'Unapproved file batch.');
    const batchIndex = plan.files.indexOf(args.file) + 1;
    const stem = `full-file-${batchIndex}`;
    const manifest = readPrivateJson(ownedPath(args['audit-launch'], runDir, 'audit-launch.json'));
    const fixtureBytes = readPrivateFile(ownedPath(args.fixture, runDir, 'fixture-manifest.json'));
    JSON.parse(fixtureBytes.toString('utf8'));
    const runtime = await captureRuntime({ manifest, sidecarUrl: args['sidecar-url'], fixtureDigest: digest(fixtureBytes), source });
    const receipt = { schemaVersion: 1, phase: PHASE, stage: args.stage, sha: expectedSha, collectionDigest: plan.collectionDigest, file: args.file, source, runtime };
    if (args.stage === 'after') {
      receipt.before = readPrivateJson(ownedPath(args.before, runDir, `${stem}-before.json`));
      assert.equal(receipt.before.stage, 'before'); assert.equal(receipt.before.file, receipt.file);
      assert.equal(receipt.before.collectionDigest, receipt.collectionDigest);
      assert.equal(receipt.before.sha, expectedSha);
      receipt.exitCode = Number(args['exit-code']);
      assert.ok(Number.isInteger(receipt.exitCode) && receipt.exitCode >= 0 && receipt.exitCode <= 255, 'Invalid child exit code.');
      receipt.rawPath = ownedPath(args.raw, runDir, `${stem}-playwright-raw.json`);
      receipt.rawDigest = digest(readPrivateFile(receipt.rawPath));
    }
    writePrivateJson(ownedPath(args.output, runDir, `${stem}-${args.stage}.json`), receipt);
    return;
  }
  const receiptPaths = readPrivateJson(ownedPath(args.receipts, runDir, 'full-file-receipts.json'));
  assert.ok(Array.isArray(receiptPaths) && receiptPaths.length <= plan.files.length, 'Receipt index is invalid.');
  const batches = receiptPaths.map((receiptPath, index) => {
    const receipt = readPrivateJson(ownedPath(receiptPath, runDir, `full-file-${index + 1}-after.json`));
    assert.equal(receipt.file, plan.files[index], 'Receipt order or file identity mismatch.');
    const rawBytes = readPrivateFile(ownedPath(receipt.rawPath, runDir, `full-file-${index + 1}-playwright-raw.json`));
    let raw;
    try { raw = JSON.parse(rawBytes.toString('utf8')); } catch { raw = { errors: [{ message: `Unparseable child report for ${receipt.file}.` }] }; }
    return { receipt, raw, rawDigest: digest(rawBytes) };
  });
  const { report, errors } = mergeReports({ plan, batches, expectedSha, repoRoot });
  writePrivateJson(ownedPath(args.output, runDir, 'full-playwright-raw.json'), report);
  console.log(`RELEASE_FULL_FILE_BATCHES files=${batches.length} tests=${plan.tests.length} errors=${errors.length} scope=independent-file-fixtures sha=${expectedSha}`);
  if (errors.length > 0) process.exitCode = 1;
}

module.exports = { approvedIdentities, comparableConfig, digest, flatten, mergeReports, planCollection, captureRuntime, readPrivateFile, readPrivateJson, ownedPath, ownedRunDir };
if (require.main === module) main().catch((error) => { console.error(`Full-suite isolation failed: ${error.message}`); process.exitCode = 1; });
