#!/usr/bin/env node

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');

const repoRoot = path.resolve(__dirname, '..');
const scriptPath = path.join(__dirname, 'lock-existing-b2-ciphertext.sh');
const bucketName = 'neryth-prod-backups';
const bucketId = 'f052f4bffd95b6b991de0116';
const applicationKeyId = 'retention-key-id-secret';
const applicationKey = 'retention-application-key-secret';
const authorizationToken = 'authorization-token-secret';
const requiredCapabilities = [
  'listBuckets',
  'listFiles',
  'readBucketRetentions',
  'readFileRetentions',
  'writeFileRetentions',
];

const fakeCurl = String.raw`#!/usr/bin/env node
const fs = require('node:fs');

const args = process.argv.slice(2);
const valueAfter = (flag) => {
  const index = args.indexOf(flag);
  return index === -1 ? null : args[index + 1];
};
const outputPath = valueAfter('-o');
const dataArgument = valueAfter('--data-binary');
const url = args[args.length - 1];
const endpoint = url.split('/').pop();
const scenarioPath = process.env.FAKE_B2_SCENARIO;
const statePath = process.env.FAKE_B2_STATE;
const logPath = process.env.FAKE_B2_LOG;
const scenario = JSON.parse(fs.readFileSync(scenarioPath, 'utf8'));
const state = fs.existsSync(statePath)
  ? JSON.parse(fs.readFileSync(statePath, 'utf8'))
  : { listRound: 0, pageIndex: 0, updateCalls: 0, updates: {}, observedSecurity: [] };
const request = dataArgument && dataArgument.startsWith('@')
  ? JSON.parse(fs.readFileSync(dataArgument.slice(1), 'utf8'))
  : null;

fs.appendFileSync(logPath, JSON.stringify({ endpoint, args, request }) + '\n');

const inspectedPaths = [
  outputPath,
  valueAfter('--netrc-file'),
  valueAfter('--header'),
  dataArgument,
].filter(Boolean).map((value) => value.startsWith('@') ? value.slice(1) : value);
for (const inspectedPath of inspectedPaths) {
  const fileMode = fs.statSync(inspectedPath).mode & 0o777;
  const directoryMode = fs.statSync(require('node:path').dirname(inspectedPath)).mode & 0o777;
  state.observedSecurity.push({ fileMode, directoryMode });
}

let status = 200;
let response;
if (endpoint === 'b2_authorize_account') {
  response = scenario.auth;
} else if (endpoint === 'b2_list_buckets') {
  response = scenario.bucket;
} else if (endpoint === 'b2_list_file_versions') {
  let pages = state.listRound === 0 ? scenario.pagesBefore : scenario.pagesAfter;
  if (!pages) {
    pages = scenario.pagesBefore.map((page) => ({
      ...page,
      files: page.files.map((file) => {
        const update = state.updates[file.fileId];
        if (!update) return file;
        return {
          ...file,
          fileRetention: {
            isClientAuthorizedToRead: true,
            value: {
              mode: 'governance',
              retainUntilTimestamp:
                scenario.readbackMismatch && Object.keys(state.updates)[0] === file.fileId
                  ? update.retainUntilTimestamp - 1
                  : update.retainUntilTimestamp,
            },
          },
        };
      }),
    }));
  }
  response = pages[state.pageIndex];
  if (!response) {
    status = 500;
    response = { code: 'unexpected_page' };
  } else if (response.nextFileName == null) {
    state.listRound += 1;
    state.pageIndex = 0;
  } else {
    state.pageIndex += 1;
  }
} else if (endpoint === 'b2_update_file_retention') {
  state.updateCalls += 1;
  if (scenario.updateFailureAt === state.updateCalls) {
    status = 503;
    response = { code: 'service_unavailable' };
  } else {
    state.updates[request.fileId] = request.fileRetention;
    response = {
      fileName: scenario.updateResponseMismatchAt === state.updateCalls
        ? request.fileName + '.wrong'
        : request.fileName,
      fileId: request.fileId,
      fileRetention: {
        isClientAuthorizedToRead: true,
        value: request.fileRetention,
      },
    };
  }
} else {
  status = 500;
  response = { code: 'forbidden_endpoint' };
}

fs.writeFileSync(statePath, JSON.stringify(state));
fs.writeFileSync(outputPath, JSON.stringify(response));
if (endpoint === 'b2_update_file_retention' && scenario.updateResponseDelayMs) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, scenario.updateResponseDelayMs);
}
process.stdout.write(String(status));
`;

const fakeFlock = `#!/bin/sh\nif [ "\${FAKE_FLOCK_FAIL:-false}" = true ]; then exit 1; fi\nexit 0\n`;

function file(fileName, fileId, overrides = {}) {
  return {
    accountId: 'account-id',
    action: 'upload',
    bucketId,
    contentLength: 123,
    contentSha1: 'a'.repeat(40),
    fileId,
    fileName,
    fileRetention: {
      isClientAuthorizedToRead: true,
      value: { mode: null, retainUntilTimestamp: null },
    },
    uploadTimestamp: 1770000000000,
    ...overrides,
  };
}

function targetPair(setId = '20260716_030000') {
  return [
    file(`db/db_${setId}.dump.gpg`, `4_zbucket_file_db_${setId}`),
    file(`uploads/uploads_${setId}.tar.gz.gpg`, `4_zbucket_file_uploads_${setId}`),
  ];
}

function baseScenario() {
  return {
    auth: {
      accountId: 'account-id',
      authorizationToken,
      apiInfo: {
        storageApi: {
          apiUrl: 'https://api001.backblazeb2.com',
          allowed: {
            buckets: [{ id: bucketId, name: bucketName }],
            capabilities: [...requiredCapabilities],
            namePrefix: null,
          },
        },
      },
    },
    bucket: {
      buckets: [{
        accountId: 'account-id',
        bucketId,
        bucketName,
        bucketType: 'allPrivate',
        fileLockConfiguration: {
          isClientAuthorizedToRead: true,
          value: {
            isFileLockEnabled: true,
            defaultRetention: {
              mode: 'governance',
              period: { duration: 90, unit: 'days' },
            },
          },
        },
      }],
    },
    pagesBefore: [{ files: targetPair(), nextFileName: null, nextFileId: null }],
  };
}

function setup(scenario = baseScenario()) {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-b2-retention-test-'));
  const bin = path.join(temp, 'bin');
  fs.mkdirSync(bin);
  const curlPath = path.join(bin, 'curl');
  fs.writeFileSync(curlPath, fakeCurl, { mode: 0o700 });
  fs.writeFileSync(path.join(bin, 'flock'), fakeFlock, { mode: 0o700 });
  const scenarioPath = path.join(temp, 'scenario.json');
  const statePath = path.join(temp, 'state.json');
  const logPath = path.join(temp, 'calls.jsonl');
  fs.writeFileSync(scenarioPath, JSON.stringify(scenario));
  fs.writeFileSync(logPath, '');
  return { temp, bin, scenarioPath, statePath, logPath };
}

function run({
  scenario = baseScenario(),
  args = [],
  env = {},
  script = scriptPath,
  cwd = repoRoot,
  autoApplyEvidence = true,
} = {}) {
  const fixture = setup(scenario);
  const effectiveArgs = [...args];
  let evidencePath = null;
  if (
    autoApplyEvidence
    && effectiveArgs.includes('--apply')
    && env.B2_RETENTION_CUTOVER_APPROVED === 'true'
    && !effectiveArgs.includes('--evidence')
  ) {
    const evidenceDirectory = path.join(fixture.temp, 'evidence');
    fs.mkdirSync(evidenceDirectory, { mode: 0o700 });
    evidencePath = path.join(evidenceDirectory, 'cutover.json');
    effectiveArgs.push('--evidence', evidencePath);
  }
  const result = spawnSync('bash', [script, '--expected-count', '2', ...effectiveArgs], {
    cwd,
    encoding: 'utf8',
    env: {
      ...process.env,
      PATH: `${fixture.bin}:${process.env.PATH}`,
      B2_BUCKET: bucketName,
      B2_RETENTION_APPLICATION_KEY_ID: applicationKeyId,
      B2_RETENTION_APPLICATION_KEY: applicationKey,
      B2_RETENTION_BACKUP_DIR: path.join(fixture.temp, 'backups'),
      FAKE_B2_SCENARIO: fixture.scenarioPath,
      FAKE_B2_STATE: fixture.statePath,
      FAKE_B2_LOG: fixture.logPath,
      ...env,
    },
  });
  const state = fs.existsSync(fixture.statePath)
    ? JSON.parse(fs.readFileSync(fixture.statePath, 'utf8'))
    : null;
  const calls = fs.readFileSync(fixture.logPath, 'utf8').trim()
    .split('\n').filter(Boolean).map((line) => JSON.parse(line));
  return { result, fixture, state, calls, evidencePath };
}

const tests = [];
const test = (name, fn) => tests.push({ name, fn });

function assertFailed(runResult, pattern) {
  assert.notEqual(runResult.result.status, 0, runResult.result.stdout);
  assert.match(runResult.result.stderr, pattern);
}

function waitFor(predicate, timeoutMs = 3000) {
  const startedAt = Date.now();
  return new Promise((resolve, reject) => {
    const poll = () => {
      try {
        if (predicate()) {
          resolve();
          return;
        }
      } catch {
        // The fixture may be between atomic writes; retry until timeout.
      }
      if (Date.now() - startedAt >= timeoutMs) {
        reject(new Error('Timed out waiting for asynchronous fixture state.'));
        return;
      }
      setTimeout(poll, 20);
    };
    poll();
  });
}

test('default mode performs a read-only inventory and emits evidence', () => {
  const outcome = run();
  assert.equal(outcome.result.status, 0, outcome.result.stderr);
  const evidence = JSON.parse(outcome.result.stdout);
  assert.equal(evidence.mutationApplied, false);
  assert.equal(evidence.targetCount, 2);
  assert.equal(evidence.verifiedCount, 0);
  assert.equal(outcome.calls.some((call) => call.endpoint === 'b2_update_file_retention'), false);
});

test('inventory follows every pagination cursor', () => {
  const scenario = baseScenario();
  const [database, uploads] = targetPair();
  scenario.pagesBefore = [
    { files: [database], nextFileName: uploads.fileName, nextFileId: uploads.fileId },
    { files: [uploads], nextFileName: null, nextFileId: null },
  ];
  const outcome = run({ scenario });
  assert.equal(outcome.result.status, 0, outcome.result.stderr);
  assert.equal(outcome.calls.filter((call) => call.endpoint === 'b2_list_file_versions').length, 2);
  const secondRequest = outcome.calls.filter((call) => call.endpoint === 'b2_list_file_versions')[1].request;
  assert.equal(secondRequest.startFileName, uploads.fileName);
  assert.equal(secondRequest.startFileId, uploads.fileId);
});

test('repeated pagination cursors fail closed', () => {
  const scenario = baseScenario();
  const [database] = targetPair();
  scenario.pagesBefore = [
    { files: [database], nextFileName: 'db/repeat', nextFileId: '4_repeat_cursor_01' },
    { files: [], nextFileName: 'db/repeat', nextFileId: '4_repeat_cursor_01' },
  ];
  assertFailed(run({ scenario }), /pagination repeated a cursor/i);
});

test('an exact capability set is mandatory', () => {
  const scenario = baseScenario();
  scenario.auth.apiInfo.storageApi.allowed.capabilities.push('readFiles');
  assertFailed(run({ scenario }), /least privilege/i);
});

test('the authorization key must name the exact target bucket', () => {
  const scenario = baseScenario();
  scenario.auth.apiInfo.storageApi.allowed.buckets[0].name = 'another-private-bucket';
  assertFailed(run({ scenario }), /least privilege/i);
});

test('the key must have an explicit empty name prefix restriction', () => {
  const scenario = baseScenario();
  delete scenario.auth.apiInfo.storageApi.allowed.namePrefix;
  assertFailed(run({ scenario }), /least privilege/i);
});

test('the bucket lookup must return the exact authorized bucket ID', () => {
  const scenario = baseScenario();
  scenario.bucket.buckets[0].bucketId = 'wrong-bucket-id-0000000000';
  assertFailed(run({ scenario }), /exact private bucket/i);
});

test('bucket lookup uses the documented account and name filter only', () => {
  const outcome = run();
  assert.equal(outcome.result.status, 0, outcome.result.stderr);
  const request = outcome.calls.find((call) => call.endpoint === 'b2_list_buckets').request;
  assert.deepEqual(Object.keys(request).sort(), ['accountId', 'bucketName']);
});

test('Object Lock must already be enabled', () => {
  const scenario = baseScenario();
  scenario.bucket.buckets[0].fileLockConfiguration.value.isFileLockEnabled = false;
  assertFailed(run({ scenario }), /Object Lock/i);
});

test('the bucket default must be exactly Governance 90 days', () => {
  const scenario = baseScenario();
  scenario.bucket.buckets[0].fileLockConfiguration.value.defaultRetention.period.duration = 89;
  assertFailed(run({ scenario }), /Governance 90-day/i);
});

test('an explicit target count mismatch fails', () => {
  assertFailed(run({ args: ['--expected-count', '4'] }), /target count/i);
});

test('every set must contain one database and one uploads target', () => {
  const scenario = baseScenario();
  scenario.pagesBefore[0].files = [targetPair('20260716_030000')[0], targetPair('20260717_030000')[0]];
  assertFailed(run({ scenario }), /incomplete DB\/uploads pairs/i);
});

test('hide markers make current-version selection fail closed', () => {
  const scenario = baseScenario();
  scenario.pagesBefore[0].files.push(file('db/hidden.dump', '4_zbucket_hide_marker_001', {
    action: 'hide',
    fileRetention: undefined,
  }));
  assertFailed(run({ scenario }), /hide marker/i);
});

test('duplicate target names or IDs are rejected', () => {
  const scenario = baseScenario();
  const pair = targetPair();
  scenario.pagesBefore[0].files = [
    ...pair,
    { ...pair[0], fileId: '4_zbucket_duplicate_db_001' },
    { ...pair[1], fileId: '4_zbucket_duplicate_upload_001' },
  ];
  assertFailed(run({ scenario, args: ['--expected-count', '4'] }), /duplicate versions/i);
});

test('malformed file IDs and names are rejected', () => {
  const scenario = baseScenario();
  scenario.pagesBefore[0].files[0].fileId = '../bad';
  assertFailed(run({ scenario }), /malformed/i);
});

test('ciphertext-looking objects outside exact target paths are rejected', () => {
  const scenario = baseScenario();
  scenario.pagesBefore[0].files.push(file('manifests/backup_20260716_030000.gpg', '4_zbucket_unexpected_gpg_001'));
  assertFailed(run({ scenario }), /unexpected ciphertext target/i);
});

test('an explicit legacy root set is retained without weakening other path checks', () => {
  const scenario = baseScenario();
  const legacySetId = '20260717_101949';
  scenario.pagesBefore[0].files.push(
    file(`db_${legacySetId}.dump.gpg`, '4_zbucket_legacy_root_db_001'),
    file(`uploads_${legacySetId}.tar.gz.gpg`, '4_zbucket_legacy_root_uploads_001'),
  );
  const outcome = run({
    scenario,
    args: ['--expected-count', '4', '--legacy-root-set', legacySetId],
  });
  assert.equal(outcome.result.status, 0, outcome.result.stderr);
  const evidence = JSON.parse(outcome.result.stdout);
  assert.deepEqual(evidence.legacyRootSetIds, [legacySetId]);
  assert.deepEqual(evidence.targetPaths, [
    'db/db_20260716_030000.dump.gpg',
    'uploads/uploads_20260716_030000.tar.gz.gpg',
    `db_${legacySetId}.dump.gpg`,
    `uploads_${legacySetId}.tar.gz.gpg`,
  ]);
});

test('apply verifies an already default-retained legacy root pair with the strict-path updates', () => {
  const scenario = baseScenario();
  const legacySetId = '20260717_101949';
  const retainedUntil = Date.now() + (91 * 24 * 60 * 60 * 1000);
  const retained = {
    fileRetention: {
      isClientAuthorizedToRead: true,
      value: { mode: 'governance', retainUntilTimestamp: retainedUntil },
    },
  };
  scenario.pagesBefore[0].files.push(
    file(`db_${legacySetId}.dump.gpg`, '4_zbucket_legacy_root_db_005', retained),
    file(`uploads_${legacySetId}.tar.gz.gpg`, '4_zbucket_legacy_root_uploads_005', retained),
  );
  const outcome = run({
    scenario,
    args: ['--expected-count', '4', '--legacy-root-set', legacySetId, '--apply'],
    env: { B2_RETENTION_CUTOVER_APPROVED: 'true' },
  });
  assert.equal(outcome.result.status, 0, outcome.result.stderr);
  const evidence = JSON.parse(outcome.result.stdout);
  assert.equal(evidence.verifiedCount, 4);
  assert.equal(evidence.skippedCount, 2);
  assert.equal(outcome.state.updateCalls, 2);
});

test('legacy root ciphertext still fails closed without the exact set allow-list', () => {
  const scenario = baseScenario();
  scenario.pagesBefore[0].files.push(
    file('db_20260717_101949.dump.gpg', '4_zbucket_legacy_root_db_002'),
    file('uploads_20260717_101949.tar.gz.gpg', '4_zbucket_legacy_root_uploads_002'),
  );
  assertFailed(run({ scenario, args: ['--expected-count', '4'] }), /unexpected ciphertext target/i);
});

test('legacy root allow-list rejects malformed and duplicate set IDs before provider access', () => {
  for (const args of [
    ['--legacy-root-set', '../20260717_101949'],
    ['--legacy-root-set', '20260717_101949', '--legacy-root-set', '20260717_101949'],
  ]) {
    const outcome = run({ args });
    assertFailed(outcome, /legacy-root-set/i);
    assert.equal(outcome.calls.length, 0);
  }
});

test('an allow-listed legacy root set must still be a complete DB and uploads pair', () => {
  const scenario = baseScenario();
  const firstLegacySetId = '20260717_101949';
  const secondLegacySetId = '20260717_102000';
  scenario.pagesBefore[0].files.push(
    file(`db_${firstLegacySetId}.dump.gpg`, '4_zbucket_legacy_root_db_003'),
    file(`db_${secondLegacySetId}.dump.gpg`, '4_zbucket_legacy_root_db_004'),
  );
  assertFailed(run({
    scenario,
    args: [
      '--expected-count', '4',
      '--legacy-root-set', firstLegacySetId,
      '--legacy-root-set', secondLegacySetId,
    ],
  }), /incomplete DB\/uploads pairs/i);
});

test('--apply without the separate approval environment gate is rejected before API calls', () => {
  const outcome = run({ args: ['--apply'] });
  assertFailed(outcome, /approval is missing/i);
  assert.equal(outcome.calls.length, 0);
});

test('--apply with approval still requires a durable evidence destination before API calls', () => {
  const outcome = run({
    args: ['--apply'],
    env: { B2_RETENTION_CUTOVER_APPROVED: 'true' },
    autoApplyEvidence: false,
  });
  assertFailed(outcome, /requires a durable owner-only --evidence/i);
  assert.equal(outcome.calls.length, 0);
});

test('a partial provider failure stops further retention updates', () => {
  const scenario = baseScenario();
  scenario.updateFailureAt = 2;
  const outcome = run({
    scenario,
    args: ['--apply'],
    env: { B2_RETENTION_CUTOVER_APPROVED: 'true' },
  });
  assertFailed(outcome, /some earlier files may already be retained/i);
  assert.equal(outcome.state.updateCalls, 2);
  const evidence = JSON.parse(outcome.result.stdout);
  assert.equal(evidence.status, 'failed');
  assert.equal(evidence.mutationAttemptedCount, 2);
  assert.equal(evidence.mutationSucceededCount, 1);
  assert.equal(evidence.mutationApplied, true);
  assert.equal(evidence.mutationMayHaveOccurred, true);
  assert.equal(evidence.failedPath, 'uploads/uploads_20260716_030000.tar.gz.gpg');
  assert.equal(JSON.stringify(evidence).includes(applicationKey), false);

  const authCall = outcome.calls.find((call) => call.endpoint === 'b2_authorize_account');
  const netrcPath = authCall.args[authCall.args.indexOf('--netrc-file') + 1];
  assert.equal(fs.existsSync(path.dirname(netrcPath)), false, 'temporary directory survived failure cleanup');
});

test('SIGTERM during an uncertain provider mutation emits owner-only failure evidence', async () => {
  const scenario = baseScenario();
  scenario.updateResponseDelayMs = 750;
  const fixture = setup(scenario);
  const evidenceDir = path.join(fixture.temp, 'evidence');
  fs.mkdirSync(evidenceDir, { mode: 0o700 });
  const evidencePath = path.join(evidenceDir, 'cutover.json');
  const child = spawn('bash', [
    scriptPath,
    '--expected-count', '2',
    '--apply',
    '--evidence', evidencePath,
  ], {
    cwd: repoRoot,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      ...process.env,
      PATH: `${fixture.bin}:${process.env.PATH}`,
      B2_BUCKET: bucketName,
      B2_RETENTION_APPLICATION_KEY_ID: applicationKeyId,
      B2_RETENTION_APPLICATION_KEY: applicationKey,
      B2_RETENTION_CUTOVER_APPROVED: 'true',
      B2_RETENTION_BACKUP_DIR: path.join(fixture.temp, 'backups'),
      FAKE_B2_SCENARIO: fixture.scenarioPath,
      FAKE_B2_STATE: fixture.statePath,
      FAKE_B2_LOG: fixture.logPath,
    },
  });
  let stderr = '';
  child.stderr.on('data', (chunk) => { stderr += chunk; });

  // Node runs the ops test files in parallel; keep startup bounded without
  // mistaking cross-file CPU/process contention for a signal-contract failure.
  await waitFor(() => {
    if (!fs.existsSync(fixture.statePath)) return false;
    const state = JSON.parse(fs.readFileSync(fixture.statePath, 'utf8'));
    return state.updateCalls === 1;
  }, 15000);
  child.kill('SIGTERM');
  const result = await new Promise((resolve) => {
    child.once('close', (code, signal) => resolve({ code, signal }));
  });

  assert.equal(result.signal, null);
  assert.equal(result.code, 143, stderr);
  const evidence = JSON.parse(fs.readFileSync(evidencePath, 'utf8'));
  assert.equal(evidence.status, 'failed');
  assert.equal(evidence.mutationAttemptedCount, 1);
  assert.equal(evidence.mutationMayHaveOccurred, true);
  assert.match(evidence.failureReason, /SIGTERM/);
  assert.equal(fs.statSync(evidencePath).mode & 0o777, 0o600);
});

test('a retention readback mismatch fails the completed cutover', () => {
  const scenario = baseScenario();
  scenario.readbackMismatch = true;
  const outcome = run({
    scenario,
    args: ['--apply'],
    env: { B2_RETENTION_CUTOVER_APPROVED: 'true' },
  });
  assertFailed(outcome, /readback did not verify/i);
});

test('retention mode and timestamp must form one supported tuple', () => {
  for (const value of [
    { mode: null, retainUntilTimestamp: Date.now() + 86400000 },
    { mode: 'governance', retainUntilTimestamp: null },
  ]) {
    const scenario = baseScenario();
    scenario.pagesBefore[0].files[0].fileRetention.value = value;
    const outcome = run({ scenario });
    assertFailed(outcome, /unsupported file version/i);
    assert.equal(outcome.calls.some((call) => call.endpoint === 'b2_update_file_retention'), false);
  }
});

test('apply refuses to run while the shared backup lock is held', () => {
  const scenario = baseScenario();
  const fixture = setup(scenario);
  const backupDir = path.join(fixture.temp, 'backups');
  const evidenceDir = path.join(fixture.temp, 'evidence');
  fs.mkdirSync(backupDir);
  fs.mkdirSync(evidenceDir, { mode: 0o700 });
  const result = spawnSync('bash', [
    scriptPath,
    '--expected-count', '2',
    '--apply',
    '--evidence', path.join(evidenceDir, 'cutover.json'),
  ], {
    cwd: repoRoot,
    encoding: 'utf8',
    env: {
      ...process.env,
      PATH: `${fixture.bin}:${process.env.PATH}`,
      B2_BUCKET: bucketName,
      B2_RETENTION_APPLICATION_KEY_ID: applicationKeyId,
      B2_RETENTION_APPLICATION_KEY: applicationKey,
      B2_RETENTION_CUTOVER_APPROVED: 'true',
      B2_RETENTION_BACKUP_DIR: backupDir,
      FAKE_FLOCK_FAIL: 'true',
      FAKE_B2_SCENARIO: fixture.scenarioPath,
      FAKE_B2_STATE: fixture.statePath,
      FAKE_B2_LOG: fixture.logPath,
    },
  });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /holds \.backup\.lock/i);
});

test('credentials and authorization tokens never appear in output or curl argv', () => {
  const outcome = run();
  assert.equal(outcome.result.status, 0, outcome.result.stderr);
  const observable = `${outcome.result.stdout}\n${outcome.result.stderr}\n${fs.readFileSync(outcome.fixture.logPath, 'utf8')}`;
  for (const secret of [applicationKeyId, applicationKey, authorizationToken]) {
    assert.equal(observable.includes(secret), false, `secret leaked: ${secret}`);
  }
  assert.ok(outcome.state.observedSecurity.length > 0);
  for (const observation of outcome.state.observedSecurity) {
    assert.equal(observation.fileMode, 0o600);
    assert.equal(observation.directoryMode, 0o700);
  }
  for (const call of outcome.calls) {
    assert.equal(call.args[0], '-q', `curl default config was not disabled for ${call.endpoint}`);
  }
});

test('successful apply updates exact IDs without bypassGovernance and verifies all files', () => {
  const outcome = run({
    args: ['--apply'],
    env: { B2_RETENTION_CUTOVER_APPROVED: 'true' },
  });
  assert.equal(outcome.result.status, 0, outcome.result.stderr);
  const evidence = JSON.parse(outcome.result.stdout);
  assert.equal(evidence.mutationApplied, true);
  assert.equal(evidence.mutationAttemptedCount, 2);
  assert.equal(evidence.mutationSucceededCount, 2);
  assert.equal(evidence.skippedCount, 0);
  assert.equal(evidence.verifiedCount, 2);
  const updateCalls = outcome.calls.filter((call) => call.endpoint === 'b2_update_file_retention');
  assert.equal(updateCalls.length, 2);
  for (const call of updateCalls) {
    assert.deepEqual(Object.keys(call.request).sort(), ['fileId', 'fileName', 'fileRetention']);
    assert.equal(Object.hasOwn(call.request, 'bypassGovernance'), false);
    assert.equal(call.request.fileRetention.mode, 'governance');
  }
});

test('multiple sets are updated as adjacent database/uploads pairs', () => {
  const scenario = baseScenario();
  scenario.pagesBefore[0].files = [
    ...targetPair('20260717_030000'),
    ...targetPair('20260716_030000'),
  ];
  const outcome = run({
    scenario,
    args: ['--expected-count', '4', '--apply'],
    env: { B2_RETENTION_CUTOVER_APPROVED: 'true' },
  });
  assert.equal(outcome.result.status, 0, outcome.result.stderr);
  const updatePaths = outcome.calls
    .filter((call) => call.endpoint === 'b2_update_file_retention')
    .map((call) => call.request.fileName);
  assert.deepEqual(updatePaths, [
    'db/db_20260716_030000.dump.gpg',
    'uploads/uploads_20260716_030000.tar.gz.gpg',
    'db/db_20260717_030000.dump.gpg',
    'uploads/uploads_20260717_030000.tar.gz.gpg',
  ]);
});

test('already sufficient Governance retention is verified without provider mutation', () => {
  const scenario = baseScenario();
  const alreadyRetainedUntil = Date.now() + (120 * 86400000);
  for (const target of scenario.pagesBefore[0].files) {
    target.fileRetention.value = {
      mode: 'governance',
      retainUntilTimestamp: alreadyRetainedUntil,
    };
  }
  const outcome = run({
    scenario,
    args: ['--apply'],
    env: { B2_RETENTION_CUTOVER_APPROVED: 'true' },
  });
  assert.equal(outcome.result.status, 0, outcome.result.stderr);
  const evidence = JSON.parse(outcome.result.stdout);
  assert.equal(evidence.applyRequested, true);
  assert.equal(evidence.mutationApplied, false);
  assert.equal(evidence.mutationAttemptedCount, 0);
  assert.equal(evidence.skippedCount, 2);
  assert.equal(evidence.verifiedCount, 2);
  assert.equal(outcome.calls.some((call) => call.endpoint === 'b2_update_file_retention'), false);
});

test('an owner-only credential file is accepted without disclosing it', () => {
  const credentialFixture = setup(baseScenario());
  const credentialPath = path.join(credentialFixture.temp, 'credential.json');
  fs.writeFileSync(credentialPath, JSON.stringify({ applicationKeyId, applicationKey }), { mode: 0o600 });
  const result = spawnSync('bash', [scriptPath, '--expected-count', '2'], {
    cwd: repoRoot,
    encoding: 'utf8',
    env: {
      ...process.env,
      PATH: `${credentialFixture.bin}:${process.env.PATH}`,
      B2_BUCKET: bucketName,
      B2_RETENTION_CREDENTIAL_FILE: credentialPath,
      FAKE_B2_SCENARIO: credentialFixture.scenarioPath,
      FAKE_B2_STATE: credentialFixture.statePath,
      FAKE_B2_LOG: credentialFixture.logPath,
    },
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(`${result.stdout}${result.stderr}`.includes(applicationKey), false);
});

test('evidence is atomically published as a new owner-only regular file', () => {
  const fixture = setup(baseScenario());
  const evidenceDir = path.join(fixture.temp, 'evidence');
  fs.mkdirSync(evidenceDir, { mode: 0o700 });
  const evidencePath = path.join(evidenceDir, 'inventory.json');
  const outcome = run({ args: ['--evidence', evidencePath] });
  assert.equal(outcome.result.status, 0, outcome.result.stderr);
  assert.equal(fs.lstatSync(evidencePath).isFile(), true);
  assert.equal(fs.statSync(evidencePath).mode & 0o777, 0o600);
  assert.deepEqual(JSON.parse(fs.readFileSync(evidencePath, 'utf8')), JSON.parse(outcome.result.stdout));
});

test('evidence parent writable by group or others is rejected before API calls', () => {
  const fixture = setup(baseScenario());
  const evidenceDir = path.join(fixture.temp, 'unsafe-evidence');
  fs.mkdirSync(evidenceDir, { mode: 0o777 });
  fs.chmodSync(evidenceDir, 0o777);
  const outcome = run({ args: ['--evidence', path.join(evidenceDir, 'inventory.json')] });
  assertFailed(outcome, /must not be writable by group or others/i);
  assert.equal(outcome.calls.length, 0);
});

test('evidence publication is reserved in an owner-writable parent before API calls', () => {
  const fixture = setup(baseScenario());
  const evidenceDir = path.join(fixture.temp, 'read-only-evidence');
  fs.mkdirSync(evidenceDir, { mode: 0o500 });
  fs.chmodSync(evidenceDir, 0o500);
  const outcome = run({ args: ['--evidence', path.join(evidenceDir, 'inventory.json')] });
  assertFailed(outcome, /must be writable by its owner/i);
  assert.equal(outcome.calls.length, 0);
});

test('an existing evidence symlink is never followed or replaced', () => {
  const fixture = setup(baseScenario());
  const evidenceDir = path.join(fixture.temp, 'evidence');
  fs.mkdirSync(evidenceDir, { mode: 0o700 });
  const victimPath = path.join(evidenceDir, 'victim.txt');
  const evidencePath = path.join(evidenceDir, 'inventory.json');
  fs.writeFileSync(victimPath, 'unchanged');
  fs.symlinkSync(victimPath, evidencePath);
  const outcome = run({ args: ['--evidence', evidencePath] });
  assertFailed(outcome, /already exists or is a symlink/i);
  assert.equal(fs.readFileSync(victimPath, 'utf8'), 'unchanged');
  assert.equal(outcome.calls.length, 0);
});

test('a credential file readable by group or others is rejected before API calls', () => {
  const credentialFixture = setup(baseScenario());
  const credentialPath = path.join(credentialFixture.temp, 'credential.json');
  fs.writeFileSync(credentialPath, JSON.stringify({ applicationKeyId, applicationKey }), { mode: 0o644 });
  const result = spawnSync('bash', [scriptPath, '--expected-count', '2'], {
    cwd: repoRoot,
    encoding: 'utf8',
    env: {
      ...process.env,
      PATH: `${credentialFixture.bin}:${process.env.PATH}`,
      B2_BUCKET: bucketName,
      B2_RETENTION_APPLICATION_KEY_ID: '',
      B2_RETENTION_APPLICATION_KEY: '',
      B2_RETENTION_CREDENTIAL_FILE: credentialPath,
      FAKE_B2_SCENARIO: credentialFixture.scenarioPath,
      FAKE_B2_STATE: credentialFixture.statePath,
      FAKE_B2_LOG: credentialFixture.logPath,
    },
  });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /group or other permissions/i);
  assert.equal(fs.readFileSync(credentialFixture.logPath, 'utf8'), '');
});

test('.env is parsed as data and cannot execute shell syntax', () => {
  const scenario = baseScenario();
  const fixture = setup(scenario);
  const isolatedProject = path.join(fixture.temp, 'project');
  const scriptsDir = path.join(isolatedProject, 'scripts');
  fs.mkdirSync(scriptsDir, { recursive: true });
  const isolatedScript = path.join(scriptsDir, 'lock-existing-b2-ciphertext.sh');
  fs.copyFileSync(scriptPath, isolatedScript);
  fs.chmodSync(isolatedScript, 0o700);
  const marker = path.join(fixture.temp, 'dotenv-executed');
  fs.writeFileSync(path.join(isolatedProject, '.env'), `B2_BUCKET=$(touch ${marker})\n`);
  const result = spawnSync('bash', [isolatedScript, '--expected-count', '2'], {
    cwd: isolatedProject,
    encoding: 'utf8',
    env: {
      ...process.env,
      PATH: `${fixture.bin}:${process.env.PATH}`,
      B2_BUCKET: '',
      B2_RETENTION_APPLICATION_KEY_ID: applicationKeyId,
      B2_RETENTION_APPLICATION_KEY: applicationKey,
      FAKE_B2_SCENARIO: fixture.scenarioPath,
      FAKE_B2_STATE: fixture.statePath,
      FAKE_B2_LOG: fixture.logPath,
    },
  });
  assert.notEqual(result.status, 0);
  assert.equal(fs.existsSync(marker), false);
});

(async () => {
  let failures = 0;
  for (const { name, fn } of tests) {
    try {
      await fn();
      process.stdout.write(`ok - ${name}\n`);
    } catch (error) {
      failures += 1;
      process.stderr.write(`not ok - ${name}\n${error.stack}\n`);
    }
  }
  process.stdout.write(`${tests.length - failures}/${tests.length} tests passed\n`);
  process.exitCode = failures === 0 ? 0 : 1;
})();
