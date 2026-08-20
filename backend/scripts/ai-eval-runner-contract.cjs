#!/usr/bin/env node
'use strict';

const crypto = require('node:crypto');

const RUNNER_RECEIPT_SCOPE = 'neryth-ai-evaluation-runner-v1';
const RUNNER_PLATFORM = 'linux/arm64';
const RUNNER_BASE_IMAGE = 'node:22.13.0-alpine@sha256:9090fa64b73b14ab658d907e7916afcb1633e4bdd5134f9b1be4a21a6c56f0b8';
const NODE_VERSION = 'v22.13.0';
const NPM_VERSION = '10.9.2';
const DOCKER_VERSION = '29.6.1';
const TRUSTED_DOCKER_PATH = '/opt/neryth/bin/docker-29.6.1';
const DOCKER_CONTEXT = 'colima-neryth-staging';
const COLIMA_PROFILE = 'neryth-staging';
const TRUSTED_DOCKER_AUTHORITY_PATH = '/private/etc/neryth/ai-quality/docker-authority.json';
const TRUSTED_DOCKER_CONFIG_PATH = '/private/etc/neryth/ai-quality/docker-config';
const DEDICATED_DOCKER_TRANSPORT = 'dedicated-colima-service-v1';
const DEDICATED_DOCKER_SERVICE_USER = '_neryth_ai_eval';
const DEDICATED_DOCKER_SERVICE_GROUP = '_neryth_ai_eval';
const DEDICATED_DOCKER_ENDPOINT =
  'unix:///private/var/lib/neryth-ai-eval/.colima/neryth-staging/docker.sock';
const TRUSTED_WRAPPER_PATH = '/opt/neryth/bin/neryth-ai-eval-release-v1';
const TRUSTED_NODE_PATH = '/opt/neryth/bin/node-22.13.0';
const TRUSTED_CONTROLLER_PATH = '/opt/neryth/libexec/neryth-ai-eval-release-v1.cjs';
const TRUSTED_CONTROLLER_BUILD_RECEIPT_PATH =
  '/private/etc/neryth/ai-quality/controller-build-receipt.json';
const TRUSTED_EGRESS_POLICY_PATH = '/private/etc/neryth/ai-quality/egress-policy.json';
const EGRESS_NETWORK = 'neryth-ai-eval-egress-v1';
const OPENAI_AUTHORITY = 'api.openai.com:443';
const POSTGRES_IMAGE = 'pgvector/pgvector:0.8.1-pg16@sha256:33198da2828a14c30348d2ccb4750833d5ed9a44c88d840a0e523d7417120337';
const REDIS_IMAGE = 'redis:7-alpine@sha256:e7723ff73d963f5cc6d9c4643ea3d989527a402a319239054e9472a7fb9219a2';
const RUNNER_DOCKERFILE = 'backend/scripts/ai-eval-runner.Dockerfile';
const PRISMA_VERSION = '5.22.0';
const PRISMA_ENGINE_COMMIT = '605197351a3c8bdd595af2d2a9bc3025bca48ea2';
const PRISMA_ENGINE_PLATFORM = 'linux-musl-arm64-openssl-3.0.x';

const SHA40 = /^[0-9a-f]{40}$/;
const SHA64 = /^[0-9a-f]{64}$/;
const IMAGE_ID = /^sha256:[0-9a-f]{64}$/;
const SAFE_NAME = /^neryth-ai-eval-[a-z0-9-]{12,80}$/;
const SAFE_USER = /^(?!0:)[1-9][0-9]{0,9}:[0-9]{1,10}$/;

const RECEIPT_KEYS = Object.freeze([
  'schemaVersion', 'scope', 'candidateSha', 'platform', 'baseImage', 'imageId',
  'controller', 'docker', 'runtime', 'inputs', 'dependencies', 'build', 'egress', 'execution',
]);

const RUNNER_SOURCE_FILES = Object.freeze([
  'scripts/ai-eval-host-installer-v1.cjs',
  'scripts/staging-gate-host-installer.cjs',
  'backend/scripts/ai-eval-runner-contract.cjs',
  'backend/scripts/ai-eval-runner-entrypoint.cjs',
  'backend/scripts/ai-eval-egress-proxy.cjs',
  'backend/scripts/ai-eval-proxy-bootstrap.cjs',
  'backend/scripts/ai-eval-release-wrapper.c',
  'backend/scripts/ai-eval-manual-seed-manifest.json',
  'backend/scripts/ai-eval-apk-lock.json',
  'backend/scripts/ai-eval-prisma-engine-lock.json',
  'backend/scripts/ai-eval-runner.Dockerfile',
  'backend/scripts/run-ai-eval-release.cjs',
  'backend/scripts/run-manual-rag-eval.ts',
  'backend/src/config/aiConfig.ts',
  'backend/src/services/ai/aiProviderService.ts',
  'backend/src/services/ai/chatService.ts',
  'backend/src/services/ai/costTracker.ts',
  'backend/src/services/ai/promptBudget.ts',
  'backend/src/services/ai/quotaService.ts',
  'backend/src/services/ai/ragPipeline.ts',
  'backend/src/services/ai/ragService.ts',
  'backend/src/services/ai/embeddingService.ts',
  'backend/src/services/ai/evaluation/ragEvaluator.ts',
  'backend/src/services/ai/evaluation/qualityGate.ts',
  'backend/src/services/ai/evaluation/releaseTrust.ts',
  'backend/src/services/ai/evaluation/manualCorpusManifest.ts',
  'backend/package.json',
  'backend/package-lock.json',
  'backend/prisma/schema.prisma',
  'shared/package.json',
  'shared/package-lock.json',
]);

function invariant(condition, message) {
  if (!condition) throw new Error(message);
}

function exactKeys(value, keys, label) {
  invariant(value && typeof value === 'object' && !Array.isArray(value), `${label} must be an object`);
  invariant(Object.keys(value).join('\0') === keys.join('\0'), `${label} keys are not exact`);
}

function canonicalBytes(value) {
  const normalize = (input) => {
    if (Array.isArray(input)) return input.map(normalize);
    if (!input || typeof input !== 'object') return input;
    return Object.fromEntries(Object.keys(input).sort().map((key) => [key, normalize(input[key])]));
  };
  return Buffer.from(`${JSON.stringify(normalize(value))}\n`);
}

function sha256(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function validateRunnerReceipt(value, context = {}) {
  exactKeys(value, RECEIPT_KEYS, 'runner receipt');
  invariant(value.schemaVersion === 1 && value.scope === RUNNER_RECEIPT_SCOPE,
    'runner receipt scope is invalid');
  invariant(SHA40.test(value.candidateSha), 'runner candidate SHA is invalid');
  invariant(value.platform === RUNNER_PLATFORM && value.baseImage === RUNNER_BASE_IMAGE,
    'runner platform or base image is invalid');
  invariant(IMAGE_ID.test(value.imageId), 'runner image ID is invalid');
  exactKeys(value.controller, [
    'wrapperPath', 'wrapperSha256', 'nodePath', 'nodeSha256', 'nodeVersion',
    'launcherPath', 'launcherSha256', 'buildReceiptPath', 'buildReceiptSha256',
    'compilerPath', 'compilerSha256', 'hostPlatform', 'hostArchitecture',
    'binaryFormat', 'wrapperSourceSha256', 'serviceUser', 'serviceUid',
    'serviceGroup', 'serviceGid', 'serviceUidUnique', 'serviceGidUnique',
    'supplementaryGroupCount',
  ], 'runner controller binding');
  invariant(value.controller.wrapperPath === TRUSTED_WRAPPER_PATH
    && value.controller.nodePath === TRUSTED_NODE_PATH
    && value.controller.launcherPath === TRUSTED_CONTROLLER_PATH
    && value.controller.buildReceiptPath === TRUSTED_CONTROLLER_BUILD_RECEIPT_PATH
    && value.controller.nodeVersion === NODE_VERSION
    && SHA64.test(value.controller.wrapperSha256)
    && SHA64.test(value.controller.nodeSha256)
    && SHA64.test(value.controller.launcherSha256)
    && SHA64.test(value.controller.buildReceiptSha256)
    && value.controller.compilerPath === '/usr/bin/clang'
    && SHA64.test(value.controller.compilerSha256)
    && value.controller.hostPlatform === 'darwin'
    && value.controller.hostArchitecture === 'arm64'
    && value.controller.binaryFormat === 'mach-o-arm64'
    && SHA64.test(value.controller.wrapperSourceSha256),
  'runner controller binding is invalid');
  invariant(value.controller.serviceUser === DEDICATED_DOCKER_SERVICE_USER
    && Number.isSafeInteger(value.controller.serviceUid) && value.controller.serviceUid > 0
    && value.controller.serviceUid < 500
    && value.controller.serviceGroup === DEDICATED_DOCKER_SERVICE_GROUP
    && Number.isSafeInteger(value.controller.serviceGid) && value.controller.serviceGid > 0
    && value.controller.serviceGid < 500
    && value.controller.serviceUidUnique === true
    && value.controller.serviceGidUnique === true
    && value.controller.supplementaryGroupCount === 0,
  'runner controller service identity is invalid');
  exactKeys(value.docker, [
    'path', 'sha256', 'version', 'context', 'profile', 'authorityPolicyPath',
    'authorityPolicySha256', 'transport', 'serviceUser', 'serviceUid',
    'serviceGroup', 'serviceGid', 'endpoint', 'socketIdentitySha256',
    'daemonIdentitySha256', 'transportSessionIdentitySha256',
    'dockerConfigPath', 'dockerConfigIdentitySha256',
  ], 'runner Docker binding');
  invariant(value.docker.path === TRUSTED_DOCKER_PATH && SHA64.test(value.docker.sha256)
    && value.docker.version === DOCKER_VERSION
    && value.docker.context === DOCKER_CONTEXT
    && value.docker.profile === COLIMA_PROFILE
    && value.docker.authorityPolicyPath === TRUSTED_DOCKER_AUTHORITY_PATH
    && SHA64.test(value.docker.authorityPolicySha256)
    && value.docker.transport === DEDICATED_DOCKER_TRANSPORT
    && value.docker.serviceUser === value.controller.serviceUser
    && value.docker.serviceUid === value.controller.serviceUid
    && value.docker.serviceGroup === value.controller.serviceGroup
    && value.docker.serviceGid === value.controller.serviceGid
    && value.docker.endpoint === DEDICATED_DOCKER_ENDPOINT
    && SHA64.test(value.docker.socketIdentitySha256)
    && SHA64.test(value.docker.daemonIdentitySha256)
    && SHA64.test(value.docker.transportSessionIdentitySha256)
    && value.docker.dockerConfigPath === TRUSTED_DOCKER_CONFIG_PATH
    && SHA64.test(value.docker.dockerConfigIdentitySha256), 'runner Docker binding is invalid');
  exactKeys(value.runtime, ['node', 'npm', 'user', 'runNonce'], 'runner runtime');
  invariant(value.runtime.node === NODE_VERSION && value.runtime.npm === NPM_VERSION
    && SAFE_USER.test(value.runtime.user) && /^[a-f0-9]{32}$/.test(value.runtime.runNonce),
  'runner runtime identity is invalid');
  exactKeys(value.inputs, [
    'packageLockSha256', 'sourceManifestSha256', 'dockerfileSha256',
    'manualSeedManifestSha256', 'apkLockSha256', 'prismaEngineLockSha256',
    'allowedSignersSha256',
    'allowedSignersUid', 'allowedSignersGid', 'allowedSignersMode',
  ], 'runner inputs');
  invariant([
    value.inputs.packageLockSha256, value.inputs.sourceManifestSha256,
    value.inputs.dockerfileSha256, value.inputs.manualSeedManifestSha256,
    value.inputs.apkLockSha256, value.inputs.prismaEngineLockSha256,
    value.inputs.allowedSignersSha256,
  ].every((entry) => SHA64.test(entry))
    && value.inputs.allowedSignersUid === value.controller.serviceUid
    && value.inputs.allowedSignersGid === value.controller.serviceGid
    && value.inputs.allowedSignersMode === 0o600,
    'runner input hashes are invalid');
  exactKeys(value.dependencies, [
    'inventorySha256', 'sbomSha256', 'apkInstalledSha256',
    'prismaEngineInventorySha256', 'componentCount',
  ], 'runner dependency evidence');
  invariant(SHA64.test(value.dependencies.inventorySha256)
    && SHA64.test(value.dependencies.sbomSha256)
    && SHA64.test(value.dependencies.apkInstalledSha256)
    && SHA64.test(value.dependencies.prismaEngineInventorySha256)
    && Number.isSafeInteger(value.dependencies.componentCount)
    && value.dependencies.componentCount > 0,
  'runner dependency evidence is invalid');
  exactKeys(value.build, ['receiptSha256', 'argvSha256'], 'runner build evidence');
  invariant(SHA64.test(value.build.receiptSha256) && SHA64.test(value.build.argvSha256),
    'runner build evidence is invalid');
  exactKeys(value.egress, [
    'policyPath', 'policySha256', 'allowedAuthority', 'workerNetwork',
    'workerNetworkId', 'egressNetwork', 'egressNetworkId', 'proxyImageId',
    'proxySourceSha256', 'workerNetworkInternal', 'proxyJoinsWorkerNetwork',
    'proxyJoinsEgressNetwork', 'workerJoinsEgressNetwork',
  ], 'runner egress evidence');
  invariant(value.egress.policyPath === TRUSTED_EGRESS_POLICY_PATH
    && SHA64.test(value.egress.policySha256)
    && value.egress.allowedAuthority === OPENAI_AUTHORITY
    && /^neryth-ai-eval-internal-[a-f0-9]{12}$/.test(value.egress.workerNetwork)
    && SHA64.test(value.egress.workerNetworkId)
    && value.egress.egressNetwork === EGRESS_NETWORK
    && SHA64.test(value.egress.egressNetworkId)
    && IMAGE_ID.test(value.egress.proxyImageId)
    && SHA64.test(value.egress.proxySourceSha256)
    && value.egress.workerNetworkInternal === true
    && value.egress.proxyJoinsWorkerNetwork === true
    && value.egress.proxyJoinsEgressNetwork === true
    && value.egress.workerJoinsEgressNetwork === false,
  'runner egress evidence is invalid');
  exactKeys(value.execution, [
    'workerArgvSha256', 'gateArgvSha256', 'databaseProbeArgvSha256', 'proxyArgvSha256',
    'dockerSocketMounted', 'readOnlyRootfs', 'capDropAll', 'noNewPrivileges',
  ], 'runner execution evidence');
  invariant(SHA64.test(value.execution.workerArgvSha256)
    && SHA64.test(value.execution.gateArgvSha256)
    && SHA64.test(value.execution.databaseProbeArgvSha256)
    && SHA64.test(value.execution.proxyArgvSha256)
    && value.execution.dockerSocketMounted === false
    && value.execution.readOnlyRootfs === true
    && value.execution.capDropAll === true
    && value.execution.noNewPrivileges === true,
  'runner execution evidence is invalid');
  if (context.expected) {
    invariant(canonicalBytes(value).equals(canonicalBytes(context.expected)),
      'runner receipt does not match independently reattested metadata');
  }
  return Object.freeze(structuredClone(value));
}

function buildImageBuildArgs({ candidateSha, packageLockSha256, sourceManifestSha256, imageTag }) {
  invariant(SHA40.test(candidateSha), 'runner build candidate SHA is invalid');
  invariant(SHA64.test(packageLockSha256) && SHA64.test(sourceManifestSha256),
    'runner build input hash is invalid');
  invariant(/^neryth-ai-eval:[0-9a-f]{40}$/.test(imageTag), 'runner image tag is invalid');
  return Object.freeze([
    'image', 'build', '--pull', '--no-cache', '--platform', RUNNER_PLATFORM,
    '--file', RUNNER_DOCKERFILE,
    '--build-arg', `NERYTH_AI_EVAL_SOURCE_SHA=${candidateSha}`,
    '--build-arg', `NERYTH_AI_EVAL_PACKAGE_LOCK_SHA256=${packageLockSha256}`,
    '--build-arg', `NERYTH_AI_EVAL_SOURCE_MANIFEST_SHA256=${sourceManifestSha256}`,
    '--label', `com.neryth.ai-eval.source-sha=${candidateSha}`,
    '--tag', imageTag,
    '-',
  ]);
}

function assertAbsolutePath(value, label) {
  invariant(typeof value === 'string'
    && value.startsWith('/private/var/lib/neryth-ai-eval/')
    && !value.includes('\0') && !value.includes('/../') && !value.includes('/./')
    && !value.endsWith('/..') && !value.endsWith('/.'),
    `${label} must be inside the dedicated service mount`);
}

function buildRunnerArgs(input) {
  invariant(['worker', 'quality-gate', 'database-probe'].includes(input.mode), 'runner mode is invalid');
  invariant(IMAGE_ID.test(input.imageId) && SAFE_NAME.test(input.name), 'runner image or name is invalid');
  invariant(SAFE_USER.test(input.user), 'runner user is invalid');
  invariant(/^[a-f0-9]{32}$/.test(input.runNonce), 'runner ownership nonce is invalid');
  assertAbsolutePath(input.configSource, 'config source');
  if (input.mode !== 'database-probe') assertAbsolutePath(input.artifactSource, 'artifact source');
  if (input.mode === 'worker') {
    assertAbsolutePath(input.seedSource, 'manual seed source');
    assertAbsolutePath(input.providerSecretSource, 'provider secret source');
    assertAbsolutePath(input.workerStateSource, 'worker state source');
  }
  if (input.mode === 'quality-gate') {
    invariant(/^\/private\/var\/lib\/neryth-ai-eval\/neryth-ai-eval-state-v1-[1-9][0-9]*\/runtime\/run-[a-f0-9]{32}\/trust-root\/allowed_signers$/u
      .test(input.trustRootSource),
      'quality-gate trust root is not pinned');
  }
  const expectedNetwork = input.mode === 'quality-gate' ? 'none' : input.network;
  invariant(input.mode === 'quality-gate'
    ? expectedNetwork === 'none'
    : /^neryth-ai-eval-internal-[a-f0-9]{12}$/.test(expectedNetwork),
  'runner network is invalid');
  const artifactMount = input.mode === 'database-probe' ? [] : [
    '--mount', [
      `type=bind,src=${input.artifactSource},dst=/artifacts`,
      ...(input.mode === 'quality-gate' ? ['readonly'] : []),
    ].join(','),
  ];
  const mounts = [
    ...artifactMount,
    '--mount', `type=bind,src=${input.configSource},dst=/run/neryth-ai-eval-config,readonly`,
    ...(input.mode === 'worker' ? [
      '--mount', `type=bind,src=${input.providerSecretSource},dst=/run/neryth-ai-eval-secrets,readonly`,
      '--mount', `type=bind,src=${input.workerStateSource},dst=/run/neryth-ai-eval-state`,
      '--mount', `type=bind,src=${input.seedSource},dst=/workspace/tmp/pdfs,readonly`,
    ] : []),
    ...(input.mode === 'quality-gate' ? [
      '--mount', `type=bind,src=${input.trustRootSource},dst=/private/etc/neryth/ai-quality/allowed_signers,readonly`,
    ] : []),
  ];
  return Object.freeze([
    'container', 'run', '--rm', '--name', input.name,
    '--label', `com.neryth.ai-eval.mode=${input.mode}`,
    '--label', `com.neryth.ai-eval.run=${input.runNonce}`,
    '--platform', RUNNER_PLATFORM,
    '--network', expectedNetwork,
    '--user', input.user,
    '--read-only',
    '--cap-drop', 'ALL',
    '--security-opt', 'no-new-privileges',
    '--pids-limit', '128',
    '--memory', '2g',
    '--cpus', '2',
    '--ulimit', 'nofile=1024:1024',
    '--tmpfs', '/tmp:rw,noexec,nosuid,nodev,size=512m,mode=1777',
    ...mounts,
    input.imageId,
  ]);
}

module.exports = Object.freeze({
  COLIMA_PROFILE,
  DEDICATED_DOCKER_ENDPOINT,
  DEDICATED_DOCKER_SERVICE_GROUP,
  DEDICATED_DOCKER_SERVICE_USER,
  DEDICATED_DOCKER_TRANSPORT,
  DOCKER_CONTEXT,
  DOCKER_VERSION,
  EGRESS_NETWORK,
  NODE_VERSION,
  NPM_VERSION,
  OPENAI_AUTHORITY,
  POSTGRES_IMAGE,
  PRISMA_ENGINE_COMMIT,
  PRISMA_ENGINE_PLATFORM,
  PRISMA_VERSION,
  REDIS_IMAGE,
  RECEIPT_KEYS,
  RUNNER_BASE_IMAGE,
  RUNNER_DOCKERFILE,
  RUNNER_PLATFORM,
  RUNNER_RECEIPT_SCOPE,
  RUNNER_SOURCE_FILES,
  TRUSTED_DOCKER_PATH,
  TRUSTED_DOCKER_AUTHORITY_PATH,
  TRUSTED_DOCKER_CONFIG_PATH,
  TRUSTED_CONTROLLER_PATH,
  TRUSTED_CONTROLLER_BUILD_RECEIPT_PATH,
  TRUSTED_NODE_PATH,
  TRUSTED_WRAPPER_PATH,
  TRUSTED_EGRESS_POLICY_PATH,
  buildImageBuildArgs,
  buildRunnerArgs,
  canonicalBytes,
  sha256,
  validateRunnerReceipt,
});
