#!/usr/bin/env node
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const test = require('node:test');

const installer = require('./staging-gate-host-installer.cjs');

const GIT = '/Library/Developer/CommandLineTools/usr/bin/git';
const SSH_KEYGEN = '/usr/bin/ssh-keygen';
const PS = '/bin/ps';
const COLIMA = '/opt/homebrew/Cellar/colima/0.10.3/bin/colima';
const UID = process.getuid();
const AI_EVAL_INSTALLER_SEED = 'ai-eval-host-installer-v1.cjs';

function run(binary, args, cwd) {
  const result = spawnSync(binary, args, {
    cwd, encoding: 'utf8', shell: false,
    env: { PATH: '/usr/bin:/bin', LANG: 'C', LC_ALL: 'C', HOME: os.homedir() },
  });
  assert.equal(result.status, 0, `${binary} ${args.join(' ')}: ${result.stderr}`);
  return result.stdout.trim();
}

async function waitForPath(file, timeoutMs = 20_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (fs.existsSync(file)) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  assert.fail(`timed out waiting for ${file}`);
}

function writeExecutable(file, bytes) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  fs.writeFileSync(file, bytes, { flag: 'wx', mode: 0o755 });
  fs.chmodSync(file, 0o755);
}

function addEngineFile(repo, relative, source = "'use strict';\nmodule.exports = {};\n") {
  const file = path.join(repo, 'scripts', relative);
  writeExecutable(file, Buffer.from(source));
}

function fixture(options = {}) {
  const root = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'neryth-host-installer-'));
  fs.chmodSync(root, 0o700);
  const repo = path.join(root, 'repo');
  fs.mkdirSync(repo, { mode: 0o700 });
  run(GIT, ['init', '-q'], repo);
  run(GIT, ['config', 'user.name', 'Neryth Test'], repo);
  run(GIT, ['config', 'user.email', 'neryth-test@example.invalid'], repo);

  const required = new Set(installer.ENGINE_ALLOWLIST);
  if (options.omitRequired) required.delete(options.omitRequired);
  for (const relative of required) {
    if (relative.endsWith('/Dockerfile')) addEngineFile(repo, relative, 'FROM scratch\n');
    else if (relative === 'staging-gate-input-package.cjs') {
      addEngineFile(repo, relative,
        "'use strict';\nmodule.exports = { ENGINE_DEPENDENCIES: [], ENGINE_PATHS: {} };\n");
    } else addEngineFile(repo, relative);
  }
  fs.writeFileSync(path.join(repo, 'README.md'), 'fixture\n', { mode: 0o644 });
  run(GIT, ['add', '.'], repo);
  run(GIT, ['commit', '-qm', 'rollback fixture'], repo);
  const rollbackSha = run(GIT, ['rev-parse', 'HEAD'], repo);
  fs.appendFileSync(path.join(repo, 'README.md'), 'candidate\n');
  run(GIT, ['add', 'README.md'], repo);
  run(GIT, ['commit', '-qm', 'candidate fixture'], repo);
  const sha = run(GIT, ['rev-parse', 'HEAD'], repo);

  const assets = path.join(root, 'assets');
  fs.mkdirSync(assets, { mode: 0o700 });
  const nodeSource = path.join(assets, 'node');
  const dockerSource = path.join(assets, 'docker');
  const cloudflaredSource = path.join(assets, 'cloudflared');
  writeExecutable(nodeSource, Buffer.from('#!/bin/sh\nexit 0\n'));
  writeExecutable(dockerSource, Buffer.from('#!/bin/sh\nexit 0\n# docker\n'));
  writeExecutable(cloudflaredSource, Buffer.from('#!/bin/sh\nexit 0\n# cloudflared\n'));

  const binarySpecs = {
    node: { sourceOption: 'nodeSource', destinationName: 'node-22.13.0', sha256: installer.sha256(fs.readFileSync(nodeSource)) },
    docker: { sourceOption: 'dockerSource', destinationName: 'docker-29.6.1', sha256: installer.sha256(fs.readFileSync(dockerSource)) },
    cloudflared: { sourceOption: 'cloudflaredSource', destinationName: 'cloudflared-2026.7.3', sha256: installer.sha256(fs.readFileSync(cloudflaredSource)) },
    colima: {
      fixedSource: COLIMA, destinationName: 'colima-0.10.3',
      sha256: installer.sha256(fs.readFileSync(COLIMA)),
      allowedGroupWritableAncestor: '/opt/homebrew/Cellar',
    },
    git: { fixedSource: GIT, destinationName: 'git', sha256: installer.sha256(fs.readFileSync(GIT)) },
    sshKeygen: {
      fixedSource: SSH_KEYGEN, destinationName: 'ssh-keygen',
      sha256: installer.sha256(fs.readFileSync(SSH_KEYGEN)),
      installedSha256: installer.DEFAULT_BINARY_SPECS.sshKeygen.installedSha256,
    },
    ps: { fixedSource: PS, destinationName: 'ps', sha256: installer.sha256(fs.readFileSync(PS)) },
  };
  const install = path.join(root, 'install');
  fs.mkdirSync(install, { mode: 0o700 });
  const destinations = {
    engineRoot: path.join(install, 'opt', 'neryth', 'staging-gate'),
    sourceRoot: path.join(install, 'opt', 'neryth', 'source'),
    rollbackSourceRoot: path.join(install, 'opt', 'neryth', 'rollback-source'),
    binRoot: path.join(install, 'opt', 'neryth', 'bin'),
    trustRoot: path.join(install, 'private', 'etc', 'neryth', 'staging-gate'),
  };
  const journalPath = path.join(install, 'private', 'var', 'db', 'publication.json');
  const exportValues = {
    repo, expectedSha: sha, rollbackSha, nodeSource, dockerSource, cloudflaredSource,
  };
  const dependencies = {
    binarySpecs, destinations, sourceOwnerUid: UID, outputUid: UID,
    getuid: () => 0, journalPath,
  };
  const handoffDir = path.join(root, 'source-handoff');
  const exportDependencies = { ...dependencies, getuid: () => UID };
  if (!options.deferExport) installer.exportSourceHandoff({
    repo, expectedSha: sha, rollbackSha, handoffDir,
  }, exportDependencies);
  const values = {
    handoffManifest: path.join(handoffDir, 'source-handoff.json'),
    expectedSha: sha, rollbackSha, nodeSource, dockerSource, cloudflaredSource,
  };
  return {
    root, repo, sha, rollbackSha, values, exportValues, exportDependencies,
    dependencies, destinations, journalPath, handoffDir,
  };
}

function assertNoUnpublished(item) {
  for (const parent of new Set(Object.values(item.destinations).map(path.dirname))) {
    if (!fs.existsSync(parent)) continue;
    assert.deepEqual(fs.readdirSync(parent).filter((name) => name.includes('.unpublished-')), []);
  }
}

test('parses only the exact fixed plan/apply/verify argv', () => {
  const item = fixture();
  const argv = ['plan', '--handoff-manifest', item.values.handoffManifest, '--expected-sha', item.sha,
    '--rollback-sha', item.rollbackSha,
    '--node-source', item.values.nodeSource, '--docker-source', item.values.dockerSource,
    '--cloudflared-source', item.values.cloudflaredSource];
  assert.deepEqual(installer.parseArguments(argv), { mode: 'plan', values: item.values });
  assert.deepEqual(installer.parseArguments(['export', '--repo', item.repo,
    '--expected-sha', item.sha, '--rollback-sha', item.rollbackSha,
    '--handoff-dir', path.join(item.root, 'second-handoff')]), {
    mode: 'export', values: {
      repo: item.repo, expectedSha: item.sha, rollbackSha: item.rollbackSha,
      handoffDir: path.join(item.root, 'second-handoff'),
    },
  });
  assert.deepEqual(installer.parseArguments(['verify', '--expected-sha', item.sha,
    '--rollback-sha', item.rollbackSha]), {
    mode: 'verify', values: { expectedSha: item.sha, rollbackSha: item.rollbackSha },
  });
  assert.throws(() => installer.parseArguments([...argv, '--extra']), /exact fixed argument vector/);
  assert.throws(() => installer.parseArguments(['apply', ...argv.slice(1).reverse()]), /exact fixed argument vector/);
});

test('plan is read-only, binds the exported artifacts and exposes no user-repository source argv', () => {
  const item = fixture();
  const before = run(GIT, ['status', '--porcelain=v1', '--untracked-files=all'], item.repo);
  const value = installer.installationPlan(item.values, item.dependencies);
  assert.equal(value.expectedSha, item.sha);
  assert.equal(value.rollbackSha, item.rollbackSha);
  assert.ok(value.operations.some((operation) => operation.operation === 'initialize-candidate-unpublished-repository'
    && operation.argv.join(' ') === '-C <unpublished-source> init --quiet'));
  assert.ok(value.operations.some((operation) => operation.operation === 'import-candidate-bound-bundle'
    && operation.argv.slice(-3).join(' ') === 'bundle unbundle <root-owned-candidate-bundle>'));
  assert.ok(value.operations.some((operation) => operation.operation === 'initialize-rollback-unpublished-repository'
    && operation.argv.join(' ') === '-C <unpublished-rollback-source> init --quiet'));
  assert.ok(value.operations.some((operation) => operation.operation === 'import-rollback-bound-bundle'
    && operation.argv.slice(-3).join(' ') === 'bundle unbundle <root-owned-rollback-bundle>'));
  assert.ok(value.operations.every((operation) => !operation.argv?.includes('clone')));
  assert.ok(value.operations.every((operation) => !JSON.stringify(operation).includes(item.repo)
    && !JSON.stringify(operation).includes('--local') && !JSON.stringify(operation).includes('--shared')));
  assert.ok(value.operations.some((operation) => operation.operation === 'checkout-detached-rollback-source'
    && operation.argv.at(-1) === item.rollbackSha));
  assert.equal(value.operations.filter((operation) => operation.operation === 'generate-signing-key').length, 5);
  assert.ok(value.operations.some((operation) => operation.operation === 'copy-binary'
    && operation.source === COLIMA
    && operation.destination === path.join(item.destinations.binRoot, 'colima-0.10.3')
    && operation.sourceSha256 === '55278419bd4288e4ab11eb30be13f5e655f3886c0979b68e435df910dbc9bbdf'
    && operation.installedSha256 === operation.sourceSha256));
  assert.ok(value.operations.some((operation) => operation.operation === 'adhoc-sign-copied-ssh-keygen'
    && operation.tool === '/usr/bin/codesign'
    && operation.toolSha256 === installer.CODESIGN_SPEC.sha256
    && operation.expectedInstalledSha256 === installer.DEFAULT_BINARY_SPECS.sshKeygen.installedSha256
    && operation.argv.join(' ') === '--force --sign - <unpublished-bin>/ssh-keygen'));
  assert.equal(installer.ENGINE_ALLOWLIST.length, 34);
  assert.deepEqual(installer.ENGINE_ALLOWLIST, [...installer.ENGINE_ALLOWLIST].sort());
  assert.equal(installer.REQUIRED_ENGINE_SEEDS.length, 11);
  assert.deepEqual(installer.REQUIRED_ENGINE_SEEDS, [...installer.REQUIRED_ENGINE_SEEDS].sort());
  assert.ok(installer.REQUIRED_ENGINE_SEEDS.includes(AI_EVAL_INSTALLER_SEED));
  for (const required of installer.REQUIRED_ENGINE_SEEDS) {
    assert.ok(value.operations.some((operation) => operation.destination?.endsWith(required)), required);
  }
  assert.equal(run(GIT, ['status', '--porcelain=v1', '--untracked-files=all'], item.repo), before);
  assert.ok(Object.values(item.destinations).every((destination) => !fs.existsSync(destination)));
});

test('apply installs and verify self-attests exact root trust domain through injected uid seam', () => {
  const item = fixture();
  const calls = [];
  const rootApplyDependencies = { ...item.dependencies };
  delete rootApplyDependencies.sourceOwnerUid;
  const dependencies = {
    ...rootApplyDependencies,
    spawnSync: (binary, args, options) => {
      calls.push({ binary, args: [...args], env: { ...options.env }, shell: options.shell });
      return spawnSync(binary, args, options);
    },
  };
  const result = installer.applyInstallation(item.values, dependencies);
  assert.equal(installer.preflight(item.values, dependencies).handoff.trustedUid, UID);
  assert.equal(result.manifest.expectedSha, item.sha);
  assert.equal(result.manifest.rollbackSha, item.rollbackSha);
  assert.equal(result.manifest.rollbackSource.head, item.rollbackSha);
  assert.deepEqual(Object.keys(result.manifest.engineFiles), installer.ENGINE_ALLOWLIST);
  assert.deepEqual(result.manifest.engineFiles[AI_EVAL_INSTALLER_SEED], {
    sha256: installer.sha256(fs.readFileSync(path.join(item.repo, 'scripts', AI_EVAL_INSTALLER_SEED))),
    mode: '0444',
  });
  assert.equal(result.manifest.trust.keys.length, 5);
  assert.deepEqual(result.manifest.binaries.colima, {
    path: path.join(item.destinations.binRoot, 'colima-0.10.3'),
    sha256: '55278419bd4288e4ab11eb30be13f5e655f3886c0979b68e435df910dbc9bbdf',
    mode: '0555',
  });
  assert.equal(fs.statSync(path.join(item.destinations.binRoot, 'colima-0.10.3')).mode & 0o7777, 0o555);
  assert.equal(fs.statSync(path.join(item.destinations.trustRoot, 'allowed_signers')).mode & 0o7777, 0o644);
  assert.match(fs.readFileSync(path.join(item.destinations.trustRoot, 'allowed_signers'), 'utf8'),
    /neryth-staging-gate namespaces="neryth-staging-gate,neryth-staging-backup,neryth-staging-image-provenance" ssh-ed25519/);
  for (const key of installer.KEY_SPECS) {
    assert.equal(fs.statSync(path.join(item.destinations.trustRoot, key.name)).mode & 0o7777, 0o600);
  }
  assert.ok(calls.every((call) => call.shell === false && call.env.PATH === '/usr/bin:/bin'
    && call.env.GIT_CONFIG_NOSYSTEM === '1' && !Object.hasOwn(call.env, 'NODE_OPTIONS')));
  const gitCalls = calls.filter((call) => path.basename(call.binary) === 'git');
  assert.ok(gitCalls.length > 0 && gitCalls.every((call) => !call.args.includes(item.repo)
    && !call.args.includes('--local') && !call.args.includes('--shared')));
  assert.ok(calls.some((call) => call.args.join('\0').includes(`checkout\0--detach\0${item.sha}`)));
  const probe = path.join(item.root, 'namespace-probe');
  fs.writeFileSync(probe, 'namespace-bound\n', { mode: 0o600 });
  const finalKey = path.join(item.destinations.trustRoot, 'receipt-image-final-signing-key');
  run(SSH_KEYGEN, ['-Y', 'sign', '-f', finalKey, '-n', 'neryth-staging-image-provenance', probe]);
  const signature = `${probe}.sig`;
  const verify = spawnSync(SSH_KEYGEN, ['-Y', 'verify', '-f', path.join(item.destinations.trustRoot, 'allowed_signers'),
    '-I', 'neryth-staging-gate', '-n', 'neryth-staging-image-provenance', '-s', signature], {
    input: fs.readFileSync(probe), encoding: null, shell: false,
    env: { PATH: '/usr/bin:/bin', LANG: 'C', LC_ALL: 'C' },
  });
  assert.equal(verify.status, 0);
  const wrongNamespace = spawnSync(SSH_KEYGEN, ['-Y', 'verify', '-f', path.join(item.destinations.trustRoot, 'allowed_signers'),
    '-I', 'neryth-staging-gate', '-n', 'neryth-production-release-images', '-s', signature], {
    input: fs.readFileSync(probe), encoding: null, shell: false,
    env: { PATH: '/usr/bin:/bin', LANG: 'C', LC_ALL: 'C' },
  });
  assert.notEqual(wrongNamespace.status, 0);
  assert.equal(installer.verifyInstallation(item.sha, item.rollbackSha, dependencies).manifest.expectedSha, item.sha);
  assert.throws(() => installer.applyInstallation(item.values, dependencies), /destination already exists/);
});

test('apply rejects non-root and caller Node preload controls', () => {
  const item = fixture();
  assert.throws(() => installer.applyInstallation(item.values, { ...item.dependencies, getuid: () => 501 }),
    /effective uid 0/);
  const previous = process.env.NODE_OPTIONS;
  process.env.NODE_OPTIONS = '--require=/tmp/hostile.cjs';
  try {
    assert.throws(() => installer.applyInstallation(item.values, item.dependencies), /preload environment is forbidden/);
  } finally {
    if (previous === undefined) delete process.env.NODE_OPTIONS;
    else process.env.NODE_OPTIONS = previous;
  }
});

test('preflight rejects wrong SHA, dirty source and a tracked symlink or hardlink', () => {
  const wrong = fixture({ deferExport: true });
  assert.throws(() => installer.preflight({ ...wrong.exportValues, expectedSha: 'a'.repeat(40) }, wrong.dependencies),
    /HEAD differs/);

  const dirty = fixture({ deferExport: true });
  fs.writeFileSync(path.join(dirty.repo, 'untracked'), 'hostile');
  assert.throws(() => installer.preflight(dirty.exportValues, dirty.dependencies), /no tracked or untracked changes/);

  const linked = fixture({ deferExport: true });
  const first = path.join(linked.repo, 'README.md');
  const second = path.join(linked.repo, 'README-hardlink.md');
  fs.linkSync(first, second);
  run(GIT, ['add', '.'], linked.repo);
  run(GIT, ['commit', '-qm', 'hardlink'], linked.repo);
  linked.exportValues.expectedSha = run(GIT, ['rev-parse', 'HEAD'], linked.repo);
  assert.throws(() => installer.preflight(linked.exportValues, linked.dependencies), /hard link|tracked file is unsafe/);

  const symbolic = fixture({ deferExport: true });
  fs.symlinkSync('README.md', path.join(symbolic.repo, 'README-link.md'));
  run(GIT, ['add', '.'], symbolic.repo);
  run(GIT, ['commit', '-qm', 'symlink'], symbolic.repo);
  symbolic.exportValues.expectedSha = run(GIT, ['rev-parse', 'HEAD'], symbolic.repo);
  assert.throws(() => installer.preflight(symbolic.exportValues, symbolic.dependencies), /tracked file is unsafe/);
});

test('preflight rejects unsafe ancestors, source swaps and binary digest mismatch', () => {
  const unsafe = fixture({ deferExport: true });
  fs.chmodSync(unsafe.root, 0o777);
  assert.throws(() => installer.preflight(unsafe.exportValues, unsafe.dependencies), /permits untrusted replacement/);

  const swapped = fixture({ deferExport: true });
  const dependencies = {
    ...swapped.dependencies,
    hooks: { afterRepositoryPreflight: () => fs.writeFileSync(path.join(swapped.repo, 'swapped'), 'x') },
  };
  assert.throws(() => installer.preflight(swapped.exportValues, dependencies), /no tracked or untracked changes/);

  const mismatch = fixture();
  fs.appendFileSync(mismatch.values.dockerSource, 'tampered');
  assert.throws(() => installer.preflight(mismatch.values, mismatch.dependencies), /docker source binary digest is invalid/);

  const colimaMismatch = fixture();
  const hostileColimaSpecs = {
    ...colimaMismatch.dependencies.binarySpecs,
    colima: { ...colimaMismatch.dependencies.binarySpecs.colima, sha256: '0'.repeat(64) },
  };
  assert.throws(() => installer.preflight(colimaMismatch.values, {
    ...colimaMismatch.dependencies, binarySpecs: hostileColimaSpecs,
  }), /colima source binary digest is invalid/);
});

test('production Colima contract is exact and immutable', () => {
  assert.deepEqual(installer.DEFAULT_BINARY_SPECS.colima, {
    fixedSource: '/opt/homebrew/Cellar/colima/0.10.3/bin/colima',
    destinationName: 'colima-0.10.3',
    sha256: '55278419bd4288e4ab11eb30be13f5e655f3886c0979b68e435df910dbc9bbdf',
    allowedGroupWritableAncestor: '/opt/homebrew/Cellar',
  });
  assert.equal(installer.sha256(fs.readFileSync(COLIMA)), installer.DEFAULT_BINARY_SPECS.colima.sha256);
});

test('missing generator-required engine dependency fails closed', () => {
  const item = fixture({ omitRequired: 'staging-production-state-reconcile.cjs', deferExport: true });
  assert.throws(() => installer.preflight(item.exportValues, item.dependencies), /ENOENT|engine dependency/);

  const missingAiInstaller = fixture({ omitRequired: AI_EVAL_INSTALLER_SEED, deferExport: true });
  assert.throws(() => installer.preflight(missingAiInstaller.exportValues, missingAiInstaller.dependencies),
    /ENOENT|engine dependency/);
});

test('root preflight reads but never evaluates user-owned engine source', () => {
  const item = fixture();
  const marker = path.join(item.root, 'root-code-execution-marker');
  const generatorPath = path.join(item.repo, 'scripts', 'staging-gate-input-package.cjs');
  fs.writeFileSync(generatorPath,
    `'use strict';\nrequire('node:fs').writeFileSync(${JSON.stringify(marker)}, 'executed');\n`,
    { mode: 0o644 });
  const bindings = installer.deriveEngineAllowlist(item.repo, { sourceOwnerUid: UID });
  assert.equal(bindings.length, installer.ENGINE_ALLOWLIST.length);
  assert.equal(fs.existsSync(marker), false);
});

test('root Git calls suppress an executable fsmonitor configured by the repository owner', () => {
  const item = fixture({ deferExport: true });
  const marker = path.join(item.root, 'fsmonitor-code-execution-marker');
  const hostile = path.join(item.root, 'hostile-fsmonitor.sh');
  writeExecutable(hostile, Buffer.from(`#!/bin/sh\n/usr/bin/touch ${marker}\nexit 1\n`));
  run(GIT, ['config', 'core.fsmonitor', hostile], item.repo);
  const value = installer.preflight(item.exportValues, item.dependencies);
  assert.equal(value.repository.head, item.sha);
  assert.equal(fs.existsSync(marker), false);
});

test('root source cloning cannot execute a repository-owned pack-objects hook', () => {
  const item = fixture({ deferExport: true });
  const marker = path.join(item.root, 'pack-objects-code-execution-marker');
  const hostile = path.join(item.root, 'hostile-pack-objects.sh');
  writeExecutable(hostile, Buffer.from(`#!/bin/sh\n/usr/bin/touch ${marker}\nexit 91\n`));
  run(GIT, ['config', 'uploadpack.packObjectsHook', hostile], item.repo);
  installer.exportSourceHandoff({
    repo: item.repo, expectedSha: item.sha, rollbackSha: item.rollbackSha,
    handoffDir: item.handoffDir,
  }, item.exportDependencies);
  installer.applyInstallation(item.values, item.dependencies);
  assert.equal(fs.existsSync(marker), false);
  assert.deepEqual(installer.verifyInstallation(item.sha, item.rollbackSha, item.dependencies).source.head,
    item.sha);
});

test('partial key generation failure cleans only unpublished inode-owned trees', () => {
  const item = fixture();
  let keygenCount = 0;
  const dependencies = {
    ...item.dependencies,
    spawnSync: (binary, args, options) => {
      if (path.basename(binary) === 'ssh-keygen' && args.includes('-t')) {
        keygenCount += 1;
        if (keygenCount === 2) return { status: 1, signal: null, stdout: '', stderr: 'fixture failure' };
      }
      return spawnSync(binary, args, options);
    },
  };
  assert.throws(() => installer.applyInstallation(item.values, dependencies), /key generation failed closed/);
  assert.ok(Object.values(item.destinations).every((destination) => !fs.existsSync(destination)));
  assertNoUnpublished(item);
});

test('injected partial copy failure removes only the unpublished transaction', () => {
  const item = fixture();
  let copies = 0;
  const dependencies = {
    ...item.dependencies,
    copyBinding: (...args) => {
      const copied = installer.copyBinding(...args);
      copies += 1;
      if (copies === 2) throw new Error('injected partial copy failure');
      return copied;
    },
  };
  assert.throws(() => installer.applyInstallation(item.values, dependencies), /injected partial copy failure/);
  assert.ok(Object.values(item.destinations).every((destination) => !fs.existsSync(destination)));
  assertNoUnpublished(item);
});

test('preexisting destination is never overwritten and verify rejects manifest drift', () => {
  const item = fixture();
  fs.mkdirSync(item.destinations.engineRoot, { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(item.destinations.engineRoot, 'owned-by-caller'), 'preserve');
  assert.throws(() => installer.applyInstallation(item.values, item.dependencies), /destination already exists/);
  assert.equal(fs.readFileSync(path.join(item.destinations.engineRoot, 'owned-by-caller'), 'utf8'), 'preserve');

  const installed = fixture();
  installer.applyInstallation(installed.values, installed.dependencies);
  const allowed = path.join(installed.destinations.trustRoot, 'allowed_signers');
  fs.chmodSync(allowed, 0o644);
  fs.appendFileSync(allowed, 'hostile ssh-ed25519 AAAA\n');
  assert.throws(() => installer.verifyInstallation(installed.sha, installed.rollbackSha, installed.dependencies), /digest is invalid|size/);
});

test('verify rejects a coherent hostile omission from both engine manifest copies and the installed tree', () => {
  const item = fixture();
  installer.applyInstallation(item.values, item.dependencies);
  const engineManifestPath = path.join(item.destinations.engineRoot, 'host-installation.json');
  const trustManifestPath = path.join(item.destinations.trustRoot, 'host-installation.json');
  const manifest = JSON.parse(fs.readFileSync(engineManifestPath, 'utf8'));
  delete manifest.engineFiles[AI_EVAL_INSTALLER_SEED];
  fs.unlinkSync(path.join(item.destinations.engineRoot, AI_EVAL_INSTALLER_SEED));
  for (const manifestPath of [engineManifestPath, trustManifestPath]) {
    fs.chmodSync(manifestPath, 0o600);
    fs.writeFileSync(manifestPath, installer.canonicalBytes(manifest));
    fs.chmodSync(manifestPath, 0o444);
  }
  assert.throws(() => installer.verifyInstallation(item.sha, item.rollbackSha, item.dependencies),
    /installed engine manifest inventory differs/);
});

test('second and third root publication rename failures roll back only journal-bound trees', () => {
  for (const failureAt of [2, 3]) {
    const item = fixture();
    let renameCount = 0;
    const dependencies = {
      ...item.dependencies,
      renameSync: (source, destination) => {
        renameCount += 1;
        if (renameCount === failureAt) throw new Error(`injected rename failure ${failureAt}`);
        return fs.renameSync(source, destination);
      },
    };
    assert.throws(() => installer.applyInstallation(item.values, dependencies),
      new RegExp(`injected rename failure ${failureAt}`));
    assert.ok(Object.values(item.destinations).every((destination) => !fs.existsSync(destination)));
    assert.equal(fs.existsSync(item.journalPath), false);
    assertNoUnpublished(item);
  }
});

test('durable journal deterministically recovers a simulated crash after partial publication', () => {
  const item = fixture();
  const preflight = installer.preflight(item.values, item.dependencies);
  const prepared = installer.prepareInstallation(item.values, preflight, item.dependencies);
  assert.throws(() => installer.publishInstallation(prepared, {
    ...item.dependencies,
    hooks: {
      afterPublishRename: (role) => {
        if (role === 'source') throw new Error('simulated SIGKILL boundary');
      },
    },
  }), /simulated SIGKILL boundary/);
  assert.equal(fs.existsSync(item.journalPath), true);
  assert.equal(fs.existsSync(item.destinations.binRoot), true);
  assert.equal(fs.existsSync(item.destinations.sourceRoot), true);
  assert.equal(installer.recoverPublication(item.sha, item.rollbackSha, item.dependencies), true);
  assert.ok(Object.values(item.destinations).every((destination) => !fs.existsSync(destination)));
  assert.equal(fs.existsSync(item.journalPath), false);
  assertNoUnpublished(item);
});

test('a real SIGKILL after sensitive preparation recovers every journal-bound root and private key', async () => {
  const item = fixture();
  const marker = path.join(item.root, 'sensitive-preparation.ready');
  const runner = path.join(item.root, 'prepare-and-block.cjs');
  const payload = {
    installerPath: path.join(__dirname, 'staging-gate-host-installer.cjs'),
    values: item.values,
    binarySpecs: item.dependencies.binarySpecs,
    destinations: item.destinations,
    sourceOwnerUid: UID,
    outputUid: UID,
    journalPath: item.journalPath,
    marker,
  };
  fs.writeFileSync(runner, `'use strict';\n`
    + `const fs = require('node:fs');\n`
    + `const payload = ${JSON.stringify(payload)};\n`
    + `const installer = require(payload.installerPath);\n`
    + `const dependencies = {\n`
    + `  binarySpecs: payload.binarySpecs, destinations: payload.destinations,\n`
    + `  sourceOwnerUid: payload.sourceOwnerUid, outputUid: payload.outputUid,\n`
    + `  getuid: () => 0, journalPath: payload.journalPath,\n`
    + `  hooks: { afterSensitivePreparation() {\n`
    + `    fs.writeFileSync(payload.marker, 'ready\\n', { flag: 'wx', mode: 0o600 });\n`
    + `    setInterval(() => {}, 60_000);\n`
    + `    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);\n`
    + `  } },\n`
    + `};\n`
    + `const preflight = installer.preflight(payload.values, dependencies);\n`
    + `installer.prepareInstallation(payload.values, preflight, dependencies);\n`,
  { mode: 0o600 });
  const child = spawn(process.execPath, [runner], {
    cwd: __dirname,
    env: { PATH: '/usr/bin:/bin', LANG: 'C', LC_ALL: 'C' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  try {
    await waitForPath(marker);
    const journal = JSON.parse(fs.readFileSync(item.journalPath, 'utf8'));
    assert.equal(journal.phase, 'preparing');
    assert.ok(journal.entries.every((entry) => entry.binding?.root?.ino));
    const exited = new Promise((resolve) => child.once('exit', (code, signal) => resolve({ code, signal })));
    assert.equal(child.kill('SIGKILL'), true);
    assert.deepEqual(await exited, { code: null, signal: 'SIGKILL' });
    assert.equal(installer.recoverPublication(item.sha, item.rollbackSha, item.dependencies), true);
    assert.equal(fs.existsSync(item.journalPath), false);
    assert.ok(Object.values(item.destinations).every((destination) => !fs.existsSync(destination)));
    assertNoUnpublished(item);
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
  }
});

test('recovery infers a rename completed before journal update and resumes an interrupted bound-tree removal', () => {
  const renamed = fixture();
  const renamedPrepared = installer.prepareInstallation(renamed.values,
    installer.preflight(renamed.values, renamed.dependencies), renamed.dependencies);
  let renameCount = 0;
  assert.throws(() => installer.publishInstallation(renamedPrepared, {
    ...renamed.dependencies,
    renameSync: (source, destination) => {
      renameCount += 1;
      fs.renameSync(source, destination);
      if (renameCount === 2) throw new Error('simulated crash before journal update');
    },
  }), /simulated crash before journal update/);
  assert.equal(installer.recoverPublication(renamed.sha, renamed.rollbackSha, renamed.dependencies), true);
  assert.ok(Object.values(renamed.destinations).every((destination) => !fs.existsSync(destination)));

  const removing = fixture();
  const removingPrepared = installer.prepareInstallation(removing.values,
    installer.preflight(removing.values, removing.dependencies), removing.dependencies);
  const journal = JSON.parse(fs.readFileSync(removing.journalPath, 'utf8'));
  journal.phase = 'rollback';
  journal.removingRole = 'bin';
  fs.writeFileSync(removing.journalPath, installer.canonicalBytes(journal), { mode: 0o600 });
  const removedLeaf = fs.readdirSync(removingPrepared.groups.bin.temporary)
    .map((name) => path.join(removingPrepared.groups.bin.temporary, name))
    .find((file) => fs.lstatSync(file).isFile());
  fs.unlinkSync(removedLeaf);
  assert.equal(installer.recoverPublication(removing.sha, removing.rollbackSha, removing.dependencies), true);
  assert.ok(Object.values(removing.destinations).every((destination) => !fs.existsSync(destination)));
  assert.equal(fs.existsSync(removing.journalPath), false);
});

test('publication recovery fails closed for tampered, symlinked or hardlinked journals', () => {
  const tampered = fixture();
  installer.prepareInstallation(tampered.values,
    installer.preflight(tampered.values, tampered.dependencies), tampered.dependencies);
  const journal = JSON.parse(fs.readFileSync(tampered.journalPath, 'utf8'));
  journal.entries[0].temporary = path.join(tampered.root, 'attacker-selected-tree');
  fs.writeFileSync(tampered.journalPath, installer.canonicalBytes(journal), { mode: 0o600 });
  assert.throws(() => installer.recoverPublication(tampered.sha, tampered.rollbackSha, tampered.dependencies),
    /journal path binding differs/);

  const symlinked = fixture();
  installer.prepareInstallation(symlinked.values,
    installer.preflight(symlinked.values, symlinked.dependencies), symlinked.dependencies);
  const symlinkTarget = `${symlinked.journalPath}.real`;
  fs.renameSync(symlinked.journalPath, symlinkTarget);
  fs.symlinkSync(symlinkTarget, symlinked.journalPath);
  assert.throws(() => installer.recoverPublication(symlinked.sha, symlinked.rollbackSha, symlinked.dependencies),
    /regular file|symlink/);

  const hardlinked = fixture();
  installer.prepareInstallation(hardlinked.values,
    installer.preflight(hardlinked.values, hardlinked.dependencies), hardlinked.dependencies);
  fs.linkSync(hardlinked.journalPath, `${hardlinked.journalPath}.hardlink`);
  assert.throws(() => installer.recoverPublication(hardlinked.sha, hardlinked.rollbackSha, hardlinked.dependencies),
    /exactly one hard link/);
});

test('publication recovery refuses a replacement tree with the wrong inode', () => {
  const item = fixture();
  const prepared = installer.prepareInstallation(item.values,
    installer.preflight(item.values, item.dependencies), item.dependencies);
  const original = `${prepared.groups.bin.temporary}.original`;
  fs.renameSync(prepared.groups.bin.temporary, original);
  fs.cpSync(original, prepared.groups.bin.temporary, { recursive: true, preserveTimestamps: true });
  assert.throws(() => installer.recoverPublication(item.sha, item.rollbackSha, item.dependencies),
    /inode or content binding differs/);
  assert.equal(fs.existsSync(original), true);
});

test('publication rollback revalidates file bytes and metadata immediately before unlink', () => {
  const item = fixture();
  let renameCount = 0;
  let mutated = false;
  const dependencies = {
    ...item.dependencies,
    renameSync(source, destination) {
      renameCount += 1;
      if (renameCount === 2) throw new Error('force rollback before file reattestation');
      return fs.renameSync(source, destination);
    },
    hooks: {
      beforeRemoveBoundEntry(file) {
        if (mutated || !fs.lstatSync(file).isFile()) return;
        const originalMode = fs.lstatSync(file).mode & 0o7777;
        const bytes = fs.readFileSync(file);
        fs.chmodSync(file, 0o600);
        const replacement = Buffer.from(bytes);
        replacement[0] ^= 0x01;
        fs.writeFileSync(file, replacement, { flag: 'r+' });
        fs.chmodSync(file, originalMode);
        mutated = true;
      },
    },
  };
  assert.throws(() => installer.applyInstallation(item.values, dependencies),
    /publication rollback failed closed: publication rollback file (?:digest|metadata)/);
  assert.equal(mutated, true);
  assert.equal(fs.existsSync(item.journalPath), true);
});

test('root apply never opens the user repository and exported source remains immutable after repository mutation', () => {
  const item = fixture();
  fs.writeFileSync(path.join(item.repo, 'post-export-user-mutation'), 'must-never-enter-root-output');
  const calls = [];
  const dependencies = {
    ...item.dependencies,
    spawnSync(binary, args, options) {
      calls.push({ binary, args: [...args] });
      return spawnSync(binary, args, options);
    },
  };
  installer.applyInstallation(item.values, dependencies);
  assert.ok(calls.every((call) => !call.args.includes(item.repo)
    && !call.args.includes('--local') && !call.args.includes('--shared')));
  assert.equal(fs.existsSync(path.join(item.destinations.sourceRoot, 'post-export-user-mutation')), false);
});

test('root handoff rejects same-inode mutation, symlink, hardlink, path swap and candidate rollback swap', () => {
  const sameInode = fixture();
  const candidate = path.join(sameInode.handoffDir, 'candidate.bundle');
  const descriptor = fs.openSync(candidate, 'r+');
  const byte = Buffer.alloc(1);
  fs.readSync(descriptor, byte, 0, 1, 0);
  byte[0] ^= 0x01;
  fs.writeSync(descriptor, byte, 0, 1, 0);
  fs.closeSync(descriptor);
  assert.throws(() => installer.preflight(sameInode.values, sameInode.dependencies),
    /candidate bundle (?:digest is invalid|changed while it was read)/);

  const symlinked = fixture();
  const symlinkCandidate = path.join(symlinked.handoffDir, 'candidate.bundle');
  fs.renameSync(symlinkCandidate, `${symlinkCandidate}.real`);
  fs.symlinkSync(`${symlinkCandidate}.real`, symlinkCandidate);
  assert.throws(() => installer.preflight(symlinked.values, symlinked.dependencies), /regular file|symlink/);

  const hardlinked = fixture();
  fs.linkSync(path.join(hardlinked.handoffDir, 'candidate.bundle'),
    path.join(hardlinked.handoffDir, 'candidate.bundle.link'));
  assert.throws(() => installer.preflight(hardlinked.values, hardlinked.dependencies), /exactly one hard link/);

  const swapped = fixture();
  const swappedCandidate = path.join(swapped.handoffDir, 'candidate.bundle');
  const replacement = `${swappedCandidate}.replacement`;
  fs.copyFileSync(swappedCandidate, replacement, fs.constants.COPYFILE_EXCL);
  fs.chmodSync(replacement, 0o600);
  fs.renameSync(replacement, swappedCandidate);
  assert.throws(() => installer.preflight(swapped.values, swapped.dependencies), /candidate bundle metadata|digest/);

  const roleSwap = fixture();
  const roleCandidate = path.join(roleSwap.handoffDir, 'candidate.bundle');
  const roleRollback = path.join(roleSwap.handoffDir, 'rollback.bundle');
  const temporary = path.join(roleSwap.handoffDir, 'swap.tmp');
  fs.renameSync(roleCandidate, temporary);
  fs.renameSync(roleRollback, roleCandidate);
  fs.renameSync(temporary, roleRollback);
  assert.throws(() => installer.preflight(roleSwap.values, roleSwap.dependencies), /candidate bundle digest is invalid/);
});

test('verify binds candidate and rollback sources to distinct exact SHAs', () => {
  const item = fixture();
  const result = installer.applyInstallation(item.values, item.dependencies);
  assert.equal(result.source.head, item.sha);
  assert.equal(result.rollbackSource.head, item.rollbackSha);
  assert.equal(run(GIT, ['rev-parse', 'HEAD'], item.destinations.sourceRoot), item.sha);
  assert.equal(run(GIT, ['rev-parse', 'HEAD'], item.destinations.rollbackSourceRoot), item.rollbackSha);
  assert.throws(() => installer.verifyInstallation(item.sha, 'a'.repeat(40), item.dependencies),
    /destination or source identity differs/);
});
