import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import vm from 'node:vm';
import test from 'node:test';
import { createIosEmbeddedBundleOverride } from './ios-embedded-bundle-control.mjs';
import { createNativeMetroCache } from './native-metro-cache.mjs';

const directory = path.dirname(fileURLToPath(import.meta.url));
const repository = path.resolve(directory, '../..');
const requireMobile = createRequire(path.join(repository, 'mobile/package.json'));
const requireExpo = createRequire(requireMobile.resolve('expo/package.json'));
const cliRoot = path.dirname(requireExpo.resolve('@expo/cli/package.json'));
const parserPath = path.join(cliRoot, 'build/src/utils/resolveArgs.js');
const { resolveCustomBooleanArgsAsync } = requireMobile(parserPath);
const template = path.join(repository, 'mobile/node_modules/expo/template.tgz');
const extracted = spawnSync('/usr/bin/tar', ['-xOf', template,
  'package/ios/HelloWorld.xcodeproj/project.pbxproj'], { encoding: 'utf8', timeout: 5000 });
assert.equal(extracted.status, 0, extracted.stderr);
const phases = [...extracted.stdout.matchAll(/shellScript = ("(?:[^"\\]|\\.)*");/g)]
  .map((match) => JSON.parse(match[1]));
const bundlePhase = phases.find((phase) => phase.includes('export SKIP_BUNDLING=1'));
assert.ok(bundlePhase, 'The installed Expo template must expose its actual bundling phase');

function fixture(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-ios-bundle-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const ios = path.join(root, 'mobile/ios');
  const app = path.join(root, 'build/App.app');
  fs.mkdirSync(path.join(ios, 'Pods'), { recursive: true });
  fs.mkdirSync(app, { recursive: true });
  fs.mkdirSync(path.join(root, 'mobile/node_modules'), { recursive: true });
  fs.symlinkSync(path.join(repository, 'mobile/node_modules/react-native'),
    path.join(root, 'mobile/node_modules/react-native'), 'dir');
  fs.writeFileSync(path.join(ios, '.xcode.env.local'), `export NODE_BINARY="${process.execPath}"\n`);
  const git = spawnSync('git', ['init', '--quiet', root], { encoding: 'utf8', timeout: 5000 });
  assert.equal(git.status, 0, git.stderr);
  fs.writeFileSync(path.join(root, '.gitignore'), 'mobile/ios/\n');
  const nonce = crypto.randomBytes(16).toString('hex');
  const runRoot = `/private/tmp/neryth-mobile-e2e.${nonce}`;
  fs.mkdirSync(runRoot, { mode: 0o700 });
  t.after(() => fs.rmSync(runRoot, { recursive: true, force: true }));
  fs.mkdirSync(path.join(runRoot, 'native'), { mode: 0o700 });
  const metroTemporaryDirectory = createNativeMetroCache(runRoot, nonce, 'ios-debug');
  const marker = path.join(runRoot, 'native/generated-ios.json');
  fs.writeFileSync(marker, JSON.stringify({
    schemaVersion: 1, runNonce: nonce, relativePath: 'mobile/ios',
  }), { mode: 0o600 });
  const terminalBundler = path.join(root, 'terminal-bundler.cjs');
  fs.writeFileSync(terminalBundler, `
const fs = require('node:fs');
const args = process.argv.slice(3);
(async () => {
const { resolveCustomBooleanArgsAsync } = require(${JSON.stringify(parserPath)});
const parsed = await resolveCustomBooleanArgsAsync(args, {
 '--entry-file': String, '--platform': String, '--bundle-output': String,
 '--assets-dest': String, '--config-cmd': String, '--reset-cache': Boolean,
}, { '--dev': Boolean, '--minify': Boolean });
fs.writeFileSync(process.env.BUNDLE_PROBE, JSON.stringify({
  skip: process.env.SKIP_BUNDLING ?? null,
  force: process.env.FORCE_BUNDLING ?? null,
  configuration: process.env.CONFIGURATION,
  dev: parsed.args['--dev'],
  minify: parsed.args['--minify'] ?? null,
  temporaryDirectory: require('node:os').tmpdir(),
}));
if (process.env.BUNDLE_PROBE_FAIL) process.exit(Number(process.env.BUNDLE_PROBE_FAIL));
fs.writeFileSync(args[args.indexOf('--bundle-output') + 1], 'synthetic embedded bundle');
})().catch(() => process.exit(1));
`);
  const env = {
    PATH: process.env.PATH,
    NODE_BINARY: process.execPath,
    PROJECT_DIR: ios,
    PODS_ROOT: path.join(ios, 'Pods'),
    CONFIGURATION: 'Debug',
    PLATFORM_NAME: 'iphonesimulator',
    CONFIGURATION_BUILD_DIR: path.dirname(app),
    UNLOCALIZED_RESOURCES_FOLDER_PATH: path.basename(app),
    ENTRY_FILE: path.join(root, 'synthetic-entry.js'),
    CLI_PATH: terminalBundler,
    USE_HERMES: 'false',
    FORCE_BUNDLING: '1',
    BUNDLE_PROBE: path.join(root, 'bundle-probe.json'),
    TMPDIR: root,
  };
  const run = (overrides = {}) => spawnSync('/bin/bash', ['-c', bundlePhase], {
    cwd: ios, env: { ...env, ...overrides }, encoding: 'utf8', timeout: 10000,
  });
  const prepare = () => createIosEmbeddedBundleOverride(root, runRoot, nonce);
  return { root, ios, app, env, run, runRoot, nonce, marker, prepare, metroTemporaryDirectory };
}

test('run-owned iOS Debug phase emits main.jsbundle with forced bundling', (t) => {
  const value = fixture(t);
  value.prepare();
  const result = value.run();
  assert.equal(result.status, 0, result.stderr);
  assert.equal(fs.existsSync(path.join(value.app, 'main.jsbundle')), true, result.stdout);
  assert.deepEqual(JSON.parse(fs.readFileSync(value.env.BUNDLE_PROBE, 'utf8')), {
    skip: null, force: '1', configuration: 'Debug', dev: false, minify: false,
    temporaryDirectory: value.metroTemporaryDirectory,
  });
  assert.equal(fs.statSync(path.join(value.ios, '.xcode.env.updates')).mode & 0o777, 0o600);
});

test('unmodified pinned Debug phase skips even with FORCE_BUNDLING from its parent', (t) => {
  const value = fixture(t);
  const result = value.run();
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /SKIP_BUNDLING enabled; skipping/);
  assert.equal(fs.existsSync(value.env.BUNDLE_PROBE), false);
  assert.equal(fs.existsSync(path.join(value.app, 'main.jsbundle')), false);
});

test('override works with an absent or empty generated local environment', (t) => {
  for (const localContents of [null, '']) {
    const value = fixture(t);
    const local = path.join(value.ios, '.xcode.env.local');
    if (localContents === null) fs.unlinkSync(local);
    else fs.writeFileSync(local, localContents);
    value.prepare();
    const result = value.run({ FORCE_BUNDLING: '' });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(fs.existsSync(path.join(value.app, 'main.jsbundle')), true);
    assert.equal(fs.existsSync(local), localContents !== null);
    if (localContents !== null) assert.equal(fs.readFileSync(local, 'utf8'), localContents);
  }
});

test('Release configuration remains Release and an empty Xcode configuration fails', (t) => {
  const release = fixture(t);
  release.prepare();
  const result = release.run({ CONFIGURATION: 'Release', FORCE_BUNDLING: '' });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(fs.readFileSync(release.env.BUNDLE_PROBE, 'utf8')), {
    skip: null, force: '', configuration: 'Release', dev: false, minify: null,
    temporaryDirectory: release.root,
  });
  const empty = fixture(t);
  empty.prepare();
  const invalid = empty.run({ CONFIGURATION: '', FORCE_BUNDLING: '' });
  assert.equal(invalid.status, 1);
  assert.match(invalid.stdout, /must be invoked by Xcode/);
  assert.equal(fs.existsSync(empty.env.BUNDLE_PROBE), false);
});

test('actual RN phase propagates terminal bundler failure without an app bundle', (t) => {
  const value = fixture(t);
  value.prepare();
  const result = value.run({ BUNDLE_PROBE_FAIL: '17' });
  assert.equal(result.status, 17);
  assert.equal(fs.existsSync(path.join(value.app, 'main.jsbundle')), false);
});

test('existing empty or populated overrides and symlinks are never overwritten', (t) => {
  for (const contents of ['', 'user-owned content', null]) {
    const value = fixture(t);
    const target = path.join(value.ios, '.xcode.env.updates');
    const other = path.join(value.root, 'preserve-me');
    fs.writeFileSync(other, 'outside target');
    if (contents === null) fs.symlinkSync(other, target);
    else fs.writeFileSync(target, contents);
    assert.throws(value.prepare, { code: 'EEXIST' });
    assert.equal(fs.readFileSync(other, 'utf8'), 'outside target');
    if (contents === null) assert.equal(fs.readlinkSync(target), other);
    else assert.equal(fs.readFileSync(target, 'utf8'), contents);
  }
});

test('local environment cannot undo bundle flags or introduce shell side effects', (t) => {
  for (const contents of [
    'export SKIP_BUNDLING=1\n',
    `export NODE_BINARY="${process.execPath}"\nexport FORCE_BUNDLING=\n`,
    'export NODE_BINARY="$(touch should-never-exist)"\n',
  ]) {
    const value = fixture(t);
    const local = path.join(value.ios, '.xcode.env.local');
    fs.writeFileSync(local, contents);
    assert.throws(value.prepare, /IOS_BUNDLE_LOCAL_ENV_UNSUPPORTED/);
    assert.equal(fs.readFileSync(local, 'utf8'), contents);
    assert.equal(fs.existsSync(path.join(value.ios, '.xcode.env.updates')), false);
    assert.equal(fs.existsSync(path.join(value.ios, 'should-never-exist')), false);
  }
});

test('non-owned, mismatched and unignored generated trees cannot receive overrides', (t) => {
  const value = fixture(t);
  assert.throws(() => createIosEmbeddedBundleOverride(value.root, value.runRoot, '0'.repeat(32)),
    /IOS_BUNDLE_RUN_NOT_OWNED/);
  assert.throws(() => createIosEmbeddedBundleOverride(value.root, value.root, value.nonce),
    /IOS_BUNDLE_RUN_NOT_OWNED/);
  const marker = fs.readFileSync(value.marker, 'utf8');
  fs.writeFileSync(value.marker, JSON.stringify({
    schemaVersion: 1, runNonce: '0'.repeat(32), relativePath: 'mobile/ios',
  }));
  assert.throws(value.prepare, /IOS_BUNDLE_MARKER_INVALID/);
  fs.writeFileSync(value.marker, marker);
  fs.writeFileSync(path.join(value.root, '.gitignore'), '');
  assert.throws(value.prepare);
  assert.equal(fs.existsSync(path.join(value.ios, '.xcode.env.updates')), false);
});

test('symlinked ownership marker, local environment or generated tree is rejected', (t) => {
  for (const selected of ['marker', 'local', 'ios']) {
    const value = fixture(t);
    const target = selected === 'marker' ? value.marker
      : selected === 'local' ? path.join(value.ios, '.xcode.env.local') : value.ios;
    const moved = `${target}.original`;
    fs.renameSync(target, moved);
    fs.symlinkSync(moved, target);
    assert.throws(value.prepare);
    assert.equal(fs.readlinkSync(target), moved);
    assert.equal(fs.existsSync(path.join(value.ios, '.xcode.env.updates')), false);
  }
});


test('pinned Expo CLI resolves repeated dev flags using the last explicit value', async () => {
  for (const [args, expected] of [
    [['--dev', 'true', '--dev', 'false'], false],
    [['--dev', 'false', '--dev', 'true'], true],
    [['--dev=true', '--dev=false'], false],
  ]) {
    const parsed = await resolveCustomBooleanArgsAsync(args, {}, { '--dev': Boolean });
    assert.equal(parsed.args['--dev'], expected);
  }
});

test('pinned Expo startup throws for embedded dev JS even with the LogBox server override', () => {
  const babel = requireMobile('@babel/core');
  const expoRoot = path.dirname(requireMobile.resolve('expo/package.json'));
  const compile = (relative) => babel.transformFileSync(path.join(expoRoot, relative), {
    presets: [requireMobile.resolve('babel-preset-expo')], babelrc: false, configFile: false,
    caller: { name: 'metro', platform: 'ios', isDev: true, isServer: false, supportsStaticESM: false },
  }).code;
  const socket = compile('src/async-require/messageSocket.native.ts');
  const setup = compile('src/async-require/setup.ts');
  for (const development of [true, false]) {
    const required = [];
    const context = {
      __DEV__: development, window: {}, exports: {},
      process: { env: { EXPO_DEV_SERVER_ORIGIN: 'http://127.0.0.1:8081' } },
      require: (name) => {
        required.push(name);
        if (name.startsWith('@babel/runtime/')) return requireMobile(name);
        if (name.includes('getDevServer')) return () => ({ bundleLoadedFromServer: false });
        if (name === './messageSocket') return vm.runInNewContext(socket, context);
        return {};
      },
    };
    if (development) {
      assert.throws(() => vm.runInNewContext(setup, context),
        /Cannot create devtools websocket connections in embedded environments/);
      assert.ok(required.includes('./messageSocket'));
    } else {
      assert.doesNotThrow(() => vm.runInNewContext(setup, context));
      assert.deepEqual(required, []);
    }
  }
});

test('embedded Debug phase refuses every inherited packager argument before bundling', (t) => {
  for (const args of ['--dev true', '--dev false --minify false', '--platform android', ' ', 'secret\n--dev true']) {
    const value = fixture(t);
    value.prepare();
    const result = value.run({ EXTRA_PACKAGER_ARGS: args });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /IOS_BUNDLE_PACKAGER_ARGS_UNSUPPORTED/);
    assert.equal(result.stderr.includes(args), false);
    assert.equal(fs.existsSync(value.env.BUNDLE_PROBE), false);
  }
  const empty = fixture(t);
  empty.prepare();
  assert.equal(empty.run({ EXTRA_PACKAGER_ARGS: '' }).status, 0);
});
