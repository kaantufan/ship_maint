#!/usr/bin/env node
'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const test = require('node:test');

const contract = require('./lib/staging-gate-contract.cjs');
const reconcile = require('./staging-production-state-reconcile.cjs');

const SOURCE_SHA = '9a1463f6134f29e48615e2b17b91872dd8b55839';
const OTHER_SHA = 'b'.repeat(40);
const CAPTURED_AT = '2026-08-16T11:00:00Z';
const NOW_MS = Date.parse(CAPTURED_AT);
const BACKEND_IMAGE = `sha256:${'1'.repeat(64)}`;
const FRONTEND_IMAGE = `sha256:${'2'.repeat(64)}`;
const BACKEND_CONTAINER = '3'.repeat(64);
const WORKER_CONTAINER = '4'.repeat(64);
const FRONTEND_CONTAINER = '5'.repeat(64);
const PYTHON = '/Library/Developer/CommandLineTools/usr/bin/python3';

function digest(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function runtimeEntry(service, overrides = {}) {
  const application = service !== 'frontend';
  const entry = {
    containerId: {
      backend: BACKEND_CONTAINER,
      worker: WORKER_CONTAINER,
      frontend: FRONTEND_CONTAINER,
    }[service],
    composeImage: application ? 'neryth-app' : 'neryth-frontend',
    imageId: application ? BACKEND_IMAGE : FRONTEND_IMAGE,
    platform: { os: 'linux', architecture: 'amd64', variant: '' },
    sourceRevision: SOURCE_SHA,
    state: service === 'worker'
      ? { status: 'exited', health: null, exitCode: 0, restartPolicy: 'always' }
      : service === 'backend'
        ? { status: 'running', health: 'healthy', exitCode: 0, restartPolicy: 'always' }
        : { status: 'running', health: null, exitCode: 0, restartPolicy: 'always' },
    cutover: application
      ? { writeMode: 'blocked', controlPlaneCommissioning: 'false', quiesced: true }
      : null,
  };
  return Object.assign(entry, overrides);
}

function identity(marker = { status: 'absent', sha: null }) {
  return {
    source: {
      sshAlias: reconcile.SSH_ALIAS,
      hostIdentity: reconcile.SSH_ENDPOINT,
      repositoryPath: reconcile.REMOTE_REPOSITORY_PATH,
      composePath: reconcile.REMOTE_COMPOSE_PATH,
      stateDirectory: reconcile.REMOTE_STATE_DIRECTORY,
      markerPath: reconcile.REMOTE_MARKER_PATH,
      releaseManifestPath: reconcile.REMOTE_RELEASE_MANIFEST_PATH,
    },
    release: {
      repositoryHead: SOURCE_SHA,
      marker,
      composeSha256: digest('compose'),
      resolvedComposeSha256: digest('resolved-compose'),
      releaseManifestSha256: digest('manifest'),
      releaseManifest: {
        version: 1,
        sha: SOURCE_SHA,
        images: { backend: BACKEND_IMAGE, worker: BACKEND_IMAGE, frontend: FRONTEND_IMAGE },
      },
    },
    runtime: {
      backend: runtimeEntry('backend'),
      worker: runtimeEntry('worker'),
      frontend: runtimeEntry('frontend'),
    },
  };
}

function auditValue(remoteIdentity = identity(), capturedAt = CAPTURED_AT) {
  return {
    schemaVersion: 1,
    scope: reconcile.AUDIT_SCOPE,
    capturedAt,
    identity: remoteIdentity,
  };
}

function auditBytes(remoteIdentity = identity(), capturedAt = CAPTURED_AT) {
  return contract.canonicalBytes(auditValue(remoteIdentity, capturedAt));
}

function privateDirectory() {
  const directory = fs.realpathSync.native(fs.mkdtempSync(
    path.join(os.tmpdir(), 'neryth-state-reconcile-'),
  ));
  fs.chmodSync(directory, 0o700);
  return directory;
}

function actionToken(planBinding, plan, issuedAt = CAPTURED_AT) {
  const issuedAtMs = Date.parse(issuedAt);
  return {
    schemaVersion: 1,
    scope: reconcile.ACTION_TOKEN_SCOPE,
    action: reconcile.ACTION,
    planSha256: planBinding.sha256,
    expectedSourceSha: plan.expectedSourceSha,
    issuedAt,
    expiresAt: new Date(issuedAtMs + reconcile.MAX_TOKEN_AGE_MS)
      .toISOString().replace('.000Z', 'Z'),
    nonce: 'a'.repeat(64),
  };
}

function createPlanAndToken(directory, remoteIdentity = identity()) {
  const planPath = path.join(directory, 'repair.plan.json');
  const result = reconcile.auditProductionState(SOURCE_SHA, {
    nowMs: NOW_MS,
    remoteAuditBytes: auditBytes(remoteIdentity),
    outputPath: planPath,
  });
  const binding = contract.readBoundFile(planPath, {
    label: 'test plan', maxBytes: 256 * 1024, mode: 0o600,
  });
  const tokenPath = reconcile.actionTokenPathFor(planPath);
  contract.writeExclusivePrivateFile(tokenPath,
    contract.canonicalBytes(actionToken(binding, result.plan)), 'test action token');
  return { ...result, binding, tokenPath };
}

function applyBytes(preIdentity, markerAction = 'created') {
  return contract.canonicalBytes({
    schemaVersion: 1,
    scope: reconcile.APPLY_SCOPE,
    action: reconcile.ACTION,
    sourceSha: SOURCE_SHA,
    preIdentitySha256: digest(contract.canonicalBytes(preIdentity)),
    markerAction,
    appliedAt: CAPTURED_AT,
  });
}

test('audit validates the exact release, images, linux/amd64 health and blocked quiescence', () => {
  const value = reconcile.validateAuditBytes(auditBytes(), SOURCE_SHA, NOW_MS);
  assert.equal(value.identity.release.marker.status, 'absent');
  assert.equal(value.identity.runtime.worker.state.status, 'exited');
  assert.equal(value.identity.runtime.worker.state.exitCode, 0);
  assert.equal(value.identity.runtime.worker.cutover.quiesced, true);

  const runningWorker = identity();
  runningWorker.runtime.worker.state = {
    status: 'running', health: 'healthy', exitCode: 0, restartPolicy: 'always',
  };
  assert.doesNotThrow(() => reconcile.validateAuditBytes(
    auditBytes(runningWorker), SOURCE_SHA, NOW_MS,
  ));
});

test('different head, container, source label, image, platform and health fail closed', () => {
  const cases = [
    ['head', (value) => { value.release.repositoryHead = OTHER_SHA; }, /release identity/i],
    ['container', (value) => { value.runtime.backend.containerId = 'bad'; }, /runtime identity/i],
    ['source', (value) => { value.runtime.frontend.sourceRevision = OTHER_SHA; }, /runtime identity/i],
    ['image', (value) => { value.runtime.worker.imageId = FRONTEND_IMAGE; }, /runtime identity/i],
    ['platform', (value) => { value.runtime.backend.platform.architecture = 'arm64'; }, /platform/i],
    ['health', (value) => { value.runtime.backend.state.health = 'unhealthy'; }, /not healthy/i],
    ['worker failure', (value) => { value.runtime.worker.state.exitCode = 1; }, /health readback/i],
    ['write mode', (value) => { value.runtime.worker.cutover.writeMode = 'enabled'; }, /not fail-closed/i],
  ];
  for (const [label, mutate, pattern] of cases) {
    const value = identity();
    mutate(value);
    assert.throws(() => reconcile.validateAuditBytes(
      auditBytes(value), SOURCE_SHA, NOW_MS,
    ), pattern, label);
  }
});

test('mismatched deployed marker and stale or future audit fail closed', () => {
  const mismatch = identity({ status: 'exact', sha: OTHER_SHA });
  assert.throws(() => reconcile.validateAuditBytes(
    auditBytes(mismatch), SOURCE_SHA, NOW_MS,
  ), /marker/i);
  assert.throws(() => reconcile.validateAuditBytes(
    auditBytes(), SOURCE_SHA, NOW_MS + reconcile.MAX_AUDIT_AGE_MS + 1,
  ), /stale or future/i);
  assert.throws(() => reconcile.validateAuditBytes(
    auditBytes(), SOURCE_SHA, NOW_MS - reconcile.MAX_FUTURE_SKEW_MS - 1,
  ), /stale or future/i);
});

test('audit writes one canonical owner-only plan and refuses output collision', () => {
  const directory = privateDirectory();
  const outputPath = path.join(directory, 'audit.plan.json');
  const result = reconcile.auditProductionState(SOURCE_SHA, {
    nowMs: NOW_MS,
    remoteAuditBytes: auditBytes(),
    outputPath,
  });
  const stat = fs.lstatSync(outputPath);
  assert.equal(stat.mode & 0o777, 0o600);
  assert.equal(stat.nlink, 1);
  assert.equal(fs.readFileSync(outputPath).equals(contract.canonicalBytes(result.plan)), true);
  assert.equal(result.plan.remoteIdentitySha256, digest(contract.canonicalBytes(identity())));
  assert.throws(() => reconcile.auditProductionState(SOURCE_SHA, {
    nowMs: NOW_MS,
    remoteAuditBytes: auditBytes(),
    outputPath,
  }), /already exists/i);
});

test('apply reattests audit, consumes exact action token, verifies separately and writes receipt', () => {
  const directory = privateDirectory();
  const created = createPlanAndToken(directory);
  const postIdentity = reconcile.expectedPostIdentity(identity(), SOURCE_SHA);
  const auditCalls = [];
  let applyCalls = 0;
  const receiptPath = reconcile.receiptPathFor(created.path);
  const result = reconcile.applyProductionState(created.path, {
    nowMs: NOW_MS,
    runAudit(_sha, phase) {
      auditCalls.push(phase);
      if (phase === 'pre-apply') {
        const reservation = fs.lstatSync(receiptPath);
        assert.equal(reservation.mode & 0o777, 0o600);
        assert.equal(reservation.size, 0);
        assert.equal(reservation.nlink, 1);
      }
      return phase === 'pre-apply' ? auditBytes() : auditBytes(postIdentity);
    },
    runApply(sourceSha, expectedIdentity) {
      applyCalls += 1;
      assert.equal(sourceSha, SOURCE_SHA);
      assert.deepEqual(expectedIdentity, identity());
      return applyBytes(expectedIdentity);
    },
  });
  assert.deepEqual(auditCalls, ['pre-apply', 'post-apply']);
  assert.equal(applyCalls, 1);
  assert.equal(result.receipt.markerAction, 'created');
  assert.equal(result.receipt.postIdentitySha256, digest(contract.canonicalBytes(postIdentity)));
  assert.equal(fs.lstatSync(result.path).mode & 0o777, 0o600);
});

test('audit/apply TOCTOU fails before remote mutation', () => {
  const directory = privateDirectory();
  const created = createPlanAndToken(directory);
  const drift = identity();
  drift.runtime.backend.containerId = '6'.repeat(64);
  let mutated = false;
  assert.throws(() => reconcile.applyProductionState(created.path, {
    nowMs: NOW_MS,
    runAudit() { return auditBytes(drift); },
    runApply() { mutated = true; return Buffer.alloc(0); },
  }), /state changed/i);
  assert.equal(mutated, false);
});

test('action token mismatch and receipt collision fail before remote mutation', () => {
  const mismatchDirectory = privateDirectory();
  const mismatch = createPlanAndToken(mismatchDirectory);
  const token = JSON.parse(fs.readFileSync(mismatch.tokenPath, 'utf8'));
  token.planSha256 = 'f'.repeat(64);
  fs.writeFileSync(mismatch.tokenPath, contract.canonicalBytes(token), { mode: 0o600 });
  let mutated = false;
  assert.throws(() => reconcile.applyProductionState(mismatch.path, {
    nowMs: NOW_MS,
    runApply() { mutated = true; return Buffer.alloc(0); },
  }), /does not match/i);
  assert.equal(mutated, false);

  const collisionDirectory = privateDirectory();
  const collision = createPlanAndToken(collisionDirectory);
  fs.writeFileSync(reconcile.receiptPathFor(collision.path), 'occupied\n', { mode: 0o600 });
  assert.throws(() => reconcile.applyProductionState(collision.path, {
    nowMs: NOW_MS,
    runApply() { mutated = true; return Buffer.alloc(0); },
  }), /already exists/i);
  assert.equal(mutated, false);
});

test('SSH execution is fixed, shell-free, environment-minimal, bounded and reattested', () => {
  const calls = [];
  let reattestations = 0;
  const bytes = reconcile.runRemoteAudit(SOURCE_SHA, {
    attestSshBinary(file) {
      assert.equal(file, reconcile.SSH_PATH);
      return { path: file, bytes: Buffer.from('ssh'), sha256: digest('ssh') };
    },
    reattestBoundFile() { reattestations += 1; },
    runSsh(file, args, options) {
      calls.push({ file, args, options });
      return { status: 0, signal: null, error: null, stdout: auditBytes(), stderr: Buffer.alloc(0) };
    },
  });
  assert.equal(bytes.equals(auditBytes()), true);
  assert.equal(reattestations, 2);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].file, '/usr/bin/ssh');
  assert.deepEqual(calls[0].args, reconcile.sshArguments());
  assert.equal(calls[0].options.shell, false);
  assert.deepEqual(calls[0].options.env,
    { LANG: 'C', LC_ALL: 'C', PATH: '/usr/bin:/bin', TZ: 'UTC' });
  assert.equal(Object.hasOwn(calls[0].options.env, 'NODE_OPTIONS'), false);
  assert.equal(Object.hasOwn(calls[0].options.env, 'DOCKER_HOST'), false);
  assert.match(calls[0].options.input.toString('utf8'), /CONFIG\['dockerPath'\]/);
});

function createRemoteFixture() {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-remote-state-')));
  fs.chmodSync(root, 0o700);
  const repositoryPath = path.join(root, 'repository');
  const stateDirectory = path.join(root, 'state');
  const composePath = path.join(repositoryPath, 'docker-compose.prod.yml');
  const markerPath = path.join(stateDirectory, 'deployed-sha');
  const manifestPath = path.join(stateDirectory, 'release-image-digests.json');
  const gitPath = path.join(root, 'git-fixture');
  const dockerPath = path.join(root, 'docker-fixture');
  const lockPath = path.join(root, 'deploy.lock');
  fs.mkdirSync(repositoryPath, { mode: 0o755 });
  fs.mkdirSync(stateDirectory, { mode: 0o700 });
  fs.writeFileSync(composePath, 'services: {}\n', { mode: 0o644 });
  fs.writeFileSync(manifestPath, JSON.stringify({
    version: 1,
    sha: SOURCE_SHA,
    images: { backend: BACKEND_IMAGE, worker: BACKEND_IMAGE, frontend: FRONTEND_IMAGE },
  }), { mode: 0o600 });
  fs.writeFileSync(gitPath, `#!/bin/sh\nprintf '%s\\n' '${SOURCE_SHA}'\n`, { mode: 0o700 });
  fs.writeFileSync(lockPath, '', { mode: 0o600 });

  const fixtureData = {
    sourceSha: SOURCE_SHA,
    images: { backend: BACKEND_IMAGE, worker: BACKEND_IMAGE, frontend: FRONTEND_IMAGE },
    refs: { backend: 'neryth-app', worker: 'neryth-app', frontend: 'neryth-frontend' },
    containers: { backend: BACKEND_CONTAINER, worker: WORKER_CONTAINER, frontend: FRONTEND_CONTAINER },
  };
  const dockerSource = `#!${process.execPath}\n'use strict';\nconst data=${JSON.stringify(fixtureData)};\nconst a=process.argv.slice(2);\nfunction out(v){process.stdout.write(JSON.stringify(v)+'\\n');}\nif(a.includes('config')){out({services:{backend:{image:data.refs.backend},worker:{image:data.refs.worker},frontend:{image:data.refs.frontend}}});process.exit(0);}\nif(a[0]==='compose'&&a.includes('ps')){const s=a[a.length-1];process.stdout.write(data.containers[s]+'\\n');process.exit(0);}\nif(a[0]==='container'&&a[1]==='inspect'){const id=a[2];const s=Object.keys(data.containers).find(k=>data.containers[k]===id);if(!s)process.exit(1);const app=s!=='frontend';const state=s==='worker'?{Status:'exited',ExitCode:0}:{Status:'running',ExitCode:0,...(s==='backend'?{Health:{Status:'healthy'}}:{})};out([{Id:id,Image:data.images[s],Config:{Labels:{'com.docker.compose.service':s},Env:app?['CUTOVER_WRITE_MODE=blocked','CUTOVER_CONTROL_PLANE_COMMISSIONING=false']:[]},HostConfig:{RestartPolicy:{Name:'always'}},State:state}]);process.exit(0);}\nif(a[0]==='image'&&a[1]==='inspect'){const target=a[2];const s=Object.keys(data.images).find(k=>data.images[k]===target||data.refs[k]===target);if(!s)process.exit(1);out([{Id:data.images[s],Os:'linux',Architecture:'amd64',Variant:'',Config:{Labels:{'org.opencontainers.image.revision':data.sourceSha}}}]);process.exit(0);}\nprocess.exit(1);\n`;
  fs.writeFileSync(dockerPath, dockerSource, { mode: 0o700 });
  const configuration = {
    ...reconcile.productionRemoteConfiguration(SOURCE_SHA),
    repositoryPath,
    composePath,
    stateDirectory,
    markerPath,
    releaseManifestPath: manifestPath,
    deployLockPath: lockPath,
    gitPath,
    dockerPath,
  };
  return { root, repositoryPath, stateDirectory, composePath, markerPath, manifestPath, configuration };
}

function runPython(program) {
  return spawnSync(PYTHON, ['-'], {
    input: program,
    encoding: null,
    env: { LANG: 'C', LC_ALL: 'C', PATH: '/usr/bin:/bin', TZ: 'UTC' },
    stdio: ['pipe', 'pipe', 'pipe'],
    shell: false,
    timeout: 30_000,
    maxBuffer: 256 * 1024,
  });
}

test('remote audit rejects missing manifest, symlink state and an existing mismatched marker', () => {
  const healthy = createRemoteFixture();
  const healthyResult = runPython(reconcile.buildAuditRemoteProgram(healthy.configuration));
  assert.equal(healthyResult.status, 0, healthyResult.stderr.toString('utf8'));

  const missing = createRemoteFixture();
  fs.unlinkSync(missing.manifestPath);
  assert.equal(runPython(reconcile.buildAuditRemoteProgram(missing.configuration)).status, 1);

  const symlink = createRemoteFixture();
  const actualState = `${symlink.stateDirectory}-actual`;
  fs.renameSync(symlink.stateDirectory, actualState);
  fs.symlinkSync(actualState, symlink.stateDirectory);
  assert.equal(runPython(reconcile.buildAuditRemoteProgram(symlink.configuration)).status, 1);

  const mismatch = createRemoteFixture();
  fs.writeFileSync(mismatch.markerPath, `${OTHER_SHA}\n`, { mode: 0o600 });
  assert.equal(runPython(reconcile.buildAuditRemoteProgram(mismatch.configuration)).status, 1);
});

test('remote apply uses O_EXCL, fsync and atomic no-replace rename, then marker verifies exact', () => {
  const fixture = createRemoteFixture();
  const auditResult = runPython(reconcile.buildAuditRemoteProgram(fixture.configuration));
  assert.equal(auditResult.status, 0, auditResult.stderr.toString('utf8'));
  const remoteAudit = JSON.parse(auditResult.stdout.toString('utf8'));
  const source = reconcile.buildApplyRemoteProgram(
    fixture.configuration, remoteAudit.identity,
  ).toString('utf8');
  assert.match(source, /os\.O_EXCL \| os\.O_NOFOLLOW/);
  assert.match(source, /os\.fsync\(descriptor\)/);
  assert.match(source, /renameat2/);
  assert.match(source, /b'deployed-sha', 1/);
  assert.match(source, /os\.unlink\(temporary_name/);
  assert.doesNotMatch(source, /'compose'[^\n]+, '(?:up|start|restart|stop)'/);

  const applyResult = runPython(Buffer.from(source, 'utf8'));
  assert.equal(applyResult.status, 0, applyResult.stderr.toString('utf8'));
  assert.equal(fs.readFileSync(fixture.markerPath, 'utf8'), `${SOURCE_SHA}\n`);
  assert.equal(fs.lstatSync(fixture.markerPath).mode & 0o777, 0o600);
  assert.deepEqual(fs.readdirSync(fixture.stateDirectory).sort(),
    ['deployed-sha', 'release-image-digests.json']);
});

test('remote apply rejects audit/apply drift and never leaves a partial marker', () => {
  const fixture = createRemoteFixture();
  const auditResult = runPython(reconcile.buildAuditRemoteProgram(fixture.configuration));
  const remoteAudit = JSON.parse(auditResult.stdout.toString('utf8'));
  fs.writeFileSync(fixture.markerPath, `${OTHER_SHA}\n`, { mode: 0o600 });
  const result = runPython(reconcile.buildApplyRemoteProgram(
    fixture.configuration, remoteAudit.identity,
  ));
  assert.equal(result.status, 1);
  assert.equal(fs.readFileSync(fixture.markerPath, 'utf8'), `${OTHER_SHA}\n`);
  assert.equal(fs.readdirSync(fixture.stateDirectory)
    .some((name) => name.startsWith('.deployed-sha.reconcile.')), false);
});

test('CLI exposes only the exact audit and apply phases', () => {
  const source = fs.readFileSync(path.join(__dirname,
    'staging-production-state-reconcile.cjs'), 'utf8');
  assert.match(source, /argv\[0\] === 'audit'/);
  assert.match(source, /argv\[0\] === 'apply'/);
  assert.doesNotMatch(source, /argv\[0\] === '(?:verify|mint|delete|restart|deploy)'/);
  assert.match(source, /Usage: .* audit <expected-prod-sha> \| apply <absolute-plan-path>/);
});
