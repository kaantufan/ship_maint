#!/usr/bin/env node
'use strict';

const { spawnSync } = require('node:child_process');

const { BlockedExternalInputError, GuardError, invariant } = require('../lib/staging-gate-contract.cjs');

const SERVICE_ORDER = Object.freeze(['postgres', 'redis', 'clamav', 'faultProxy', 'api', 'worker', 'frontend']);
const CONTAINER_PORTS = Object.freeze({
  postgres: 5432,
  redis: 6379,
  clamav: 3310,
  faultProxy: 8474,
  api: 3001,
  frontend: 80,
});
const SERVICE_USERS = Object.freeze({
  postgres: '0:0', redis: '0:0', clamav: '1000:1000', faultProxy: '10001:10001',
  api: '1000:1000', worker: '1000:1000', frontend: '0:0',
});

function privateTmpfs(target, uid, gid, size = '2m') {
  return `${target}:rw,noexec,nosuid,nodev,size=${size},mode=0700,uid=${uid},gid=${gid}`;
}

function appendHardening(args, role, secretsTmpfs) {
  const user = SERVICE_USERS[role];
  invariant(user, `composition service user is not reviewed for ${role}`);
  args.push('--user', user, '--read-only', '--cap-drop', 'ALL',
    '--security-opt', 'no-new-privileges', '--pids-limit', '256');
  if (role !== 'clamav') {
    const [uid, gid] = user.split(':');
    args.push('--tmpfs', privateTmpfs(secretsTmpfs, uid, gid));
  }
  if (role === 'postgres') {
    args.push('--tmpfs', '/tmp:rw,noexec,nosuid,nodev,size=64m,mode=1777',
      '--tmpfs', '/run/postgresql:rw,noexec,nosuid,nodev,size=8m,mode=0750,uid=999,gid=999',
      '--tmpfs', '/docker-entrypoint-initdb.d:rw,noexec,nosuid,nodev,size=2m,mode=0700');
  } else if (role === 'redis') {
    args.push('--tmpfs', '/tmp:rw,noexec,nosuid,nodev,size=16m,mode=1777');
  } else if (role === 'api' || role === 'worker') {
    args.push('--tmpfs', '/tmp:rw,noexec,nosuid,nodev,size=256m,mode=1777');
  } else if (role === 'frontend') {
    args.push('--tmpfs', '/tmp:rw,noexec,nosuid,nodev,size=16m,mode=1777',
      '--tmpfs', '/data:rw,noexec,nosuid,nodev,size=32m,mode=0700',
      '--tmpfs', '/config:rw,noexec,nosuid,nodev,size=8m,mode=0700');
  } else if (role === 'faultProxy') {
    args.push('--tmpfs', '/run/neryth-fault-proxy:rw,noexec,nosuid,nodev,size=2m,mode=0700,uid=10001,gid=10001');
  } else if (role === 'clamav') {
    args.push('--tmpfs', '/tmp:rw,noexec,nosuid,nodev,size=64m,mode=1777',
      '--tmpfs', '/run/clamav:rw,noexec,nosuid,nodev,size=8m,mode=0750,uid=1000,gid=1000',
      '--tmpfs', '/var/lock:rw,noexec,nosuid,nodev,size=1m,mode=0755,uid=1000,gid=1000',
      '--tmpfs', '/var/log/clamav:rw,noexec,nosuid,nodev,size=16m,mode=0750,uid=1000,gid=1000');
  }
}

function dockerArgs(context, ...args) {
  return ['--context', context, ...args];
}

function buildCompositionPlan(manifest, infrastructure, imageManifest, applicationConfig = null, executionConfig = null) {
  invariant(manifest?.target?.targetIp === '127.0.0.1'
    && manifest?.runtime?.isolation?.provider === 'colima'
    && manifest.runtime.isolation.targetIp === '127.0.0.1', 'composition requires exact loopback Colima isolation');
  const isolation = manifest.runtime.isolation;
  const ownership = infrastructure.ownership;
  invariant(applicationConfig && executionConfig?.runtimeMounts,
    'composition requires exact application and runtime-mount bindings');
  invariant(ownership.dockerContext === isolation.dockerContext
    && ownership.profile === isolation.profile
    && ownership.composeProject === manifest.target.composeProject,
  'composition ownership does not match the exact isolation target');
  const labels = ['--label', `com.neryth.staging.run=${manifest.run?.id || 'bound-run'}`, '--label', `com.neryth.staging.project=${ownership.composeProject}`];
  const imageSet = imageManifest.images;
  const plan = [
    { operation: 'network-create', args: dockerArgs(ownership.dockerContext, 'network', 'create', ...labels, ownership.networkName) },
    ...Object.entries(ownership.volumes).map(([role, name]) => ({
      operation: `volume-create-${role}`, args: dockerArgs(ownership.dockerContext, 'volume', 'create', ...labels, name),
    })),
  ];
  for (const role of SERVICE_ORDER) {
    const service = role === 'worker' ? null : infrastructure.services[role];
    const imageRole = role === 'api' ? 'backend' : role;
    const name = `${ownership.composeProject}-${role}`;
    const args = dockerArgs(
      ownership.dockerContext, 'container', 'create', '--name', name, ...labels,
      '--label', `com.neryth.source-sha=${imageManifest.sourceSha}`,
      '--network', ownership.networkName,
      '--network-alias', role,
    );
    appendHardening(args, role, executionConfig.runtimeMounts.secretsTmpfs);
    if (service && ['api', 'frontend'].includes(role)) {
      args.push('--publish', `127.0.0.1:${service.port}:${CONTAINER_PORTS[role]}`);
    }
    if (role === 'postgres') args.push('--mount', `type=volume,src=${ownership.volumes.postgres},dst=/var/lib/postgresql/data`);
    if (role === 'redis') args.push('--mount', `type=volume,src=${ownership.volumes.redis},dst=/data`);
    if (role === 'clamav') args.push('--mount', `type=volume,src=${ownership.volumes.clamav},dst=/var/lib/clamav,readonly`);
    if (['api', 'worker'].includes(role)) {
      args.push('--mount', `type=volume,src=${ownership.volumes.uploads},dst=${executionConfig.runtimeMounts.uploadsTarget}`);
    }
    if (role === 'faultProxy') {
      const routes = executionConfig.faultProxy.routes;
      args.push(
        '--network-alias', routes.mail.upstreamHost,
        '--network-alias', routes.ai.upstreamHost,
        '--network-alias', routes.storage.upstreamHost,
        '--env', `NERYTH_FAULT_PROXY_CONFIG=${executionConfig.runtimeMounts.faultProxyConfigTarget}`,
      );
    }
    if (role === 'postgres') {
      args.push('--env', `POSTGRES_DB=${applicationConfig.database.databaseName}`, '--env', `POSTGRES_USER=${applicationConfig.database.ownerUsername}`,
        '--entrypoint', '/bin/sh', imageSet[imageRole], '-ceu',
        `while [ ! -s ${executionConfig.runtimeMounts.postgresBootstrapPasswordTarget} ] || [ ! -s ${executionConfig.runtimeMounts.postgresInitTarget} ]; do sleep 0.1; done; export POSTGRES_PASSWORD="$(cat ${executionConfig.runtimeMounts.postgresBootstrapPasswordTarget})"; install -m 0400 ${executionConfig.runtimeMounts.postgresInitTarget} /docker-entrypoint-initdb.d/010-neryth-staging.sql; exec docker-entrypoint.sh postgres`);
    } else if (role === 'redis') {
      args.push('--entrypoint', '/bin/sh', imageSet[imageRole], '-ceu',
        `while [ ! -s ${executionConfig.runtimeMounts.redisConfigTarget} ]; do sleep 0.1; done; exec redis-server ${executionConfig.runtimeMounts.redisConfigTarget}`);
    } else if (role === 'api' || role === 'worker') {
      const command = role === 'api' ? 'dumb-init node dist/index.js' : 'dumb-init node dist/workers/index.js';
      args.push('--entrypoint', '/bin/sh', imageSet[imageRole], '-ceu',
        `while [ ! -s ${executionConfig.runtimeMounts.backendEnvironmentTarget} ]; do sleep 0.1; done; set -a; . ${executionConfig.runtimeMounts.backendEnvironmentTarget}; set +a; exec ${command}`);
    } else if (role === 'frontend') {
      args.push('--entrypoint', '/bin/sh', imageSet[imageRole], '-ceu',
        `while [ ! -s ${executionConfig.runtimeMounts.frontendConfigTarget} ]; do sleep 0.1; done; exec caddy run --config ${executionConfig.runtimeMounts.frontendConfigTarget} --adapter caddyfile`);
    } else if (role === 'faultProxy') {
      args.push('--entrypoint', '/bin/sh', imageSet[imageRole], '-ceu',
        `while [ ! -s ${executionConfig.runtimeMounts.faultProxyConfigTarget} ]; do sleep 0.1; done; exec node /opt/neryth/fault-proxy.cjs`);
    } else if (role === 'clamav') {
      args.push('--entrypoint', 'clamd', imageSet[imageRole], '--foreground');
    } else args.push(imageSet[imageRole]);
    plan.push({ operation: `container-create-${role}`, args });
  }
  const rollbackProbeName = `${ownership.composeProject}-${executionConfig.gateCapabilities.failedDeploy.rollbackTransactionId}-probe`;
  plan.push({
    operation: 'container-create-failed-deploy-rollback-probe',
    args: dockerArgs(
      ownership.dockerContext, 'container', 'create', '--name', rollbackProbeName, ...labels,
      '--label', `com.neryth.source-sha=${imageManifest.baseline.sourceSha}`,
      '--network', ownership.networkName,
      '--mount', `type=volume,src=${ownership.volumes.uploads},dst=${executionConfig.runtimeMounts.uploadsTarget}`,
      '--user', '1000:1000', '--read-only', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '--pids-limit', '256',
      '--tmpfs', privateTmpfs(executionConfig.runtimeMounts.secretsTmpfs, '1000', '1000'),
      '--tmpfs', '/tmp:rw,noexec,nosuid,nodev,size=256m,mode=1777',
      '--entrypoint', '/bin/sh', imageManifest.baseline.images.backend, '-ceu',
      `while [ ! -s ${executionConfig.runtimeMounts.backendEnvironmentTarget} ]; do sleep 0.1; done; set -a; . ${executionConfig.runtimeMounts.backendEnvironmentTarget}; set +a; exec dumb-init node dist/index.js`,
    ),
  });
  for (const phase of ['overlap', 'replacement']) {
    plan.push({
      operation: `container-create-secret-rotation-${phase}`,
      args: dockerArgs(
        ownership.dockerContext, 'container', 'create', '--name', `${ownership.composeProject}-rotation-${phase}`,
        ...labels, '--label', `com.neryth.source-sha=${imageManifest.sourceSha}`,
        '--label', `com.neryth.staging.rotation=${phase}`,
        '--network', ownership.networkName,
        '--mount', `type=volume,src=${ownership.volumes.uploads},dst=${executionConfig.runtimeMounts.uploadsTarget}`,
        '--user', '1000:1000', '--read-only', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '--pids-limit', '256',
        '--tmpfs', privateTmpfs(executionConfig.runtimeMounts.secretsTmpfs, '1000', '1000'),
        '--tmpfs', '/tmp:rw,noexec,nosuid,nodev,size=256m,mode=1777',
        '--entrypoint', '/bin/sh', imageSet.backend, '-ceu',
        `while [ ! -s ${executionConfig.runtimeMounts.backendEnvironmentTarget} ]; do sleep 0.1; done; set -a; . ${executionConfig.runtimeMounts.backendEnvironmentTarget}; set +a; exec dumb-init node dist/index.js`,
      ),
    });
  }
  return Object.freeze(plan.map((entry) => Object.freeze({ operation: entry.operation, args: Object.freeze(entry.args) })));
}

function runBoundCommand(executable, args, { input = null, timeoutMs = 120_000, allowedStatuses = [0] } = {}) {
  invariant(typeof executable === 'string' && executable.startsWith('/') && Array.isArray(args), 'bound command request is invalid');
  const result = spawnSync(executable, args, {
    input,
    encoding: 'utf8',
    env: { LANG: 'C', LC_ALL: 'C', PATH: '/usr/bin:/bin', TZ: 'UTC' },
    stdio: ['pipe', 'pipe', 'pipe'],
    timeout: timeoutMs,
    maxBuffer: 1024 * 1024,
  });
  if (result.error?.code === 'ENOENT') throw new BlockedExternalInputError('bound composition tool is unavailable');
  if (result.error || !allowedStatuses.includes(result.status)) throw new GuardError(`composition command failed closed: ${result.status ?? result.error?.code}`);
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

function executeCompositionPlan(plan, { dockerPath, run = runBoundCommand } = {}) {
  invariant(Array.isArray(plan) && plan.length > 0 && typeof dockerPath === 'string', 'composition execution input is invalid');
  const completed = [];
  for (const step of plan) {
    run(dockerPath, [...step.args]);
    completed.push(step.operation);
  }
  return Object.freeze(completed);
}

module.exports = { CONTAINER_PORTS, SERVICE_ORDER, SERVICE_USERS, buildCompositionPlan, executeCompositionPlan, runBoundCommand };
