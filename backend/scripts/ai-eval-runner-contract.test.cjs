'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');

const contract = require('./ai-eval-runner-contract.cjs');

const H = (seed) => require('node:crypto')
  .createHash('sha256')
  .update(seed)
  .digest('hex');

function validReceipt() {
  return {
    schemaVersion: 1,
    scope: contract.RUNNER_RECEIPT_SCOPE,
    candidateSha: 'a'.repeat(40),
    platform: contract.RUNNER_PLATFORM,
    baseImage: contract.RUNNER_BASE_IMAGE,
    imageId: `sha256:${H('image')}`,
    controller: {
      wrapperPath: contract.TRUSTED_WRAPPER_PATH,
      wrapperSha256: H('wrapper'),
      nodePath: contract.TRUSTED_NODE_PATH,
      nodeSha256: H('node'),
      nodeVersion: contract.NODE_VERSION,
      launcherPath: contract.TRUSTED_CONTROLLER_PATH,
      launcherSha256: H('launcher'),
      buildReceiptPath: contract.TRUSTED_CONTROLLER_BUILD_RECEIPT_PATH,
      buildReceiptSha256: H('controller-build-receipt'),
      compilerPath: '/usr/bin/clang',
      compilerSha256: H('compiler'),
      hostPlatform: 'darwin',
      hostArchitecture: 'arm64',
      binaryFormat: 'mach-o-arm64',
      wrapperSourceSha256: H('wrapper-source'),
      serviceUser: contract.DEDICATED_DOCKER_SERVICE_USER,
      serviceUid: 287,
      serviceGroup: contract.DEDICATED_DOCKER_SERVICE_GROUP,
      serviceGid: 287,
      serviceUidUnique: true,
      serviceGidUnique: true,
      supplementaryGroupCount: 0,
    },
    docker: {
      path: contract.TRUSTED_DOCKER_PATH, sha256: H('docker'), version: contract.DOCKER_VERSION,
      context: contract.DOCKER_CONTEXT, profile: contract.COLIMA_PROFILE,
      authorityPolicyPath: contract.TRUSTED_DOCKER_AUTHORITY_PATH,
      authorityPolicySha256: H('docker-authority-policy'),
      transport: contract.DEDICATED_DOCKER_TRANSPORT,
      serviceUser: contract.DEDICATED_DOCKER_SERVICE_USER,
      serviceUid: 287,
      serviceGroup: contract.DEDICATED_DOCKER_SERVICE_GROUP,
      serviceGid: 287,
      endpoint: contract.DEDICATED_DOCKER_ENDPOINT,
      socketIdentitySha256: H('docker-socket'), daemonIdentitySha256: H('docker-daemon'),
      transportSessionIdentitySha256: H('docker-transport-session'),
      dockerConfigPath: '/private/etc/neryth/ai-quality/docker-config',
      dockerConfigIdentitySha256: H('docker-config'),
    },
    runtime: {
      node: contract.NODE_VERSION, npm: contract.NPM_VERSION, user: '501:20',
      runNonce: 'a'.repeat(32),
    },
    inputs: {
      packageLockSha256: H('lock'),
      sourceManifestSha256: H('sources'),
      dockerfileSha256: H('dockerfile'),
      manualSeedManifestSha256: H('manual-seed'),
      apkLockSha256: H('apk-lock'),
      prismaEngineLockSha256: H('prisma-engine-lock'),
      allowedSignersSha256: H('allowed-signers'),
      allowedSignersUid: 287,
      allowedSignersGid: 287,
      allowedSignersMode: 0o600,
    },
    dependencies: {
      inventorySha256: H('inventory'),
      sbomSha256: H('sbom'),
      apkInstalledSha256: H('apk-installed'),
      prismaEngineInventorySha256: H('prisma-engine-inventory'),
      componentCount: 711,
    },
    build: { receiptSha256: H('receipt'), argvSha256: H('build-argv') },
    egress: {
      policyPath: contract.TRUSTED_EGRESS_POLICY_PATH,
      policySha256: H('egress-policy'),
      allowedAuthority: contract.OPENAI_AUTHORITY,
      workerNetwork: 'neryth-ai-eval-internal-abcdef012345',
      workerNetworkId: H('worker-network'),
      egressNetwork: contract.EGRESS_NETWORK,
      egressNetworkId: H('egress-network'),
      proxyImageId: `sha256:${H('image')}`,
      proxySourceSha256: H('proxy-source'),
      workerNetworkInternal: true,
      proxyJoinsWorkerNetwork: true,
      proxyJoinsEgressNetwork: true,
      workerJoinsEgressNetwork: false,
    },
    execution: {
      workerArgvSha256: H('worker-argv'),
      gateArgvSha256: H('gate-argv'),
      databaseProbeArgvSha256: H('database-probe-argv'),
      proxyArgvSha256: H('proxy-argv'),
      dockerSocketMounted: false,
      readOnlyRootfs: true,
      capDropAll: true,
      noNewPrivileges: true,
    },
  };
}

test('pins the exact eval-only runner supply-chain contract', () => {
  assert.equal(contract.NODE_VERSION, 'v22.13.0');
  assert.equal(contract.NPM_VERSION, '10.9.2');
  assert.equal(contract.RUNNER_PLATFORM, 'linux/arm64');
  assert.equal(
    contract.RUNNER_BASE_IMAGE,
    'node:22.13.0-alpine@sha256:9090fa64b73b14ab658d907e7916afcb1633e4bdd5134f9b1be4a21a6c56f0b8',
  );
  assert.equal(contract.TRUSTED_DOCKER_PATH, '/opt/neryth/bin/docker-29.6.1');
  assert.equal(contract.TRUSTED_DOCKER_CONFIG_PATH, '/private/etc/neryth/ai-quality/docker-config');
  assert.equal(
    contract.DEDICATED_DOCKER_ENDPOINT,
    'unix:///private/var/lib/neryth-ai-eval/.colima/neryth-staging/docker.sock',
  );
  assert.match(contract.POSTGRES_IMAGE, /@sha256:[0-9a-f]{64}$/);
  assert.match(contract.REDIS_IMAGE, /@sha256:[0-9a-f]{64}$/);
  assert.equal(contract.PRISMA_VERSION, '5.22.0');
  assert.equal(contract.PRISMA_ENGINE_COMMIT, '605197351a3c8bdd595af2d2a9bc3025bca48ea2');
  assert.equal(contract.PRISMA_ENGINE_PLATFORM, 'linux-musl-arm64-openssl-3.0.x');
});

test('accepts only exact runner receipt metadata', () => {
  const expected = validReceipt();
  assert.deepEqual(contract.validateRunnerReceipt(validReceipt(), { expected }), expected);
  for (const mutate of [
    (value) => { value.platform = 'linux/amd64'; },
    (value) => { value.baseImage = 'node:22-alpine'; },
    (value) => { value.imageId = `sha256:${H('other-image')}`; },
    (value) => { value.controller.wrapperSha256 = H('forged-wrapper'); },
    (value) => { value.controller.serviceUid = 501; },
    (value) => { value.controller.serviceUidUnique = false; },
    (value) => { value.controller.serviceGidUnique = false; },
    (value) => { value.controller.supplementaryGroupCount = 1; },
    (value) => { value.docker.serviceUid = 288; },
    (value) => { value.docker.endpoint = 'unix:///Users/operator/.colima/neryth-staging/docker.sock'; },
    (value) => { delete value.docker.transportSessionIdentitySha256; },
    (value) => { value.runtime.node = 'v22.14.0'; },
    (value) => { value.runtime.npm = '11.5.1'; },
    (value) => { value.dependencies.sbomSha256 = H('forged-sbom'); },
    (value) => { value.dependencies.prismaEngineInventorySha256 = H('forged-engine'); },
    (value) => { value.inputs.packageLockSha256 = H('forged-lock'); },
    (value) => { value.inputs.prismaEngineLockSha256 = H('forged-engine-lock'); },
    (value) => { value.inputs.allowedSignersUid = '287'; },
    (value) => { value.inputs.allowedSignersGid = 20; },
    (value) => { value.inputs.allowedSignersMode = 0o644; },
    (value) => { value.egress.policySha256 = H('forged-policy'); },
    (value) => { value.egress.workerJoinsEgressNetwork = true; },
    (value) => { value.execution.dockerSocketMounted = true; },
    (value) => { value.execution.readOnlyRootfs = false; },
  ]) {
    const hostile = structuredClone(validReceipt());
    mutate(hostile);
    assert.throws(() => contract.validateRunnerReceipt(hostile, { expected }));
  }
});

test('build and runtime argv are fixed, hardened and never mount a Docker socket', () => {
  const build = contract.buildImageBuildArgs({
    candidateSha: 'a'.repeat(40),
    packageLockSha256: H('lock'),
    sourceManifestSha256: H('sources'),
    imageTag: 'neryth-ai-eval:a'.concat('a'.repeat(39)),
  });
  assert.deepEqual(build.slice(0, 8), [
    'image', 'build', '--pull', '--no-cache', '--platform', 'linux/arm64',
    '--file', 'backend/scripts/ai-eval-runner.Dockerfile',
  ]);
  assert.equal(build.at(-1), '-');

  const common = {
    imageId: `sha256:${H('image')}`,
    name: 'neryth-ai-eval-worker-abcdef012345',
    user: '501:20',
    artifactSource: '/private/var/lib/neryth-ai-eval/tmp/neryth-ai-quality-artifacts-v1-287/run',
    configSource: '/private/var/lib/neryth-ai-eval/neryth-ai-eval-state-v1-287/runtime/config',
    providerSecretSource: '/private/var/lib/neryth-ai-eval/neryth-ai-eval-state-v1-287/runtime/provider-secret',
    workerStateSource: '/private/var/lib/neryth-ai-eval/neryth-ai-eval-state-v1-287/runtime/worker-state',
    seedSource: '/private/var/lib/neryth-ai-eval/neryth-ai-eval-state-v1-287/runtime/manual-seed',
    runNonce: 'a'.repeat(32),
  };
  const worker = contract.buildRunnerArgs({ ...common, mode: 'worker', network: 'neryth-ai-eval-internal-abcdef012345' });
  const gate = contract.buildRunnerArgs({
    ...common,
    mode: 'quality-gate',
    network: 'none',
    trustRootSource: `/private/var/lib/neryth-ai-eval/neryth-ai-eval-state-v1-287/runtime/run-${'a'.repeat(32)}/trust-root/allowed_signers`,
  });
  for (const args of [worker, gate]) {
    assert.ok(args.includes('--read-only'));
    assert.ok(args.includes('--cap-drop'));
    assert.ok(args.includes('ALL'));
    assert.ok(args.includes('no-new-privileges'));
    assert.ok(args.includes('--pids-limit'));
    assert.ok(args.includes('--memory'));
    assert.ok(args.includes('--cpus'));
    assert.equal(args.some((arg) => /docker\.sock|DOCKER_HOST|DOCKER_CONTEXT/u.test(arg)), false);
    assert.equal(args.some((arg) => /OPENAI_API_KEY=/u.test(arg)), false);
    assert.equal(args.at(-1), common.imageId);
  }
  assert.deepEqual(gate.slice(gate.indexOf('--network'), gate.indexOf('--network') + 2), ['--network', 'none']);
  assert.ok(gate.includes(`type=bind,src=/private/var/lib/neryth-ai-eval/neryth-ai-eval-state-v1-287/runtime/run-${'a'.repeat(32)}/trust-root/allowed_signers,dst=/private/etc/neryth/ai-quality/allowed_signers,readonly`));
  assert.ok(worker.includes(
    'type=bind,src=/private/var/lib/neryth-ai-eval/neryth-ai-eval-state-v1-287/runtime/manual-seed,dst=/workspace/tmp/pdfs,readonly',
  ));
  assert.ok(worker.includes(
    'type=bind,src=/private/var/lib/neryth-ai-eval/neryth-ai-eval-state-v1-287/runtime/provider-secret,dst=/run/neryth-ai-eval-secrets,readonly',
  ));
  assert.equal(gate.some(value => value.includes('provider-secret')), false);
  assert.equal(worker.some(value => value.endsWith(',dst=/seed-pdfs,readonly')), false);
  for (const hostile of [
    { ...common, mode: 'worker', network: 'neryth-ai-eval-internal-abcdef012345',
      providerSecretSource: '/private/etc/neryth/ai-quality/provider-secret' },
    { ...common, mode: 'worker', network: 'neryth-ai-eval-internal-abcdef012345',
      artifactSource: '/private/var/tmp/neryth-ai-quality-artifacts-v1/run' },
    { ...common, mode: 'quality-gate', network: 'none',
      trustRootSource: '/private/etc/neryth/ai-quality/allowed_signers' },
  ]) {
    assert.throws(() => contract.buildRunnerArgs(hostile), /dedicated service mount|trust root/u);
  }
});
