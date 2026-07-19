#!/usr/bin/env node
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const VALID_RUNNERS = new Set(['playwright', 'vitest']);
const VALID_PHASES = new Set(['focused', 'full', 'isolation', 'ai-rag']);
const VALID_SUITES = new Set(['focused', 'full', 'isolation', 'ai-rag', 'all']);
const CRITICAL_TAGS = new Set(['cp4', 'tenant', 'facility', 'rbac', 'provider']);
const FLOW_MARKER_PREFIX = 'FACILITY_FLOW_MARKER ';

function parseArgs(argv) {
  const parsed = {};
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === '--self-test' || argument === '--wrap') {
      parsed[argument.slice(2)] = true;
      continue;
    }
    if (!argument.startsWith('--') || index + 1 >= argv.length) {
      throw new Error(`Invalid verifier argument: ${argument}`);
    }
    parsed[argument.slice(2)] = argv[index + 1];
    index += 1;
  }
  return parsed;
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function writePrivateJson(file, value) {
  fs.writeFileSync(file, `${JSON.stringify(value)}\n`, { mode: 0o600 });
  fs.chmodSync(file, 0o600);
}

function normalizeFile(repoRoot, file) {
  const absolute = path.isAbsolute(file) ? file : path.resolve(repoRoot, file);
  return path.relative(repoRoot, absolute).split(path.sep).join('/');
}

function identityOf(test) {
  return [test.phase, test.runner, test.project, test.repoRelativeFile, test.fullTitlePath].join('|');
}

function finalPlaywrightStatus(test) {
  const results = Array.isArray(test.results) ? test.results : [];
  if (results.length === 0) return 'unknown';
  const status = results[results.length - 1]?.status;
  return typeof status === 'string' ? status : 'unknown';
}

function sanitizeFailureMessage(message) {
  if (typeof message !== 'string' || message.length === 0) return null;
  return message
    .replace(/\u001b\[[0-9;]*m/g, '')
    .replace(/postgresql:\/\/\S+/gi, '[database-url]')
    .replace(/https?:\/\/\S+/gi, '[url]')
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+/gi, '[email]')
    .replace(/Bearer\s+\S+/gi, 'Bearer [redacted]')
    .replace(/\b[0-9a-f]{32,}\b/gi, '[redacted]')
    .slice(0, 2_000);
}

function extractFacilityFlowMarkers(stdout) {
  const records = Array.isArray(stdout) ? stdout : [];
  const markers = [];
  for (const record of records) {
    const text = typeof record === 'string' ? record : record?.text;
    if (typeof text !== 'string') continue;
    for (const line of text.split(/\r?\n/)) {
      if (!line.startsWith(FLOW_MARKER_PREFIX)) continue;
      const payload = line.slice(FLOW_MARKER_PREFIX.length);
      let marker;
      try {
        marker = JSON.parse(payload);
      } catch {
        throw new Error('Malformed facility flow marker.');
      }
      const keys = Object.keys(marker).sort();
      const expectedKeys = ['event', 'pathname', 'requestedFacility', 'sequence'];
      if (
        keys.join(',') !== expectedKeys.sort().join(',')
        || !/^(fixture-login-complete|[a-z-]+-(start|success|failure))$/.test(marker.event)
        || !Number.isInteger(marker.sequence)
        || marker.sequence < 1
        || marker.sequence > 10_000
        || !/^\/[a-zA-Z0-9/_-]{0,160}$/.test(marker.pathname)
        || !(marker.requestedFacility === null || /^Audit (DEFAULT|MARITIME|MANUFACTURING)$/.test(marker.requestedFacility))
      ) {
        throw new Error('Invalid facility flow marker.');
      }
      markers.push(marker);
    }
  }
  return markers.slice(-40);
}

function extractPlaywright(raw, phase, repoRoot) {
  const tests = [];
  const reporterRoot = typeof raw.config?.rootDir === 'string' ? raw.config.rootDir : repoRoot;
  const normalizePlaywrightFile = (file) => normalizeFile(repoRoot, path.isAbsolute(file) ? file : path.resolve(reporterRoot, file));
  const walk = (suite, ancestors = [], inheritedFile = '') => {
    const file = suite.file || inheritedFile;
    const title = typeof suite.title === 'string' ? suite.title : '';
    const isFileContainer = Boolean(file) && (title === path.basename(file) || title.endsWith('.spec.ts'));
    const nextAncestors = title && !isFileContainer ? [...ancestors, title] : ancestors;
    for (const spec of suite.specs || []) {
      for (const test of spec.tests || []) {
        const annotations = Array.isArray(test.annotations) ? test.annotations : [];
        const skip = annotations.find((entry) => entry?.type === 'skip');
        const results = Array.isArray(test.results) ? test.results : [];
        const finalResult = results.at(-1);
        tests.push({
          phase,
          runner: 'playwright',
          project: test.projectName || 'unknown',
          repoRelativeFile: normalizePlaywrightFile(spec.file || file),
          fullTitlePath: [...nextAncestors, spec.title].filter(Boolean).join(' > '),
          status: finalPlaywrightStatus(test),
          skipReason: typeof skip?.description === 'string' ? skip.description : null,
          failureMessage: sanitizeFailureMessage(finalResult?.error?.stack || finalResult?.error?.message),
          flowMarkers: extractFacilityFlowMarkers(finalResult?.stdout),
        });
      }
    }
    for (const child of suite.suites || []) walk(child, nextAncestors, file);
  };
  for (const suite of raw.suites || []) walk(suite);
  if (Array.isArray(raw.errors) && raw.errors.length > 0) {
    throw new Error('Playwright reported top-level errors.');
  }
  return tests;
}

function extractVitest(raw, phase, repoRoot) {
  if (raw.success !== true) throw new Error('Vitest reported an unsuccessful run.');
  const tests = [];
  for (const fileResult of raw.testResults || []) {
    for (const assertionResult of fileResult.assertionResults || []) {
      const ancestors = Array.isArray(assertionResult.ancestorTitles) ? assertionResult.ancestorTitles : [];
      tests.push({
        phase,
        runner: 'vitest',
        project: 'backend',
        repoRelativeFile: normalizeFile(repoRoot, fileResult.name),
        fullTitlePath: [...ancestors, assertionResult.title].filter(Boolean).join(' > '),
        status: assertionResult.status || 'unknown',
        skipReason: assertionResult.status === 'pending' ? (assertionResult.meta?.skipReason || null) : null,
      });
    }
  }
  return tests;
}

function extractTests(envelope, repoRoot) {
  const { metadata, result } = envelope;
  if (metadata.runner === 'playwright') return extractPlaywright(result, metadata.phase, repoRoot);
  if (metadata.runner === 'vitest') return extractVitest(result, metadata.phase, repoRoot);
  throw new Error(`Unsupported runner metadata: ${metadata.runner}`);
}

function verify({ manifest, envelope, expectedSha, suite, phase, repoRoot }) {
  assert.equal(manifest.schemaVersion, 1, 'Unsupported release suite manifest schema.');
  assert.equal(envelope.schemaVersion, 1, 'Unsupported release result envelope schema.');
  assert.equal(envelope.metadata.sha, expectedSha, 'Result SHA metadata mismatch.');
  assert.equal(envelope.metadata.suite, suite, 'Result suite metadata mismatch.');
  assert.equal(envelope.metadata.phase, phase, 'Result phase metadata mismatch.');
  assert.ok(VALID_RUNNERS.has(envelope.metadata.runner), 'Result runner metadata is unknown.');
  assert.ok(VALID_PHASES.has(phase), 'Result phase is unknown.');
  assert.ok(VALID_SUITES.has(suite), 'Result suite is unknown.');

  const groupedTests = (manifest.groups || []).flatMap((group) => (group.fullTitlePaths || []).map((fullTitlePath) => ({
    phase: group.phase,
    runner: group.runner,
    project: group.project,
    repoRelativeFile: group.repoRelativeFile,
    fullTitlePath,
    expectedStatus: group.expectedStatus,
    criticalTags: group.criticalTags,
    allowedSkipReason: group.allowedSkipReason ?? null,
  })));
  const expected = [...(manifest.tests || []), ...groupedTests].filter((entry) => entry.phase === phase);
  assert.ok(expected.length > 0, `Manifest has no expected tests for phase ${phase}.`);
  const actual = extractTests(envelope, repoRoot);

  const expectedMap = new Map();
  for (const entry of expected) {
    const id = identityOf(entry);
    assert.ok(!expectedMap.has(id), `Duplicate manifest identity: ${id}`);
    expectedMap.set(id, entry);
  }
  const actualMap = new Map();
  for (const entry of actual) {
    const id = identityOf(entry);
    assert.ok(!actualMap.has(id), `Duplicate result identity: ${id}`);
    actualMap.set(id, entry);
  }

  const missing = [...expectedMap.keys()].filter((id) => !actualMap.has(id));
  const extra = [...actualMap.keys()].filter((id) => !expectedMap.has(id));
  assert.deepEqual(missing, [], `Missing release tests: ${missing.join(', ')}`);
  assert.deepEqual(extra, [], `Extra release tests: ${extra.join(', ')}`);

  for (const [id, expectedTest] of expectedMap) {
    const actualTest = actualMap.get(id);
    const normalizedStatus = actualTest.status === 'pending' ? 'skipped' : actualTest.status;
    const markerDetail = actualTest.flowMarkers?.length ? ` markers=${JSON.stringify(actualTest.flowMarkers)}` : '';
    assert.ok(!['unknown', 'interrupted', 'timedOut'].includes(normalizedStatus), `Non-terminal release test status for ${id}: ${normalizedStatus}${markerDetail}`);
    const tags = Array.isArray(expectedTest.criticalTags) ? expectedTest.criticalTags : [];
    if (normalizedStatus === 'skipped' && tags.some((tag) => CRITICAL_TAGS.has(String(tag).toLowerCase()))) {
      throw new Error(`Security-critical release test skipped: ${id}`);
    }
    if (normalizedStatus === 'skipped') {
      assert.ok(expectedTest.allowedSkipReason, `Unexpected release test skip: ${id}`);
      assert.equal(actualTest.skipReason, expectedTest.allowedSkipReason, `Release skip reason mismatch: ${id}`);
    }
    const failureDetail = actualTest.failureMessage ? ` failure=${actualTest.failureMessage}` : '';
    assert.equal(normalizedStatus, expectedTest.expectedStatus, `Release test status mismatch for ${id}${failureDetail}${markerDetail}`);
  }

  return { expected: expectedMap.size, observed: actualMap.size, skipped: actual.filter((entry) => ['pending', 'skipped'].includes(entry.status)).length };
}

function wrap(args) {
  for (const key of ['raw', 'output', 'expected-sha', 'suite', 'phase', 'runner']) {
    if (!args[key]) throw new Error(`--wrap requires --${key}.`);
  }
  if (!VALID_RUNNERS.has(args.runner)) throw new Error('Invalid runner for result envelope.');
  writePrivateJson(args.output, {
    schemaVersion: 1,
    metadata: {
      sha: args['expected-sha'],
      suite: args.suite,
      phase: args.phase,
      runner: args.runner,
    },
    result: readJson(args.raw),
  });
}

function syntheticManifest() {
  return {
    schemaVersion: 1,
    tests: [{
      phase: 'focused', runner: 'playwright', project: 'chromium',
      repoRelativeFile: 'tests/e2e/example.spec.ts',
      fullTitlePath: 'Release > works', expectedStatus: 'passed', criticalTags: ['tenant'], allowedSkipReason: null,
    }],
  };
}

function syntheticEnvelope(status = 'passed') {
  return {
    schemaVersion: 1,
    metadata: { sha: 'a'.repeat(40), suite: 'focused', phase: 'focused', runner: 'playwright' },
    result: {
      suites: [{ title: 'example.spec.ts', file: 'tests/e2e/example.spec.ts', specs: [{
        title: 'works', file: 'tests/e2e/example.spec.ts', tests: [{
          projectName: 'chromium', annotations: [], results: [{ status }],
        }],
      }], suites: [{ title: 'Release', file: 'tests/e2e/example.spec.ts', specs: [{
        title: 'works', file: 'tests/e2e/example.spec.ts', tests: [{
          projectName: 'chromium', annotations: [], results: [{ status }],
        }],
      }]}] }],
      errors: [],
    },
  };
}

function selfTest() {
  const clone = (value) => JSON.parse(JSON.stringify(value));
  const repoRoot = path.join(os.tmpdir(), 'neryth-verifier-self-test');
  const manifest = syntheticManifest();
  // Use the child suite only; retaining both proves duplicates are rejected.
  const good = syntheticEnvelope();
  good.result.suites[0].specs = [];
  const parameters = { manifest, envelope: good, expectedSha: 'a'.repeat(40), suite: 'focused', phase: 'focused', repoRoot };
  assert.deepEqual(verify(parameters), { expected: 1, observed: 1, skipped: 0 });

  const basenameEnvelope = clone(good);
  basenameEnvelope.result.config = { rootDir: path.join(repoRoot, 'tests/e2e') };
  basenameEnvelope.result.suites[0].file = 'example.spec.ts';
  basenameEnvelope.result.suites[0].suites[0].file = 'example.spec.ts';
  basenameEnvelope.result.suites[0].suites[0].specs[0].file = 'example.spec.ts';
  assert.deepEqual(verify({ ...parameters, envelope: basenameEnvelope }), { expected: 1, observed: 1, skipped: 0 });

  const diagnosticEnvelope = clone(good);
  const diagnosticResult = diagnosticEnvelope.result.suites[0].suites[0].specs[0].tests[0].results[0];
  diagnosticResult.status = 'failed';
  diagnosticResult.error = { message: `visible assertion https://private.invalid user@example.test ${'f'.repeat(64)}` };
  assert.throws(
    () => verify({ ...parameters, envelope: diagnosticEnvelope }),
    (error) => error instanceof Error
      && error.message.includes('failure=visible assertion [url] [email] [redacted]')
      && !error.message.includes('private.invalid')
      && !error.message.includes('user@example.test')
      && !error.message.includes('f'.repeat(64)),
  );

  const mutations = [];
  const duplicate = clone(good);
  duplicate.result.suites[0].suites.push(clone(duplicate.result.suites[0].suites[0]));
  mutations.push(duplicate);
  const missing = clone(good);
  missing.result.suites = [];
  mutations.push(missing);
  const extra = clone(good);
  extra.result.suites[0].suites[0].specs.push({ title: 'extra', file: 'tests/e2e/example.spec.ts', tests: [{ projectName: 'chromium', annotations: [], results: [{ status: 'passed' }] }] });
  mutations.push(extra);
  const timedOut = clone(good);
  const timedOutResult = timedOut.result.suites[0].suites[0].specs[0].tests[0].results[0];
  timedOutResult.status = 'timedOut';
  timedOutResult.stdout = [
    { text: 'untrusted bearer secret-value\n' },
    { text: `${FLOW_MARKER_PREFIX}{"event":"open-selector-start","sequence":2,"pathname":"/assets","requestedFacility":"Audit MARITIME"}\n` },
  ];
  assert.throws(
    () => verify({ ...parameters, envelope: timedOut }),
    (error) => error instanceof Error
      && error.message.includes('open-selector-start')
      && !error.message.includes('secret-value')
      && !error.message.includes('untrusted bearer'),
  );
  const unknown = clone(good);
  unknown.result.suites[0].suites[0].specs[0].tests[0].results = [];
  mutations.push(unknown);
  const mismatch = clone(good);
  mismatch.metadata.sha = 'b'.repeat(40);
  mutations.push(mismatch);
  const criticalSkip = clone(good);
  criticalSkip.result.suites[0].suites[0].specs[0].tests[0].annotations = [{ type: 'skip', description: 'not available' }];
  criticalSkip.result.suites[0].suites[0].specs[0].tests[0].results[0].status = 'skipped';
  mutations.push(criticalSkip);
  for (const envelope of mutations) assert.throws(() => verify({ ...parameters, envelope }));

  const vitestManifest = {
    schemaVersion: 1,
    tests: [{ phase: 'ai-rag', runner: 'vitest', project: 'backend', repoRelativeFile: 'backend/src/example.test.ts', fullTitlePath: 'AI > passes', expectedStatus: 'passed', criticalTags: ['provider'], allowedSkipReason: null }],
  };
  const vitestEnvelope = {
    schemaVersion: 1,
    metadata: { sha: 'a'.repeat(40), suite: 'ai-rag', phase: 'ai-rag', runner: 'vitest' },
    result: { success: true, testResults: [{ name: path.join(repoRoot, 'backend/src/example.test.ts'), assertionResults: [{ ancestorTitles: ['AI'], title: 'passes', status: 'passed', meta: {} }] }] },
  };
  assert.deepEqual(verify({ manifest: vitestManifest, envelope: vitestEnvelope, expectedSha: 'a'.repeat(40), suite: 'ai-rag', phase: 'ai-rag', repoRoot }), { expected: 1, observed: 1, skipped: 0 });
  console.log('SELF_TEST PASS cases=11');
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args['self-test']) return selfTest();
  if (args.wrap) return wrap(args);
  for (const key of ['manifest', 'result', 'expected-sha', 'suite', 'phase']) {
    if (!args[key]) throw new Error(`Verifier requires --${key}.`);
  }
  const manifestPath = path.resolve(args.manifest);
  const repoRoot = path.resolve(path.dirname(manifestPath), '..', '..');
  const summary = verify({
    manifest: readJson(manifestPath),
    envelope: readJson(args.result),
    expectedSha: args['expected-sha'],
    suite: args.suite,
    phase: args.phase,
    repoRoot,
  });
  console.log(`RELEASE_RESULTS_VERIFIED phase=${args.phase} expected=${summary.expected} observed=${summary.observed} skipped=${summary.skipped}`);
}

try {
  main();
} catch (error) {
  console.error(`Release result verification failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}
