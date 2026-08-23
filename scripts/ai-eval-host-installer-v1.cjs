#!/usr/bin/env node
'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

process.umask(0o077);

const SHA40 = /^[0-9a-f]{40}$/;
const SHA256 = /^[0-9a-f]{64}$/;
const SCOPE = 'neryth-ai-eval-host-install-v1';
const DOCKER_CONTEXT = 'colima-neryth-staging';
const DOCKER_CONTEXT_STORE_ID = sha256(Buffer.from(DOCKER_CONTEXT, 'utf8'));
const DOCKER_ENDPOINT = 'unix:///private/var/lib/neryth-ai-eval/.colima/neryth-staging/docker.sock';
const DOCKER_SERVICE_NAME = '_neryth_ai_eval';
const DOCKER_AUTHORITY_KEYS = Object.freeze([
  'transport', 'serviceUser', 'serviceUid', 'serviceGroup', 'serviceGid',
  'context', 'profile', 'endpoint', 'daemon',
]);
const DOCKER_DAEMON_KEYS = Object.freeze([
  'id', 'name', 'serverVersion', 'osType', 'architecture', 'operatingSystem',
  'dockerRootDir', 'driver', 'securityOptionsSha256',
]);
const SOURCE_FILES = Object.freeze({
  controller: 'backend/scripts/run-ai-eval-release.cjs',
  wrapper: 'backend/scripts/ai-eval-release-wrapper.c',
});
const POLICY_FILES = Object.freeze(['allowed_signers', 'egress-policy.json', 'docker-authority.json']);
const PROD = Object.freeze({
  sourceRoot: '/opt/neryth/source',
  installer: '/opt/neryth/staging-gate/ai-eval-host-installer-v1.cjs',
  node: '/opt/neryth/bin/node-22.13.0',
  nodeSha256: '5c79f8e198fd2456ea6660aaa6be218f9f44747f2306c7d0f5f97b087b2f2dfc',
  docker: '/opt/neryth/bin/docker-29.6.1',
  dockerSha256: '6ee6f3f6ea914dbb3acdfc96359bc87ff9ce04f482e2524ba1122f509faba582',
  colima: '/opt/neryth/bin/colima-0.10.3',
  colimaSha256: '55278419bd4288e4ab11eb30be13f5e655f3886c0979b68e435df910dbc9bbdf',
  git: '/opt/neryth/bin/git',
  gitSha256: 'be4afb2b003904725826250de9fb76567bbacf82323457b5a1ec26706b66bcae',
  compiler: '/usr/bin/clang',
  compilerSha256: '179301dcb41ea78accc3fa0048a7e6f6710d891945a751a34addd622020c1818',
  wrapper: '/opt/neryth/bin/neryth-ai-eval-release-v1',
  controller: '/opt/neryth/libexec/neryth-ai-eval-release-v1.cjs',
  trustRoot: '/private/etc/neryth/ai-quality',
  dockerConfigRoot: '/private/etc/neryth/ai-quality/docker-config',
  releaseRoot: '/opt/neryth/ai-eval/releases',
  journal: '/private/var/db/neryth-ai-eval-host-installer-v1.json',
});
const DSCL = '/usr/bin/dscl';
const DOCKER_SERVICE_HOME = '/private/var/lib/neryth-ai-eval';
const DOCKER_SERVICE_SHELL = '/usr/bin/false';
const CLEAN_ENV = Object.freeze({
  PATH: '/usr/bin:/bin', LANG: 'C', LC_ALL: 'C', TZ: 'UTC', HOME: '/var/empty',
  DEVELOPER_DIR: '/Library/Developer/CommandLineTools', GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: '/dev/null', GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0',
});

class InstallError extends Error {}
function invariant(value, message) { if (!value) throw new InstallError(message); }
function sha256(bytes) { return crypto.createHash('sha256').update(bytes).digest('hex'); }
function canonical(value) { return Buffer.from(`${JSON.stringify(value, null, 2)}\n`); }
function exactKeys(value, keys, label) {
  invariant(value && typeof value === 'object' && !Array.isArray(value)
    && JSON.stringify(Object.keys(value).sort()) === JSON.stringify([...keys].sort()), `${label} schema is invalid`);
}
function absolute(value, label) {
  invariant(typeof value === 'string' && path.isAbsolute(value) && path.normalize(value) === value, `${label} must be canonical absolute`);
  return value;
}
function fsyncDirectory(directory) {
  const descriptor = fs.openSync(directory, fs.constants.O_RDONLY | (fs.constants.O_DIRECTORY || 0));
  try { fs.fsyncSync(descriptor); } finally { fs.closeSync(descriptor); }
}
function boundRead(file, label, options = {}) {
  const descriptor = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
  try {
    const before = fs.fstatSync(descriptor);
    invariant(before.isFile() && (options.allowSystemHardlinks ? before.nlink >= 1 : before.nlink === 1)
      && before.size <= (options.maxBytes || 32 * 1024 * 1024), `${label} metadata is unsafe`);
    if (options.uid !== undefined) invariant(before.uid === options.uid, `${label} owner is invalid`);
    if (options.mode !== undefined) invariant((before.mode & 0o7777) === options.mode, `${label} mode is invalid`);
    const bytes = fs.readFileSync(descriptor);
    const after = fs.fstatSync(descriptor);
    const current = fs.lstatSync(file);
    invariant(before.dev === after.dev && before.ino === after.ino && before.size === after.size
      && current.dev === before.dev && current.ino === before.ino && bytes.length === before.size, `${label} changed while bound`);
    return Object.freeze({ bytes, stat: before, sha256: sha256(bytes) });
  } finally { fs.closeSync(descriptor); }
}
function createFile(file, bytes, mode) {
  const descriptor = fs.openSync(file, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL
    | (fs.constants.O_NOFOLLOW || 0), mode);
  try { fs.writeFileSync(descriptor, bytes); fs.fsyncSync(descriptor); } finally { fs.closeSync(descriptor); }
  fs.chmodSync(file, mode); fsyncDirectory(path.dirname(file));
  return fs.lstatSync(file);
}
function safeDirectory(directory, uid, create = false, mode = 0o755) {
  if (create && !fs.existsSync(directory)) fs.mkdirSync(directory, { recursive: false, mode });
  const stat = fs.lstatSync(directory);
  invariant(stat.isDirectory() && !stat.isSymbolicLink() && stat.uid === uid && (stat.mode & 0o022) === 0, `unsafe directory: ${directory}`);
  return stat;
}
function safeRootAncestors(file) {
  let current = path.dirname(file);
  while (current !== path.dirname(current)) {
    const stat = fs.lstatSync(current);
    invariant(stat.isDirectory() && !stat.isSymbolicLink() && stat.uid === 0 && (stat.mode & 0o022) === 0,
      `untrusted production ancestor: ${current}`);
    current = path.dirname(current);
  }
}
function run(binary, args, options = {}) {
  const result = (options.spawnSync || spawnSync)(binary, args, {
    cwd: options.cwd, input: options.input, encoding: options.encoding || 'utf8', shell: false, env: CLEAN_ENV,
  });
  invariant(result.status === 0, `${path.basename(binary)} failed: ${String(result.stderr || '').trim()}`);
  return result;
}
function dsclRecord(record, attributes, dependencies = {}) {
  const output = run(DSCL, ['.', '-read', record, ...attributes], dependencies).stdout;
  const values = {};
  for (const line of output.trimEnd().split('\n')) {
    const match = /^([^:]+): (.+)$/u.exec(line);
    invariant(match && !Object.prototype.hasOwnProperty.call(values, match[1]),
      `dedicated service dscl record is invalid: ${record}`);
    values[match[1]] = match[2];
  }
  exactKeys(values, attributes, `dedicated service dscl record ${record}`);
  return values;
}
function dsclSearch(directory, attribute, searchValue, dependencies = {}) {
  const output = run(DSCL, ['.', '-search', directory, attribute, String(searchValue)], dependencies).stdout.trim();
  if (output === '') return [];
  const names = output.split('\n').map((line) => {
    const fields = line.trim().split(/\s+/u);
    invariant(fields.length >= 2 && /^[A-Za-z0-9_.-]+$/u.test(fields[0])
      && fields.slice(1).includes(String(searchValue)),
    `dedicated service dscl search is invalid: ${directory} ${attribute}`);
    return fields[0];
  });
  invariant(new Set(names).size === names.length,
    `dedicated service dscl search contains duplicates: ${directory} ${attribute}`);
  return names.sort();
}
function readServiceIdentity(dependencies = {}) {
  if (dependencies.production === false && dependencies.serviceIdentity !== undefined) {
    return typeof dependencies.serviceIdentity === 'function'
      ? dependencies.serviceIdentity() : dependencies.serviceIdentity;
  }
  safeRootAncestors(DSCL);
  const before = boundRead(DSCL, 'dedicated service dscl executable', {
    uid: 0, allowSystemHardlinks: true, maxBytes: 32 * 1024 * 1024,
  });
  invariant((before.stat.mode & 0o111) !== 0 && (before.stat.mode & 0o022) === 0,
    'dedicated service dscl executable mode is invalid');
  const user = dsclRecord(`/Users/${DOCKER_SERVICE_NAME}`,
    ['UniqueID', 'PrimaryGroupID', 'UserShell', 'NFSHomeDirectory', 'GeneratedUID'], dependencies);
  const group = dsclRecord(`/Groups/${DOCKER_SERVICE_NAME}`,
    ['PrimaryGroupID', 'GeneratedUID'], dependencies);
  invariant(/^[0-9A-Fa-f]{8}(?:-[0-9A-Fa-f]{4}){3}-[0-9A-Fa-f]{12}$/u.test(user.GeneratedUID),
    'dedicated service GeneratedUID is invalid');
  invariant(/^[0-9A-Fa-f]{8}(?:-[0-9A-Fa-f]{4}){3}-[0-9A-Fa-f]{12}$/u.test(group.GeneratedUID),
    'dedicated service group GeneratedUID is invalid');
  const uidOwners = dsclSearch('/Users', 'UniqueID', user.UniqueID, dependencies);
  const gidOwners = dsclSearch('/Groups', 'PrimaryGroupID', group.PrimaryGroupID, dependencies);
  const supplementaryGroups = [...new Set([
    ...dsclSearch('/Groups', 'GroupMembership', DOCKER_SERVICE_NAME, dependencies),
    ...dsclSearch('/Groups', 'GroupMembers', user.GeneratedUID, dependencies),
    ...dsclSearch('/Groups', 'NestedGroups', group.GeneratedUID, dependencies),
  ])].sort();
  const after = boundRead(DSCL, 'dedicated service dscl executable', {
    uid: 0, allowSystemHardlinks: true, maxBytes: 32 * 1024 * 1024,
  });
  invariant(before.stat.dev === after.stat.dev && before.stat.ino === after.stat.ino
    && before.sha256 === after.sha256, 'dedicated service dscl executable changed during readback');
  const decimal = value => (/^[1-9][0-9]{0,2}$/u.test(value) ? Number(value) : Number.NaN);
  return {
    serviceUser: DOCKER_SERVICE_NAME, serviceUid: decimal(user.UniqueID),
    serviceGroup: DOCKER_SERVICE_NAME, serviceGid: decimal(group.PrimaryGroupID),
    primaryGroupId: decimal(user.PrimaryGroupID), userShell: user.UserShell,
    home: user.NFSHomeDirectory, uidOwners, gidOwners, supplementaryGroups,
  };
}
function verifyServiceIdentity(dockerPolicy, dependencies = {}) {
  const identity = readServiceIdentity(dependencies);
  exactKeys(identity, ['serviceUser', 'serviceUid', 'serviceGroup', 'serviceGid',
    'primaryGroupId', 'userShell', 'home', 'uidOwners', 'gidOwners',
    'supplementaryGroups'], 'dedicated Docker service identity');
  invariant(identity.serviceUser === dockerPolicy.authority.serviceUser
    && identity.serviceUid === dockerPolicy.authority.serviceUid
    && identity.serviceGroup === dockerPolicy.authority.serviceGroup
    && identity.serviceGid === dockerPolicy.authority.serviceGid
    && identity.primaryGroupId === dockerPolicy.authority.serviceGid
    && identity.userShell === DOCKER_SERVICE_SHELL && identity.home === DOCKER_SERVICE_HOME,
  'dedicated Docker service identity differs from policy');
  invariant(Array.isArray(identity.uidOwners)
    && JSON.stringify(identity.uidOwners) === JSON.stringify([identity.serviceUser]),
  'dedicated Docker service UID is not globally unique');
  invariant(Array.isArray(identity.gidOwners)
    && JSON.stringify(identity.gidOwners) === JSON.stringify([identity.serviceGroup]),
  'dedicated Docker service GID is shared or not globally unique');
  invariant(Array.isArray(identity.supplementaryGroups) && identity.supplementaryGroups.length === 0,
    'dedicated Docker service has supplementary group membership');
  let homeStat;
  if (dependencies.production === false && dependencies.serviceHomeStat !== undefined) {
    homeStat = typeof dependencies.serviceHomeStat === 'function'
      ? dependencies.serviceHomeStat() : dependencies.serviceHomeStat;
  } else {
    invariant(fs.realpathSync.native(DOCKER_SERVICE_HOME) === DOCKER_SERVICE_HOME,
      'dedicated Docker service home is not canonical');
    safeRootAncestors(DOCKER_SERVICE_HOME);
    homeStat = fs.lstatSync(DOCKER_SERVICE_HOME);
  }
  const isDirectory = typeof homeStat.isDirectory === 'function'
    ? homeStat.isDirectory() : homeStat.isDirectory === true;
  const isSymbolicLink = typeof homeStat.isSymbolicLink === 'function'
    ? homeStat.isSymbolicLink() : homeStat.isSymbolicLink === true;
  invariant(isDirectory && !isSymbolicLink
    && homeStat.uid === identity.serviceUid && homeStat.gid === identity.serviceGid
    && (homeStat.mode & 0o777) === 0o700,
  'dedicated Docker service home authority is invalid');
  return identity;
}
function gitAttest(sourceRoot, expectedSha, dependencies = {}) {
  const git = dependencies.git || PROD.git;
  const head = run(git, ['-C', sourceRoot, 'rev-parse', 'HEAD'], dependencies).stdout.trim();
  invariant(head === expectedSha, 'trusted source HEAD differs from expected SHA');
  const dirty = run(git, ['-C', sourceRoot, 'status', '--porcelain=v1', '--untracked-files=all'], dependencies).stdout;
  invariant(dirty === '', 'trusted source is dirty or has untracked files');
  return head;
}
function paths(dependencies = {}, expectedSha = '') {
  const base = { ...PROD, ...(dependencies.destinations || {}) };
  return { ...base, release: path.join(base.releaseRoot, expectedSha), receipt: path.join(base.trustRoot, 'active-release.json'),
    buildReceipt: path.join(base.trustRoot, 'controller-build-receipt.json'),
    dockerClientConfig: path.join(base.dockerConfigRoot, 'config.json'),
    dockerContextMetadata: path.join(base.dockerConfigRoot, 'contexts', 'meta', DOCKER_CONTEXT_STORE_ID, 'meta.json') };
}
function packageManifest(packageRoot, uid) {
  const binding = boundRead(path.join(packageRoot, 'manifest.json'), 'handoff manifest', { uid, mode: 0o600, maxBytes: 128 * 1024 });
  let value; try { value = JSON.parse(binding.bytes); } catch { throw new InstallError('handoff manifest JSON is invalid'); }
  exactKeys(value, ['schemaVersion', 'scope', 'expectedSha', 'files'], 'handoff manifest');
  invariant(value.schemaVersion === 1 && value.scope === SCOPE && SHA40.test(value.expectedSha)
    && value.files && typeof value.files === 'object', 'handoff manifest values are invalid');
  invariant(binding.bytes.equals(canonical(value)), 'handoff manifest is not canonical');
  return value;
}
function bindPackage(packageRoot, dependencies = {}) {
  absolute(packageRoot, 'handoff package');
  const uid = dependencies.packageUid ?? dependencies.rootUid ?? process.getuid();
  const rootStat = fs.lstatSync(packageRoot);
  invariant(rootStat.isDirectory() && !rootStat.isSymbolicLink() && rootStat.uid === uid
    && (rootStat.mode & 0o7777) === 0o700, 'handoff package root metadata is unsafe');
  const manifest = packageManifest(packageRoot, uid);
  const names = [...Object.keys(SOURCE_FILES), ...POLICY_FILES];
  invariant(JSON.stringify(Object.keys(manifest.files).sort()) === JSON.stringify(names.sort()), 'handoff file set is not exact');
  const files = {};
  for (const name of names) {
    const value = manifest.files[name];
    exactKeys(value, ['file', 'size', 'sha256'], `handoff ${name}`);
    invariant(path.basename(value.file) === value.file && Number.isSafeInteger(value.size) && value.size > 0 && SHA256.test(value.sha256), `handoff ${name} metadata is invalid`);
    const binding = boundRead(path.join(packageRoot, value.file), `handoff ${name}`, { uid, mode: 0o600 });
    invariant(binding.bytes.length === value.size && binding.sha256 === value.sha256, `handoff ${name} bytes differ`);
    files[name] = binding;
  }
  const policies = validatePolicyFiles(files);
  return { manifest, files, policies };
}
function parseJsonPolicy(binding, label) {
  let value; try { value = JSON.parse(binding.bytes); } catch { throw new InstallError(`${label} JSON is invalid`); }
  invariant(value && typeof value === 'object' && !Array.isArray(value), `${label} must be an object`); return value;
}
function validateDockerPolicy(bindingValue) {
  const docker = parseJsonPolicy(bindingValue, 'Docker authority policy');
  exactKeys(docker, ['schemaVersion', 'scope', 'dockerPath', 'dockerSha256', 'clientVersion', 'context', 'profile', 'runnerPlatform', 'authority'], 'Docker authority policy');
  exactKeys(docker.authority, DOCKER_AUTHORITY_KEYS, 'Docker authority');
  exactKeys(docker.authority.daemon, DOCKER_DAEMON_KEYS, 'Docker authority daemon');
  const daemon = docker.authority.daemon;
  const nonEmpty = value => typeof value === 'string' && value.length > 0 && value.length <= 1024
    && [...value].every(character => character.codePointAt(0) >= 0x20
      && character.codePointAt(0) !== 0x7f);
  invariant(docker.schemaVersion === 1 && docker.scope === 'neryth-ai-eval-docker-authority-v1'
    && docker.dockerPath === PROD.docker && docker.dockerSha256 === PROD.dockerSha256 && docker.clientVersion === '29.6.1'
    && docker.context === DOCKER_CONTEXT && docker.profile === 'neryth-staging'
    && docker.runnerPlatform === 'linux/arm64'
    && docker.authority.transport === 'dedicated-colima-service-v1'
    && docker.authority.serviceUser === DOCKER_SERVICE_NAME
    && Number.isSafeInteger(docker.authority.serviceUid)
    && docker.authority.serviceUid >= 1 && docker.authority.serviceUid <= 499
    && docker.authority.serviceGroup === DOCKER_SERVICE_NAME
    && Number.isSafeInteger(docker.authority.serviceGid)
    && docker.authority.serviceGid >= 1 && docker.authority.serviceGid <= 499
    && docker.authority.context === docker.context && docker.authority.profile === docker.profile
    && docker.authority.endpoint === DOCKER_ENDPOINT
    && nonEmpty(daemon.id) && nonEmpty(daemon.name) && nonEmpty(daemon.serverVersion)
    && daemon.osType === 'linux' && daemon.architecture === 'arm64'
    && nonEmpty(daemon.operatingSystem)
    && typeof daemon.dockerRootDir === 'string' && path.isAbsolute(daemon.dockerRootDir)
    && path.normalize(daemon.dockerRootDir) === daemon.dockerRootDir
    && nonEmpty(daemon.driver) && SHA256.test(daemon.securityOptionsSha256),
  'Docker authority policy values are invalid');
  return docker;
}
function validatePolicyFiles(files) {
  invariant(/^neryth-ai-quality-release ssh-ed25519 [A-Za-z0-9+/]+={0,2}(?: [^\r\n]+)?\n$/.test(files.allowed_signers.bytes.toString('utf8')),
    'allowed signers trust root is invalid');
  const egress = parseJsonPolicy(files['egress-policy.json'], 'egress policy');
  exactKeys(egress, ['schemaVersion', 'scope', 'allowedAuthority', 'egressNetwork', 'egressNetworkId', 'proxySourceSha256'], 'egress policy');
  invariant(egress.schemaVersion === 1 && egress.scope === 'neryth-ai-eval-egress-v1'
    && egress.allowedAuthority === 'api.openai.com:443' && egress.egressNetwork === 'neryth-ai-eval-egress-v1'
    && SHA256.test(egress.egressNetworkId) && SHA256.test(egress.proxySourceSha256), 'egress policy values are invalid');
  const docker = validateDockerPolicy(files['docker-authority.json']);
  return Object.freeze({ egress, docker });
}
function dockerConfigArtifacts(dockerPolicy) {
  return Object.freeze({
    client: Object.freeze({
      bytes: canonical({ auths: {}, currentContext: DOCKER_CONTEXT }), mode: 0o444,
    }),
    context: Object.freeze({
      bytes: canonical({ Name: DOCKER_CONTEXT, Metadata: {}, Endpoints: {
        docker: { Host: dockerPolicy.authority.endpoint, SkipTLSVerify: false },
      } }),
      mode: 0o444,
    }),
  });
}
function planPackage(options, dependencies = {}) {
  invariant(SHA40.test(options.expectedSha), 'expected SHA must be full lowercase hex');
  const repo = absolute(options.repo, 'repository');
  const output = absolute(options.output, 'handoff output');
  invariant(!output.startsWith(`${repo}${path.sep}`) && !repo.startsWith(`${output}${path.sep}`), 'handoff output must be outside source checkout');
  for (const item of [options.allowedSigners, options.egressPolicy, options.dockerAuthority]) {
    absolute(item, 'policy input');
    invariant(!item.startsWith(`${repo}${path.sep}`) && item !== repo, 'policy input must be outside source checkout');
  }
  gitAttest(repo, options.expectedSha, { ...dependencies, git: dependencies.sourceGit || '/Library/Developer/CommandLineTools/usr/bin/git' });
  const inputs = {
    controller: path.join(repo, SOURCE_FILES.controller), wrapper: path.join(repo, SOURCE_FILES.wrapper),
    allowed_signers: options.allowedSigners, 'egress-policy.json': options.egressPolicy,
    'docker-authority.json': options.dockerAuthority,
  };
  const bindings = Object.fromEntries(Object.entries(inputs).map(([name, source]) => [name,
    boundRead(absolute(source, name), name)]));
  const policies = validatePolicyFiles(bindings);
  verifyServiceIdentity(policies.docker, dependencies);
  invariant(!fs.existsSync(output), 'handoff output already exists');
  safeDirectory(path.dirname(output), process.getuid());
  fs.mkdirSync(output, { mode: 0o700 }); fsyncDirectory(path.dirname(output));
  const files = {};
  for (const name of Object.keys(inputs)) {
    const binding = bindings[name];
    const file = name === 'controller' ? 'run-ai-eval-release.cjs' : name === 'wrapper' ? 'ai-eval-release-wrapper.c' : name;
    createFile(path.join(output, file), binding.bytes, 0o600);
    files[name] = { file, size: binding.bytes.length, sha256: binding.sha256 };
  }
  gitAttest(repo, options.expectedSha, { ...dependencies, git: dependencies.sourceGit || '/Library/Developer/CommandLineTools/usr/bin/git' });
  const manifest = { schemaVersion: 1, scope: SCOPE, expectedSha: options.expectedSha, files };
  createFile(path.join(output, 'manifest.json'), canonical(manifest), 0o600);
  fsyncDirectory(output);
  return manifest;
}
function validateTrustedSource(packageValue, expectedSha, dependencies = {}) {
  const target = paths(dependencies, expectedSha);
  gitAttest(target.sourceRoot, expectedSha, dependencies);
  for (const [name, relative] of Object.entries(SOURCE_FILES)) {
    const trusted = boundRead(path.join(target.sourceRoot, relative), `trusted ${name}`, { uid: dependencies.rootUid ?? 0 });
    invariant(trusted.sha256 === packageValue.files[name].sha256, `handoff ${name} is not the trusted committed source`);
  }
  gitAttest(target.sourceRoot, expectedSha, dependencies);
}
function journalWrite(file, value) {
  const bytes = canonical(value);
  if (!fs.existsSync(file)) createFile(file, bytes, 0o600);
  else {
    const temp = `${file}.next`;
    createFile(temp, bytes, 0o600); fs.renameSync(temp, file); fsyncDirectory(path.dirname(file));
  }
}
function binding(file, uid, mode) {
  const actual = boundRead(file, 'published target', { uid, mode });
  return { path: file, dev: actual.stat.dev, ino: actual.stat.ino,
    mode: actual.stat.mode & 0o7777, sha256: actual.sha256 };
}
function pathExists(file) {
  try { fs.lstatSync(file); return true; }
  catch (error) { if (error.code === 'ENOENT') return false; throw error; }
}
function removeBound(item, uid) {
  if (!pathExists(item.path)) return false;
  const actual = boundRead(item.path, 'rollback target', { uid });
  invariant((item.dev === null || (actual.stat.dev === item.dev && actual.stat.ino === item.ino))
    && (actual.stat.mode & 0o7777) === item.mode && actual.sha256 === item.sha256, 'rollback target binding differs');
  fs.unlinkSync(item.path); fsyncDirectory(path.dirname(item.path));
  return true;
}
function validateFileRecord(item, label, allowIntent = false) {
  exactKeys(item, ['path', 'dev', 'ino', 'mode', 'sha256'], label);
  absolute(item.path, `${label} path`);
  invariant((allowIntent && item.dev === null && item.ino === null)
    || (Number.isSafeInteger(item.dev) && item.dev >= 0 && Number.isSafeInteger(item.ino) && item.ino > 0),
  `${label} inode binding is invalid`);
  invariant(Number.isSafeInteger(item.mode) && item.mode >= 0 && item.mode <= 0o7777
    && SHA256.test(item.sha256), `${label} metadata is invalid`);
}
function validateDirectoryRecord(item, label, allowIntent = false) {
  exactKeys(item, ['path', 'dev', 'ino', 'mode'], label);
  absolute(item.path, `${label} path`);
  invariant((allowIntent && item.dev === null && item.ino === null)
    || (Number.isSafeInteger(item.dev) && item.dev >= 0 && Number.isSafeInteger(item.ino) && item.ino > 0),
  `${label} inode binding is invalid`);
  invariant(Number.isSafeInteger(item.mode) && item.mode >= 0 && item.mode <= 0o7777,
    `${label} mode is invalid`);
}
function validateCompilerTemporaryRecord(item, label) {
  exactKeys(item, ['path', 'dev', 'ino', 'mode', 'sha256'], label);
  absolute(item.path, `${label} path`);
  const intent = item.dev === null && item.ino === null
    && item.mode === null && item.sha256 === null;
  const bound = Number.isSafeInteger(item.dev) && item.dev >= 0
    && Number.isSafeInteger(item.ino) && item.ino > 0
    && Number.isSafeInteger(item.mode) && item.mode >= 0 && item.mode <= 0o7777
    && (item.mode & 0o022) === 0 && SHA256.test(item.sha256);
  invariant(intent || bound, `${label} binding is invalid`);
}
function bindCompilerTemporary(file, uid) {
  const stat = fs.lstatSync(file);
  invariant(stat.isFile() && !stat.isSymbolicLink() && stat.nlink === 1
    && stat.uid === uid && (stat.mode & 0o022) === 0,
  'compiler temporary output metadata is unsafe');
  return binding(file, uid, stat.mode & 0o7777);
}
function removeBoundDirectory(item, uid) {
  if (!pathExists(item.path)) return false;
  const stat = fs.lstatSync(item.path);
  invariant(stat.isDirectory() && !stat.isSymbolicLink() && stat.uid === uid
    && (item.dev === null || (stat.dev === item.dev && stat.ino === item.ino))
    && (stat.mode & 0o7777) === item.mode
    && fs.readdirSync(item.path).length === 0, 'rollback directory binding differs');
  fs.rmdirSync(item.path); fsyncDirectory(path.dirname(item.path));
  return true;
}
function loadJournal(dependencies = {}) {
  const target = paths(dependencies);
  if (!pathExists(target.journal)) return null;
  const bindingValue = boundRead(target.journal, 'installation journal', {
    uid: dependencies.rootUid ?? 0, mode: 0o600, maxBytes: 512 * 1024,
  });
  let value;
  try { value = JSON.parse(bindingValue.bytes); }
  catch { throw new InstallError('installation journal JSON is invalid'); }
  invariant(bindingValue.bytes.equals(canonical(value)), 'installation journal is not canonical');
  return Object.freeze({ value, binding: bindingValue });
}
function validatePublicationJournal(value) {
  exactKeys(value, ['schemaVersion', 'scope', 'phase', 'expectedSha', 'created', 'directories',
    'compilerTemporary'], 'publication journal');
  invariant(value.schemaVersion === 1 && value.scope === SCOPE && value.phase === 'publishing'
    && SHA40.test(value.expectedSha) && Array.isArray(value.created) && Array.isArray(value.directories)
    && (value.compilerTemporary === null || typeof value.compilerTemporary === 'object'),
  'publication journal is invalid');
  value.created.forEach((item, index) => validateFileRecord(item, `publication journal file ${index}`, true));
  value.directories.forEach((item, index) => validateDirectoryRecord(item, `publication journal directory ${index}`, true));
  if (value.compilerTemporary) validateCompilerTemporaryRecord(
    value.compilerTemporary,
    'publication journal compiler temporary',
  );
}
function receiptBindingRecord(target, receiptBinding) {
  return { path: target.receipt, dev: receiptBinding.stat.dev, ino: receiptBinding.stat.ino,
    mode: receiptBinding.stat.mode & 0o7777, sha256: receiptBinding.sha256 };
}
function rollbackSteps(receipt, receiptRecord) {
  return [
    ...[...receipt.files].reverse().map(record => Object.freeze({ kind: 'file', record })),
    Object.freeze({ kind: 'receipt', record: receiptRecord }),
    ...[...receipt.directories].reverse().map(record => Object.freeze({ kind: 'directory', record })),
  ];
}
function validateRollbackJournal(value, target, expectedSha) {
  exactKeys(value, ['schemaVersion', 'scope', 'phase', 'expectedSha', 'activeReceipt',
    'activeReceiptBinding', 'nextStep', 'activeStep'], 'rollback journal');
  invariant(value.schemaVersion === 1 && value.scope === SCOPE && value.phase === 'rollback'
    && SHA40.test(value.expectedSha) && value.expectedSha === expectedSha,
  'rollback journal identity is invalid');
  const receipt = validateReceipt(value.activeReceipt, target, expectedSha);
  validateFileRecord(value.activeReceiptBinding, 'rollback journal active receipt binding');
  invariant(value.activeReceiptBinding.path === target.receipt
    && value.activeReceiptBinding.mode === 0o644
    && value.activeReceiptBinding.sha256 === sha256(canonical(receipt)),
  'rollback journal active receipt binding is invalid');
  const steps = rollbackSteps(receipt, value.activeReceiptBinding);
  invariant(Number.isSafeInteger(value.nextStep) && value.nextStep >= 0 && value.nextStep <= steps.length
    && (value.activeStep === null || (Number.isSafeInteger(value.activeStep)
      && value.activeStep === value.nextStep && value.activeStep < steps.length)),
  'rollback journal cursor is invalid');
  return Object.freeze({ receipt, steps });
}
function attestRollbackRecord(step, uid, required) {
  if (!pathExists(step.record.path)) {
    invariant(!required, `rollback target disappeared before cursor: ${step.record.path}`);
    return;
  }
  if (step.kind === 'directory') {
    const stat = fs.lstatSync(step.record.path);
    invariant(stat.isDirectory() && !stat.isSymbolicLink() && stat.uid === uid
      && stat.dev === step.record.dev && stat.ino === step.record.ino
      && (stat.mode & 0o7777) === step.record.mode, 'rollback directory binding differs');
    return;
  }
  const actual = boundRead(step.record.path, 'rollback target', { uid });
  invariant(actual.stat.dev === step.record.dev && actual.stat.ino === step.record.ino
    && (actual.stat.mode & 0o7777) === step.record.mode && actual.sha256 === step.record.sha256,
  'rollback target binding differs');
}
function attestRollbackState(value, receipt, steps, target, uid) {
  for (let index = 0; index < steps.length; index += 1) {
    const completed = index < value.nextStep;
    const interrupted = value.activeStep === index;
    if (completed) invariant(!pathExists(steps[index].record.path),
      `completed rollback target reappeared: ${steps[index].record.path}`);
    else attestRollbackRecord(steps[index], uid, !interrupted);
  }
  for (const item of receipt.directories) {
    if (!pathExists(item.path)) continue;
    const children = receipt.files.filter(file => path.dirname(file.path) === item.path && pathExists(file.path))
      .map(file => path.basename(file.path));
    children.push(...receipt.directories.filter(directory => path.dirname(directory.path) === item.path
      && pathExists(directory.path)).map(directory => path.basename(directory.path)));
    if (path.dirname(target.receipt) === item.path && pathExists(target.receipt)) children.push(path.basename(target.receipt));
    invariant(JSON.stringify(fs.readdirSync(item.path).sort()) === JSON.stringify(children.sort()),
      'rollback directory inventory differs');
  }
}
function recoverRollbackJournal(value, dependencies = {}) {
  const uid = dependencies.rootUid ?? 0;
  const target = paths(dependencies, value.expectedSha);
  const { receipt, steps } = validateRollbackJournal(value, target, value.expectedSha);
  while (value.nextStep < steps.length) {
    attestRollbackState(value, receipt, steps, target, uid);
    const step = steps[value.nextStep];
    if (value.activeStep === null) {
      value.activeStep = value.nextStep;
      journalWrite(target.journal, value);
    }
    dependencies.beforeRollbackDestructiveStep?.(step, value);
    if (step.kind === 'directory') removeBoundDirectory(step.record, uid);
    else removeBound(step.record, uid);
    dependencies.afterRollbackDestructiveStep?.(step, value);
    value.nextStep += 1;
    value.activeStep = null;
    journalWrite(target.journal, value);
  }
  attestRollbackState(value, receipt, steps, target, uid);
  const journalRecord = binding(target.journal, uid, 0o600);
  const journalStep = Object.freeze({ kind: 'journal', record: journalRecord });
  dependencies.beforeRollbackDestructiveStep?.(journalStep, value);
  removeBound(journalRecord, uid);
  dependencies.afterRollbackDestructiveStep?.(journalStep, value);
  return true;
}
function recoverJournal(dependencies = {}) {
  const loaded = loadJournal(dependencies);
  if (!loaded) return false;
  const { value } = loaded;
  if (value.phase === 'rollback') return recoverRollbackJournal(value, dependencies);
  validatePublicationJournal(value);
  const target = paths(dependencies, value.expectedSha);
  const uid = dependencies.rootUid ?? 0;
  if (value.compilerTemporary) {
    const expectedCompilerTemporary = path.join(target.release, '.wrapper-unpublished');
    invariant(value.compilerTemporary.path === expectedCompilerTemporary,
      'publication journal compiler temporary path is invalid');
    if (pathExists(expectedCompilerTemporary)) {
      if (value.compilerTemporary.dev === null) {
        value.compilerTemporary = bindCompilerTemporary(expectedCompilerTemporary, uid);
        journalWrite(target.journal, value);
      }
      removeBound(value.compilerTemporary, uid);
    }
    value.compilerTemporary = null;
    journalWrite(target.journal, value);
  }
  for (const item of [...value.created].reverse()) removeBound(item, uid);
  for (const item of [...value.directories].reverse()) removeBoundDirectory(item, uid);
  const journalRecord = binding(target.journal, uid, 0o600);
  removeBound(journalRecord, uid);
  return true;
}
function requireAuthority(dependencies = {}) {
  if (dependencies.production === false) return;
  invariant(process.platform === 'darwin' && process.arch === 'arm64' && process.getuid() === 0 && process.execPath === PROD.node
    && __filename === PROD.installer
    && JSON.stringify(Object.keys(process.env).sort()) === JSON.stringify(Object.keys(CLEAN_ENV).sort())
    && Object.entries(CLEAN_ENV).every(([key, value]) => process.env[key] === value), 'root installer authority is invalid');
}
function verifyInstalledAuthority(expectedSha, dependencies = {}) {
  if (dependencies.production === false) return;
  const target = paths(dependencies, expectedSha);
  for (const [label, file, expected] of [
    ['Node', PROD.node, PROD.nodeSha256], ['Docker', PROD.docker, PROD.dockerSha256],
    ['Colima', PROD.colima, PROD.colimaSha256], ['Git', PROD.git, PROD.gitSha256],
  ]) {
    safeRootAncestors(file);
    invariant(boundRead(file, `pinned ${label}`, { uid: 0, maxBytes: 256 * 1024 * 1024 }).sha256 === expected,
      `pinned ${label} digest is invalid`);
  }
  const installed = boundRead(PROD.installer, 'installed AI host installer', { uid: 0, maxBytes: 4 * 1024 * 1024 });
  const trusted = boundRead(path.join(target.sourceRoot, 'scripts/ai-eval-host-installer-v1.cjs'),
    'trusted AI host installer source', { uid: 0, maxBytes: 4 * 1024 * 1024 });
  invariant(installed.sha256 === trusted.sha256, 'installed AI host installer differs from trusted source');
}
function applyPackage(options, dependencies = {}) {
  requireAuthority(dependencies);
  recoverJournal(dependencies);
  const { manifest, files, policies } = bindPackage(options.packageRoot, dependencies);
  invariant(manifest.expectedSha === options.expectedSha, 'handoff SHA differs');
  verifyInstalledAuthority(options.expectedSha, dependencies);
  const serviceIdentity = verifyServiceIdentity(policies.docker, dependencies);
  validateTrustedSource({ files: Object.fromEntries(Object.entries(files).map(([key, value]) => [key, { sha256: value.sha256 }])) }, options.expectedSha, dependencies);
  const target = paths(dependencies, options.expectedSha); const uid = dependencies.rootUid ?? 0;
  for (const installRoot of [target.sourceRoot, target.releaseRoot, target.trustRoot, target.dockerConfigRoot,
    path.dirname(target.controller), path.dirname(target.wrapper)]) {
    invariant(options.packageRoot !== installRoot && !options.packageRoot.startsWith(`${installRoot}${path.sep}`)
      && !installRoot.startsWith(`${options.packageRoot}${path.sep}`), 'handoff package overlaps an installation authority');
  }
  if (dependencies.production !== false) for (const item of [options.packageRoot, target.sourceRoot, target.controller,
    target.wrapper, target.trustRoot, target.releaseRoot, target.journal]) safeRootAncestors(item);
  for (const parent of [path.dirname(path.dirname(target.releaseRoot)), path.dirname(path.dirname(target.controller)),
    path.dirname(target.wrapper), path.dirname(target.trustRoot), path.dirname(target.journal)]) safeDirectory(parent, uid);
  const destinations = {
    controller: target.controller, wrapper: target.wrapper, buildReceipt: target.buildReceipt,
    allowed_signers: path.join(target.trustRoot, 'allowed_signers'),
    'egress-policy.json': path.join(target.trustRoot, 'egress-policy.json'),
    'docker-authority.json': path.join(target.trustRoot, 'docker-authority.json'), receipt: target.receipt,
    dockerClientConfig: target.dockerClientConfig, dockerContextMetadata: target.dockerContextMetadata,
  };
  for (const file of Object.values(destinations)) invariant(!fs.existsSync(file), `refusing to overwrite existing target: ${file}`);
  invariant(!fs.existsSync(target.release) && !fs.existsSync(target.dockerConfigRoot),
    'release or Docker config directory already exists');
  const journal = { schemaVersion: 1, scope: SCOPE, phase: 'publishing', expectedSha: options.expectedSha,
    created: [], directories: [], compilerTemporary: null };
  journalWrite(target.journal, journal);
  const ensure = (directory, mode = 0o755) => {
    if (fs.existsSync(directory)) { safeDirectory(directory, uid); return; }
    safeDirectory(path.dirname(directory), uid);
    journal.directories.push({ path: directory, dev: null, ino: null, mode }); journalWrite(target.journal, journal);
    fs.mkdirSync(directory, { mode }); fs.chmodSync(directory, mode); fsyncDirectory(path.dirname(directory));
    const stat = fs.lstatSync(directory); journal.directories[journal.directories.length - 1] = {
      path: directory, dev: stat.dev, ino: stat.ino, mode: stat.mode & 0o7777,
    };
    invariant((stat.mode & 0o7777) === mode, `published directory mode differs: ${directory}`);
    journalWrite(target.journal, journal);
  };
  ensure(path.dirname(target.controller)); ensure(target.trustRoot); ensure(path.dirname(target.releaseRoot));
  ensure(target.releaseRoot); ensure(target.release);
  ensure(target.dockerConfigRoot); ensure(path.join(target.dockerConfigRoot, 'contexts'));
  ensure(path.join(target.dockerConfigRoot, 'contexts', 'meta'));
  ensure(path.dirname(target.dockerContextMetadata));
  const publish = (file, bytes, mode) => {
    journal.created.push({ path: file, dev: null, ino: null, mode, sha256: sha256(bytes) });
    journalWrite(target.journal, journal); createFile(file, bytes, mode);
    journal.created[journal.created.length - 1] = binding(file, uid, mode); journalWrite(target.journal, journal);
    dependencies.afterPublish?.(file, journal);
  };
  try {
    publish(target.controller, files.controller.bytes, 0o555);
    const releaseController = path.join(target.release, 'run-ai-eval-release.cjs'); publish(releaseController, files.controller.bytes, 0o444);
    const releaseWrapperSource = path.join(target.release, 'ai-eval-release-wrapper.c'); publish(releaseWrapperSource, files.wrapper.bytes, 0o444);
    const compiler = dependencies.compiler || PROD.compiler;
    const compilerBinding = boundRead(compiler, 'pinned compiler', {
      uid: compiler === PROD.compiler ? 0 : uid,
      maxBytes: 256 * 1024 * 1024, allowSystemHardlinks: compiler === PROD.compiler,
    });
    invariant(dependencies.production === false || compilerBinding.sha256 === PROD.compilerSha256, 'compiler digest is invalid');
    const unpublished = path.join(target.release, '.wrapper-unpublished');
    journal.compilerTemporary = { path: unpublished, dev: null, ino: null, mode: null, sha256: null };
    journalWrite(target.journal, journal);
    const serviceUidDefine = `-DNERYTH_AI_EVAL_SERVICE_UID=${policies.docker.authority.serviceUid}`;
    const serviceGidDefine = `-DNERYTH_AI_EVAL_SERVICE_GID=${policies.docker.authority.serviceGid}`;
    const result = run(compiler, ['-arch', 'arm64', '-Wl,-no_uuid', serviceUidDefine, serviceGidDefine,
      releaseWrapperSource, '-o', unpublished], dependencies);
    void result;
    dependencies.afterCompilerOutput?.(unpublished, journal);
    journal.compilerTemporary = bindCompilerTemporary(unpublished, uid);
    journalWrite(target.journal, journal);
    const wrapperBytes = boundRead(unpublished, 'compiled wrapper').bytes;
    removeBound(journal.compilerTemporary, uid);
    journal.compilerTemporary = null;
    journalWrite(target.journal, journal);
    invariant(wrapperBytes.length > 12 && wrapperBytes.readUInt32LE(0) === 0xfeedfacf && wrapperBytes.readUInt32LE(4) === 0x0100000c, 'compiled wrapper is not thin Mach-O arm64');
    publish(target.wrapper, wrapperBytes, 0o555);
    publish(path.join(target.release, 'neryth-ai-eval-release-v1'), wrapperBytes, 0o444);
    for (const name of POLICY_FILES) publish(destinations[name], files[name].bytes, name === 'allowed_signers' ? 0o644 : 0o600);
    const dockerConfig = dockerConfigArtifacts(policies.docker);
    publish(target.dockerClientConfig, dockerConfig.client.bytes, dockerConfig.client.mode);
    publish(target.dockerContextMetadata, dockerConfig.context.bytes, dockerConfig.context.mode);
    const buildReceipt = { schemaVersion: 1, scope: 'neryth-ai-eval-controller-build-v1', wrapperPath: PROD.wrapper,
      wrapperSha256: sha256(wrapperBytes), wrapperSourceSha256: files.wrapper.sha256, compilerPath: PROD.compiler,
      compilerSha256: compilerBinding.sha256, compilerTarget: 'arm64-apple-darwin', hostPlatform: 'darwin',
      hostArchitecture: 'arm64', binaryFormat: 'mach-o-arm64',
      serviceUser: policies.docker.authority.serviceUser, serviceUid: policies.docker.authority.serviceUid,
      serviceGroup: policies.docker.authority.serviceGroup, serviceGid: policies.docker.authority.serviceGid,
      serviceUidUnique: serviceIdentity.uidOwners.length === 1,
      serviceGidUnique: serviceIdentity.gidOwners.length === 1,
      supplementaryGroupCount: serviceIdentity.supplementaryGroups.length,
      builtAt: new Date(dependencies.now?.() || Date.now()).toISOString() };
    const buildReceiptBytes = canonical(buildReceipt);
    publish(target.buildReceipt, buildReceiptBytes, 0o644);
    publish(path.join(target.release, 'controller-build-receipt.json'), buildReceiptBytes, 0o444);
    const receipt = { schemaVersion: 1, scope: SCOPE, expectedSha: options.expectedSha,
      files: [...journal.created], directories: [...journal.directories], installedAt: buildReceipt.builtAt };
    publish(target.receipt, canonical(receipt), 0o644);
    fs.unlinkSync(target.journal); fsyncDirectory(path.dirname(target.journal));
    return receipt;
  } catch (error) { try { recoverJournal(dependencies); } catch (recovery) { error.recoveryError = recovery; } throw error; }
}
function expectedReceiptFiles(target) {
  return [target.controller, target.wrapper, target.buildReceipt,
    path.join(target.trustRoot, 'allowed_signers'), path.join(target.trustRoot, 'egress-policy.json'),
    path.join(target.trustRoot, 'docker-authority.json'), path.join(target.release, 'run-ai-eval-release.cjs'),
    path.join(target.release, 'ai-eval-release-wrapper.c'), path.join(target.release, 'neryth-ai-eval-release-v1'),
    path.join(target.release, 'controller-build-receipt.json'), target.dockerClientConfig,
    target.dockerContextMetadata].sort();
}
function validateReceipt(receipt, target, expectedSha) {
  exactKeys(receipt, ['schemaVersion', 'scope', 'expectedSha', 'files', 'directories', 'installedAt'], 'active release receipt');
  invariant(receipt.schemaVersion === 1 && receipt.scope === SCOPE && receipt.expectedSha === expectedSha
    && Array.isArray(receipt.files) && Array.isArray(receipt.directories)
    && typeof receipt.installedAt === 'string' && !Number.isNaN(Date.parse(receipt.installedAt)), 'active release receipt is invalid');
  receipt.files.forEach((item, index) => validateFileRecord(item, `active release file ${index}`));
  receipt.directories.forEach((item, index) => validateDirectoryRecord(item, `active release directory ${index}`));
  const expectedFiles = expectedReceiptFiles(target);
  invariant(JSON.stringify(receipt.files.map(item => item.path).sort()) === JSON.stringify(expectedFiles), 'active release file inventory differs');
  const allowedDirectories = new Set([path.dirname(target.controller), target.trustRoot,
    path.dirname(target.releaseRoot), target.releaseRoot, target.release, target.dockerConfigRoot,
    path.join(target.dockerConfigRoot, 'contexts'), path.join(target.dockerConfigRoot, 'contexts', 'meta'),
    path.dirname(target.dockerContextMetadata)]);
  invariant(new Set(receipt.directories.map(item => item.path)).size === receipt.directories.length
    && receipt.directories.every(item => allowedDirectories.has(item.path)), 'active release directory inventory differs');
  return receipt;
}
function attestReceiptTargets(receipt, target, receiptBinding, uid) {
  for (const item of receipt.files) {
    const actual = boundRead(item.path, 'installed target', { uid });
    invariant(actual.stat.dev === item.dev && actual.stat.ino === item.ino && actual.sha256 === item.sha256
      && (actual.stat.mode & 0o7777) === item.mode, 'installed target binding differs');
  }
  for (const item of receipt.directories) {
    const stat = fs.lstatSync(item.path);
    invariant(stat.isDirectory() && !stat.isSymbolicLink() && stat.uid === uid
      && stat.dev === item.dev && stat.ino === item.ino && (stat.mode & 0o7777) === item.mode,
      'installed directory binding differs');
    const children = receipt.files.filter(file => path.dirname(file.path) === item.path).map(file => path.basename(file.path));
    children.push(...receipt.directories.filter(directory => path.dirname(directory.path) === item.path).map(directory => path.basename(directory.path)));
    if (path.dirname(target.receipt) === item.path) children.push(path.basename(target.receipt));
    invariant(JSON.stringify(fs.readdirSync(item.path).sort()) === JSON.stringify(children.sort()),
      'installed directory inventory differs');
  }
  invariant(receiptBinding.stat.uid === uid && receiptBinding.sha256 === sha256(receiptBinding.bytes),
    'active receipt binding differs');
}
function receiptFromBinding(receiptBinding, target, expectedSha) {
  let value;
  try { value = JSON.parse(receiptBinding.bytes); }
  catch { throw new InstallError('active release receipt JSON is invalid'); }
  invariant(receiptBinding.bytes.equals(canonical(value)), 'active release receipt is not canonical');
  return validateReceipt(value, target, expectedSha);
}
function validateBuildReceiptIdentity(bindingValue, dockerPolicy) {
  let value;
  try { value = JSON.parse(bindingValue.bytes); }
  catch { throw new InstallError('controller build receipt JSON is invalid'); }
  exactKeys(value, ['schemaVersion', 'scope', 'wrapperPath', 'wrapperSha256', 'wrapperSourceSha256',
    'compilerPath', 'compilerSha256', 'compilerTarget', 'hostPlatform', 'hostArchitecture',
    'binaryFormat', 'serviceUser', 'serviceUid', 'serviceGroup', 'serviceGid',
    'serviceUidUnique', 'serviceGidUnique', 'supplementaryGroupCount', 'builtAt'],
  'controller build receipt');
  invariant(bindingValue.bytes.equals(canonical(value)), 'controller build receipt is not canonical');
  invariant(value.schemaVersion === 1 && value.scope === 'neryth-ai-eval-controller-build-v1'
    && value.serviceUser === dockerPolicy.authority.serviceUser
    && value.serviceUid === dockerPolicy.authority.serviceUid
    && value.serviceGroup === dockerPolicy.authority.serviceGroup
    && value.serviceGid === dockerPolicy.authority.serviceGid
    && value.serviceUidUnique === true && value.serviceGidUnique === true
    && value.supplementaryGroupCount === 0,
  'controller build receipt dedicated identity is invalid');
  return value;
}
function verifyInstall(expectedSha, dependencies = {}) {
  requireAuthority(dependencies); verifyInstalledAuthority(expectedSha, dependencies);
  const target = paths(dependencies, expectedSha); const uid = dependencies.rootUid ?? 0;
  invariant(!pathExists(target.journal), 'pending publication journal exists');
  if (dependencies.production !== false) safeRootAncestors(path.join(target.trustRoot, 'docker-authority.json'));
  const dockerPolicy = validateDockerPolicy(boundRead(path.join(target.trustRoot, 'docker-authority.json'),
    'installed Docker authority policy', { uid, mode: 0o600, maxBytes: 128 * 1024 }));
  verifyServiceIdentity(dockerPolicy, dependencies);
  validateBuildReceiptIdentity(boundRead(target.buildReceipt, 'installed controller build receipt', {
    uid, mode: 0o644, maxBytes: 64 * 1024,
  }), dockerPolicy);
  const receiptBinding = boundRead(target.receipt, 'active release receipt', { uid, mode: 0o644, maxBytes: 512 * 1024 });
  const receipt = receiptFromBinding(receiptBinding, target, expectedSha);
  attestReceiptTargets(receipt, target, receiptBinding, uid);
  gitAttest(target.sourceRoot, expectedSha, dependencies); return receipt;
}
function assertNoUnjournaledInstall(target) {
  const exactTargets = [...expectedReceiptFiles(target), target.receipt, target.release, target.dockerConfigRoot];
  invariant(exactTargets.every(file => !pathExists(file)),
    'unjournaled AI evaluator installation state exists');
}
function rollbackInstall(expectedSha, dependencies = {}) {
  requireAuthority(dependencies); verifyInstalledAuthority(expectedSha, dependencies);
  const target = paths(dependencies, expectedSha); const uid = dependencies.rootUid ?? 0;
  if (pathExists(target.journal)) return recoverJournal(dependencies);
  if (!pathExists(target.receipt)) { assertNoUnjournaledInstall(target); return false; }
  const receiptBinding = boundRead(target.receipt, 'active release receipt', { uid, mode: 0o644, maxBytes: 512 * 1024 });
  const receipt = receiptFromBinding(receiptBinding, target, expectedSha);
  attestReceiptTargets(receipt, target, receiptBinding, uid);
  const journal = { schemaVersion: 1, scope: SCOPE, phase: 'rollback', expectedSha,
    activeReceipt: receipt, activeReceiptBinding: receiptBindingRecord(target, receiptBinding),
    nextStep: 0, activeStep: null };
  journalWrite(target.journal, journal);
  return recoverJournal(dependencies);
}
function parse(argv) {
  const mode = argv[0]; invariant(['plan', 'apply', 'verify', 'rollback'].includes(mode), 'expected plan|apply|verify|rollback');
  const expectedLength = mode === 'plan' ? 13 : mode === 'apply' ? 5 : 3;
  invariant(argv.length === expectedLength, `${mode} requires exact argv`);
  const take = (flag) => { invariant(argv.filter(value => value === flag).length === 1, `missing or repeated ${flag}`);
    const index = argv.indexOf(flag); invariant(index > 0 && index + 1 < argv.length, `missing ${flag}`); return argv[index + 1]; };
  const expectedSha = take('--expected-sha');
  invariant(SHA40.test(expectedSha), 'expected SHA must be full lowercase hex');
  if (mode === 'plan') return { mode, options: { expectedSha, repo: take('--repo'), output: take('--output'), allowedSigners: take('--allowed-signers'), egressPolicy: take('--egress-policy'), dockerAuthority: take('--docker-authority') } };
  if (mode === 'apply') return { mode, options: { expectedSha, packageRoot: take('--package') } };
  invariant(argv.length === 3, 'verify/rollback require exact argv'); return { mode, options: { expectedSha } };
}
function main() {
  const { mode, options } = parse(process.argv.slice(2)); let result;
  if (mode === 'plan') result = planPackage(options);
  else if (mode === 'apply') result = applyPackage(options);
  else if (mode === 'verify') result = verifyInstall(options.expectedSha);
  else result = rollbackInstall(options.expectedSha);
  process.stdout.write(canonical({ ok: true, mode, expectedSha: options.expectedSha, result }));
}
if (require.main === module) { try { main(); } catch (error) { process.stderr.write(`${error.message}\n`); process.exitCode = 1; } }
module.exports = { InstallError, PROD, SOURCE_FILES, POLICY_FILES, DOCKER_CONTEXT, DOCKER_CONTEXT_STORE_ID,
  sha256, boundRead, planPackage, bindPackage, dockerConfigArtifacts,
  applyPackage, verifyInstall, rollbackInstall, recoverJournal, verifyInstalledAuthority,
  readServiceIdentity, validateDockerPolicy, validatePolicyFiles, validateReceipt, parse, paths };
