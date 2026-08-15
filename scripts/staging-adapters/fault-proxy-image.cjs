#!/usr/bin/env node
'use strict';

const path = require('node:path');
const { spawnSync } = require('node:child_process');

const {
  BlockedExternalInputError,
  GuardError,
  canonicalBytes,
  invariant,
  readBoundFile,
  writeExclusivePrivateFile,
} = require('../lib/staging-gate-contract.cjs');

const ARGUMENTS = Object.freeze([
  '--expected-sha', '--docker', '--docker-sha256', '--context', '--dockerfile',
  '--dockerfile-sha256', '--source', '--source-sha256', '--output',
]);
const ARM64_NODE_BASE = 'node:22.13.0-alpine@sha256:9090fa64b73b14ab658d907e7916afcb1633e4bdd5134f9b1be4a21a6c56f0b8';

function parseArguments(argv) {
  invariant(Array.isArray(argv) && argv.length === ARGUMENTS.length * 2,
    'fault-proxy producer requires the exact fixed argument vector');
  const value = {};
  for (let index = 0; index < ARGUMENTS.length; index += 1) {
    invariant(argv[index * 2] === ARGUMENTS[index],
      'fault-proxy producer requires the exact fixed argument vector');
    value[ARGUMENTS[index].slice(2).replace(/-([a-z])/g, (_, letter) => letter.toUpperCase())] = argv[(index * 2) + 1];
  }
  invariant(/^[0-9a-f]{40}$/.test(value.expectedSha)
    && /^[0-9a-f]{64}$/.test(value.dockerSha256)
    && /^[0-9a-f]{64}$/.test(value.dockerfileSha256)
    && /^[0-9a-f]{64}$/.test(value.sourceSha256)
    && value.context === 'colima-neryth-staging',
  'fault-proxy producer binding is invalid');
  for (const key of ['docker', 'dockerfile', 'source', 'output']) {
    invariant(path.isAbsolute(value[key]) && path.normalize(value[key]) === value[key],
      `fault-proxy ${key} path is not canonical absolute syntax`);
  }
  return Object.freeze(value);
}

function run(executable, args, { input = null, allowedStatuses = [0], timeoutMs = 30 * 60 * 1000 } = {}) {
  const result = spawnSync(executable, args, {
    input, encoding: 'utf8', timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024,
    env: { LANG: 'C', LC_ALL: 'C', PATH: '/usr/bin:/bin', TZ: 'UTC' },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  if (result.error?.code === 'ENOENT') throw new BlockedExternalInputError('fault-proxy producer tool is unavailable');
  if (result.error || !allowedStatuses.includes(result.status)) {
    throw new GuardError(`fault-proxy producer command failed closed (${result.status ?? result.error?.code})`);
  }
  return result;
}

function produce(args, dependencies = {}) {
  const execute = dependencies.run || run;
  const docker = readBoundFile(args.docker, {
    label: 'fault-proxy Docker client', maxBytes: 256 * 1024 * 1024,
    executable: true, allowRootOwner: true,
  });
  invariant(docker.sha256 === args.dockerSha256, 'fault-proxy Docker client hash changed');
  const dockerfile = readBoundFile(args.dockerfile, {
    label: 'fault-proxy Dockerfile', maxBytes: 64 * 1024,
  });
  invariant(dockerfile.sha256 === args.dockerfileSha256, 'fault-proxy Dockerfile hash changed');
  const dockerfileText = dockerfile.bytes.toString('utf8');
  invariant(dockerfileText.startsWith(`FROM ${ARM64_NODE_BASE}\n`)
    && !/^FROM\s+[^\n]*alpine\s*$/m.test(dockerfileText),
  'fault-proxy base image is not pinned to the reviewed linux/arm64 manifest');
  const source = readBoundFile(args.source, {
    label: 'fault-proxy source', maxBytes: 1024 * 1024, executable: true,
  });
  invariant(source.sha256 === args.sourceSha256, 'fault-proxy source hash changed');
  invariant(path.dirname(args.dockerfile) === path.dirname(args.source),
    'fault-proxy source and Dockerfile must share the exact bounded context');
  const tag = `neryth-staging-fault-proxy:${args.expectedSha}`;
  const base = ['--context', args.context];
  execute(docker.path, [...base, 'image', 'build', '--platform', 'linux/arm64', '--pull=false', '--no-cache',
    '--build-arg', `NERYTH_FAULT_PROXY_SOURCE_SHA256=${source.sha256}`,
    '--file', dockerfile.path, '--tag', tag, path.dirname(source.path)]);
  const digest = execute(docker.path, [...base, 'image', 'inspect', '--format', '{{.Id}}', tag])
    .stdout.trim();
  invariant(/^sha256:[0-9a-f]{64}$/.test(digest), 'fault-proxy image digest readback is invalid');
  const inspect = execute(docker.path, [...base, 'image', 'inspect', '--format',
    '{{.Os}}|{{.Architecture}}|{{.Config.User}}|{{json .Config.Entrypoint}}|{{range .Config.Env}}{{println .}}{{end}}', digest]).stdout;
  invariant(inspect.startsWith('linux|arm64|10001:10001|["node","/opt/neryth/fault-proxy.cjs"]|')
    && inspect.includes(`NERYTH_FAULT_PROXY_SOURCE_SHA256=${source.sha256}`),
  'fault-proxy image user/entrypoint/source attestation config changed');
  const selfCheck = execute(docker.path, [...base, 'container', 'run', '--platform', 'linux/arm64', '--rm', '--read-only',
    '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '--entrypoint', '/bin/sh', digest,
    '-ceu', 'test -x /neryth-faultctl; test "$(sha256sum /opt/neryth/fault-proxy.cjs | cut -d" " -f1)" = "$NERYTH_FAULT_PROXY_SOURCE_SHA256"; node --check /opt/neryth/fault-proxy.cjs; printf PASS'],
  ).stdout;
  invariant(selfCheck === 'PASS', 'fault-proxy image in-container self-attestation failed');
  const output = writeExclusivePrivateFile(args.output, canonicalBytes({
    schemaVersion: 1, scope: 'neryth-staging-fault-proxy-image', sourceSha: args.expectedSha,
    platform: 'linux/arm64', baseImageDigest: `sha256:${ARM64_NODE_BASE.split('@sha256:')[1]}`,
    imageDigest: digest, sourceSha256: source.sha256, dockerfileSha256: dockerfile.sha256,
    dockerClientSha256: docker.sha256, dockerContext: args.context,
    faultctlPath: '/neryth-faultctl', daemonPath: '/opt/neryth/fault-proxy.cjs',
  }), 'fault-proxy image manifest');
  return Object.freeze({ output, digest });
}

async function main(argv = process.argv.slice(2)) {
  try { produce(parseArguments(argv)); return 0; } catch (error) {
    const code = error instanceof BlockedExternalInputError ? 78 : 1;
    process.stderr.write(`${code === 78 ? 'EXTERNAL_PREREQUISITE_UNAVAILABLE' : 'FAULT_PROXY_IMAGE_FAILED'}: ${error?.message || 'unknown failure'}\n`);
    return code;
  }
}

if (require.main === module) main().then((code) => { process.exitCode = code; });

module.exports = { ARGUMENTS, ARM64_NODE_BASE, parseArguments, produce, run };
