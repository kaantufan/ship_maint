#!/usr/bin/env node
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const test = require('node:test');
const installer = require('./ai-eval-host-installer-v1.cjs');

const FALLBACK_GIT = '/Users/kaantufan/.cache/codex-runtimes/codex-primary-runtime/dependencies/bin/fallback/git';
const DARWIN_CLANG = '/usr/bin/clang';
const GIT = [FALLBACK_GIT, '/usr/bin/git'].find((candidate) => {
  try { fs.accessSync(candidate, fs.constants.X_OK); return true; } catch { return false; }
});
assert.ok(GIT, 'a non-interactive Git executable is required for the installer fixture');
const UID = process.getuid();
const DOCKER_ENDPOINT = 'unix:///private/var/lib/neryth-ai-eval/.colima/neryth-staging/docker.sock';
function dockerAuthority(overrides = {}) {
  return {
    transport: 'dedicated-colima-service-v1', serviceUser: '_neryth_ai_eval', serviceUid: 499,
    serviceGroup: '_neryth_ai_eval', serviceGid: 498,
    context: 'colima-neryth-staging', profile: 'neryth-staging', endpoint: DOCKER_ENDPOINT,
    daemon: {
      id: 'fixture-daemon', name: 'colima-neryth-staging', serverVersion: '29.6.1',
      osType: 'linux', architecture: 'arm64', operatingSystem: 'Colima',
      dockerRootDir: '/var/lib/docker', driver: 'overlay2', securityOptionsSha256: 'c'.repeat(64),
    }, ...overrides,
  };
}
function run(binary, args, cwd) {
  const result = spawnSync(binary, args, { cwd, encoding: 'utf8', shell: false,
    env: { PATH: '/usr/bin:/bin', LANG: 'C', LC_ALL: 'C', HOME: os.homedir(), DEVELOPER_DIR: '/Library/Developer/CommandLineTools' } });
  assert.equal(result.status, 0, result.stderr); return result.stdout.trim();
}
function write(file, bytes, mode = 0o600) { fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 }); fs.writeFileSync(file, bytes, { flag: 'wx', mode }); }
function fixtureCompiler(root) {
  if (process.platform === 'darwin' && fs.existsSync(DARWIN_CLANG)) return DARWIN_CLANG;
  const compiler = path.join(root, 'fixture-clang');
  write(compiler, Buffer.from(`#!/bin/sh
set -eu
output=''
while [ "$#" -gt 0 ]; do
  if [ "$1" = '-o' ]; then
    shift
    output="$1"
  fi
  shift
done
[ -n "$output" ]
umask 077
printf '\\317\\372\\355\\376\\014\\000\\000\\001\\000\\000\\000\\000\\000\\000\\000\\000' > "$output"
`), 0o500);
  return compiler;
}
function fixture(options = {}) {
  const root = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'neryth-ai-installer-')); fs.chmodSync(root, 0o700);
  const compiler = fixtureCompiler(root);
  const repo = path.join(root, 'repo'); fs.mkdirSync(repo, { mode: 0o700 }); run(GIT, ['init', '-q'], repo);
  run(GIT, ['config', 'user.name', 'Neryth Test'], repo); run(GIT, ['config', 'user.email', 'test@example.invalid'], repo);
  write(path.join(repo, installer.SOURCE_FILES.controller), Buffer.from("'use strict';\n"));
  const wrapper = `#include <unistd.h>\nint main(void){return 0;}\n`; write(path.join(repo, installer.SOURCE_FILES.wrapper), Buffer.from(wrapper));
  run(GIT, ['add', '.'], repo); run(GIT, ['commit', '-qm', 'candidate'], repo); const sha = run(GIT, ['rev-parse', 'HEAD'], repo);
  const policies = path.join(root, 'policies'); fs.mkdirSync(policies, { mode: 0o700 });
  write(path.join(policies, 'allowed_signers'), Buffer.from('neryth-ai-quality-release ssh-ed25519 AAAATEST\n'));
  write(path.join(policies, 'egress-policy.json'), Buffer.from(`${JSON.stringify({ schemaVersion: 1,
    scope: 'neryth-ai-eval-egress-v1', allowedAuthority: 'api.openai.com:443', egressNetwork: 'neryth-ai-eval-egress-v1',
    egressNetworkId: 'a'.repeat(64), proxySourceSha256: 'b'.repeat(64) })}\n`));
  write(path.join(policies, 'docker-authority.json'), Buffer.from(`${JSON.stringify({ schemaVersion: 1,
    scope: 'neryth-ai-eval-docker-authority-v1', dockerPath: '/opt/neryth/bin/docker-29.6.1', dockerSha256: installer.PROD.dockerSha256,
    clientVersion: '29.6.1', context: 'colima-neryth-staging', profile: 'neryth-staging', runnerPlatform: 'linux/arm64',
    authority: dockerAuthority(options.authority) })}\n`));
  const packageRoot = path.join(root, 'handoff');
  const common = { expectedSha: sha, repo, output: packageRoot, allowedSigners: path.join(policies, 'allowed_signers'),
    egressPolicy: path.join(policies, 'egress-policy.json'), dockerAuthority: path.join(policies, 'docker-authority.json') };
  const authority = dockerAuthority(options.authority);
  const serviceIdentity = { serviceUser: '_neryth_ai_eval', serviceUid: authority.serviceUid,
    serviceGroup: '_neryth_ai_eval', serviceGid: authority.serviceGid, primaryGroupId: authority.serviceGid,
    userShell: '/usr/bin/false', home: '/private/var/lib/neryth-ai-eval',
    uidOwners: ['_neryth_ai_eval'], gidOwners: ['_neryth_ai_eval'], supplementaryGroups: [],
    ...(options.serviceIdentity || {}) };
  const serviceHomeStat = { isDirectory: true, isSymbolicLink: false,
    uid: authority.serviceUid, gid: authority.serviceGid, mode: 0o40700, dev: 1, ino: 2,
    ...(options.serviceHomeStat || {}) };
  installer.planPackage(common, { sourceGit: GIT, production: false, serviceIdentity, serviceHomeStat });
  const install = path.join(root, 'install');
  const destinations = { sourceRoot: repo, installer: __filename, node: process.execPath, git: GIT, compiler,
    wrapper: path.join(install, 'opt/neryth/bin/neryth-ai-eval-release-v1'), controller: path.join(install, 'opt/neryth/libexec/neryth-ai-eval-release-v1.cjs'),
    trustRoot: path.join(install, 'private/etc/neryth/ai-quality'), releaseRoot: path.join(install, 'opt/neryth/ai-eval/releases'),
    dockerConfigRoot: path.join(install, 'private/etc/neryth/ai-quality/docker-config'),
    journal: path.join(install, 'private/var/db/neryth-ai-eval-host-installer-v1.json') };
  for (const directory of [path.dirname(destinations.wrapper), path.dirname(destinations.controller), destinations.trustRoot,
    destinations.releaseRoot, path.dirname(destinations.journal)]) fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const dependencies = { production: false, rootUid: UID, destinations, git: GIT, compiler,
    serviceIdentity, serviceHomeStat };
  return { root, repo, sha, packageRoot, common, dependencies, destinations, compiler };
}

test('plan emits an external owner-only exact-source handoff and rejects source dirt', () => {
  const item = fixture(); const manifest = installer.bindPackage(item.packageRoot).manifest;
  assert.equal(manifest.expectedSha, item.sha); assert.deepEqual(Object.keys(manifest.files).sort(),
    ['allowed_signers', 'controller', 'docker-authority.json', 'egress-policy.json', 'wrapper']);
  assert.equal(fs.statSync(item.packageRoot).mode & 0o7777, 0o700);
  fs.writeFileSync(path.join(item.repo, 'untracked.js'), 'attack');
  assert.throws(() => installer.planPackage({ ...item.common, output: path.join(item.root, 'second') }, { sourceGit: GIT }), /dirty or has untracked/);
});

test('Docker authority policy rejects every partial or extra nested field and wrong service transport value', () => {
  const item = fixture(); const valid = installer.bindPackage(item.packageRoot).files;
  const validate = (mutate) => {
    const policy = JSON.parse(valid['docker-authority.json'].bytes);
    mutate(policy.authority);
    installer.validatePolicyFiles({ ...valid,
      'docker-authority.json': { bytes: Buffer.from(`${JSON.stringify(policy)}\n`) } });
  };
  for (const key of ['transport', 'serviceUser', 'serviceUid', 'serviceGroup', 'serviceGid',
    'context', 'profile', 'endpoint', 'daemon']) {
    assert.throws(() => validate(authority => { delete authority[key]; }), /Docker authority/u, key);
  }
  for (const key of ['id', 'name', 'serverVersion', 'osType', 'architecture', 'operatingSystem',
    'dockerRootDir', 'driver', 'securityOptionsSha256']) {
    assert.throws(() => validate(authority => { delete authority.daemon[key]; }), /Docker authority/u, key);
  }
  for (const mutate of [
    authority => { authority.extra = true; },
    authority => { authority.daemon.extra = true; },
    authority => { authority.transport = 'user-colima'; },
    authority => { authority.serviceUser = 'operator'; },
    authority => { authority.serviceUid = 0; },
    authority => { authority.serviceUid = 500; },
    authority => { authority.serviceUid = '499'; },
    authority => { authority.serviceGroup = 'staff'; },
    authority => { authority.serviceGid = 0; },
    authority => { authority.serviceGid = 500; },
    authority => { authority.serviceGid = '20'; },
    authority => { authority.endpoint = 'unix:///Users/operator/.colima/neryth-staging/docker.sock'; },
    authority => { authority.endpoint = 'unix:///private/var/lib/neryth-ai-eval/.colima/default/docker.sock'; },
    authority => { authority.daemon.id = 1; },
    authority => { authority.daemon.osType = 'windows'; },
    authority => { authority.daemon.architecture = 'amd64'; },
    authority => { authority.daemon.dockerRootDir = 'var/lib/docker'; },
    authority => { authority.daemon.securityOptionsSha256 = 'bad'; },
  ]) assert.throws(() => validate(mutate), /Docker authority/u);
});

test('apply rejects dedicated service UID, interactive shell, or home drift before publication', () => {
  for (const [field, value] of [['serviceUid', 498], ['userShell', '/bin/zsh'], ['home', '/Users/operator']]) {
    const item = fixture();
    item.dependencies.serviceIdentity = { ...item.dependencies.serviceIdentity, [field]: value };
    assert.throws(() => installer.applyPackage({ expectedSha: item.sha, packageRoot: item.packageRoot }, item.dependencies),
      /dedicated Docker service identity differs from policy/u, field);
    assert.equal(fs.existsSync(item.destinations.wrapper), false, field);
  }
  for (const serviceHomeStat of [
    { isDirectory: true, isSymbolicLink: false,
      uid: 501, gid: 498, mode: 0o40700, dev: 1, ino: 2 },
    { isDirectory: true, isSymbolicLink: false,
      uid: 499, gid: 498, mode: 0o40755, dev: 1, ino: 2 },
  ]) {
    const item = fixture();
    item.dependencies.serviceHomeStat = serviceHomeStat;
    assert.throws(() => installer.applyPackage({ expectedSha: item.sha,
      packageRoot: item.packageRoot }, item.dependencies), /service home authority/u);
    assert.equal(fs.existsSync(item.destinations.wrapper), false);
  }
});

test('plan and apply reject duplicate directory identities, shared staff GID, or supplementary membership', () => {
  for (const serviceIdentity of [
    { uidOwners: ['_neryth_ai_eval', 'duplicate-user'] },
    { gidOwners: ['_neryth_ai_eval', 'duplicate-group'] },
    { supplementaryGroups: ['staff'] },
  ]) {
    assert.throws(() => fixture({ serviceIdentity }), /unique|supplementary/u);
  }
  assert.throws(() => fixture({ authority: { serviceGid: 20 }, serviceIdentity: {
    serviceGid: 20, primaryGroupId: 20, gidOwners: ['_neryth_ai_eval', 'staff'],
  }, serviceHomeStat: { gid: 20 } }), /unique|shared/u);

  const apply = fixture();
  apply.dependencies.serviceIdentity = { ...apply.dependencies.serviceIdentity,
    supplementaryGroups: ['staff'] };
  assert.throws(() => installer.applyPackage({ expectedSha: apply.sha,
    packageRoot: apply.packageRoot }, apply.dependencies), /supplementary/u);
  assert.equal(fs.existsSync(apply.destinations.wrapper), false);
});

test('directory readback includes nested-group membership in the zero-supplementary proof', {
  skip: process.platform !== 'darwin' && 'dscl authority exists only on the Darwin installation host',
}, () => {
  const calls = [];
  const generatedUser = '11111111-1111-1111-1111-111111111111';
  const generatedGroup = '22222222-2222-2222-2222-222222222222';
  const spawn = (binary, args) => {
    assert.equal(binary, '/usr/bin/dscl');
    calls.push(args);
    const command = args.join(' ');
    let stdout = '';
    if (command.includes('-read /Users/_neryth_ai_eval')) stdout = [
      'UniqueID: 499', 'PrimaryGroupID: 498', 'UserShell: /usr/bin/false',
      'NFSHomeDirectory: /private/var/lib/neryth-ai-eval', `GeneratedUID: ${generatedUser}`,
    ].join('\n').concat('\n');
    else if (command.includes('-read /Groups/_neryth_ai_eval')) {
      stdout = `PrimaryGroupID: 498\nGeneratedUID: ${generatedGroup}\n`;
    } else if (command.includes('-search /Users UniqueID 499')) stdout = '_neryth_ai_eval 499\n';
    else if (command.includes('-search /Groups PrimaryGroupID 498')) stdout = '_neryth_ai_eval 498\n';
    else if (command.includes(`-search /Groups NestedGroups ${generatedGroup}`)) {
      stdout = `staff ${generatedGroup}\n`;
    }
    return { status: 0, stdout, stderr: '' };
  };
  assert.deepEqual(installer.readServiceIdentity({ spawnSync: spawn }).supplementaryGroups, ['staff']);
  assert.equal(calls.some(args => args.includes('NestedGroups') && args.includes(generatedGroup)), true);
});

test('apply compiles a thin Darwin arm64 wrapper, verifies, and rollback removes only receipt-bound files', () => {
  const item = fixture(); const unrelated = path.join(item.destinations.trustRoot, 'unrelated'); write(unrelated, Buffer.from('keep'));
  const compilerArgv = [];
  item.dependencies.spawnSync = (binary, args, options) => {
    if (binary === item.compiler) compilerArgv.push(...args);
    return spawnSync(binary, args, options);
  };
  const receipt = installer.applyPackage({ expectedSha: item.sha, packageRoot: item.packageRoot }, item.dependencies);
  assert.equal(receipt.expectedSha, item.sha); assert.equal(installer.verifyInstall(item.sha, item.dependencies).expectedSha, item.sha);
  const target = installer.paths(item.dependencies, item.sha);
  assert.deepEqual(JSON.parse(fs.readFileSync(target.dockerClientConfig)), {
    auths: {}, currentContext: installer.DOCKER_CONTEXT,
  });
  assert.equal(JSON.parse(fs.readFileSync(target.dockerContextMetadata)).Endpoints.docker.Host, DOCKER_ENDPOINT);
  assert.equal(path.basename(path.dirname(target.dockerContextMetadata)), installer.DOCKER_CONTEXT_STORE_ID);
  assert.equal(fs.statSync(target.dockerClientConfig).mode & 0o7777, 0o444);
  assert.equal(fs.statSync(target.dockerContextMetadata).mode & 0o7777, 0o444);
  assert.equal(fs.statSync(target.dockerConfigRoot).mode & 0o7777, 0o755);
  const buildReceipt = JSON.parse(fs.readFileSync(target.buildReceipt));
  assert.deepEqual({ serviceUser: buildReceipt.serviceUser, serviceUid: buildReceipt.serviceUid,
    serviceGroup: buildReceipt.serviceGroup, serviceGid: buildReceipt.serviceGid,
    serviceUidUnique: buildReceipt.serviceUidUnique, serviceGidUnique: buildReceipt.serviceGidUnique,
    supplementaryGroupCount: buildReceipt.supplementaryGroupCount }, {
    serviceUser: '_neryth_ai_eval', serviceUid: 499, serviceGroup: '_neryth_ai_eval', serviceGid: 498,
    serviceUidUnique: true, serviceGidUnique: true, supplementaryGroupCount: 0,
  });
  assert.ok(compilerArgv.includes('-DNERYTH_AI_EVAL_SERVICE_UID=499'));
  assert.ok(compilerArgv.includes('-DNERYTH_AI_EVAL_SERVICE_GID=498'));
  const wrapper = fs.readFileSync(item.destinations.wrapper); assert.equal(wrapper.readUInt32LE(0), 0xfeedfacf); assert.equal(wrapper.readUInt32LE(4), 0x0100000c);
  assert.equal(installer.rollbackInstall(item.sha, item.dependencies), true); assert.equal(fs.readFileSync(unrelated, 'utf8'), 'keep');
  assert.equal(fs.existsSync(item.destinations.wrapper), false); assert.equal(fs.existsSync(target.dockerConfigRoot), false);
});

test('create-if-absent refuses overwrite before publication and package poison fails closed', () => {
  const existing = fixture(); write(existing.destinations.wrapper, Buffer.from('owner-existing'), 0o555);
  assert.throws(() => installer.applyPackage({ expectedSha: existing.sha, packageRoot: existing.packageRoot }, existing.dependencies), /refusing to overwrite/);
  assert.equal(fs.readFileSync(existing.destinations.wrapper, 'utf8'), 'owner-existing');
  const poisoned = fixture(); fs.appendFileSync(path.join(poisoned.packageRoot, 'run-ai-eval-release.cjs'), 'attack');
  assert.throws(() => installer.applyPackage({ expectedSha: poisoned.sha, packageRoot: poisoned.packageRoot }, poisoned.dependencies), /bytes differ/);
  assert.equal(fs.existsSync(poisoned.destinations.wrapper), false);
  const preexistingConfig = fixture(); fs.mkdirSync(preexistingConfig.destinations.dockerConfigRoot, { mode: 0o700 });
  assert.throws(() => installer.applyPackage({ expectedSha: preexistingConfig.sha,
    packageRoot: preexistingConfig.packageRoot }, preexistingConfig.dependencies), /Docker config directory already exists/);
});

test('verify rejects missing or same-byte inode-swapped Docker context authority artifacts', () => {
  const missing = fixture(); installer.applyPackage({ expectedSha: missing.sha,
    packageRoot: missing.packageRoot }, missing.dependencies);
  const missingTarget = installer.paths(missing.dependencies, missing.sha);
  fs.unlinkSync(missingTarget.dockerContextMetadata);
  assert.throws(() => installer.verifyInstall(missing.sha, missing.dependencies), /ENOENT/);

  const swapped = fixture(); installer.applyPackage({ expectedSha: swapped.sha,
    packageRoot: swapped.packageRoot }, swapped.dependencies);
  const swappedTarget = installer.paths(swapped.dependencies, swapped.sha);
  const original = `${swappedTarget.dockerClientConfig}.original`;
  fs.renameSync(swappedTarget.dockerClientConfig, original);
  fs.writeFileSync(swappedTarget.dockerClientConfig, fs.readFileSync(original), { flag: 'wx', mode: 0o444 });
  fs.chmodSync(swappedTarget.dockerClientConfig, 0o444);
  assert.throws(() => installer.verifyInstall(swapped.sha, swapped.dependencies), /installed target binding differs/);
});

test('verify rejects controller receipt uniqueness or supplementary-group drift', () => {
  for (const [field, value] of [['serviceUidUnique', false], ['serviceGidUnique', false],
    ['supplementaryGroupCount', 1]]) {
    const item = fixture();
    installer.applyPackage({ expectedSha: item.sha, packageRoot: item.packageRoot }, item.dependencies);
    const buildReceipt = installer.paths(item.dependencies, item.sha).buildReceipt;
    const hostile = JSON.parse(fs.readFileSync(buildReceipt));
    hostile[field] = value;
    fs.writeFileSync(buildReceipt, `${JSON.stringify(hostile, null, 2)}\n`);
    assert.throws(() => installer.verifyInstall(item.sha, item.dependencies),
      /controller build receipt dedicated identity/u, field);
  }
});

test('trusted-source mismatch and symlink or hardlink handoff substitutions are rejected', () => {
  const mismatch = fixture(); fs.appendFileSync(path.join(mismatch.repo, installer.SOURCE_FILES.controller), 'changed');
  run(GIT, ['add', '.'], mismatch.repo); run(GIT, ['commit', '-qm', 'different'], mismatch.repo);
  assert.throws(() => installer.applyPackage({ expectedSha: mismatch.sha, packageRoot: mismatch.packageRoot }, mismatch.dependencies), /HEAD differs/);
  const symbolic = fixture(); const source = path.join(symbolic.packageRoot, 'allowed_signers'); fs.renameSync(source, `${source}.real`); fs.symlinkSync(`${source}.real`, source);
  assert.throws(() => installer.bindPackage(symbolic.packageRoot), /ELOOP|symbolic link/);
  const linked = fixture(); fs.linkSync(path.join(linked.packageRoot, 'egress-policy.json'), path.join(linked.packageRoot, 'extra-link'));
  assert.throws(() => installer.bindPackage(linked.packageRoot), /metadata is unsafe/);
});

test('pending journal recovery removes exact owned publication and rejects tampered targets', () => {
  const item = fixture(); const target = installer.paths(item.dependencies, item.sha); const owned = path.join(item.destinations.trustRoot, 'partial'); write(owned, Buffer.from('owned'));
  const stat = fs.lstatSync(owned); const journal = { schemaVersion: 1, scope: 'neryth-ai-eval-host-install-v1', phase: 'publishing', expectedSha: item.sha,
    created: [{ path: owned, dev: stat.dev, ino: stat.ino, mode: stat.mode & 0o7777, sha256: installer.sha256(fs.readFileSync(owned)) }], directories: [], compilerTemporary: null };
  write(target.journal, Buffer.from(`${JSON.stringify(journal, null, 2)}\n`)); assert.equal(installer.recoverJournal(item.dependencies), true); assert.equal(fs.existsSync(owned), false);
  const hostile = fixture(); const hostileTarget = installer.paths(hostile.dependencies, hostile.sha); const victim = path.join(hostile.destinations.trustRoot, 'partial'); write(victim, Buffer.from('owned'));
  const before = fs.lstatSync(victim); const hostileJournal = { ...journal, expectedSha: hostile.sha,
    created: [{ path: victim, dev: before.dev, ino: before.ino, mode: before.mode & 0o7777, sha256: installer.sha256(fs.readFileSync(victim)) }], directories: [] };
  write(hostileTarget.journal, Buffer.from(`${JSON.stringify(hostileJournal, null, 2)}\n`)); fs.appendFileSync(victim, 'tamper');
  assert.throws(() => installer.recoverJournal(hostile.dependencies), /binding differs/); assert.equal(fs.existsSync(victim), true);
});

test('a SIGKILL during publication leaves a durable journal and the next run drains exact owned bytes', () => {
  const item = fixture(); const payload = path.join(item.root, 'crash.json');
  fs.writeFileSync(payload, JSON.stringify({ sha: item.sha, packageRoot: item.packageRoot, dependencies: item.dependencies }));
  const source = `const fs=require('node:fs');const i=require(${JSON.stringify(path.join(__dirname, 'ai-eval-host-installer-v1.cjs'))});`
    + `const p=JSON.parse(fs.readFileSync(${JSON.stringify(payload)},'utf8'));let n=0;p.dependencies.afterPublish=()=>{if(++n===2)process.kill(process.pid,'SIGKILL')};`
    + `i.applyPackage({expectedSha:p.sha,packageRoot:p.packageRoot},p.dependencies);`;
  const result = spawnSync(process.execPath, ['-e', source], { encoding: 'utf8', shell: false });
  assert.equal(result.signal, 'SIGKILL'); assert.equal(fs.existsSync(item.destinations.journal), true);
  assert.equal(installer.recoverJournal(item.dependencies), true);
  assert.equal(fs.existsSync(item.destinations.controller), false); assert.equal(fs.existsSync(item.destinations.wrapper), false);
  assert.equal(fs.existsSync(item.destinations.journal), false);
});

test('a SIGKILL after compiler output is journaled and drains the unpublished binary', () => {
  const item = fixture(); const payload = path.join(item.root, 'compiler-crash.json');
  fs.writeFileSync(payload, JSON.stringify({ sha: item.sha, packageRoot: item.packageRoot,
    dependencies: item.dependencies }));
  const source = `const fs=require('node:fs');const i=require(${JSON.stringify(path.join(__dirname, 'ai-eval-host-installer-v1.cjs'))});`
    + `const p=JSON.parse(fs.readFileSync(${JSON.stringify(payload)},'utf8'));`
    + `p.dependencies.afterCompilerOutput=()=>process.kill(process.pid,'SIGKILL');`
    + `i.applyPackage({expectedSha:p.sha,packageRoot:p.packageRoot},p.dependencies);`;
  const result = spawnSync(process.execPath, ['-e', source], { encoding: 'utf8', shell: false });
  const target = installer.paths(item.dependencies, item.sha);
  assert.equal(result.signal, 'SIGKILL');
  assert.equal(fs.existsSync(path.join(target.release, '.wrapper-unpublished')), true);
  assert.equal(installer.recoverJournal(item.dependencies), true);
  assert.equal(fs.existsSync(path.join(target.release, '.wrapper-unpublished')), false);
  assert.equal(fs.existsSync(target.journal), false);
});

test('real SIGKILL after every destructive rollback step is crash-resumable and idempotent', () => {
  const probe = fixture(); const probeReceipt = installer.applyPackage({ expectedSha: probe.sha,
    packageRoot: probe.packageRoot }, probe.dependencies);
  const destructiveSteps = probeReceipt.files.length + 1 + probeReceipt.directories.length + 1;
  installer.rollbackInstall(probe.sha, probe.dependencies);
  for (let killAt = 1; killAt <= destructiveSteps; killAt += 1) {
    const item = fixture(); const receipt = installer.applyPackage({ expectedSha: item.sha,
      packageRoot: item.packageRoot }, item.dependencies);
    const target = installer.paths(item.dependencies, item.sha);
    const unrelated = path.join(item.destinations.trustRoot, 'rollback-unrelated');
    write(unrelated, Buffer.from('preserve'));
    const payload = path.join(item.root, 'rollback-crash.json');
    fs.writeFileSync(payload, JSON.stringify({ sha: item.sha, dependencies: item.dependencies, killAt }));
    const source = `const fs=require('node:fs');const i=require(${JSON.stringify(path.join(__dirname, 'ai-eval-host-installer-v1.cjs'))});`
      + `const p=JSON.parse(fs.readFileSync(${JSON.stringify(payload)},'utf8'));let n=0;`
      + `p.dependencies.afterRollbackDestructiveStep=()=>{if(++n===p.killAt)process.kill(process.pid,'SIGKILL')};`
      + `i.rollbackInstall(p.sha,p.dependencies);`;
    const result = spawnSync(process.execPath, ['-e', source], { encoding: 'utf8', shell: false });
    assert.equal(result.signal, 'SIGKILL', `rollback step ${killAt}`);
    installer.rollbackInstall(item.sha, item.dependencies);
    assert.equal(installer.rollbackInstall(item.sha, item.dependencies), false, `idempotent step ${killAt}`);
    assert.ok(receipt.files.every(record => !fs.existsSync(record.path)), `file step ${killAt}`);
    assert.ok(receipt.directories.every(record => !fs.existsSync(record.path)), `directory step ${killAt}`);
    assert.equal(fs.existsSync(target.receipt), false); assert.equal(fs.existsSync(target.journal), false);
    assert.equal(fs.readFileSync(unrelated, 'utf8'), 'preserve');
  }
});

test('rollback recovery rejects an attacker-selected journal path before deleting any byte', () => {
  const item = fixture(); const receipt = installer.applyPackage({ expectedSha: item.sha,
    packageRoot: item.packageRoot }, item.dependencies);
  const target = installer.paths(item.dependencies, item.sha);
  assert.throws(() => installer.rollbackInstall(item.sha, {
    ...item.dependencies, beforeRollbackDestructiveStep: () => { throw new Error('stop before delete'); },
  }), /stop before delete/);
  const journal = JSON.parse(fs.readFileSync(target.journal));
  const original = receipt.files[0]; const hostile = path.join(item.destinations.trustRoot, 'hostile-selected');
  fs.copyFileSync(original.path, hostile); fs.chmodSync(hostile, original.mode);
  journal.activeReceipt.files[0].path = hostile;
  fs.writeFileSync(target.journal, `${JSON.stringify(journal, null, 2)}\n`);
  assert.throws(() => installer.recoverJournal(item.dependencies), /rollback journal|file inventory/u);
  assert.equal(fs.existsSync(hostile), true); assert.equal(fs.existsSync(original.path), true);
});

test('rollback rejects a receipt with a coherent digest but attacker-selected path', () => {
  const item = fixture(); installer.applyPackage({ expectedSha: item.sha, packageRoot: item.packageRoot }, item.dependencies);
  const receiptPath = installer.paths(item.dependencies, item.sha).receipt; const receipt = JSON.parse(fs.readFileSync(receiptPath));
  const unrelated = path.join(item.destinations.trustRoot, 'unrelated'); write(unrelated, Buffer.from('keep'));
  receipt.files[0].path = unrelated; fs.writeFileSync(receiptPath, `${JSON.stringify(receipt, null, 2)}\n`);
  assert.throws(() => installer.rollbackInstall(item.sha, item.dependencies), /file inventory differs/);
  assert.equal(fs.readFileSync(unrelated, 'utf8'), 'keep');
});

test('rollback preattests created directory inventory before removing any installed byte', () => {
  const item = fixture(); installer.applyPackage({ expectedSha: item.sha, packageRoot: item.packageRoot }, item.dependencies);
  const target = installer.paths(item.dependencies, item.sha); const controllerBefore = fs.readFileSync(item.destinations.controller);
  write(path.join(target.release, 'attacker-extra'), Buffer.from('keep'));
  assert.throws(() => installer.rollbackInstall(item.sha, item.dependencies), /directory inventory differs/);
  assert.deepEqual(fs.readFileSync(item.destinations.controller), controllerBefore);
});

test('CLI parser accepts only the four fixed modes and required values', () => {
  const sha = 'a'.repeat(40); assert.equal(installer.parse(['verify', '--expected-sha', sha]).mode, 'verify');
  assert.equal(installer.parse(['rollback', '--expected-sha', sha]).mode, 'rollback');
  assert.throws(() => installer.parse(['verify', '--expected-sha', sha, '--extra', 'x']), /exact argv/);
  assert.throws(() => installer.parse(['shell']), /plan\|apply\|verify\|rollback/);
});
