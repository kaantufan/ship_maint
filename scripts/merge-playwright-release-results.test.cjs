const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { spawnSync } = require('node:child_process');
const test = require('node:test');
const { structuredClone } = globalThis;
const { digest, mergeReports, planCollection, captureRuntime, readPrivateJson, ownedPath, ownedRunDir } = require('./merge-playwright-release-results.cjs');

const repoRoot = path.resolve(__dirname, '..');
const manifest = JSON.parse(fs.readFileSync(path.join(repoRoot, 'tests/e2e/release-suite-manifest.json'), 'utf8'));
const sha = 'a'.repeat(40);
const source = { sha, treeClean: true };
const providerFlags = { SENDGRID_INVITATION_SMTP_ENABLED: 'false', SENDGRID_EVENT_WEBHOOK_ENABLED: 'false', EMAIL_DELIVERY_WEBHOOK_ENABLED: 'false' };
const proof = { kind: 'guarded-audit-runtime', databaseFingerprintVerified: true, tenantOwnershipVerified: true, providerDeliveryDisabled: true, backendListenerLineageVerified: true };

function config() {
  return { configFile: path.join(repoRoot, 'playwright.config.ts'), rootDir: path.join(repoRoot, 'tests/e2e'),
    workers: 1, forbidOnly: true, fullyParallel: false, shard: null, maxFailures: 0, metadata: {}, reporter: [['json']],
    projects: [{ name: 'chromium', metadata: {}, testDir: path.join(repoRoot, 'tests/e2e'), retries: 0, repeatEach: 1, outputDir: '/private/run/playwright-full-collection' }] };
}

function fixture() {
  const groups = manifest.groups.filter((group) => group.phase === 'full');
  const suites = groups.map((group) => ({ title: path.basename(group.repoRelativeFile), file: path.basename(group.repoRelativeFile), specs: [],
    suites: group.fullTitlePaths.map((fullTitlePath) => {
      const titles = fullTitlePath.split(' > '); const title = titles.pop();
      return { title: titles.join(' > '), file: path.basename(group.repoRelativeFile), specs: [{ title, file: path.basename(group.repoRelativeFile),
        id: digest(`${group.repoRelativeFile}|${fullTitlePath}`), ok: true, tests: [{ projectName: 'chromium', expectedStatus: 'passed', annotations: [], results: [], status: 'skipped' }] }] };
    }) }));
  const collection = { config: config(), suites, errors: [], stats: { expected: 0, skipped: 48, unexpected: 0, flaky: 0 } };
  const plan = planCollection({ collection, manifest, repoRoot, expectedSha: sha, collectionDigest: digest(JSON.stringify(collection)), source, runDir: '/private/run' });
  const batches = plan.files.map((file, index) => {
    const raw = structuredClone(collection); raw.suites = raw.suites.filter((suite) => suite.file === path.basename(file));
    raw.config.projects[0].outputDir = `/private/run/playwright-full-file-${index + 1}`;
    raw.config.projects[0].metadata.actualWorkers = 1;
    let count = 0;
    for (const suite of raw.suites[0].suites) for (const spec of suite.specs) for (const child of spec.tests) {
      child.results = [{ retry: 0, status: 'passed', duration: 10, steps: [{ title: 'real browser assertion' }], stdout: [], stderr: [] }];
      child.status = 'expected'; count += 1;
    }
    raw.stats = { startTime: new Date(1_000_000 + index * 2_000).toISOString(), duration: 1_000, expected: count, skipped: 0, unexpected: 0, flaky: 0 };
    const runtime = { sha, backendPid: 100 + index, pidMarker: digest(`pid-${index}`), createdAt: 1_000_000 + index,
      backendHost: '127.0.0.1', backendPort: 41234, frontendHost: '127.0.0.1', frontendPort: 41234,
      companyId: 'codex-audit-owned-fixture', nonceDigest: digest('nonce'), databaseFingerprint: digest('database'),
      fixtureDigest: digest(`fixture-${index}`), providerFlags, proof };
    const rawDigest = digest(JSON.stringify(raw));
    const before = { schemaVersion: 1, phase: 'full', stage: 'before', sha, collectionDigest: plan.collectionDigest, file, source, runtime };
    const receipt = { ...before, stage: 'after', before, exitCode: 0, rawPath: `/private/run/full-file-${index + 1}-playwright-raw.json`, rawDigest };
    return { receipt: JSON.parse(JSON.stringify(receipt)), raw, rawDigest };
  });
  return { collection, plan, batches };
}

function merge(input) { return mergeReports({ ...input, expectedSha: sha, repoRoot }); }
function firstTest(batch) { return batch.raw.suites[0].suites[0].specs[0].tests[0]; }
function assertRejected(mutate, pattern) {
  const input = fixture(); mutate(input);
  const result = merge(input);
  assert.ok(result.errors.length > 0, 'invalid collection must fail closed');
  assert.match(JSON.stringify(result.errors), pattern);
  return result;
}

test('actual unchanged full manifest partitions exactly 48 identities into 17 complete file batches', () => {
  const input = fixture();
  assert.equal(input.plan.tests.length, 48); assert.equal(input.plan.files.length, 17);
  const result = merge(input);
  assert.deepEqual(result.errors, []);
  assert.equal(result.report.stats.expected, 48); assert.equal(result.report.stats.skipped, 0);
  assert.equal(result.report.releaseIsolation.batches.length, 17);
  assert.deepEqual(result.report.suites, input.batches.flatMap((batch) => batch.raw.suites));
  assert.equal(result.report.stats.duration, 33_000);
});

test('complete aggregate still passes the unchanged canonical result verifier', (t) => {
  const os = require('node:os'); const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-isolated-result-contract-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const raw = path.join(dir, 'raw.json'); const envelope = path.join(dir, 'envelope.json');
  fs.writeFileSync(raw, JSON.stringify(merge(fixture()).report), { mode: 0o600 });
  const verifier = path.join(repoRoot, 'scripts/verify-playwright-release-results.cjs');
  const wrapped = spawnSync(process.execPath, [verifier, '--wrap', '--raw', raw, '--output', envelope, '--expected-sha', sha, '--suite', 'all', '--phase', 'full', '--runner', 'playwright'], { encoding: 'utf8' });
  assert.equal(wrapped.status, 0, wrapped.stderr);
  const verified = spawnSync(process.execPath, [verifier, '--manifest', path.join(repoRoot, 'tests/e2e/release-suite-manifest.json'), '--result', envelope, '--expected-sha', sha, '--suite', 'all', '--phase', 'full'], { encoding: 'utf8' });
  assert.equal(verified.status, 0, verified.stderr); assert.match(verified.stdout, /expected=48 observed=48 skipped=0/);
});

test('preflight rejects missing, extra, duplicate, skipped, and collection runner errors', () => {
  for (const mutate of [
    (input) => input.collection.suites.pop(),
    (input) => input.collection.suites.push(structuredClone(input.collection.suites[0])),
    (input) => input.collection.suites[0].suites[0].specs[0].title = 'unapproved case',
    (input) => input.collection.suites[0].suites[0].specs[0].tests[0].annotations.push({ type: 'skip' }),
    (input) => input.collection.errors.push({ message: 'import error' }),
  ]) {
    const input = fixture(); mutate(input);
    assert.throws(() => planCollection({ ...input, manifest, repoRoot, expectedSha: sha, source, runDir: '/private/run' }));
  }
});

test('missing and duplicate file batches cannot satisfy full coverage', () => {
  assertRejected((input) => input.batches.pop(), /Missing or extra file batches/);
  assertRejected((input) => input.batches.push(structuredClone(input.batches[0])), /Duplicate file batch/);
});

test('batch reports cannot omit, duplicate, add, or substitute a collected test', () => {
  assertRejected((input) => input.batches[0].raw.suites[0].suites.pop(), /incomplete or contains extra/);
  assertRejected((input) => input.batches[0].raw.suites[0].suites.push(structuredClone(input.batches[0].raw.suites[0].suites[0])), /incomplete or contains extra/);
  assertRejected((input) => input.batches[0].raw.suites[0].suites[0].specs[0].id = 'different-source', /does not match collection/);
});

test('retry attempts, multiple executions, and weakened runner configuration are rejected', () => {
  assertRejected((input) => firstTest(input.batches[0]).results[0].retry = 1, /Retry attempt/);
  assertRejected((input) => firstTest(input.batches[0]).results.push({ retry: 1, status: 'passed' }), /repeated execution/);
  assertRejected((input) => input.batches[0].raw.config.projects[0].retries = 1, /Retries were enabled/);
  assertRejected((input) => input.batches[0].raw.config.metadata.actualWorkers = 2, /Actual worker count/);
  assertRejected((input) => input.batches[0].raw.config.forbidOnly = false, /forbid-only/);
  assertRejected((input) => input.batches[0].raw.config.grep = { source: 'subset' }, /configuration mismatch/);
});

test('source, collection, runtime, provider, and raw-byte metadata mismatches fail closed', () => {
  assertRejected((input) => input.batches[0].receipt.source.sha = 'b'.repeat(40), /source mismatch/);
  assertRejected((input) => input.batches[0].receipt.collectionDigest = 'b'.repeat(64), /Collection digest/);
  assertRejected((input) => input.batches[0].receipt.runtime.backendPid += 1, /Runtime changed/);
  assertRejected((input) => input.batches[0].receipt.runtime.proof.tenantOwnershipVerified = false, /Runtime changed|proof mismatch/);
  assertRejected((input) => input.batches[0].receipt.runtime.providerFlags.SENDGRID_EVENT_WEBHOOK_ENABLED = 'true', /Runtime changed|provider boundary/);
  assertRejected((input) => input.batches[0].rawDigest = 'b'.repeat(64), /Raw result digest/);
});

test('reset evidence must show a different backend process identity and fixture for every file', () => {
  assertRejected((input) => {
    for (const target of [input.batches[1].receipt.runtime, input.batches[1].receipt.before.runtime]) {
      target.backendPid = input.batches[0].receipt.runtime.backendPid; target.pidMarker = input.batches[0].receipt.runtime.pidMarker;
    }
  }, /Backend was reused/);
  assertRejected((input) => {
    for (const target of [input.batches[1].receipt.runtime, input.batches[1].receipt.before.runtime]) target.fixtureDigest = input.batches[0].receipt.runtime.fixtureDigest;
  }, /Fixture was reused/);
});

test('actual failed and skipped results, annotations, errors, and child exit remain preserved', () => {
  const result = assertRejected((input) => {
    const batch = input.batches[0]; const child = firstTest(batch);
    child.results[0].status = 'failed'; child.results[0].error = { message: 'real assertion failure' }; child.status = 'unexpected';
    child.annotations.push({ type: 'issue', description: 'actual failure evidence' });
    batch.raw.stats.expected -= 1; batch.raw.stats.unexpected += 1;
    batch.receipt.exitCode = 1; batch.raw.errors.push({ message: 'actual runner error' });
  }, /Child runner failed/);
  assert.equal(result.report.suites[0].suites[0].specs[0].tests[0].results[0].error.message, 'real assertion failure');
  assert.equal(result.report.suites[0].suites[0].specs[0].tests[0].annotations[0].description, 'actual failure evidence');
  assert.ok(result.errors.some((error) => error.message === 'actual runner error'));
  assert.equal(result.report.stats.expected, 47);
  assert.equal(result.report.stats.unexpected, 1);
  const skipped = assertRejected((input) => {
    const batch = input.batches[0]; firstTest(batch).results[0].status = 'skipped'; firstTest(batch).status = 'skipped';
    firstTest(batch).annotations.push({ type: 'skip', description: 'serial predecessor failed' });
    batch.raw.stats.expected -= 1; batch.raw.stats.skipped += 1;
  }, /Skipped annotation/);
  assert.equal(skipped.report.suites[0].suites[0].specs[0].tests[0].annotations[0].description, 'serial predecessor failed');
  assert.equal(skipped.report.stats.expected, 47);
  assert.equal(skipped.report.stats.skipped, 1);
});

test('a nonzero runner exit cannot be hidden by otherwise passing JSON and inconsistent counters fail', () => {
  assertRejected((input) => input.batches[0].receipt.exitCode = 73, /exit 73/);
  assertRejected((input) => input.batches[0].raw.stats.expected += 1, /statistics mismatch/);
  assertRejected((input) => firstTest(input.batches[0]).status = 'unexpected', /classification mismatch/);
});

test('runtime capture requires actual nonce-bound sidecar proof and rejects incomplete attestation', async (t) => {
  let complete = true;
  const server = http.createServer((request, response) => {
    assert.equal(request.headers['x-neryth-audit-run-nonce'], 'c'.repeat(64));
    assert.equal(request.headers['x-neryth-audit-db-fingerprint'], digest('database'));
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ success: true, data: complete ? proof : { ...proof, databaseFingerprintVerified: false } }));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const launch = { version: 1, expectedSha: sha, backendHost: '127.0.0.1', backendPort: 41234,
    frontendHost: '127.0.0.1', frontendPort: 41234, backendPid: process.pid, companyId: 'codex-audit-owned-fixture',
    emailSuffix: 'owned-fixture', runNonce: 'c'.repeat(64), databaseFingerprint: digest('database'), providerFlags, createdAt: Date.now() };
  const parameters = { manifest: launch, sidecarUrl: `http://127.0.0.1:${server.address().port}/attest`, fixtureDigest: digest('fixture'), source };
  const runtime = await captureRuntime(parameters);
  assert.deepEqual(runtime.proof, proof); assert.equal(runtime.backendPid, process.pid); assert.match(runtime.pidMarker, /^[a-f0-9]{64}$/);
  complete = false;
  await assert.rejects(captureRuntime(parameters), /Runtime proof is incomplete/);
});


async function orchestrationHarness(t, { failedFile = '', mergeFailure = false, verifyFailure = false, wrapFailure = false } = {}) {
  const os = require('node:os');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-full-orchestration-contract-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const bin = path.join(dir, 'bin'); fs.mkdirSync(bin);
  const log = path.join(dir, 'calls.jsonl');
  const files = [...new Set(manifest.groups.filter((group) => group.phase === 'full').map((group) => group.repoRelativeFile))].sort();
  const stub = `#!${process.execPath}
const fs=require('node:fs');const{spawnSync}=require('node:child_process');
const argv=process.argv.slice(2);const log=${JSON.stringify(log)};const files=${JSON.stringify(files)};
if(argv[0].endsWith('verify-playwright-release-results.cjs')){const operation=argv.includes('--wrap')?'wrap':'verify';fs.appendFileSync(log,JSON.stringify({operation,args:{}})+'\\n');process.exit(operation==='wrap'&&${wrapFailure}?73:0);}
if(argv[0]==='-e'){const result=spawnSync(${JSON.stringify(process.execPath)},argv,{stdio:'inherit'});process.exit(result.status??1);}
const operation=argv[1];const args={};for(let i=2;i<argv.length;i+=2)args[argv[i].slice(2)]=argv[i+1];
fs.appendFileSync(log,JSON.stringify({operation,args})+'\\n');
if(operation==='plan'){fs.writeFileSync(args.output,JSON.stringify({files}));fs.writeFileSync(args['files-output'],files.join('\\n')+'\\n');}
else if(operation==='record'){fs.writeFileSync(args.output,JSON.stringify({file:args.file,stage:args.stage,exitCode:Number(args['exit-code']??0)}));}
else if(operation==='merge'){const index=JSON.parse(fs.readFileSync(args.receipts));const receipts=index.map(p=>JSON.parse(fs.readFileSync(p)));fs.writeFileSync(args.output,JSON.stringify({receipts}));process.exit(receipts.some(r=>r.exitCode!==0)||${mergeFailure}?1:0);}
else process.exit(90);
`;
  fs.writeFileSync(path.join(bin, 'node'), stub, { mode: 0o700 });
  const source = fs.readFileSync(path.join(repoRoot, 'scripts/run-guarded-predeploy-acceptance.sh'), 'utf8');
  const verification = source.slice(source.indexOf('verify_playwright_phase() {'), source.indexOf('run_playwright_phase() {'));
  const functions = source.slice(source.indexOf('run_playwright_phase() {'), source.indexOf('\nrun_vitest_phase() {'));
  const script = `set -euo pipefail
ROOT_DIR=${JSON.stringify(dir)}
RUN_DIR=${JSON.stringify(dir)}
EXPECTED_SHA=${JSON.stringify(sha)}
SUITE=full
MANIFEST_PATH="$RUN_DIR/manifest"
FIXTURE_MANIFEST_PATH="$RUN_DIR/fixture"
SIDECAR_PORT=41235
PLAYWRIGHT_RUNNER_EXIT=0
collect_playwright_results() {
  printf 'collect:%s:%s\\n' "$1" "\${2:-}" >> "$RUN_DIR/events"
  printf '{}' > "$RUN_DIR/$1-playwright-raw.json"
  PLAYWRIGHT_RUNNER_EXIT=0
  [[ "\${2:-}" != ${JSON.stringify(failedFile)} ]] || PLAYWRIGHT_RUNNER_EXIT=1
}
reset_fixture() { printf 'reset\\n' >> "$RUN_DIR/events"; }
${verification}
${functions}
${wrapFailure ? '' : `verify_playwright_phase() { printf 'verify:%s\\n' "$1" >> "$RUN_DIR/events"; return ${verifyFailure ? 1 : 0}; }`}
run_playwright_phase full
`;
  const result = spawnSync('bash', ['-c', script], { encoding: 'utf8', env: { PATH: `${bin}:/usr/bin:/bin`, HOME: os.homedir() } });
  const events = fs.readFileSync(path.join(dir, 'events'), 'utf8').trim().split('\n');
  const calls = fs.readFileSync(log, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
  return { result, events, calls, files, dir };
}

test('launcher preflights once, executes each complete file once, resets 16 times, and verifies one aggregate', async (t) => {
  const { result, events, calls, files } = await orchestrationHarness(t);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(events[0], 'collect:full-collection:--list');
  assert.deepEqual(events.filter((entry) => entry.startsWith('collect:full-file-')).map((entry) => entry.split(':').at(-1)), files);
  assert.equal(events.filter((entry) => entry === 'reset').length, 16);
  assert.equal(events.filter((entry) => entry === 'verify:full').length, 1);
  assert.equal(calls.filter((entry) => entry.operation === 'plan').length, 1);
  assert.equal(calls.filter((entry) => entry.operation === 'record' && entry.args.stage === 'before').length, 17);
  assert.equal(calls.filter((entry) => entry.operation === 'record' && entry.args.stage === 'after').length, 17);
  assert.equal(calls.filter((entry) => entry.operation === 'merge').length, 1);
});

test('launcher preserves a failed file exit and collects later files before failing the complete gate', async (t) => {
  const first = 'tests/e2e/01-login.spec.ts';
  const { result, events, calls, files } = await orchestrationHarness(t, { failedFile: first });
  assert.equal(result.status, 1, result.stderr);
  assert.equal(events.filter((entry) => entry.startsWith('collect:full-file-')).length, 17);
  assert.equal(events.filter((entry) => entry === 'reset').length, 16);
  const after = calls.filter((entry) => entry.operation === 'record' && entry.args.stage === 'after');
  assert.equal(after.find((entry) => entry.args.file === first).args['exit-code'], '1');
  assert.equal(after.at(-1).args.file, files.at(-1));
  assert.equal(events.at(-1), 'verify:full');
});

test('launcher cannot hide merger or unchanged-verifier failures behind successful child files', async (t) => {
  for (const options of [{ mergeFailure: true }, { verifyFailure: true }]) {
    const { result, events } = await orchestrationHarness(t, options);
    assert.equal(result.status, 1, result.stderr);
    assert.equal(events.filter((entry) => entry.startsWith('collect:full-file-')).length, 17);
    assert.equal(events.at(-1), 'verify:full');
  }
});


test('evidence reads reject symlinks, broad permissions, outside paths, and unexpected batch filenames', (t) => {
  const os = require('node:os'); const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-owned-evidence-contract-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'full-file-1-playwright-raw.json');
  fs.writeFileSync(file, '{}\n', { mode: 0o600 });
  const runDir = ownedRunDir(dir);
  assert.deepEqual(readPrivateJson(file), {});
  assert.equal(ownedPath(file, runDir, path.basename(file)), path.join(runDir, path.basename(file)));
  const linked = path.join(dir, 'linked.json'); fs.symlinkSync(file, linked);
  assert.throws(() => readPrivateJson(linked), /regular file/);
  fs.chmodSync(file, 0o644); assert.throws(() => readPrivateJson(file), /owner-only/);
  fs.chmodSync(file, 0o600);
  assert.throws(() => ownedPath(file, runDir, 'full-file-2-playwright-raw.json'), /filename/);
  assert.throws(() => ownedPath(path.join(os.tmpdir(), 'outside.json'), runDir, 'outside.json'), /outside/);
  fs.chmodSync(dir, 0o755); assert.throws(() => ownedRunDir(dir), /private/);
});

test('batch result and output directories must remain within their exact owned file boundary', () => {
  assertRejected((input) => input.batches[0].receipt.rawPath = '/private/other/raw.json', /raw path mismatch/);
  assertRejected((input) => input.batches[0].raw.config.projects[0].outputDir = '/private/other/output', /owned batch/);
});


test('full launcher retains all child receipts and fails immediately if wrapping fails before a successful verifier', async (t) => {
  const { result, events, calls } = await orchestrationHarness(t, { wrapFailure: true });
  assert.equal(result.status, 73, result.stderr);
  assert.equal(events.filter((entry) => entry.startsWith('collect:full-file-')).length, 17);
  assert.equal(calls.filter((entry) => entry.operation === 'record' && entry.args.stage === 'after').length, 17);
  assert.equal(calls.filter((entry) => entry.operation === 'wrap').length, 1);
  assert.equal(calls.filter((entry) => entry.operation === 'verify').length, 0);
});


test('opened evidence identity rejects replacement between lstat/open and after descriptor read', (t) => {
  const os = require('node:os'); const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-evidence-race-contract-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'owned.json');
  fs.writeFileSync(file, '{}\n', { mode: 0o600 });
  const originalOpen = fs.openSync;
  let swapBeforeOpen = true;
  fs.openSync = (target, ...args) => {
    if (target === file && swapBeforeOpen) {
      swapBeforeOpen = false;
      fs.renameSync(file, path.join(dir, 'original-before-open.json'));
      fs.writeFileSync(file, '{"changed":true}\n', { mode: 0o600 });
    }
    return originalOpen(target, ...args);
  };
  try { assert.throws(() => readPrivateJson(file), /inode changed/); } finally { fs.openSync = originalOpen; }
  const originalRead = fs.readFileSync;
  fs.readFileSync = (target, ...args) => {
    const bytes = originalRead(target, ...args);
    if (typeof target === 'number') {
      fs.renameSync(file, path.join(dir, 'original-after-read.json'));
      fs.writeFileSync(file, '{}\n', { mode: 0o600 });
    }
    return bytes;
  };
  try { assert.throws(() => readPrivateJson(file), /path identity changed|changed while reading: ctimeMs/); } finally { fs.readFileSync = originalRead; }
});


test('execution-only project metadata attests one real worker without weakening configuration comparison', () => {
  const input = fixture();
  assert.equal(input.collection.config.projects[0].metadata.actualWorkers, undefined);
  assert.equal(input.batches[0].raw.config.projects[0].metadata.actualWorkers, 1);
  assert.deepEqual(merge(input).errors, []);
  for (const invalid of [0, 2, '1'])
    assertRejected((value) => value.batches[0].raw.config.projects[0].metadata.actualWorkers = invalid, /Actual worker count mismatch/);
  assertRejected((value) => value.batches[0].raw.config.projects[0].metadata.unapproved = true, /configuration mismatch/);
});
