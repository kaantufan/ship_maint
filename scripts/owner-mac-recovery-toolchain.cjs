#!/usr/bin/env node
'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const TOOLCHAIN_ROOT = '/opt/neryth/owner-mac-recovery/toolchains/v1';
const AUTHORITY_NAME = 'recovery-tools.json';
const APPROVED_POSTGRES_SOURCE_SHA256 =
  'c1575341fa7bd40f5274ea465b34390f4dc64cdd0770af327005caaeb9f6b7ed';
const TOOL_DEFINITIONS = Object.freeze({
  gpg: Object.freeze({ relativePath: 'bin/gpg', version: 'gpg (GnuPG) 2.5.21' }),
  gpg_agent: Object.freeze({
    relativePath: 'bin/gpg-agent', version: 'gpg-agent (GnuPG) 2.5.21',
  }),
  gpg_connect_agent: Object.freeze({
    relativePath: 'bin/gpg-connect-agent', version: 'gpg-connect-agent (GnuPG) 2.5.21',
  }),
  gpgconf: Object.freeze({ relativePath: 'bin/gpgconf', version: 'gpgconf (GnuPG) 2.5.21' }),
  node: Object.freeze({ relativePath: 'bin/node', version: 'v22.13.1' }),
  pg_restore: Object.freeze({
    relativePath: 'bin/pg_restore', version: 'pg_restore (PostgreSQL) 16.15',
  }),
  pinentry: Object.freeze({
    relativePath: 'bin/pinentry-tty', version: 'pinentry-tty (pinentry) 1.3.1',
  }),
});

class ToolchainInstallError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ToolchainInstallError';
  }
}

function invariant(condition, message) {
  if (!condition) throw new ToolchainInstallError(message);
}

function normalized(value) {
  if (Array.isArray(value)) return value.map(normalized);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, normalized(value[key])]));
  }
  return value;
}

function canonicalBytes(value) {
  return Buffer.from(`${JSON.stringify(normalized(value))}\n`, 'utf8');
}

function sha256(bytes) {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

function parseCanonicalJson(bytes, label) {
  invariant(Buffer.isBuffer(bytes) && bytes.length > 0 && bytes.length <= 512 * 1024,
    `${label} is outside the safe size bound`);
  let value;
  try {
    value = JSON.parse(bytes.toString('utf8'));
  } catch {
    throw new ToolchainInstallError(`${label} is not valid JSON`);
  }
  invariant(bytes.equals(canonicalBytes(value)), `${label} is not canonical JSON`);
  return value;
}

function readSingleLinkFile(file, { expectedUid, expectedMode, maxBytes = 1024 * 1024 * 1024 }) {
  const before = fs.lstatSync(file, { bigint: true });
  invariant(before.isFile() && !before.isSymbolicLink(), `${file} is not a regular file`);
  invariant(before.nlink === 1n, `${file} must have one link`);
  invariant(Number(before.uid) === expectedUid, `${file} has an unexpected owner`);
  invariant(Number(before.mode & 0o777n) === expectedMode, `${file} has an unexpected mode`);
  invariant(before.size > 0n && before.size <= BigInt(maxBytes), `${file} has an unsafe size`);
  const descriptor = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    const opened = fs.fstatSync(descriptor, { bigint: true });
    invariant(opened.dev === before.dev && opened.ino === before.ino && opened.nlink === 1n,
      `${file} changed while opening`);
    const bytes = fs.readFileSync(descriptor);
    const afterRead = fs.fstatSync(descriptor, { bigint: true });
    invariant(afterRead.dev === opened.dev && afterRead.ino === opened.ino
      && afterRead.size === opened.size && afterRead.mtimeNs === opened.mtimeNs
      && afterRead.ctimeNs === opened.ctimeNs && afterRead.nlink === 1n,
    `${file} changed while reading`);
    return Object.freeze({ bytes, sha256: sha256(bytes), stat: opened });
  } finally {
    fs.closeSync(descriptor);
  }
}

function assertDirectory(directory, { expectedUid, allowedModes }) {
  const stat = fs.lstatSync(directory, { bigint: true });
  invariant(stat.isDirectory() && !stat.isSymbolicLink(), `${directory} is not a real directory`);
  invariant(Number(stat.uid) === expectedUid, `${directory} has an unexpected owner`);
  invariant(allowedModes.includes(Number(stat.mode & 0o777n)), `${directory} has an unsafe mode`);
  return stat;
}

function listRuntimeFiles(bundleRoot) {
  const files = [];
  for (const directoryName of ['bin', 'lib']) {
    const directory = path.join(bundleRoot, directoryName);
    invariant(fs.existsSync(directory), `${directoryName} directory is missing`);
    for (const name of fs.readdirSync(directory).sort()) {
      invariant(name.length > 0 && name === path.basename(name) && !name.startsWith('.'),
        'runtime filename is unsafe');
      const file = path.join(directory, name);
      invariant(fs.lstatSync(file).isFile(), 'runtime directories may contain only files');
      files.push(file);
    }
  }
  return files;
}

function buildAuthority(bundleRoot, options = {}) {
  const finalRoot = options.finalRoot || TOOLCHAIN_ROOT;
  const expectedUid = options.expectedUid ?? process.getuid();
  assertDirectory(bundleRoot, { expectedUid, allowedModes: [0o700, 0o755] });
  const runtime = listRuntimeFiles(bundleRoot).map((file) => {
    const relative = path.relative(bundleRoot, file);
    invariant(!relative.startsWith('..') && !path.isAbsolute(relative), 'runtime path escaped bundle');
    const inspected = readSingleLinkFile(file, { expectedUid, expectedMode: 0o555 });
    return Object.freeze({
      bytes: inspected.bytes.length,
      mode: 0o555,
      path: path.posix.join(finalRoot, relative.split(path.sep).join('/')),
      sha256: inspected.sha256,
    });
  });
  const runtimeByPath = new Map(runtime.map((item) => [item.path, item]));
  const tools = {};
  for (const [name, definition] of Object.entries(TOOL_DEFINITIONS)) {
    const toolPath = path.posix.join(finalRoot, definition.relativePath);
    const item = runtimeByPath.get(toolPath);
    invariant(item, `required recovery tool is missing: ${name}`);
    tools[name] = Object.freeze({ path: toolPath, sha256: item.sha256, version: definition.version });
  }
  return Object.freeze({
    dependency_policy: 'bundle-only-no-relative-loads-v1',
    gpg_agent_policy: Object.freeze({
      process_attestation: 'gpg-connect-agent-getinfo-pid-plus-ps-comm-v1',
      socket_name: 'S.gpg-agent',
      version: 1,
    }),
    platform: 'darwin-arm64',
    postgres_policy: Object.freeze({
      pg_restore_version: TOOL_DEFINITIONS.pg_restore.version,
      source_tar_sha256: APPROVED_POSTGRES_SOURCE_SHA256,
      version: '16.15',
    }),
    runtime: Object.freeze(runtime),
    toolchain: 'neryth-owner-mac-recovery-v1',
    tools: Object.freeze(tools),
    version: 1,
  });
}

function parseOtoolDependencies(output) {
  invariant(typeof output === 'string', 'otool output is invalid');
  return output.split('\n').slice(1).map((line) => line.trim())
    .filter(Boolean).map((line) => line.split(' (compatibility version ')[0]);
}

function runExact(command, args, options = {}) {
  const result = (options.spawn || spawnSync)(command, args, {
    encoding: 'utf8',
    env: options.env || { HOME: '/var/empty', LANG: 'C', LC_ALL: 'C', PATH: '/usr/bin:/bin' },
    gid: options.gid,
    maxBuffer: 4 * 1024 * 1024,
    uid: options.uid,
  });
  invariant(result.status === 0, `${options.label || path.basename(command)} failed`);
  return result.stdout;
}

function validateDependencyClosure(bundleRoot, authority, options = {}) {
  const finalRoot = options.finalRoot || TOOLCHAIN_ROOT;
  const runtimePaths = new Set(authority.runtime.map((item) => item.path));
  for (const item of authority.runtime) {
    const relative = path.relative(finalRoot, item.path);
    invariant(!relative.startsWith('..') && !path.isAbsolute(relative), 'authority runtime path escaped root');
    const stagedFile = path.join(bundleRoot, relative);
    const output = options.otool
      ? options.otool(stagedFile)
      : runExact('/usr/bin/otool', ['-L', stagedFile], { label: 'Mach-O dependency probe' });
    for (const dependency of parseOtoolDependencies(output)) {
      invariant(!dependency.startsWith('@') && !dependency.startsWith('/opt/homebrew/')
        && !dependency.startsWith('/usr/local/'), 'runtime has a mutable or relative dependency');
      invariant(dependency.startsWith('/usr/lib/') || dependency.startsWith('/System/Library/')
        || runtimePaths.has(dependency), 'runtime dependency is outside the authority closure');
    }
  }
}

function validateBundle(bundleRoot, authority, options = {}) {
  const expectedUid = options.expectedUid ?? process.getuid();
  const expected = buildAuthority(bundleRoot, { expectedUid, finalRoot: options.finalRoot });
  invariant(canonicalBytes(expected).equals(canonicalBytes(authority)),
    'recovery authority does not match staged runtime bytes');
  validateDependencyClosure(bundleRoot, authority, options);
  if (options.verifyCodeSignatures !== false) {
    for (const file of listRuntimeFiles(bundleRoot)) {
      runExact('/usr/bin/codesign', ['--verify', '--strict', file], {
        label: 'recovery runtime code-signature verification',
      });
    }
  }
  if (options.probeVersions !== false) {
    const environment = {
      DYLD_LIBRARY_PATH: path.join(bundleRoot, 'lib'),
      HOME: '/var/empty', LANG: 'C', LC_ALL: 'C', PATH: '/usr/bin:/bin',
    };
    for (const [name, definition] of Object.entries(TOOL_DEFINITIONS)) {
      const firstLine = runExact(path.join(bundleRoot, definition.relativePath), ['--version'], {
        env: environment, label: `${name} version probe`,
      }).split('\n')[0];
      invariant(firstLine === definition.version, `${name} version differs from its authority`);
    }
  }
  return expected;
}

function fsyncDirectory(directory) {
  const descriptor = fs.openSync(directory, fs.constants.O_RDONLY);
  try { fs.fsyncSync(descriptor); } finally { fs.closeSync(descriptor); }
}

function setDirectoryAuthority(directory, publicationUid, publicationGid, mode) {
  const descriptor = fs.openSync(directory, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    const before = fs.fstatSync(descriptor);
    invariant(before.isDirectory(), `${directory} is not a directory`);
    fs.fchownSync(descriptor, publicationUid, publicationGid);
    fs.fchmodSync(descriptor, mode);
    fs.fsyncSync(descriptor);
    const after = fs.fstatSync(descriptor);
    invariant(after.isDirectory() && after.uid === publicationUid
      && (after.mode & 0o777) === mode, `${directory} authority publication failed`);
  } finally {
    fs.closeSync(descriptor);
  }
}

function prepareAuthorityRoot(authorityRoot, publicationUid, publicationGid) {
  const trustedParent = path.dirname(authorityRoot);
  assertDirectory(trustedParent, {
    expectedUid: publicationUid,
    allowedModes: [0o700, 0o755],
  });
  if (!fs.existsSync(authorityRoot)) fs.mkdirSync(authorityRoot, { mode: 0o755 });
  assertDirectory(authorityRoot, {
    expectedUid: publicationUid,
    allowedModes: [0o700, 0o755],
  });
  setDirectoryAuthority(authorityRoot, publicationUid, publicationGid, 0o755);
  fsyncDirectory(trustedParent);
}

function copyRuntimeTree(sourceRoot, destinationRoot, authority, finalRoot,
  publicationUid, publicationGid) {
  const binDirectory = path.join(destinationRoot, 'bin');
  const libDirectory = path.join(destinationRoot, 'lib');
  fs.mkdirSync(binDirectory, { mode: 0o755 });
  fs.mkdirSync(libDirectory, { mode: 0o755 });
  setDirectoryAuthority(binDirectory, publicationUid, publicationGid, 0o755);
  setDirectoryAuthority(libDirectory, publicationUid, publicationGid, 0o755);
  for (const item of authority.runtime) {
    const relative = path.relative(finalRoot, item.path);
    invariant(!relative.startsWith('..') && !path.isAbsolute(relative),
      'runtime authority escaped the installation root');
    const source = path.join(sourceRoot, relative);
    const destination = path.join(destinationRoot, relative);
    fs.copyFileSync(source, destination, fs.constants.COPYFILE_EXCL);
    const descriptor = fs.openSync(destination, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    try {
      fs.fchownSync(descriptor, publicationUid, publicationGid);
      fs.fchmodSync(descriptor, 0o555);
      fs.fsyncSync(descriptor);
    } finally {
      fs.closeSync(descriptor);
    }
  }
  const manifest = path.join(destinationRoot, AUTHORITY_NAME);
  const descriptor = fs.openSync(manifest, fs.constants.O_WRONLY | fs.constants.O_CREAT
    | fs.constants.O_EXCL, 0o444);
  try {
    fs.fchownSync(descriptor, publicationUid, publicationGid);
    fs.fchmodSync(descriptor, 0o444);
    fs.writeFileSync(descriptor, canonicalBytes(authority));
    fs.fsyncSync(descriptor);
  } finally {
    fs.closeSync(descriptor);
  }
  fsyncDirectory(path.join(destinationRoot, 'bin'));
  fsyncDirectory(path.join(destinationRoot, 'lib'));
  fsyncDirectory(destinationRoot);
}

function validateSourceCheckout({ sourceRoot, expectedSha, ownerUid, ownerGid, gitPath, spawn }) {
  invariant(path.isAbsolute(sourceRoot) && fs.realpathSync.native(sourceRoot) === sourceRoot,
    'source checkout path is not canonical');
  invariant(/^[0-9a-f]{40}$/.test(expectedSha), 'expected source SHA is invalid');
  const environment = {
    GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', HOME: '/var/empty',
    LANG: 'C', LC_ALL: 'C', PATH: '/usr/bin:/bin',
  };
  const head = runExact(gitPath, ['-C', sourceRoot, 'rev-parse', 'HEAD'], {
    env: environment, gid: ownerGid, label: 'source HEAD verification', spawn, uid: ownerUid,
  }).trim();
  invariant(head === expectedSha, 'source checkout HEAD differs from expected SHA');
  const status = runExact(gitPath, ['-C', sourceRoot, 'status', '--porcelain=v1', '--untracked-files=all'], {
    env: environment, gid: ownerGid, label: 'source cleanliness verification', spawn, uid: ownerUid,
  });
  invariant(status === '', 'source checkout is not clean');
}

function installBundle(options) {
  const destination = options.destination || TOOLCHAIN_ROOT;
  const parent = path.dirname(destination);
  const authorityRoot = path.dirname(parent);
  const expectedUid = options.expectedUid;
  const publicationUid = options.publicationUid ?? 0;
  const publicationGid = options.publicationGid ?? 0;
  invariant(Number.isSafeInteger(publicationUid) && publicationUid >= 0
    && Number.isSafeInteger(publicationGid) && publicationGid >= 0,
  'publication identity is invalid');
  const authorityPath = path.join(options.bundleRoot, AUTHORITY_NAME);
  const authorityBinding = readSingleLinkFile(authorityPath, {
    expectedMode: 0o444, expectedUid, maxBytes: 512 * 1024,
  });
  const authority = parseCanonicalJson(authorityBinding.bytes, 'recovery tool authority');
  validateBundle(options.bundleRoot, authority, {
    expectedUid, finalRoot: destination, otool: options.otool,
    probeVersions: options.probeVersions, verifyCodeSignatures: options.verifyCodeSignatures,
  });
  prepareAuthorityRoot(authorityRoot, publicationUid, publicationGid);
  if (fs.existsSync(destination)) {
    const installedBinding = readSingleLinkFile(path.join(destination, AUTHORITY_NAME), {
      expectedMode: 0o444, expectedUid: publicationUid, maxBytes: 512 * 1024,
    });
    invariant(installedBinding.bytes.equals(authorityBinding.bytes),
      'installed recovery authority differs from requested bytes');
    validateBundle(destination, authority, {
      expectedUid: publicationUid, finalRoot: destination, otool: options.otool,
      probeVersions: options.probeVersions, verifyCodeSignatures: options.verifyCodeSignatures,
    });
    return Object.freeze({ installed: false, authoritySha256: authorityBinding.sha256 });
  }
  const createdParent = fs.mkdirSync(parent, { mode: 0o755, recursive: true });
  invariant(createdParent === undefined || path.resolve(createdParent) === parent,
    'recovery toolchain installation would create an uncommissioned ancestor');
  if (createdParent !== undefined) {
    setDirectoryAuthority(parent, publicationUid, publicationGid, 0o755);
    fsyncDirectory(path.dirname(parent));
  }
  assertDirectory(parent, { expectedUid: publicationUid, allowedModes: [0o755] });
  const lockPath = path.join(parent, '.v1.install.lock');
  let lockDescriptor;
  try {
    lockDescriptor = fs.openSync(lockPath, fs.constants.O_WRONLY | fs.constants.O_CREAT
      | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
    fs.writeFileSync(lockDescriptor, canonicalBytes({ destination, pid: process.pid }));
    fs.fsyncSync(lockDescriptor);
    fsyncDirectory(parent);
  } catch (error) {
    if (lockDescriptor !== undefined) fs.closeSync(lockDescriptor);
    throw new ToolchainInstallError(`recovery toolchain install lock is unavailable: ${error.message}`);
  }
  const staging = fs.mkdtempSync(path.join(parent, '.v1.installing-'));
  setDirectoryAuthority(staging, publicationUid, publicationGid, 0o755);
  let published = false;
  try {
    copyRuntimeTree(options.bundleRoot, staging, authority, destination,
      publicationUid, publicationGid);
    fs.renameSync(staging, destination);
    published = true;
    fsyncDirectory(parent);
    validateBundle(destination, authority, {
      expectedUid: publicationUid, finalRoot: destination, otool: options.otool,
      probeVersions: options.probeVersions, verifyCodeSignatures: options.verifyCodeSignatures,
    });
    return Object.freeze({ installed: true, authoritySha256: authorityBinding.sha256 });
  } finally {
    if (!published && fs.existsSync(staging)) fs.rmSync(staging, { recursive: true });
    if (lockDescriptor !== undefined) fs.closeSync(lockDescriptor);
    if (fs.existsSync(lockPath)) fs.unlinkSync(lockPath);
    fsyncDirectory(parent);
  }
}

function verifyInstalledBundle(options = {}) {
  const destination = options.destination || TOOLCHAIN_ROOT;
  const parent = path.dirname(destination);
  const authorityRoot = path.dirname(parent);
  const publicationUid = options.publicationUid ?? 0;
  const publicationGid = options.publicationGid ?? 0;
  if (!fs.existsSync(authorityRoot)) return Object.freeze({ installed: false });
  prepareAuthorityRoot(authorityRoot, publicationUid, publicationGid);
  if (!fs.existsSync(destination)) return Object.freeze({ installed: false });
  const installedBinding = readSingleLinkFile(path.join(destination, AUTHORITY_NAME), {
    expectedMode: 0o444,
    expectedUid: publicationUid,
    maxBytes: 512 * 1024,
  });
  const authority = parseCanonicalJson(installedBinding.bytes, 'installed recovery tool authority');
  validateBundle(destination, authority, {
    expectedUid: publicationUid,
    finalRoot: destination,
    otool: options.otool,
    probeVersions: options.probeVersions,
    verifyCodeSignatures: options.verifyCodeSignatures,
  });
  return Object.freeze({ installed: true, authoritySha256: installedBinding.sha256 });
}

function parseArguments(arguments_) {
  const values = {};
  for (let index = 0; index < arguments_.length; index += 2) {
    const flag = arguments_[index];
    invariant(/^--[a-z-]+$/.test(flag) && index + 1 < arguments_.length
      && !Object.hasOwn(values, flag), 'invalid or duplicate argument');
    values[flag] = arguments_[index + 1];
  }
  return values;
}

function main() {
  const [command, ...rest] = process.argv.slice(2);
  const args = parseArguments(rest);
  if (command === 'build-authority') {
    invariant(Object.keys(args).sort().join(',') === '--bundle,--output',
      'build-authority requires --bundle and --output');
    const authority = buildAuthority(path.resolve(args['--bundle']));
    const output = path.resolve(args['--output']);
    const descriptor = fs.openSync(output, fs.constants.O_WRONLY | fs.constants.O_CREAT
      | fs.constants.O_EXCL, 0o444);
    try {
      fs.writeFileSync(descriptor, canonicalBytes(authority));
      fs.fsyncSync(descriptor);
    } finally {
      fs.closeSync(descriptor);
    }
    process.stdout.write(`${sha256(canonicalBytes(authority))}\n`);
    return;
  }
  if (command === 'install') {
    invariant(process.platform === 'darwin' && process.arch === 'arm64' && process.getuid() === 0,
      'recovery toolchain installation requires root on darwin-arm64');
    const required = [
      '--bundle', '--expected-sha', '--owner-gid', '--owner-uid', '--source-root',
    ];
    invariant(Object.keys(args).sort().join(',') === required.sort().join(','),
      'install requires the exact production argument set');
    const ownerUid = Number(args['--owner-uid']);
    const ownerGid = Number(args['--owner-gid']);
    invariant(Number.isSafeInteger(ownerUid) && ownerUid > 0
      && Number.isSafeInteger(ownerGid) && ownerGid > 0,
    'owner identity is invalid');
    invariant(process.env.SUDO_UID === String(ownerUid) && process.env.SUDO_GID === String(ownerGid),
      'sudo caller identity differs from the requested owner');
    validateSourceCheckout({
      expectedSha: args['--expected-sha'], gitPath: '/opt/neryth/bin/git',
      ownerGid, ownerUid, sourceRoot: path.resolve(args['--source-root']),
    });
    const result = installBundle({
      bundleRoot: path.resolve(args['--bundle']), expectedUid: ownerUid,
    });
    process.stdout.write(`${JSON.stringify(result)}\n`);
    return;
  }
  if (command === 'verify-installed') {
    invariant(process.platform === 'darwin' && process.arch === 'arm64' && process.getuid() === 0,
      'installed recovery toolchain verification requires root on darwin-arm64');
    const required = ['--expected-sha', '--owner-gid', '--owner-uid', '--source-root'];
    invariant(Object.keys(args).sort().join(',') === required.sort().join(','),
      'verify-installed requires the exact production argument set');
    const ownerUid = Number(args['--owner-uid']);
    const ownerGid = Number(args['--owner-gid']);
    invariant(Number.isSafeInteger(ownerUid) && ownerUid > 0
      && Number.isSafeInteger(ownerGid) && ownerGid > 0,
    'owner identity is invalid');
    invariant(process.env.SUDO_UID === String(ownerUid) && process.env.SUDO_GID === String(ownerGid),
      'sudo caller identity differs from the requested owner');
    validateSourceCheckout({
      expectedSha: args['--expected-sha'], gitPath: '/opt/neryth/bin/git',
      ownerGid, ownerUid, sourceRoot: path.resolve(args['--source-root']),
    });
    process.stdout.write(`${JSON.stringify(verifyInstalledBundle())}\n`);
    return;
  }
  throw new ToolchainInstallError('unknown recovery toolchain command');
}

if (require.main === module) {
  try {
    main();
  } catch (error) {
    process.stderr.write(`OWNER_MAC_RECOVERY_TOOLCHAIN_REFUSED: ${error.message}\n`);
    process.exitCode = 1;
  }
}

module.exports = Object.freeze({
  APPROVED_POSTGRES_SOURCE_SHA256,
  TOOLCHAIN_ROOT,
  TOOL_DEFINITIONS,
  ToolchainInstallError,
  buildAuthority,
  canonicalBytes,
  installBundle,
  parseOtoolDependencies,
  validateBundle,
  validateDependencyClosure,
  validateSourceCheckout,
  verifyInstalledBundle,
});
