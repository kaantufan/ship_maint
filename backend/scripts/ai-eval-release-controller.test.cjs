'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const test = require('node:test');

const controller = require('./run-ai-eval-release.cjs');
const runnerContract = require('./ai-eval-runner-contract.cjs');
const runnerEntrypoint = require('./ai-eval-runner-entrypoint.cjs');
const hostInstaller = require('../../scripts/ai-eval-host-installer-v1.cjs');

const DEDICATED_DOCKER_ENDPOINT =
  'unix:///private/var/lib/neryth-ai-eval/.colima/neryth-staging/docker.sock';

function validDockerAuthorityPolicy() {
  return {
    schemaVersion: 1,
    scope: 'neryth-ai-eval-docker-authority-v1',
    dockerPath: '/opt/neryth/bin/docker-29.6.1',
    dockerSha256: hostInstaller.PROD.dockerSha256,
    clientVersion: '29.6.1',
    context: 'colima-neryth-staging',
    profile: 'neryth-staging',
    runnerPlatform: 'linux/arm64',
    authority: {
      transport: 'dedicated-colima-service-v1',
      serviceUser: '_neryth_ai_eval',
      serviceUid: 287,
      serviceGroup: '_neryth_ai_eval',
      serviceGid: 287,
      context: 'colima-neryth-staging',
      profile: 'neryth-staging',
      endpoint: DEDICATED_DOCKER_ENDPOINT,
      daemon: {
        id: 'daemon-id',
        name: 'neryth-ai-eval',
        serverVersion: '29.6.1',
        osType: 'linux',
        architecture: 'arm64',
        operatingSystem: 'Docker on Colima',
        dockerRootDir: '/var/lib/docker',
        driver: 'overlay2',
        securityOptionsSha256: 'b'.repeat(64),
      },
    },
  };
}

test('production scripts enter only through the root-owned Darwin wrapper', () => {
  const packageJson = JSON.parse(fs.readFileSync(path.join(__dirname, '../package.json'), 'utf8'));
  assert.equal(
    packageJson.scripts['eval:rag-manual'],
    '/opt/neryth/bin/neryth-ai-eval-release-v1 evaluate',
  );
  assert.equal(
    packageJson.scripts['quality:ai'],
    '/opt/neryth/bin/neryth-ai-eval-release-v1 quality-gate',
  );
  const source = fs.readFileSync(path.join(__dirname, 'run-ai-eval-release.cjs'), 'utf8');
  assert.equal(source.includes('require(modulePath)'), false);
  assert.equal(source.includes("'archive', '--format=tar', expectedSha"), true);
  assert.equal(source.includes("'--tag', imageTag, '-'"), true);
  assert.equal(source.includes("DOCKER_CONTEXT: 'default'"), false);
  assert.equal(source.includes("RUNNER_PLATFORM: 'linux/amd64'"), false);
});

test('host wrapper verifier accepts only a thin Darwin arm64 Mach-O', () => {
  const arm64 = Buffer.alloc(32);
  arm64.writeUInt32LE(0xfeedfacf, 0);
  arm64.writeInt32LE(0x0100000c, 4);
  arm64.writeInt32LE(0, 8);
  arm64.writeUInt32LE(2, 12);
  assert.doesNotThrow(() => controller.assertDarwinArm64MachO(arm64));
  const x64 = Buffer.from(arm64);
  x64.writeInt32LE(0x01000007, 4);
  assert.throws(() => controller.assertDarwinArm64MachO(x64), /Darwin arm64/u);
  const universal = Buffer.from(arm64);
  universal.writeUInt32BE(0xcafebabe, 0);
  assert.throws(() => controller.assertDarwinArm64MachO(universal), /thin Darwin arm64/u);
});

test('static-wrapper contract clears NODE_OPTIONS before pinned Node starts', (t) => {
  const compiler = ['/usr/bin/cc', '/usr/bin/clang'].find(fs.existsSync);
  if (!compiler) {
    t.skip('system C compiler is unavailable');
    return;
  }
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-ai-wrapper-'));
  const binary = path.join(directory, 'wrapper');
  const probe = path.join(directory, 'probe.cjs');
  const preload = path.join(directory, 'preload.cjs');
  const marker = path.join(directory, 'preload.marker');
  const resultFile = path.join(directory, 'result.json');
  try {
    fs.writeFileSync(preload, `require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'executed')\n`);
    fs.writeFileSync(probe, [
      "'use strict';",
      `require('node:fs').writeFileSync(${JSON.stringify(resultFile)}, JSON.stringify(process.env));`,
    ].join('\n'));
    const compiled = spawnSync(compiler, [
      `-DPINNED_NODE=${JSON.stringify(process.execPath)}`,
      `-DPINNED_CONTROLLER=${JSON.stringify(probe)}`,
      `-DNERYTH_AI_EVAL_SERVICE_UID=${process.getuid()}`,
      `-DNERYTH_AI_EVAL_SERVICE_GID=${process.getgid()}`,
      '-DNERYTH_AI_EVAL_TEST_SUPPLEMENTARY_GROUP_COUNT=0',
      '-DNERYTH_AI_EVAL_TEST_DIRECT=1',
      path.join(__dirname, 'ai-eval-release-wrapper.c'), '-o', binary,
    ], {
      encoding: 'utf8',
      env: { ...process.env, DEVELOPER_DIR: '/Library/Developer/CommandLineTools' },
    });
    assert.equal(compiled.status, 0, compiled.stderr);
    const executed = spawnSync(binary, ['quality-gate'], {
      env: { ...process.env, NODE_OPTIONS: `--require=${preload}`, OPENAI_API_KEY: 'must-not-survive' },
      encoding: 'utf8',
    });
    assert.equal(executed.status, 0, executed.stderr);
    assert.equal(fs.existsSync(marker), false);
    const childEnvironment = JSON.parse(fs.readFileSync(resultFile, 'utf8'));
    const expectedEnvironment = {
      DOCKER_CONFIG: '/private/etc/neryth/ai-quality/docker-config',
      HOME: '/nonexistent', LANG: 'C', LC_ALL: 'C', PATH: '/usr/bin:/bin',
      TMPDIR: '/private/var/lib/neryth-ai-eval/tmp', TZ: 'UTC',
    };
    if (process.platform === 'darwin') {
      assert.match(childEnvironment.__CF_USER_TEXT_ENCODING, /^[0-9A-Fa-fx:]+$/u);
      delete childEnvironment.__CF_USER_TEXT_ENCODING;
    }
    assert.deepEqual(childEnvironment, expectedEnvironment);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('production wrapper rejects direct interactive execution before Node starts', (t) => {
  const compiler = ['/usr/bin/cc', '/usr/bin/clang'].find(fs.existsSync);
  if (!compiler) {
    t.skip('system C compiler is unavailable');
    return;
  }
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-ai-wrapper-root-drop-'));
  const binary = path.join(directory, 'wrapper');
  const marker = path.join(directory, 'node-started');
  const probe = path.join(directory, 'probe.cjs');
  try {
    fs.writeFileSync(probe, `require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'started')\n`);
    const compiled = spawnSync(compiler, [
      `-DPINNED_NODE=${JSON.stringify(process.execPath)}`,
      `-DPINNED_CONTROLLER=${JSON.stringify(probe)}`,
      '-DNERYTH_AI_EVAL_SERVICE_UID=287',
      '-DNERYTH_AI_EVAL_SERVICE_GID=287',
      path.join(__dirname, 'ai-eval-release-wrapper.c'), '-o', binary,
    ], {
      encoding: 'utf8',
      env: { ...process.env, DEVELOPER_DIR: '/Library/Developer/CommandLineTools' },
    });
    assert.equal(compiled.status, 0, compiled.stderr);
    const executed = spawnSync(binary, ['quality-gate'], { encoding: 'utf8' });
    assert.equal(executed.status, 126);
    assert.match(executed.stderr, /root-to-service identity drop/u);
    assert.equal(fs.existsSync(marker), false);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('wrapper refuses inherited supplementary groups before the pinned runtime starts', (t) => {
  const compiler = ['/usr/bin/cc', '/usr/bin/clang'].find(fs.existsSync);
  if (!compiler) {
    t.skip('system C compiler is unavailable');
    return;
  }
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-ai-wrapper-groups-'));
  const binary = path.join(directory, 'wrapper');
  try {
    const compiled = spawnSync(compiler, [
      '-Wall', '-Wextra', '-Werror',
      '-DPINNED_NODE="/usr/bin/true"', '-DPINNED_CONTROLLER="ignored"',
      `-DNERYTH_AI_EVAL_SERVICE_UID=${process.getuid()}`,
      `-DNERYTH_AI_EVAL_SERVICE_GID=${process.getgid()}`,
      '-DNERYTH_AI_EVAL_TEST_SUPPLEMENTARY_GROUP_COUNT=1',
      '-DNERYTH_AI_EVAL_TEST_DIRECT=1',
      path.join(__dirname, 'ai-eval-release-wrapper.c'), '-o', binary,
    ], { encoding: 'utf8', env: { ...process.env,
      DEVELOPER_DIR: '/Library/Developer/CommandLineTools' } });
    assert.equal(compiled.status, 0, compiled.stderr);
    const executed = spawnSync(binary, ['quality-gate'], { encoding: 'utf8' });
    assert.equal(executed.status, 126);
    assert.match(executed.stderr, /supplementary group|non-service test identity/u);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('host controller contract cannot be shadowed by a checkout module swap', () => {
  const before = controller.hostContract();
  const hostile = path.join(__dirname, 'ai-eval-runner-contract.cjs.hostile-shadow');
  fs.writeFileSync(hostile, 'throw new Error("executed hostile shadow")\n', { flag: 'wx', mode: 0o600 });
  try {
    const after = controller.hostContract();
    assert.deepEqual(after.RUNNER_SOURCE_FILES, before.RUNNER_SOURCE_FILES);
    assert.equal(after.TRUSTED_DOCKER_PATH, before.TRUSTED_DOCKER_PATH);
  } finally {
    fs.rmSync(hostile, { force: true });
  }
});

test('trusted host and in-image runner contracts stay byte-for-byte equivalent', () => {
  const host = controller.hostContract();
  for (const key of [
    'RUNNER_RECEIPT_SCOPE', 'RUNNER_PLATFORM', 'RUNNER_BASE_IMAGE', 'NODE_VERSION',
    'NPM_VERSION', 'DOCKER_VERSION', 'TRUSTED_DOCKER_PATH',
    'TRUSTED_EGRESS_POLICY_PATH', 'EGRESS_NETWORK', 'OPENAI_AUTHORITY',
    'POSTGRES_IMAGE', 'REDIS_IMAGE', 'RUNNER_DOCKERFILE',
    'PRISMA_VERSION', 'PRISMA_ENGINE_COMMIT', 'PRISMA_ENGINE_PLATFORM',
    'DOCKER_CONTEXT', 'COLIMA_PROFILE', 'TRUSTED_DOCKER_AUTHORITY_PATH',
    'TRUSTED_DOCKER_CONFIG_PATH', 'DEDICATED_DOCKER_TRANSPORT',
    'DEDICATED_DOCKER_SERVICE_USER', 'DEDICATED_DOCKER_SERVICE_GROUP',
    'DEDICATED_DOCKER_ENDPOINT',
  ]) assert.equal(host[key], runnerContract[key], key);
  assert.deepEqual(host.RUNNER_SOURCE_FILES, runnerContract.RUNNER_SOURCE_FILES);
  const buildInput = {
    candidateSha: 'a'.repeat(40), packageLockSha256: 'b'.repeat(64),
    sourceManifestSha256: 'c'.repeat(64), imageTag: `neryth-ai-eval:${'a'.repeat(40)}`,
  };
  assert.deepEqual(host.buildImageBuildArgs(buildInput), runnerContract.buildImageBuildArgs(buildInput));
  const runnerInput = {
    mode: 'worker', imageId: `sha256:${'d'.repeat(64)}`,
    name: 'neryth-ai-eval-worker-abcdef012345', user: '501:20',
    artifactSource: '/private/var/lib/neryth-ai-eval/tmp/artifacts',
    configSource: '/private/var/lib/neryth-ai-eval/runtime/config',
    providerSecretSource: '/private/var/lib/neryth-ai-eval/runtime/provider-secret',
    workerStateSource: '/private/var/lib/neryth-ai-eval/runtime/worker-state',
    seedSource: '/private/var/lib/neryth-ai-eval/runtime/seed-pdfs',
    network: 'neryth-ai-eval-internal-abcdef012345',
    runNonce: 'a'.repeat(32),
  };
  assert.deepEqual(host.buildRunnerArgs(runnerInput), runnerContract.buildRunnerArgs(runnerInput));
  assert.equal(host.RUNNER_PLATFORM, 'linux/arm64');
});

test('worker has no direct egress interface and credentials never enter Docker argv', () => {
  const common = {
    imageId: `sha256:${'a'.repeat(64)}`,
    name: 'neryth-ai-eval-worker-abcdef012345',
    user: '501:20',
    artifactSource: '/private/var/lib/neryth-ai-eval/tmp/neryth-artifacts/run',
    configSource: '/private/var/lib/neryth-ai-eval/runtime/config',
    providerSecretSource: '/private/var/lib/neryth-ai-eval/runtime/provider-secret',
    workerStateSource: '/private/var/lib/neryth-ai-eval/runtime/worker-state',
    seedSource: '/private/var/lib/neryth-ai-eval/runtime/seed-pdfs',
    runNonce: 'a'.repeat(32),
  };
  const args = runnerContract.buildRunnerArgs({
    ...common, mode: 'worker', network: 'neryth-ai-eval-internal-abcdef012345',
  });
  assert.deepEqual(args.slice(args.indexOf('--network'), args.indexOf('--network') + 2), [
    '--network', 'neryth-ai-eval-internal-abcdef012345',
  ]);
  assert.equal(args.some((value) => /OPENAI|sk-|docker\.sock|neryth-ai-eval-egress-v1/u.test(value)), false);
  assert.ok(args.includes(
    'type=bind,src=/private/var/lib/neryth-ai-eval/runtime/seed-pdfs,dst=/workspace/tmp/pdfs,readonly',
  ));
  assert.equal(args.some(value => value.includes('openai-api-key')), false);
});

test('every Docker invocation uses the exact staging context', () => {
  assert.deepEqual(
    controller.dockerContextArgs(['image', 'inspect', `sha256:${'a'.repeat(64)}`]),
    ['--context', 'colima-neryth-staging', 'image', 'inspect', `sha256:${'a'.repeat(64)}`],
  );
  assert.throws(() => controller.dockerContextArgs(['--context', 'default', 'info']),
    /caller-selected Docker authority/u);
  assert.throws(() => controller.dockerContextArgs(['--host', 'unix:///tmp/hostile.sock', 'info']),
    /caller-selected Docker authority/u);
});

test('root-independent Docker config binding rejects missing and detects same-byte inode swaps', () => {
  const root = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'neryth-ai-docker-config-'));
  const context = 'colima-neryth-staging'; const endpoint = DEDICATED_DOCKER_ENDPOINT;
  const contextId = controller.sha256(Buffer.from(context));
  const metadataRoot = path.join(root, 'contexts', 'meta', contextId);
  fs.mkdirSync(metadataRoot, { recursive: true, mode: 0o755 });
  for (const directory of [root, path.join(root, 'contexts'), path.join(root, 'contexts', 'meta'), metadataRoot]) fs.chmodSync(directory, 0o755);
  const client = path.join(root, 'config.json'); const metadata = path.join(metadataRoot, 'meta.json');
  fs.writeFileSync(client, `${JSON.stringify({ auths: {}, currentContext: context })}\n`, { mode: 0o444 });
  fs.writeFileSync(metadata, `${JSON.stringify({ Name: context, Metadata: {}, Endpoints: {
    docker: { Host: endpoint, SkipTLSVerify: false },
  } })}\n`, { mode: 0o444 });
  fs.chmodSync(client, 0o444); fs.chmodSync(metadata, 0o444);
  const contract = { TRUSTED_DOCKER_CONFIG_PATH: root, DOCKER_CONTEXT: context };
  const before = controller.bindDockerConfig(contract, endpoint, process.getuid());
  const copy = fs.readFileSync(metadata); fs.unlinkSync(metadata); fs.writeFileSync(metadata, copy, { mode: 0o444 }); fs.chmodSync(metadata, 0o444);
  const after = controller.bindDockerConfig(contract, endpoint, process.getuid());
  assert.notEqual(after.identitySha256, before.identitySha256);
  fs.unlinkSync(metadata);
  assert.throws(() => controller.bindDockerConfig(contract, endpoint, process.getuid()),
    /ENOENT|Docker config inventory is not exact/u);
});

test('Docker authority snapshots reject context, socket and daemon swaps', () => {
  const base = {
    context: 'colima-neryth-staging', profile: 'neryth-staging',
    transport: 'dedicated-colima-service-v1', serviceUser: '_neryth_ai_eval',
    serviceUid: 287, serviceGroup: '_neryth_ai_eval', serviceGid: 287,
    endpoint: DEDICATED_DOCKER_ENDPOINT,
    socket: { dev: 1, ino: 2, uid: 287, gid: 287, mode: 0o600,
      birthtimeMs: 100, ctimeMs: 101 },
    daemon: {
      id: 'daemon-id', name: 'colima', serverVersion: '29.6.1', osType: 'linux',
      architecture: 'arm64', operatingSystem: 'Colima', dockerRootDir: '/var/lib/docker',
      driver: 'overlay2', securityOptionsSha256: 'a'.repeat(64),
      identitySha256: 'b'.repeat(64),
    },
    transportSessionIdentitySha256: 'c'.repeat(64),
  };
  assert.doesNotThrow(() => controller.assertSameDockerAuthority(base, structuredClone(base)));
  for (const mutate of [
    value => { value.context = 'default'; },
    value => { value.socket.ino += 1; },
    value => { value.daemon.id = 'restarted-daemon'; },
    value => { value.transportSessionIdentitySha256 = 'd'.repeat(64); },
    value => { value.daemon.architecture = 'amd64'; },
  ]) {
    const hostile = structuredClone(base);
    mutate(hostile);
    assert.throws(() => controller.assertSameDockerAuthority(base, hostile), /Docker authority drifted/u);
  }
});

test('Docker authority policy requires the dedicated service boundary and full exact nested schema', () => {
  const valid = validDockerAuthorityPolicy();
  assert.deepEqual(controller.validateDockerAuthorityPolicy(structuredClone(valid)), valid);
  assert.deepEqual(
    hostInstaller.validateDockerPolicy({ bytes: Buffer.from(JSON.stringify(valid)) }),
    valid,
  );
  for (const mutate of [
    value => { delete value.authority.transport; },
    value => { delete value.authority.serviceUid; },
    value => { delete value.authority.serviceGid; },
    value => { delete value.authority.daemon.securityOptionsSha256; },
    value => { value.authority.extra = true; },
    value => { value.authority.daemon.extra = true; },
    value => { value.authority.endpoint = 'unix:///Users/operator/.colima/neryth-staging/docker.sock'; },
    value => { value.authority.serviceUid = 501; },
    value => { value.authority.serviceUid = 0; },
    value => { value.authority.daemon.architecture = 'amd64'; },
  ]) {
    const hostile = structuredClone(valid);
    mutate(hostile);
    assert.throws(() => controller.validateDockerAuthorityPolicy(hostile), /Docker authority policy/u);
    assert.throws(() => hostInstaller.validateDockerPolicy({
      bytes: Buffer.from(JSON.stringify(hostile)),
    }), /Docker authority/u);
  }
});

test('Docker socket authority rejects an interactive-owner socket before a Docker child can start', () => {
  const policy = validDockerAuthorityPolicy().authority;
  let spawned = false;
  assert.throws(() => controller.attestDedicatedDockerSocket(policy, {
    processUid: 501,
    realpath: value => value,
    lstat: value => value.endsWith('docker.sock')
      ? { isSocket: () => true, isDirectory: () => false, isSymbolicLink: () => false,
        uid: 501, gid: 20, nlink: 1, mode: 0o140600, dev: 1, ino: 2,
        birthtimeMs: 10, ctimeMs: 11 }
      : { isSocket: () => false, isDirectory: () => true, isSymbolicLink: () => false,
        uid: 501, gid: 20, mode: 0o40700, dev: 1, ino: 3 },
    beforeDockerSpawn: () => { spawned = true; },
  }), /dedicated service|interactive/u);
  assert.equal(spawned, false);
  assert.throws(() => controller.attestDedicatedDockerSocket(policy, {
    processUid: policy.serviceUid,
    realpath: value => value,
    lstat: value => {
      if (value.endsWith('docker.sock')) return {
        isSocket: () => true, isDirectory: () => false, isSymbolicLink: () => false,
        uid: policy.serviceUid, gid: policy.serviceGid, nlink: 1, mode: 0o140600,
        dev: 1, ino: 2, birthtimeMs: 10, ctimeMs: 11,
      };
      return {
        isSocket: () => false, isDirectory: () => true, isSymbolicLink: () => false,
        uid: value.endsWith('/.colima') ? 501 : (value.startsWith('/private/var/lib/neryth-ai-eval')
          ? policy.serviceUid : 0),
        gid: 20, mode: 0o40700, dev: 1, ino: 3,
      };
    },
    beforeDockerSpawn: () => { spawned = true; },
  }), /ancestor authority/u);
  assert.equal(spawned, false);
  for (const serviceRootStat of [
    { uid: 0, gid: 0, mode: 0o40700 },
    { uid: policy.serviceUid, gid: policy.serviceGid, mode: 0o40755 },
  ]) {
    assert.throws(() => controller.attestDedicatedDockerSocket(policy, {
      processUid: policy.serviceUid,
      realpath: value => value,
      lstat: value => {
        if (value.endsWith('docker.sock')) return {
          isSocket: () => true, isDirectory: () => false, isSymbolicLink: () => false,
          uid: policy.serviceUid, gid: policy.serviceGid, nlink: 1, mode: 0o140600,
          dev: 1, ino: 2, birthtimeMs: 10, ctimeMs: 11,
        };
        if (value === '/private/var/lib/neryth-ai-eval') return {
          isSocket: () => false, isDirectory: () => true, isSymbolicLink: () => false,
          ...serviceRootStat, dev: 1, ino: 3,
        };
        return {
          isSocket: () => false, isDirectory: () => true, isSymbolicLink: () => false,
          uid: value.startsWith('/private/var/lib/neryth-ai-eval') ? policy.serviceUid : 0,
          gid: value.startsWith('/private/var/lib/neryth-ai-eval') ? policy.serviceGid : 0,
          mode: 0o40700, dev: 1, ino: 3,
        };
      },
      beforeDockerSpawn: () => { spawned = true; },
    }), /service root|ancestor authority/u);
    assert.equal(spawned, false);
  }
  const accepted = controller.attestDedicatedDockerSocket(policy, {
    processUid: policy.serviceUid,
    realpath: value => value,
    lstat: value => {
      if (value.endsWith('docker.sock')) return {
        isSocket: () => true, isDirectory: () => false, isSymbolicLink: () => false,
        uid: policy.serviceUid, gid: policy.serviceGid, nlink: 1, mode: 0o140600,
        dev: 1, ino: 2, birthtimeMs: 10, ctimeMs: 11,
      };
      return {
        isSocket: () => false, isDirectory: () => true, isSymbolicLink: () => false,
        uid: value.startsWith('/private/var/lib/neryth-ai-eval') ? policy.serviceUid : 0,
        gid: value.startsWith('/private/var/lib/neryth-ai-eval') ? policy.serviceGid : 0,
        mode: 0o40700, dev: 1, ino: 3,
      };
    },
    beforeDockerSpawn: () => { spawned = true; },
  });
  assert.equal(accepted.uid, policy.serviceUid);
  assert.equal(spawned, true);
});

test('cleanup-zero contract rejects a hidden non-zero nested ownership count', () => {
  const receipt = {
    databaseOwnedRows: { documents: 0, embeddings: 0 },
    databaseOwnedRowsByTenant: {
      primary: { documents: 0, embeddings: 0 },
      foreign: { documents: 0, embeddings: 0 },
    },
    redisOwnedKeys: 0,
    tempDownloads: 0,
    uploadedFiles: 0,
    conversationsAndMessages: 0,
    aiUsageAndCostRows: 0,
  };
  assert.equal(controller.numericEvidenceIsZero(receipt), true);
  receipt.databaseOwnedRowsByTenant.foreign.embeddings = 1;
  assert.equal(controller.numericEvidenceIsZero(receipt), false);
});

test('cleanup receipts require exact canonical schemas and reject string numeric escapes', () => {
  const rows = Object.fromEntries([
    'documentEmbeddings', 'documents', 'conversations', 'conversationMessages',
    'aiCostLogs', 'aiUsageQuotas', 'usageMeteringBuckets', 'facilityAssignments',
    'users', 'facilities', 'facilityTypes', 'companies',
  ].map(key => [key, 0]));
  const worker = {
    databaseOwnedRows: { ...rows },
    databaseOwnedRowsByTenant: { primary: { ...rows }, foreign: { ...rows } },
    redisOwnedKeys: 0, tempDownloads: 0, uploadedFiles: 0,
    conversationsAndMessages: 0, aiUsageAndCostRows: 0, bullMqOwnedKeys: 0,
    fixtureCompanies: 0, fixtureFacilities: 0, fixtureUsers: 0,
  };
  assert.deepEqual(controller.validateCleanupReceipt(worker, false), worker);
  assert.deepEqual(
    controller.validateCleanupReceiptBytes(controller.canonicalBytes(worker), false),
    worker,
  );
  for (const hostile of [
    { ...worker, redisOwnedKeys: '0' },
    { ...worker, extra: 0 },
    (() => { const value = structuredClone(worker); delete value.fixtureUsers; return value; })(),
  ]) assert.throws(() => controller.validateCleanupReceipt(hostile, false), /cleanup receipt/u);
  assert.throws(
    () => controller.validateCleanupReceiptBytes(Buffer.from(`${JSON.stringify(worker)}\n`), false),
    /canonical/u,
  );
});

test('migration owns schema credentials while evaluator worker receives application role only', () => {
  const config = {
    database: {
      host: 'neryth-ai-eval-postgres-abcdef012345', name: 'neryth_audit_abcdef012345',
      owner: { user: 'neryth_eval_owner', password: 'o'.repeat(32) },
      application: { user: 'neryth_eval_app', password: 'a'.repeat(32) },
    },
  };
  const migration = runnerEntrypoint.buildMigrationEnvironment(config);
  const worker = runnerEntrypoint.buildWorkerEnvironment(config, {
    openAiKey: `sk-${'a'.repeat(20)}`,
    redisHost: 'neryth-ai-eval-redis-abcdef012345',
    runNonce: 'a'.repeat(32), expectedSha: 'b'.repeat(40),
    postgresHost: config.database.host,
  });
  assert.match(migration.DATABASE_URL, /neryth_eval_owner/u);
  assert.equal(migration.DIRECT_URL, migration.DATABASE_URL);
  assert.match(worker.DATABASE_URL, /neryth_eval_app/u);
  assert.equal(Object.hasOwn(worker, 'DIRECT_URL'), false);
  assert.equal(JSON.stringify(worker).includes('neryth_eval_owner'), false);
  assert.equal(JSON.stringify(worker).includes('o'.repeat(32)), false);
});

test('manual seed contract rejects extras and symlink substitution', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-ai-seed-'));
  const outside = path.join(os.tmpdir(), `neryth-ai-seed-outside-${process.pid}.pdf`);
  const names = [
    'alfa-laval-mab-206s.pdf', 'danfoss-vlt-hvac.pdf', 'kongsberg-pi50.pdf',
    'kongsberg-ea600.pdf', 'cummins-onan-mdkbh.pdf',
  ];
  fs.chmodSync(directory, 0o700);
  try {
    for (const name of names) {
      fs.writeFileSync(path.join(directory, name), `fixture-${name}`, { mode: 0o600 });
    }
    assert.match(controller.validateManualSeedDirectory(directory), /^[0-9a-f]{64}$/u);
    fs.writeFileSync(path.join(directory, 'extra.pdf'), 'extra', { mode: 0o600 });
    assert.throws(() => controller.validateManualSeedDirectory(directory), /extra files/u);
    fs.rmSync(path.join(directory, 'extra.pdf'));
    fs.writeFileSync(outside, 'outside', { mode: 0o600 });
    fs.rmSync(path.join(directory, names[0]));
    fs.symlinkSync(outside, path.join(directory, names[0]));
    assert.throws(() => controller.validateManualSeedDirectory(directory));
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
    fs.rmSync(outside, { force: true });
  }
});

test('manual seed binding rejects same-name checksum poison and preserves committed source identity', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-ai-seed-bound-'));
  fs.chmodSync(directory, 0o700);
  const names = [
    ['alfa-mab-206s', 'alfa-laval-mab-206s.pdf'],
    ['danfoss-vlt-hvac', 'danfoss-vlt-hvac.pdf'],
    ['kongsberg-pi50', 'kongsberg-pi50.pdf'],
    ['kongsberg-ea600', 'kongsberg-ea600.pdf'],
    ['cummins-onan-mdkbh', 'cummins-onan-mdkbh.pdf'],
  ];
  try {
    const files = names.map(([id, fileName]) => {
      const bytes = Buffer.from(`trusted-${fileName}`);
      fs.writeFileSync(path.join(directory, fileName), bytes, { mode: 0o600 });
      return {
        id, fileName, bytes: bytes.length, sha256: controller.sha256(bytes),
        sourceUrl: `https://manuals.example.invalid/${fileName}`, sourceHost: 'manuals.example.invalid',
      };
    });
    const manifest = controller.parseManualSeedManifest(Buffer.from(JSON.stringify({
      schemaVersion: 1, scope: 'neryth-ai-eval-manual-seed-v1', retrievedAt: '2026-07-29', files,
    })));
    assert.match(controller.bindManualSeedDirectory(directory, manifest).manifestSha256, /^[0-9a-f]{64}$/u);
    const poison = Buffer.from(`hostile-${names[0][1]}`);
    assert.equal(poison.length, files[0].bytes);
    fs.writeFileSync(path.join(directory, names[0][1]), poison, { mode: 0o600 });
    assert.throws(() => controller.bindManualSeedDirectory(directory, manifest), /committed provenance/u);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('database role bootstrap sends the password only on bounded psql stdin', async () => {
  const calls = [];
  const docker = {
    async runAsync(args, options) {
      calls.push({ args, options });
      return 'ROLE_OK\n';
    },
  };
  const password = 'a'.repeat(64);
  await controller.initializeApplicationRole(
    docker, 'neryth-ai-eval-postgres-abcdef012345',
    'neryth_audit_abcdef012345', 'neryth_eval_app', password,
  );
  assert.equal(calls.length, 1);
  assert.equal(JSON.stringify(calls[0].args).includes(password), false);
  assert.equal(JSON.stringify(calls[0].args).includes('postgres-init.sql'), false);
  assert.ok(Buffer.isBuffer(calls[0].options.input));
  assert.equal(calls[0].options.input.includes(password), true);
});

test('next run recovers a SIGKILL-style journal and leaves no private runtime bytes', async () => {
  const state = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-ai-runtime-state-'));
  fs.chmodSync(state, 0o700);
  const canonicalState = fs.realpathSync.native(state);
  fs.mkdirSync(path.join(canonicalState, 'runtime'), { mode: 0o700 });
  const runNonce = 'a'.repeat(32);
  const daemon = 'b'.repeat(64);
  const runtime = path.join(canonicalState, 'runtime', `run-${runNonce}`);
  const journal = controller.createRuntimeJournal(canonicalState, runNonce, runtime, daemon);
  try {
    controller.journalPrivateDirectory(journal, '.');
    const secrets = controller.journalPrivateDirectory(journal, 'provider-secret');
    const keyBytes = Buffer.from('fixture-secret');
    controller.journalPrivateFile(journal, path.join(secrets, 'openai-api-key'), keyBytes);
    journal.close();
    const parsedBeforeRecovery = controller.parseRuntimeJournal(journal.path);
    const keyRecord = parsedBeforeRecovery.records.find(record => record.type === 'created'
      && record.kind === 'runtime-file' && record.relative === 'provider-secret/openai-api-key');
    assert.equal(keyRecord.sha256, controller.sha256(keyBytes));
    const docker = {
      authority: { daemon: { identitySha256: daemon } },
      async runAsync(args) {
        if (args[1] === 'ls') return '';
        throw new Error(`unexpected Docker recovery argv: ${args.join(' ')}`);
      },
    };
    await controller.recoverInterruptedRuns(docker, canonicalState);
    assert.equal(fs.existsSync(runtime), false);
    assert.deepEqual(fs.readdirSync(path.join(canonicalState, 'journals')), []);
    assert.deepEqual(fs.readdirSync(path.join(canonicalState, 'runtime')), []);
  } finally {
    journal.close();
    fs.rmSync(state, { recursive: true, force: true });
  }
});

test('real SIGKILL after secret creation but before created record is safely recoverable', async () => {
  const state = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-ai-secret-intent-crash-'));
  fs.chmodSync(state, 0o700);
  const canonicalState = fs.realpathSync.native(state);
  fs.mkdirSync(path.join(canonicalState, 'runtime'), { mode: 0o700 });
  const unrelated = path.join(canonicalState, 'unrelated');
  fs.writeFileSync(unrelated, 'preserve', { mode: 0o600 });
  const runNonce = 'f'.repeat(32);
  const daemon = 'e'.repeat(64);
  const source = [
    `const c=require(${JSON.stringify(path.join(__dirname, 'run-ai-eval-release.cjs'))});`,
    `const p=require('node:path');`,
    `const state=${JSON.stringify(canonicalState)};`,
    `const nonce=${JSON.stringify(runNonce)};`,
    `const runtime=p.join(state,'runtime','run-'+nonce);`,
    `const j=c.createRuntimeJournal(state,nonce,runtime,${JSON.stringify(daemon)});`,
    `c.journalPrivateDirectory(j,'.');`,
    `const d=c.journalPrivateDirectory(j,'provider-secret');`,
    `c.journalPrivateFile(j,p.join(d,'openai-api-key'),Buffer.from('sk-crash-gap-fixture\\n'),{afterCreate:()=>process.kill(process.pid,'SIGKILL')});`,
  ].join('');
  try {
    const killed = spawnSync(process.execPath, ['-e', source], { encoding: 'utf8', shell: false });
    assert.equal(killed.signal, 'SIGKILL');
    await controller.recoverInterruptedRuns({
      authority: { daemon: { identitySha256: daemon } },
      async runAsync(args) {
        if (args[1] === 'ls') return '';
        throw new Error(`unexpected Docker recovery argv: ${args.join(' ')}`);
      },
    }, canonicalState);
    assert.equal(fs.existsSync(path.join(canonicalState, 'runtime', `run-${runNonce}`)), false);
    assert.equal(fs.readFileSync(unrelated, 'utf8'), 'preserve');
  } finally {
    fs.rmSync(state, { recursive: true, force: true });
  }
});

test('secret-intent recovery refuses a same-size hostile replacement without deleting it', async () => {
  const state = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-ai-secret-intent-poison-'));
  fs.chmodSync(state, 0o700);
  const canonicalState = fs.realpathSync.native(state);
  fs.mkdirSync(path.join(canonicalState, 'runtime'), { mode: 0o700 });
  const runNonce = '7'.repeat(32);
  const runtime = path.join(canonicalState, 'runtime', `run-${runNonce}`);
  const journal = controller.createRuntimeJournal(
    canonicalState, runNonce, runtime, 'd'.repeat(64),
  );
  try {
    controller.journalPrivateDirectory(journal, '.');
    const directory = controller.journalPrivateDirectory(journal, 'provider-secret');
    const secret = path.join(directory, 'openai-api-key');
    assert.throws(() => controller.journalPrivateFile(
      journal,
      secret,
      Buffer.from('trusted-secret'),
      { afterCreate: () => { throw new Error('simulated crash gap'); } },
    ), /simulated crash gap/u);
    journal.close();
    fs.writeFileSync(secret, 'hostile-secret', { mode: 0o600 });
    await assert.rejects(controller.recoverInterruptedRuns({
      authority: { daemon: { identitySha256: 'd'.repeat(64) } },
      async runAsync() { throw new Error('Docker must not run before private cleanup'); },
    }, canonicalState), /hash drifted/u);
    assert.equal(fs.readFileSync(secret, 'utf8'), 'hostile-secret');
    assert.equal(fs.existsSync(journal.path), true);
  } finally {
    journal.close();
    fs.rmSync(state, { recursive: true, force: true });
  }
});

test('daemon drift removes exact journal-bound provider secret residue but keeps Docker cleanup pending', async () => {
  const state = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-ai-runtime-drift-'));
  fs.chmodSync(state, 0o700);
  const canonicalState = fs.realpathSync.native(state);
  fs.mkdirSync(path.join(canonicalState, 'runtime'), { mode: 0o700 });
  const runNonce = '9'.repeat(32);
  const oldDaemon = 'a'.repeat(64);
  const runtime = path.join(canonicalState, 'runtime', `run-${runNonce}`);
  const journal = controller.createRuntimeJournal(canonicalState, runNonce, runtime, oldDaemon);
  const unrelated = path.join(canonicalState, 'unrelated-owner-data');
  fs.writeFileSync(unrelated, 'preserve-me', { mode: 0o600 });
  let dockerCalls = 0;
  try {
    controller.journalPrivateDirectory(journal, '.');
    const secrets = controller.journalPrivateDirectory(journal, 'provider-secret');
    const key = path.join(secrets, 'openai-api-key');
    controller.journalPrivateFile(journal, key, Buffer.from('sk-journal-bound-fixture\n'));
    journal.append({ type: 'intent', kind: 'container', name: 'neryth-ai-eval-worker-abcdef012345' });
    journal.append({ type: 'created', kind: 'container', name: 'neryth-ai-eval-worker-abcdef012345',
      id: 'b'.repeat(64) });
    journal.close();
    const docker = {
      authority: { daemon: { identitySha256: 'c'.repeat(64) } },
      async runAsync() { dockerCalls += 1; throw new Error('drifted daemon must not receive cleanup'); },
    };
    await assert.rejects(controller.recoverInterruptedRuns(docker, canonicalState),
      /different Docker daemon identity.*cleanup remains pending/u);
    assert.equal(fs.existsSync(key), false);
    assert.equal(fs.existsSync(runtime), false);
    assert.equal(fs.readFileSync(unrelated, 'utf8'), 'preserve-me');
    assert.equal(fs.existsSync(journal.path), true);
    assert.equal(controller.parseRuntimeJournal(journal.path).records.some(record =>
      record.kind === 'container' && record.type === 'created'), true);
    assert.equal(dockerCalls, 0);
    await assert.rejects(controller.recoverInterruptedRuns(docker, canonicalState),
      /cleanup remains pending/u);
    assert.equal(fs.existsSync(journal.path), true);
    assert.equal(dockerCalls, 0);
  } finally {
    journal.close();
    fs.rmSync(state, { recursive: true, force: true });
  }
});

test('daemon-drift recovery refuses a same-size provider-secret replacement and preserves unrelated bytes', async () => {
  const state = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-ai-runtime-drift-poison-'));
  fs.chmodSync(state, 0o700);
  const canonicalState = fs.realpathSync.native(state);
  fs.mkdirSync(path.join(canonicalState, 'runtime'), { mode: 0o700 });
  const runNonce = '8'.repeat(32);
  const runtime = path.join(canonicalState, 'runtime', `run-${runNonce}`);
  const journal = controller.createRuntimeJournal(canonicalState, runNonce, runtime, 'd'.repeat(64));
  try {
    controller.journalPrivateDirectory(journal, '.');
    const secrets = controller.journalPrivateDirectory(journal, 'provider-secret');
    const key = path.join(secrets, 'openai-api-key');
    controller.journalPrivateFile(journal, key, Buffer.from('trusted-secret'));
    journal.close();
    fs.writeFileSync(key, 'hostile-secret', { mode: 0o600 });
    await assert.rejects(controller.recoverInterruptedRuns({
      authority: { daemon: { identitySha256: 'e'.repeat(64) } },
      async runAsync() { throw new Error('drifted daemon must not receive cleanup'); },
    }, canonicalState), /hash drifted/u);
    assert.equal(fs.readFileSync(key, 'utf8'), 'hostile-secret');
    assert.equal(fs.existsSync(journal.path), true);
  } finally {
    journal.close();
    fs.rmSync(state, { recursive: true, force: true });
  }
});

test('ambiguous create intent recovers only an exact label-bound container', async () => {
  const state = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-ai-runtime-object-'));
  fs.chmodSync(state, 0o700);
  const canonicalState = fs.realpathSync.native(state);
  fs.mkdirSync(path.join(canonicalState, 'runtime'), { mode: 0o700 });
  const runNonce = 'c'.repeat(32);
  const daemon = 'd'.repeat(64);
  const runtime = path.join(canonicalState, 'runtime', `run-${runNonce}`);
  const journal = controller.createRuntimeJournal(canonicalState, runNonce, runtime, daemon);
  const name = 'neryth-ai-eval-worker-abcdef012345';
  let present = true;
  try {
    controller.journalPrivateDirectory(journal, '.');
    journal.append({ type: 'intent', kind: 'container', name });
    journal.close();
    const docker = {
      authority: { daemon: { identitySha256: daemon } },
      async runAsync(args) {
        if (args[0] === 'container' && args[1] === 'ls') {
          return present ? `${'e'.repeat(64)}|${name}\n` : '';
        }
        if (args[0] === 'container' && args[1] === 'inspect') return JSON.stringify([{
          Id: 'e'.repeat(64), Name: `/${name}`,
          Config: { Labels: { 'com.neryth.ai-eval.run': runNonce } },
        }]);
        if (args[0] === 'container' && args[1] === 'rm') { present = false; return ''; }
        if (args[0] === 'network' && args[1] === 'ls') return '';
        throw new Error(`unexpected Docker recovery argv: ${args.join(' ')}`);
      },
    };
    await controller.recoverInterruptedRuns(docker, canonicalState);
    assert.equal(present, false);
  } finally {
    journal.close();
    fs.rmSync(state, { recursive: true, force: true });
  }
});

test('abort terminates and awaits an active detached child process group', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-ai-interrupt-'));
  const marker = path.join(directory, 'pid');
  const abort = new AbortController();
  try {
    const running = controller.runInterruptible(process.execPath, [
      '-e', `require('node:fs').writeFileSync(${JSON.stringify(marker)}, String(process.pid));setInterval(()=>{},1000)`,
    ], { signal: abort.signal, timeout: 10_000, graceMs: 100 });
    for (let attempt = 0; attempt < 100 && !fs.existsSync(marker); attempt += 1) {
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    assert.equal(fs.existsSync(marker), true);
    const pid = Number(fs.readFileSync(marker, 'utf8'));
    abort.abort();
    await assert.rejects(running, /interrupted/u);
    assert.throws(() => process.kill(pid, 0), /ESRCH/u);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('SIGTERM-style abort interrupts a long image pull before inspect', async () => {
  const abort = new AbortController();
  const calls = [];
  const docker = {
    async runAsync(args, options) {
      calls.push(args);
      if (args[0] !== 'image' || args[1] !== 'pull') throw new Error('inspect ran after interrupted pull');
      await new Promise((resolve, reject) => {
        const timer = setTimeout(resolve, 60_000);
        options.signal.addEventListener('abort', () => {
          clearTimeout(timer);
          reject(new Error('pull interrupted by SIGTERM'));
        }, { once: true });
      });
      return '';
    },
  };
  const pending = controller.pullAndVerifyRuntimeImage(
    docker,
    { RUNNER_PLATFORM: 'linux/arm64' },
    `redis:7-alpine@sha256:${'a'.repeat(64)}`,
    'Redis',
    abort.signal,
  );
  abort.abort(new Error('SIGTERM'));
  await assert.rejects(pending, /SIGTERM/u);
  assert.equal(calls.length, 1);
});

test('SIGTERM-style generic child abort is awaited before journal-bound key cleanup', async () => {
  const state = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-ai-sigterm-cleanup-'));
  fs.chmodSync(state, 0o700); const canonicalState = fs.realpathSync.native(state);
  fs.mkdirSync(path.join(canonicalState, 'runtime'), { mode: 0o700 });
  const nonce = 'e'.repeat(32); const runtime = path.join(canonicalState, 'runtime', `run-${nonce}`);
  const journal = controller.createRuntimeJournal(canonicalState, nonce, runtime, 'f'.repeat(64));
  controller.journalPrivateDirectory(journal, '.');
  const secrets = controller.journalPrivateDirectory(journal, 'provider-secret');
  const key = path.join(secrets, 'openai-api-key'); controller.journalPrivateFile(journal, key, Buffer.from('sk-hostile-fixture\n'));
  const abort = new AbortController();
  const pending = controller.runInterruptible(process.execPath, ['-e', 'setInterval(()=>{},1000)'], {
    signal: abort.signal, timeout: 30_000, graceMs: 50, label: 'generic Docker execute fixture',
  });
  abort.abort(new Error('SIGTERM'));
  await assert.rejects(pending, /interrupted/u); journal.close();
  await controller.cleanupJournalRuntimeAsync({}, controller.parseRuntimeJournal(journal.path), journal.path);
  assert.equal(fs.existsSync(key), false); assert.equal(fs.existsSync(runtime), false);
  assert.equal(fs.existsSync(journal.path), false);
});

test('APK lock, Dockerfile checksums and signed dependency bytes reject tamper', () => {
  const lockBytes = fs.readFileSync(path.join(__dirname, 'ai-eval-apk-lock.json'));
  const prismaLockBytes = fs.readFileSync(path.join(__dirname, 'ai-eval-prisma-engine-lock.json'));
  const prismaLock = JSON.parse(prismaLockBytes.toString('utf8'));
  const lock = JSON.parse(lockBytes.toString('utf8'));
  const dockerfile = fs.readFileSync(path.join(__dirname, 'ai-eval-runner.Dockerfile'), 'utf8');
  const inventory = Buffer.from(`${lock.packages.map(item => `${item.name}-${item.version}`).sort().join('\n')}\n`);
  const apk = controller.validateApkEvidence(lockBytes, inventory);
  const prismaInventory = controller.canonicalBytes({
    schemaVersion: 1,
    scope: 'neryth-ai-eval-prisma-engine-inventory-v1',
    prismaVersion: prismaLock.prismaVersion,
    engineCommit: prismaLock.engineCommit,
    platform: prismaLock.platform,
    lockSha256: controller.sha256(prismaLockBytes),
    engines: prismaLock.artifacts.map(item => ({
      name: item.name,
      fileName: item.fileName,
      path: `/opt/neryth-prisma-engines/${item.fileName}`,
      sha256: item.expandedSha256,
      size: item.expandedSize,
    })),
  });
  const prisma = controller.validatePrismaEngineEvidence(
    controller.hostContract(),
    prismaLockBytes,
    prismaInventory,
  );
  const wrongPlatformLock = structuredClone(prismaLock);
  wrongPlatformLock.platform = 'linux-musl-amd64-openssl-3.0.x';
  assert.throws(() => controller.validatePrismaEngineEvidence(
    controller.hostContract(),
    Buffer.from(`${JSON.stringify(wrongPlatformLock)}\n`),
    prismaInventory,
  ), /identity is invalid/u);
  const wrongEngineInventory = JSON.parse(prismaInventory.toString('utf8'));
  wrongEngineInventory.engines[0].sha256 = 'f'.repeat(64);
  assert.throws(() => controller.validatePrismaEngineEvidence(
    controller.hostContract(),
    prismaLockBytes,
    controller.canonicalBytes(wrongEngineInventory),
  ), /does not match/u);
  assert.throws(() => controller.validatePrismaEngineEvidence(
    controller.hostContract(),
    prismaLockBytes,
    Buffer.from(`${prismaInventory.toString('utf8').trim()}  \n`),
  ), /not canonical/u);
  for (const item of lock.packages) {
    assert.ok(dockerfile.includes(`--checksum=sha256:${item.sha256} ${item.url}`));
  }
  const buildReceipt = Buffer.from('{"build":true}\n');
  const dependencyInventory = Buffer.from('{"dependencies":true}\n');
  const sbom = Buffer.from('{"bomFormat":"CycloneDX","components":[{}]}\n');
  const receipt = {
    build: { receiptSha256: controller.sha256(buildReceipt) },
    dependencies: {
      inventorySha256: controller.sha256(dependencyInventory),
      sbomSha256: controller.sha256(sbom),
      apkInstalledSha256: apk.apkInstalledSha256,
      prismaEngineInventorySha256: prisma.prismaEngineInventorySha256,
    },
  };
  const extracted = {
    value: {
      dependencyInventorySha256: receipt.dependencies.inventorySha256,
      sbomSha256: receipt.dependencies.sbomSha256,
      apkInstalledSha256: receipt.dependencies.apkInstalledSha256,
      prismaEngineInventorySha256: receipt.dependencies.prismaEngineInventorySha256,
    },
    receiptBytes: buildReceipt, inventoryBytes: dependencyInventory,
    sbomBytes: sbom, apkInventoryBytes: inventory,
    prismaEngineInventoryBytes: prismaInventory,
  };
  const artifacts = {
    'runner-image-build-receipt.json': buildReceipt,
    'runner-dependency-inventory.json': dependencyInventory,
    'runner-sbom.cdx.json': sbom,
    'runner-apk-installed.txt': inventory,
    'runner-prisma-engine-inventory.json': prismaInventory,
  };
  assert.doesNotThrow(() => controller.verifyDependencyArtifactBytes(receipt, extracted, artifacts));
  const hostile = { ...artifacts, 'runner-sbom.cdx.json': Buffer.from(`${sbom} `) };
  assert.throws(() => controller.verifyDependencyArtifactBytes(receipt, extracted, hostile), /drifted/u);
  const forgedPrisma = {
    ...artifacts,
    'runner-prisma-engine-inventory.json': Buffer.from(`${prismaInventory} `),
  };
  assert.throws(() => controller.verifyDependencyArtifactBytes(receipt, extracted, forgedPrisma), /drifted/u);
});

test('exact committed candidate produces a detached-signed external v3 bundle', () => {
  const git = process.platform === 'darwin'
    ? '/Library/Developer/CommandLineTools/usr/bin/git'
    : '/usr/bin/git';
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-ai-exact-head-'));
  const artifact = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-ai-signed-artifact-'));
  const signing = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-ai-signing-'));
  fs.chmodSync(artifact, 0o700);
  const gitEnv = {
    ...process.env,
    DEVELOPER_DIR: '/Library/Developer/CommandLineTools',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: '/dev/null',
  };
  const runGit = (args) => {
    const result = spawnSync(git, ['-C', fixture, ...args], { env: gitEnv, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  try {
    const target = path.join(fixture, 'backend/scripts/run-ai-eval-release.cjs');
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(path.join(__dirname, 'run-ai-eval-release.cjs'), target);
    runGit(['init', '-q']);
    runGit(['config', 'user.email', 'ai-quality@example.invalid']);
    runGit(['config', 'user.name', 'AI Quality Test']);
    runGit(['add', 'backend/scripts/run-ai-eval-release.cjs']);
    runGit(['commit', '-q', '-m', 'test exact candidate']);
    const candidateSha = runGit(['rev-parse', 'HEAD']);
    assert.equal(controller.attestExactSource(candidateSha, fixture), fs.realpathSync(fixture));

    for (const file of controller.ARTIFACT_FILES) {
      const value = file === 'ai-quality-gate-evidence.json'
        ? { run: { nonce: 'a'.repeat(32) }, evaluatorVersion: 'test-v1', rulesetSha256: 'b'.repeat(64) }
        : { file, status: 'pass' };
      fs.writeFileSync(path.join(artifact, file), `${JSON.stringify(value)}\n`, { mode: 0o600 });
    }
    const sourceFiles = {
      'backend/scripts/run-ai-eval-release.cjs': controller.sha256(fs.readFileSync(target)),
    };
    controller.createReleaseAttestation(fixture, artifact, candidateSha, sourceFiles);
    const attestationPath = path.join(artifact, 'ai-quality-release-attestation.json');
    const attestationBytes = fs.readFileSync(attestationPath);
    const key = path.join(signing, 'signer');
    const generated = spawnSync('/usr/bin/ssh-keygen', [
      '-q', '-t', 'ed25519', '-N', '', '-f', key,
    ], { encoding: 'utf8' });
    assert.equal(generated.status, 0, generated.stderr);
    const signed = spawnSync('/usr/bin/ssh-keygen', [
      '-Y', 'sign', '-f', key, '-n', 'neryth-ai-quality-release-v1',
    ], { input: attestationBytes });
    assert.equal(signed.status, 0, signed.stderr.toString());
    const signature = path.join(signing, 'attestation.sig');
    const allowed = path.join(signing, 'allowed_signers');
    fs.writeFileSync(signature, signed.stdout, { mode: 0o600 });
    fs.writeFileSync(
      allowed,
      `neryth-ai-quality-release ${fs.readFileSync(`${key}.pub`, 'utf8').trim()}\n`,
      { mode: 0o600 },
    );
    const verified = spawnSync('/usr/bin/ssh-keygen', [
      '-Y', 'verify', '-f', allowed, '-I', 'neryth-ai-quality-release',
      '-n', 'neryth-ai-quality-release-v1', '-s', signature,
    ], { input: attestationBytes, encoding: 'utf8' });
    assert.equal(verified.status, 0, verified.stderr);
    const attestation = JSON.parse(attestationBytes.toString('utf8'));
    assert.equal(attestation.schemaVersion, 3);
    assert.equal(attestation.candidateSha, candidateSha);
    assert.equal(attestation.runnerReceiptSha256, attestation.artifacts['runner-runtime-receipt.json']);
  } finally {
    fs.rmSync(fixture, { recursive: true, force: true });
    fs.rmSync(artifact, { recursive: true, force: true });
    fs.rmSync(signing, { recursive: true, force: true });
  }
});
