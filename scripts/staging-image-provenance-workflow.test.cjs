#!/usr/bin/env node
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const producer = require('./staging-image-provenance-producer.cjs');
const workflow = require('./staging-image-provenance-workflow.cjs');

const CANDIDATE_SHA = '1'.repeat(40);
const ROLLBACK_SHA = '2'.repeat(40);
const H = (label) => workflow.sha256(Buffer.from(label, 'utf8'));
const D = (label) => `sha256:${H(label)}`;
const R = (name, label) => `registry.example/neryth/${name}@${D(label)}`;

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function temporary(t, prefix = 'neryth-image-workflow-test-') {
  const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), prefix));
  fs.chmodSync(root, 0o700);
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

function result(stdout = '', stderr = '', status = 0, encoding = 'utf8') {
  return {
    status, signal: null, error: null,
    stdout: encoding === null && typeof stdout === 'string' ? Buffer.from(stdout) : stdout,
    stderr: encoding === null && typeof stderr === 'string' ? Buffer.from(stderr) : stderr,
  };
}

function productionCapture() {
  const platform = 'linux/amd64';
  const built = (artifactId, index) => ({
    artifactId, kind: 'deployed-built', platform, localDigest: D(`prod-${index}`),
    repoDigests: [], inspectSha256: H(`prod-inspect-${index}`), sourceRevision: ROLLBACK_SHA,
  });
  const upstream = (artifactId, index) => ({
    artifactId, kind: 'deployed-upstream', platform, localDigest: D(`prod-${index}`),
    repoDigests: [R(artifactId, `repo-${index}`)], inspectSha256: H(`prod-inspect-${index}`),
  });
  return {
    schemaVersion: 1, scope: workflow.WORKFLOW_CAPTURE_SCOPE, markerCandidateCount: 1,
    source: {
      sshAlias: 'neryth', hostIdentity: 'kaan@86.105.4.3#strict-known-host',
      repositoryPath: '/home/kaan/neryth', composePath: '/home/kaan/neryth/docker-compose.prod.yml',
      deployedMarkerPath: '/home/kaan/.local/state/neryth/deployed-sha',
      releaseImageManifestPath: '/home/kaan/.local/state/neryth/release-image-digests.json',
    },
    releaseId: `release-${ROLLBACK_SHA}`, sourceSha: ROLLBACK_SHA,
    deployedAt: '2026-08-16T07:00:00Z',
    host: { identitySha256: H('host'), platform },
    deploymentEvidence: {
      deployedMarkerSha256: H('marker'), serverHeadSha256: H('head'),
      releaseImageManifestSha256: H('manifest'), composeConfigSha256: H('compose'),
      containerReadbackSha256: H('containers'),
    },
    roleBindings: [
      { role: 'backend', artifactId: 'app' }, { role: 'frontend', artifactId: 'frontend' },
      { role: 'worker', artifactId: 'app' }, { role: 'postgres', artifactId: 'postgres' },
      { role: 'redis', artifactId: 'redis' }, { role: 'clamav', artifactId: 'clamav' },
    ],
    artifacts: [built('app', 1), built('frontend', 2), upstream('postgres', 3),
      upstream('redis', 4), upstream('clamav', 5)],
  };
}

function registryAuthority(seed = 'candidate') {
  const endpoint = seed === 'candidate' ? '127.0.0.1:24001' : '127.0.0.1:24002';
  return {
    schemaVersion: 2, scope: producer.REGISTRY_SCOPE,
    instanceIdSha256: H(`${seed}-instance`), configSha256: H(`${seed}-config`),
    endpoint, endpointSha256: H(endpoint), networkSha256: H(`${seed}-network`),
    cleanupJournalEntrySha256: H(`${seed}-journal`), externalReachability: false,
    persistentDaemonMutation: false,
  };
}

function stagingAuthority(purpose = 'candidate', sourceSha = CANDIDATE_SHA) {
  const registry = registryAuthority(purpose);
  const artifact = (artifactId, index, built) => {
    const manifestDigest = D(`${purpose}-manifest-${index}`);
    const lineage = {
      authorityInstanceIdSha256: registry.instanceIdSha256,
      immutableReference: `${registry.endpoint}/neryth/${purpose}/${artifactId.toLowerCase()}:fixed@${manifestDigest}`,
      manifestDigest,
    };
    if (!built) return { artifactId, kind: 'upstream', platform: 'linux/arm64',
      registry: lineage, localDigest: D(`${purpose}-local-${index}`) };
    return {
      artifactId, kind: 'built',
      context: { algorithm: 'neryth-canonical-context-v2', sha256: H(`${purpose}-context-${index}`),
        byteCount: 100 + index, fileCount: 2 },
      dockerfile: { sha256: H(`${purpose}-dockerfile-${index}`), byteCount: 90 + index },
      baseImage: { immutableReference: R('base', `${purpose}-base-${index}`) },
      platform: 'linux/arm64', registry: lineage, localDigest: D(`${purpose}-local-${index}`),
    };
  };
  return {
    schemaVersion: 2, scope: producer.BUILD_SCOPE, purpose, sourceSha, platform: 'linux/arm64',
    createdAt: '2026-08-16T08:00:00Z', registryAuthority: registry,
    roleBindings: [
      { role: 'backend', artifactId: 'app' }, { role: 'frontend', artifactId: 'frontend' },
      { role: 'worker', artifactId: 'app' }, { role: 'faultProxy', artifactId: 'faultProxy' },
      { role: 'postgres', artifactId: 'postgres' }, { role: 'redis', artifactId: 'redis' },
      { role: 'clamav', artifactId: 'clamav' },
    ],
    artifacts: [artifact('app', 1, true), artifact('frontend', 2, true),
      artifact('faultProxy', 3, true), artifact('postgres', 4, false),
      artifact('redis', 5, false), artifact('clamav', 6, false)],
  };
}

test('CLI exposes only fixed phases and refuses caller-authored descriptors or digest injection', () => {
  assert.equal(workflow.DEFAULT_PATHS.sshKeygenPath, '/opt/neryth/bin/ssh-keygen');
  assert.deepEqual(workflow.parseArgv(['collect-production', ROLLBACK_SHA]), {
    phase: 'collect-production', expectedProductionSha: ROLLBACK_SHA,
  });
  assert.deepEqual(workflow.parseArgv(['build-staging', 'release-run-20260816', CANDIDATE_SHA, ROLLBACK_SHA]), {
    phase: 'build-staging', runId: 'release-run-20260816', candidateSha: CANDIDATE_SHA,
    rollbackSha: ROLLBACK_SHA,
  });
  assert.deepEqual(workflow.parseArgv(['finalize', 'release-run-20260816', CANDIDATE_SHA]), {
    phase: 'finalize', runId: 'release-run-20260816', candidateSha: CANDIDATE_SHA,
  });
  for (const argv of [
    ['collect-production', ROLLBACK_SHA, '--receipt', '/tmp/caller.json'],
    ['build-staging', 'release-run-20260816', CANDIDATE_SHA, ROLLBACK_SHA,
      '--candidate-digest', D('caller')],
    ['finalize', 'release-run-20260816', CANDIDATE_SHA, '/tmp/caller-authority.json'],
    ['build-staging', 'release-run-20260816', CANDIDATE_SHA, CANDIDATE_SHA],
  ]) assert.throws(() => workflow.parseArgv(argv), /usage|invalid/i);
  assert.equal(Object.values(workflow.DEFAULT_PATHS).every((value) => path.isAbsolute(value)), true);
  const keyPaths = [
    workflow.DEFAULT_PATHS.receiptImageFinalSigningKeyPath,
    workflow.DEFAULT_PATHS.productionImageAuthoritySigningKeyPath,
    workflow.DEFAULT_PATHS.candidateBuildAuthoritySigningKeyPath,
    workflow.DEFAULT_PATHS.rollbackBuildAuthoritySigningKeyPath,
  ];
  assert.equal(new Set(keyPaths).size, 4);
  assert.equal(keyPaths.every((value) => value.startsWith('/private/etc/neryth/staging-gate/')), true);
  assert.equal(workflow.DEFAULT_PATHS.allowedSignersPath,
    '/private/etc/neryth/staging-gate/allowed_signers');
  assert.equal(workflow.DEFAULT_PATHS.gitPath, '/opt/neryth/bin/git');
  assert.equal(workflow.DEFAULT_PATHS.dockerPath, '/opt/neryth/bin/docker-29.6.1');
  assert.equal(workflow.DEFAULT_PATHS.colimaPath, '/opt/neryth/bin/colima-0.10.3');
  assert.equal(Object.values(workflow.DEFAULT_PATHS)
    .some((value) => /CommandLineTools|homebrew|\/usr\/local/i.test(value)), false);
});

test('production capture is exact, canonical, SSH-bound, marker-unambiguous and architecture-bound', () => {
  const capture = productionCapture();
  const value = workflow.validateProductionCapture(workflow.canonicalBytes(capture), ROLLBACK_SHA);
  const authority = workflow.productionAuthority(value);
  assert.equal(authority.scope, producer.PRODUCTION_SCOPE);
  assert.equal(authority.sourceSha, ROLLBACK_SHA);
  assert.equal(Object.hasOwn(authority, 'source'), false, 'transport metadata must not enter signed authority');

  const ambiguous = clone(capture); ambiguous.markerCandidateCount = 2;
  assert.throws(() => workflow.validateProductionCapture(workflow.canonicalBytes(ambiguous), ROLLBACK_SHA),
    /schema is invalid/);
  const wrongSha = clone(capture); wrongSha.sourceSha = CANDIDATE_SHA;
  assert.throws(() => workflow.validateProductionCapture(workflow.canonicalBytes(wrongSha), ROLLBACK_SHA),
    /schema is invalid/);
  const wrongArch = clone(capture); wrongArch.artifacts[0].platform = 'linux/arm64';
  assert.throws(() => workflow.validateProductionCapture(workflow.canonicalBytes(wrongArch), ROLLBACK_SHA),
    /readback is invalid/);
  const injected = clone(capture); injected.artifacts[0].localDigest = D('caller-injected');
  injected.artifacts[1].localDigest = injected.artifacts[0].localDigest;
  assert.throws(() => workflow.validateProductionCapture(workflow.canonicalBytes(injected), ROLLBACK_SHA),
    /ambiguous/);

  const ssh = workflow.sshArguments();
  assert.equal(ssh.at(-2), 'neryth');
  assert.ok(ssh.includes('ClearAllForwardings=yes'));
  assert.ok(ssh.includes('StrictHostKeyChecking=yes'));
  assert.ok(ssh.includes('ControlMaster=no'));
  assert.equal(ssh.some((item) => /ProxyCommand|LocalForward|RemoteForward/.test(item)), false);
  const remote = workflow.buildProductionRemoteProgram().toString('utf8');
  assert.match(remote, /release-image-digests\.json/);
  assert.match(remote, /marker_candidates/);
  assert.doesNotMatch(remote, /\.env['"]/);
  assert.doesNotMatch(remote, /POSTGRES_PASSWORD|OPENAI_API_KEY|JWT_SECRET/);
});

test('staging authority rejects wrong architecture, registry escape and caller digest injection', () => {
  const valid = stagingAuthority();
  assert.equal(workflow.validateStagingAuthority(valid, 'candidate', CANDIDATE_SHA), valid);
  const wrongArch = clone(valid); wrongArch.artifacts[0].platform = 'linux/amd64';
  assert.throws(() => workflow.validateStagingAuthority(wrongArch, 'candidate', CANDIDATE_SHA),
    /lineage is invalid/);
  const escape = clone(valid);
  escape.artifacts[0].registry.immutableReference = `evil.example/neryth/app@${escape.artifacts[0].registry.manifestDigest}`;
  assert.throws(() => workflow.validateStagingAuthority(escape, 'candidate', CANDIDATE_SHA),
    /lineage is invalid/);
  const injected = clone(valid);
  injected.artifacts[0].registry.manifestDigest = D('caller');
  assert.throws(() => workflow.validateStagingAuthority(injected, 'candidate', CANDIDATE_SHA),
    /lineage is invalid/);
  const publicRegistry = clone(valid); publicRegistry.registryAuthority.endpoint = '0.0.0.0:24001';
  publicRegistry.registryAuthority.endpointSha256 = H('0.0.0.0:24001');
  assert.throws(() => workflow.validateStagingAuthority(publicRegistry, 'candidate', CANDIDATE_SHA),
    /registry authority is invalid/);
});

test('source attestation rejects dirty or wrong checkouts and safely includes empty tracked files', (t) => {
  const root = temporary(t, 'neryth-source-attestation-');
  fs.writeFileSync(path.join(root, 'a.txt'), 'bound\n', { mode: 0o644 });
  fs.writeFileSync(path.join(root, 'empty.txt'), '', { mode: 0o644 });
  const paths = { gitPath: '/trusted/git' };
  const calls = [];
  const dependencies = {
    rootUid: process.getuid(),
    rootAncestorOwnerUid: null,
    runner(command, args, options) {
      calls.push({ command, args, options });
      if (args.includes('rev-parse')) return result(`${CANDIDATE_SHA}\n`);
      if (args.includes('status')) return result('');
      if (args.includes('ls-files')) return result('a.txt\0empty.txt\0');
      throw new Error('unexpected command');
    },
  };
  const source = workflow.attestSourceCheckout(root, CANDIDATE_SHA, paths, dependencies);
  assert.equal(source.context.fileCount, 2);
  assert.equal(source.context.byteCount, 6);
  assert.equal(calls.every(({ options }) => options.shell === false
    && options.env.NODE_OPTIONS === undefined && options.env.NODE_PATH === undefined), true);

  const wrong = { ...dependencies, runner(command, args) {
    if (args.includes('rev-parse')) return result(`${ROLLBACK_SHA}\n`);
    return result('');
  } };
  assert.throws(() => workflow.attestSourceCheckout(root, CANDIDATE_SHA, paths, wrong), /HEAD/);
  const dirty = { ...dependencies, runner(command, args) {
    if (args.includes('rev-parse')) return result(`${CANDIDATE_SHA}\n`);
    if (args.includes('status')) return result(' M Dockerfile.backend\n');
    return result('a.txt\0empty.txt\0');
  } };
  assert.throws(() => workflow.attestSourceCheckout(root, CANDIDATE_SHA, paths, dirty), /dirty/);
});

test('run-local registry is loopback-only and partial failure cleans only exact journaled objects', (t) => {
  const root = temporary(t, 'neryth-registry-workflow-');
  const journal = path.join(root, 'journal.json');
  const networkId = 'a'.repeat(64);
  const containerId = 'b'.repeat(64);
  const commands = [];
  const suffix = H('release-run-20260816\0candidate').slice(0, 20);
  const containerName = `neryth-staging-registry-${suffix}`;
  const networkName = `neryth-staging-registry-net-${suffix}`;
  let containerPresent = false;
  let networkPresent = false;
  const dependencies = {
    rootUid: process.getuid(),
    rootAncestorOwnerUid: null,
    runner(command, args, options) {
      commands.push(args);
      const joined = args.join(' ');
      if (joined.startsWith('network create ')) { networkPresent = true; return result(`${networkId}\n`); }
      if (joined.startsWith('container create ')) { containerPresent = true; return result(`${containerId}\n`); }
      if (joined === `container start ${containerId}`) return result(`${containerId}\n`);
      if (joined === `container port ${containerId} 5000/tcp`) return result('127.0.0.1:25432\n');
      if (joined === `container inspect ${containerId}`) return result(`${JSON.stringify([{
        Id: containerId, Name: `/${containerName}`,
        HostConfig: { NetworkMode: networkName,
          PortBindings: { '5000/tcp': [{ HostIp: '127.0.0.1', HostPort: '25432' }] } },
        Config: { Image: workflow.REGISTRY_IMAGE,
          Labels: { 'com.neryth.staging.run': 'release-run-20260816',
            'com.neryth.staging.purpose': 'candidate' } },
      }])}\n`);
      if (joined.startsWith('container ls -a --no-trunc --format')) {
        return result(containerPresent ? `${containerId}|${containerName}\n` : '');
      }
      if (joined === `container rm --force ${containerId}`) {
        containerPresent = false; return result(`${containerId}\n`);
      }
      if (joined.startsWith('network ls --no-trunc --format')) {
        return result(networkPresent ? `${networkId}|${networkName}\n` : '');
      }
      if (joined === `network rm ${networkId}`) { networkPresent = false; return result(`${networkId}\n`); }
      throw new Error(`unexpected command ${joined}`);
    },
  };
  assert.throws(() => workflow.withRunLocalRegistry(
    'release-run-20260816', 'candidate', journal, { dockerPath: '/trusted/docker' },
    () => { throw new workflow.ImageWorkflowError('simulated build failure'); }, dependencies,
  ), /simulated build failure/);
  const finalJournal = JSON.parse(fs.readFileSync(journal, 'utf8'));
  assert.equal(finalJournal.phase, 'cleaned');
  assert.equal(finalJournal.cleanupStatus, 'verified');
  assert.ok(commands.some((args) => args.join(' ') === `container rm --force ${containerId}`));
  assert.ok(commands.some((args) => args.join(' ') === `network rm ${networkId}`));
  assert.equal(commands.some((args) => args.includes('prune') || args.includes('system')), false);
  assert.equal(commands.every((args) => !args.includes('0.0.0.0::5000')), true);
  let callbackInvoked = false;
  assert.throws(() => workflow.withRunLocalRegistry(
    'release-run-20260816', 'candidate', journal, { dockerPath: '/trusted/docker' },
    () => { callbackInvoked = true; }, dependencies,
  ), /prior registry journal was recovered/);
  assert.equal(callbackInvoked, false);
});

test('mutable upstream references are rejected before any Docker command', (t) => {
  const root = temporary(t, 'neryth-tag-mutation-');
  const registry = registryAuthority();
  const original = 'redis:7-alpine';
  let runnerCalls = 0;
  const dependencies = {
    rootUid: process.getuid(),
    runner() { runnerCalls += 1; throw new Error('runner must not be called'); },
  };
  assert.throws(() => workflow.stableUpstreamArtifact(
    'redis', original, 'candidate', registry, { dockerPath: path.join(root, 'docker') }, dependencies,
  ), /upstream reference is not reviewed/);
  assert.equal(runnerCalls, 0);
  assert.equal(workflow.UPSTREAM_IMAGES.redis,
    'redis:7-alpine@sha256:e7723ff73d963f5cc6d9c4643ea3d989527a402a319239054e9472a7fb9219a2');
});

test('signature mismatch fails before either authority artifact is published', (t) => {
  const root = temporary(t, 'neryth-signing-mismatch-');
  const output = path.join(root, 'output'); fs.mkdirSync(output, { mode: 0o700 });
  const receiptKey = path.join(root, 'receipt-key');
  const productionKey = path.join(root, 'production-key');
  const candidateKey = path.join(root, 'candidate-key');
  const rollbackKey = path.join(root, 'rollback-key');
  for (const key of [receiptKey, productionKey, candidateKey, rollbackKey]) {
    fs.writeFileSync(key, `${path.basename(key)}\n`, { mode: 0o600 });
  }
  const allowed = path.join(root, 'allowed_signers');
  fs.writeFileSync(allowed, 'neryth-staging-candidate-build ssh-ed25519 AAAAfixture\n', { mode: 0o644 });
  const sshKeygen = path.join(root, 'ssh-keygen');
  fs.writeFileSync(sshKeygen, '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  const documentPath = path.join(output, 'authority.json');
  const signaturePath = path.join(output, 'authority.json.sig');
  const paths = {
    receiptImageFinalSigningKeyPath: receiptKey,
    productionImageAuthoritySigningKeyPath: productionKey,
    candidateBuildAuthoritySigningKeyPath: candidateKey,
    rollbackBuildAuthoritySigningKeyPath: rollbackKey,
    allowedSignersPath: allowed, sshKeygenPath: sshKeygen,
  };
  assert.equal(workflow.authoritySigningKeyPath(producer.PRODUCTION_NAMESPACE, paths), productionKey);
  assert.equal(workflow.authoritySigningKeyPath(producer.CANDIDATE_NAMESPACE, paths), candidateKey);
  assert.equal(workflow.authoritySigningKeyPath(producer.ROLLBACK_BASELINE_NAMESPACE, paths), rollbackKey);
  assert.throws(() => workflow.authoritySigningKeyPath(producer.RECEIPT_NAMESPACE, paths),
    /no dedicated key/);
  const dependencies = {
    rootUid: process.getuid(), rootAncestorOwnerUid: null,
    toolOwnerUid: process.getuid(), toolAncestorOwnerUid: null,
    signatureScratchRoot: root,
    runner(command, args, options) {
      if (args[0] === '-y') {
        const material = Buffer.from(`public-${path.basename(args[2])}`, 'utf8').toString('base64');
        return result(`ssh-ed25519 ${material}\n`);
      }
      if (args.includes('sign')) {
        assert.equal(args[args.indexOf('-f') + 1], candidateKey,
          'candidate namespace must use only its dedicated key');
        return result('-----BEGIN SSH SIGNATURE-----\nfixture\n-----END SSH SIGNATURE-----\n', '', 0, options.encoding);
      }
      if (args.includes('verify')) return result('', 'mismatch\n', 1, options.encoding);
      throw new Error('unexpected signer command');
    },
  };
  assert.equal(new Set(workflow.attestSigningKeySeparation(paths, dependencies)).size, 4);
  const duplicatePublic = { ...dependencies, runner(command, args, options) {
    if (args[0] === '-y') return result('ssh-ed25519 ZHVwbGljYXRl\n');
    return dependencies.runner(command, args, options);
  } };
  assert.throws(() => workflow.attestSigningKeySeparation(paths, duplicatePublic),
    /four distinct public keys/);
  assert.throws(() => workflow.publishSignedAuthority(
    { schemaVersion: 2, scope: producer.BUILD_SCOPE }, producer.CANDIDATE_NAMESPACE,
    { directory: output, documentPath, signaturePath }, paths, dependencies,
  ), /verification|failed/i);
  assert.equal(fs.existsSync(documentPath), false);
  assert.equal(fs.existsSync(signaturePath), false);
  assert.deepEqual(fs.readdirSync(root).filter((name) => name.startsWith('.neryth-image-signature-')), []);
});

test('all child commands use shell:false, bounded output and a sterile environment', () => {
  const calls = [];
  const value = workflow.runFixed('/trusted/tool', ['fixed', 'argv'], {
    label: 'test command', maxStdoutBytes: 16, maxStderrBytes: 16,
  }, { runner(command, args, options) { calls.push({ command, args, options }); return result('ok\n'); } });
  assert.equal(value.stdout, 'ok\n');
  assert.equal(calls.length, 1);
  const options = calls[0].options;
  assert.equal(options.shell, false);
  assert.equal(options.env.NODE_OPTIONS, undefined);
  assert.equal(options.env.NODE_PATH, undefined);
  assert.equal(options.env.LD_PRELOAD, undefined);
  assert.equal(options.env.DYLD_INSERT_LIBRARIES, undefined);
  assert.equal(options.env.PATH, '/opt/neryth/bin:/usr/bin:/bin');
  assert.equal(options.stdio.join(','), 'pipe,pipe,pipe');
});
