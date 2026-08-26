#!/usr/bin/env node
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const contract = require('./lib/owner-mac-recovery-contract.cjs');
const toolchain = require('./owner-mac-recovery-toolchain.cjs');

const ownerUid = process.getuid();
const ownerGid = process.getgid();
const systemOnlyOtool = (file) => `${file}:\n\t/usr/lib/libSystem.B.dylib (compatibility version 1.0.0, current version 1.0.0)\n`;

function withTemporaryDirectory(run) {
  const temporaryRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-recovery-toolchain-test-'));
  const directory = path.join(temporaryRoot, 'workspace');
  try {
    fs.mkdirSync(directory, { mode: 0o700 });
    fs.chmodSync(directory, 0o700);
    return run(directory);
  } finally {
    fs.chmodSync(temporaryRoot, 0o700);
    fs.rmSync(temporaryRoot, { recursive: true });
  }
}

function makeBundle(root, finalRoot, mutation = '') {
  fs.mkdirSync(path.join(root, 'bin'), { recursive: true, mode: 0o755 });
  fs.mkdirSync(path.join(root, 'lib'), { recursive: true, mode: 0o755 });
  const runtime = [
    'bin/gpg', 'bin/gpg-agent', 'bin/gpg-connect-agent', 'bin/gpgconf',
    'bin/node', 'bin/pg_restore', 'bin/pinentry-tty', 'lib/libpq.5.dylib',
  ];
  for (const relative of runtime) {
    const file = path.join(root, relative);
    fs.writeFileSync(file, `${relative}:${mutation || 'trusted'}\n`, { mode: 0o555 });
    fs.chmodSync(file, 0o555);
  }
  const authority = toolchain.buildAuthority(root, { expectedUid: ownerUid, finalRoot });
  fs.writeFileSync(path.join(root, 'recovery-tools.json'), toolchain.canonicalBytes(authority), {
    flag: 'wx', mode: 0o444,
  });
  fs.chmodSync(path.join(root, 'recovery-tools.json'), 0o444);
  return authority;
}

function validateTestBundle(bundle, authority, finalRoot, otool = systemOnlyOtool) {
  return toolchain.validateBundle(bundle, authority, {
    expectedUid: ownerUid,
    finalRoot,
    otool,
    probeVersions: false,
    verifyCodeSignatures: false,
  });
}

test('builds the exact canonical recovery authority accepted by the runtime contract', () => {
  withTemporaryDirectory((directory) => {
    const finalRoot = toolchain.TOOLCHAIN_ROOT;
    const bundle = path.join(directory, 'bundle');
    fs.mkdirSync(bundle, { mode: 0o700 });
    const authority = makeBundle(bundle, finalRoot);

    assert.equal(authority.toolchain, 'neryth-owner-mac-recovery-v1');
    assert.equal(authority.platform, 'darwin-arm64');
    assert.equal(authority.postgres_policy.source_tar_sha256,
      toolchain.APPROVED_POSTGRES_SOURCE_SHA256);
    assert.deepEqual(Object.keys(authority.tools).sort(), Object.keys(toolchain.TOOL_DEFINITIONS).sort());
    assert.equal(authority.runtime.length, 8);
    assert.deepEqual(contract.validateRecoveryToolAuthority(authority), authority);
    assert.deepEqual(validateTestBundle(bundle, authority, finalRoot), authority);
  });
});

test('rejects runtime symlinks, hard links, modes, and bytes outside the authority', () => {
  withTemporaryDirectory((directory) => {
    const finalRoot = path.join(directory, 'installed', 'v1');
    const cases = [
      ['symlink', (bundle) => {
        fs.unlinkSync(path.join(bundle, 'bin/node'));
        fs.symlinkSync('/bin/echo', path.join(bundle, 'bin/node'));
      }],
      ['hard link', (bundle) => {
        fs.linkSync(path.join(bundle, 'bin/node'), path.join(bundle, 'bin/node.alias'));
      }],
      ['mode', (bundle) => fs.chmodSync(path.join(bundle, 'bin/node'), 0o755)],
      ['digest', (bundle) => {
        fs.chmodSync(path.join(bundle, 'bin/node'), 0o755);
        fs.appendFileSync(path.join(bundle, 'bin/node'), 'foreign');
        fs.chmodSync(path.join(bundle, 'bin/node'), 0o555);
      }],
    ];
    for (const [label, mutate] of cases) {
      const bundle = path.join(directory, label.replace(' ', '-'));
      fs.mkdirSync(bundle, { mode: 0o700 });
      const authority = makeBundle(bundle, finalRoot);
      mutate(bundle);
      assert.throws(() => validateTestBundle(bundle, authority, finalRoot),
        toolchain.ToolchainInstallError, label);
    }
  });
});

test('accepts only system or exact authority dependencies', () => {
  withTemporaryDirectory((directory) => {
    const finalRoot = path.join(directory, 'installed', 'v1');
    const bundle = path.join(directory, 'bundle');
    fs.mkdirSync(bundle, { mode: 0o700 });
    const authority = makeBundle(bundle, finalRoot);
    const bundledLibrary = path.join(finalRoot, 'lib/libpq.5.dylib');
    validateTestBundle(bundle, authority, finalRoot,
      (file) => `${file}:\n\t/usr/lib/libSystem.B.dylib (compatibility version 1.0.0, current version 1.0.0)\n\t${bundledLibrary} (compatibility version 5.0.0, current version 5.0.0)\n`);

    for (const dependency of ['@rpath/libpq.5.dylib', '/opt/homebrew/lib/libpq.5.dylib',
      '/usr/local/lib/libpq.5.dylib', '/tmp/foreign.dylib']) {
      assert.throws(() => validateTestBundle(bundle, authority, finalRoot,
        (file) => `${file}:\n\t${dependency} (compatibility version 1.0.0, current version 1.0.0)\n`),
      toolchain.ToolchainInstallError);
    }
  });
});

test('binds source verification to exact clean SHA with scrubbed Git configuration', () => {
  withTemporaryDirectory((directory) => {
    const expectedSha = 'a'.repeat(40);
    const calls = [];
    const spawn = (command, args, options) => {
      calls.push({ command, args, options });
      return { status: 0, stdout: args.includes('rev-parse') ? `${expectedSha}\n` : '' };
    };
    toolchain.validateSourceCheckout({
      sourceRoot: fs.realpathSync.native(directory), expectedSha,
      ownerUid: 501, ownerGid: 20, gitPath: '/opt/neryth/bin/git', spawn,
    });
    assert.equal(calls.length, 2);
    assert.equal(calls[0].options.env.HOME, '/var/empty');
    assert.equal(calls[0].options.env.GIT_CONFIG_GLOBAL, '/dev/null');
    assert.equal(calls[0].options.uid, 501);
    assert.equal(calls[0].options.gid, 20);

    assert.throws(() => toolchain.validateSourceCheckout({
      sourceRoot: fs.realpathSync.native(directory), expectedSha,
      ownerUid: 501, ownerGid: 20, gitPath: '/opt/neryth/bin/git',
      spawn: (_command, args) => ({ status: 0, stdout: args.includes('rev-parse')
        ? `${'b'.repeat(40)}\n` : '' }),
    }), /HEAD differs/);
    assert.throws(() => toolchain.validateSourceCheckout({
      sourceRoot: fs.realpathSync.native(directory), expectedSha,
      ownerUid: 501, ownerGid: 20, gitPath: '/opt/neryth/bin/git',
      spawn: (_command, args) => ({ status: 0, stdout: args.includes('rev-parse')
        ? `${expectedSha}\n` : '?? hostile\n' }),
    }), /not clean/);
  });
});

test('publishes once, revalidates idempotently, and rejects a different authority', () => {
  withTemporaryDirectory((directory) => {
    const destination = path.join(directory, 'toolchains', 'v1');
    const bundle = path.join(directory, 'bundle');
    fs.mkdirSync(bundle, { mode: 0o700 });
    const authority = makeBundle(bundle, destination);
    const options = {
      bundleRoot: bundle, destination, expectedUid: ownerUid,
      publicationGid: ownerGid, publicationUid: ownerUid,
      otool: systemOnlyOtool, probeVersions: false, verifyCodeSignatures: false,
    };
    const installed = toolchain.installBundle(options);
    assert.equal(installed.installed, true);
    assert.equal(fs.statSync(path.join(destination, 'bin/node')).mode & 0o777, 0o555);
    assert.deepEqual(validateTestBundle(destination, authority, destination), authority);
    assert.equal(toolchain.installBundle(options).installed, false);

    const foreign = path.join(directory, 'foreign');
    fs.mkdirSync(foreign, { mode: 0o700 });
    makeBundle(foreign, destination, 'different');
    assert.throws(() => toolchain.installBundle({ ...options, bundleRoot: foreign }),
      /authority differs/);
  });
});

test('reuses only a manifest-bound installed authority before any nondeterministic rebuild', () => {
  withTemporaryDirectory((directory) => {
    const destination = path.join(directory, 'toolchains', 'v1');
    const bundle = path.join(directory, 'bundle');
    fs.mkdirSync(bundle, { mode: 0o700 });
    makeBundle(bundle, destination);
    const options = {
      bundleRoot: bundle, destination, expectedUid: ownerUid,
      publicationGid: ownerGid, publicationUid: ownerUid,
      otool: systemOnlyOtool, probeVersions: false, verifyCodeSignatures: false,
    };
    const installed = toolchain.installBundle(options);
    const verified = toolchain.verifyInstalledBundle(options);
    assert.deepEqual(verified, {
      installed: true,
      authoritySha256: installed.authoritySha256,
    });

    fs.chmodSync(path.join(destination, 'bin/gpg'), 0o755);
    assert.throws(() => toolchain.verifyInstalledBundle(options), /unexpected mode/);
  });
});

test('creates the exact traversable authority root on a clean owner Mac', () => {
  withTemporaryDirectory((directory) => {
    const destination = path.join(directory, 'owner-mac-recovery', 'toolchains', 'v1');
    const bundle = path.join(directory, 'bundle');
    fs.mkdirSync(bundle, { mode: 0o700 });
    makeBundle(bundle, destination);
    const result = toolchain.installBundle({
      bundleRoot: bundle,
      destination,
      expectedUid: ownerUid,
      publicationGid: ownerGid,
      publicationUid: ownerUid,
      otool: systemOnlyOtool,
      probeVersions: false,
      verifyCodeSignatures: false,
    });
    assert.equal(result.installed, true);
    assert.equal(fs.statSync(path.join(directory, 'owner-mac-recovery')).mode & 0o777, 0o755);
    assert.equal(fs.statSync(path.join(directory, 'owner-mac-recovery', 'toolchains')).mode & 0o777,
      0o755);
  });
});

test('re-owns every copied runtime artifact and manifest to the publication authority', () => {
  withTemporaryDirectory((directory) => {
    const destination = path.join(directory, 'toolchains', 'v1');
    const bundle = path.join(directory, 'bundle');
    fs.mkdirSync(bundle, { mode: 0o700 });
    const authority = makeBundle(bundle, destination);
    const originalFchownSync = fs.fchownSync;
    const ownershipCalls = [];
    fs.fchownSync = (descriptor, uid, gid) => {
      ownershipCalls.push({ gid, uid });
      return originalFchownSync(descriptor, uid, gid);
    };
    try {
      toolchain.installBundle({
        bundleRoot: bundle,
        destination,
        expectedUid: ownerUid,
        publicationGid: ownerGid,
        publicationUid: ownerUid,
        otool: systemOnlyOtool,
        probeVersions: false,
        verifyCodeSignatures: false,
      });
    } finally {
      fs.fchownSync = originalFchownSync;
    }
    assert.equal(ownershipCalls.length, authority.runtime.length + 6);
    assert.deepEqual(new Set(ownershipCalls.map(({ gid, uid }) => `${uid}:${gid}`)),
      new Set([`${ownerUid}:${ownerGid}`]));
  });
});

test('publishes a traversable authority tree under the restrictive installer umask', () => {
  withTemporaryDirectory((directory) => {
    const destination = path.join(directory, 'toolchains', 'v1');
    const bundle = path.join(directory, 'bundle');
    fs.mkdirSync(bundle, { mode: 0o700 });
    makeBundle(bundle, destination);
    const previousUmask = process.umask(0o077);
    try {
      toolchain.installBundle({
        bundleRoot: bundle,
        destination,
        expectedUid: ownerUid,
        publicationGid: ownerGid,
        publicationUid: ownerUid,
        otool: systemOnlyOtool,
        probeVersions: false,
        verifyCodeSignatures: false,
      });
    } finally {
      process.umask(previousUmask);
    }
    for (const directoryPath of [path.dirname(path.dirname(destination)),
      path.dirname(destination), destination,
      path.join(destination, 'bin'), path.join(destination, 'lib')]) {
      assert.equal(fs.statSync(directoryPath).mode & 0o777, 0o755, directoryPath);
    }
    assert.equal(fs.statSync(path.join(destination, 'recovery-tools.json')).mode & 0o777, 0o444);
    assert.equal(fs.statSync(path.join(destination, 'bin/gpg')).mode & 0o777, 0o555);
  });
});

test('fails closed when the root publication lock is already held', () => {
  withTemporaryDirectory((directory) => {
    const destination = path.join(directory, 'toolchains', 'v1');
    const parent = path.dirname(destination);
    const bundle = path.join(directory, 'bundle');
    fs.mkdirSync(parent, { recursive: true, mode: 0o755 });
    fs.mkdirSync(bundle, { mode: 0o700 });
    makeBundle(bundle, destination);
    fs.writeFileSync(path.join(parent, '.v1.install.lock'), 'held\n', { mode: 0o600 });
    assert.throws(() => toolchain.installBundle({
      bundleRoot: bundle, destination, expectedUid: ownerUid,
      publicationGid: ownerGid, publicationUid: ownerUid,
      otool: systemOnlyOtool, probeVersions: false, verifyCodeSignatures: false,
    }), /install lock is unavailable/);
    assert.equal(fs.existsSync(destination), false);
  });
});

test('installer pins every upstream source and avoids mutable package-manager runtimes', () => {
  const source = fs.readFileSync(path.join(__dirname, 'install-owner-mac-recovery-toolchain.sh'), 'utf8');
  assert.ok(source.includes(' verify-installed '));
  assert.ok(source.indexOf(' verify-installed ') < source.indexOf('Fetching hash-pinned'));
  const pinned = [
    ['node-v22.13.1-darwin-arm64.tar.gz', '97483ff4361d239a56d038c6335767a56a291e78c10f07446f463f05d9d19b89'],
    ['postgresql-16.15.tar.bz2', 'c1575341fa7bd40f5274ea465b34390f4dc64cdd0770af327005caaeb9f6b7ed'],
    ['gnupg-2.5.21.tar.bz2', 'e3af2c8caa46a66a9329fa7c6880af260451914d819595beabc2c26597b31352'],
    ['pinentry-1.3.1.tar.bz2', 'bc72ee27c7239007ab1896c3c2fae53b076e2c9bd2483dc2769a16902bce8c04'],
    ['libgpg-error-1.61.tar.bz2', '7a85413f2bc354f4f8aa832b718af122e48965e9e0eb9012ee659c13c6385c93'],
    ['libgcrypt-1.12.2.tar.bz2', '7ce33c2492221a0436f96a8500215e9f3e3dcb5fd26a757cd415e7a843babd5e'],
    ['libassuan-3.0.2.tar.bz2', 'd2931cdad266e633510f9970e1a2f346055e351bb19f9b78912475b8074c36f6'],
    ['npth-1.8.tar.bz2', '8bd24b4f23a3065d6e5b26e98aba9ce783ea4fd781069c1b35d149694e90ca3e'],
    ['libksba-1.6.7.tar.bz2', 'cf72510b8ebb4eb6693eef765749d83677a03c79291a311040a5bfd79baab763'],
  ];
  for (const [archive, digest] of pinned) {
    assert.match(source, new RegExp(archive.replaceAll('.', '\\.') + '[\\s\\S]{0,240}' + digest));
  }
  assert.match(source, /PATH=\/opt\/neryth\/bin:\/usr\/bin:\/bin/);
  assert.match(source, /\/usr\/bin\/sudo "\$FIXED_NODE" "\$ROOT_HELPER" install/);
  assert.doesNotMatch(source, /\bbrew\b|\/opt\/homebrew\/bin/);
});
