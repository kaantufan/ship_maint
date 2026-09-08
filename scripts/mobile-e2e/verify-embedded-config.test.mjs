import { Buffer } from 'node:buffer';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { verifyEmbeddedConfig } from './verify-embedded-config.mjs';
import { readHermesLiteralTables, readHermesRuntimeConfig } from './hermes-runtime-config.mjs';

const directory = path.dirname(fileURLToPath(import.meta.url));
const repository = path.resolve(directory, '../..');
const requireMobile = createRequire(path.join(repository, 'mobile/package.json'));
const hermesPackage = requireMobile('hermes-compiler/package.json');
assert.equal(hermesPackage.version, '250829098.0.17');
const compiler = path.join(path.dirname(requireMobile.resolve('hermes-compiler/package.json')),
  'hermesc', process.platform === 'darwin' ? 'osx-bin' : 'linux64-bin', 'hermesc');
const currentProviderSource = fs.readFileSync(path.join(repository, 'mobile/src/runtime/context.tsx'), 'utf8');
const providerSource = fs.readFileSync(path.join(directory, 'fixtures/runtime-provider-legacy.tsx'), 'utf8');
const api = 'https://127.0.0.1:54121/';
const attachment = 'https://neryth-bundle-probe-a.local:54121/';
const nonce = '1'.repeat(32);

function fixture(t, platform = 'ios') {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-config-guard-')));
  fs.chmodSync(root, 0o700);
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const config = path.join(root, 'config.json');
  const manifest = path.join(root, 'manifest.json');
  const nativePlatform = platform === 'ios' ? 'IOS_SIMULATOR' : 'ANDROID_EMULATOR';
  fs.writeFileSync(config, JSON.stringify({ schemaVersion: 1, runNonce: nonce, gatewayPort: 54121,
    apiOrigin: api, uploadHostname: 'neryth-bundle-probe-a.local', nativePlatform }), { mode: 0o600 });
  fs.writeFileSync(manifest, JSON.stringify({ schemaVersion: 2, runNonce: nonce,
    uploadHostname: 'neryth-bundle-probe-a.local', uploadOrigin: attachment, nativePlatform }), { mode: 0o600 });
  let counter = 0;
  const compile = ({ dev = platform === 'ios', apiOrigin = api, attachmentOrigin = attachment,
    source = providerSource, extra = '', optimization = dev ? '-Og' : '-O', wrapModule = false } = {}) => {
    const input = path.join(root, `provider-${counter++}.js`);
    const bundle = `${input}.hbc`;
    // A fresh child reproduces pinned Expo's Babel caller and environment
    // serializer without sharing Babel configuration or process.env caches.
    fs.writeFileSync(input, source, { mode: 0o600 });
    const transform = spawnSync(process.execPath, ['-e', `
      const fs=require('node:fs'); const babel=require('@babel/core');
      const serializer=require('@expo/metro-config/build/serializer/environmentVariableSerializerPlugin');
      const dev=process.env.TEST_DEV==='true';
      const transformed=babel.transformSync(fs.readFileSync(process.argv[1],'utf8'),{
        filename:process.argv[2], presets:[require.resolve('babel-preset-expo')],
        babelrc:false,configFile:false,
        caller:{name:'metro',platform:process.env.TEST_PLATFORM,engine:'hermes',
          isDev:dev,isServer:false,isNodeModule:false,isHMREnabled:false,supportsStaticESM:false}
      });
      fs.writeFileSync(process.argv[1],(dev?serializer.getEnvVarDevString(): '')+'\\n'+(process.env.TEST_WRAP_MODULE==='true'?'(function(){'+transformed.code+'})();':transformed.code)+'\\n'+process.env.TEST_EXTRA);
    `, input, path.join(repository, 'mobile/src/runtime/context.tsx')], {
      cwd: path.join(repository, 'mobile'), encoding: 'utf8', timeout: 15000,
      env: { PATH: process.env.PATH, TEST_DEV: String(dev), TEST_PLATFORM: platform, TEST_EXTRA: extra, TEST_WRAP_MODULE: String(wrapModule),
        EXPO_PUBLIC_NERYTH_API_ORIGIN: apiOrigin, EXPO_PUBLIC_NERYTH_E2E_ATTACHMENT_ORIGIN: attachmentOrigin },
    });
    assert.equal(transform.status, 0, transform.stderr);
    const compile = spawnSync(compiler, ['-emit-binary', optimization, '-out', bundle, input],
      { encoding: 'utf8', timeout: 15000, maxBuffer: 1024 * 1024 });
    assert.equal(compile.status, 0, compile.stderr);
    fs.chmodSync(bundle, 0o600);
    return bundle;
  };
  return { root, config, manifest, nonce, platform, compile,
    verify: (bundle) => verifyEmbeddedConfig({ bundle, config, manifest, nonce, platform }) };
}

for (const platform of ['android', 'ios']) {
  test(`${platform} pinned Expo/Hermes runtime binding accepts the exact config and rejects an unused expected string`, (t) => {
    const value = fixture(t, platform);
    const current = value.compile();
    const result = value.verify(current);
    assert.equal(result.status, 'VERIFIED');
    assert.match(result.bundleSha256, /^[0-9a-f]{64}$/);
    const stale = value.compile({ apiOrigin: 'https://127.0.0.1:54123/', extra: `global.decoy=${JSON.stringify(api)};` });
    assert.throws(() => value.verify(stale), /PACKAGED_API_ORIGIN_MISMATCH/);
    const wrongAttachment = value.compile({ attachmentOrigin: 'https://neryth-bundle-probe-b.local:54121/' });
    assert.throws(() => value.verify(wrongAttachment), /PACKAGED_ATTACHMENT_ORIGIN_MISMATCH/);
    const mixed = value.compile({ extra: 'global.decoy="https://127.0.0.1:54123/";' });
    assert.throws(() => value.verify(mixed), /PACKAGED_CONFIG_AMBIGUOUS/);
  });
}

test('correct environment literals cannot disguise a wrong provider binding or a dynamic options override', (t) => {
  const value = fixture(t);
  const wrongKey = value.compile({ source: providerSource.replace(
    'const apiOrigin = process.env.EXPO_PUBLIC_NERYTH_API_ORIGIN;',
    'const apiOrigin = process.env.EXPO_PUBLIC_NERYTH_E2E_ATTACHMENT_ORIGIN;') });
  assert.throws(() => value.verify(wrongKey), /PACKAGED_CONFIG_REPRESENTATION_UNSUPPORTED/);
  const override = value.compile({ source: providerSource.replace(
    'return createProductionMobileRuntime({\n      apiOrigin,',
    'return createProductionMobileRuntime({\n      apiOrigin,\n      ...injected,') });
  assert.throws(() => value.verify(override), /PACKAGED_CONFIG_REPRESENTATION_UNSUPPORTED/);
  const unused = value.compile({ source: providerSource.replace('createProductionMobileRuntime({', 'differentFactory({') });
  assert.throws(() => value.verify(unused), /PACKAGED_CONFIG_REPRESENTATION_UNSUPPORTED/);
  const duplicate = value.compile({ extra: 'global.other=function(){ function MobileRuntimeProvider(){ return 1; } return MobileRuntimeProvider; };' });
  assert.throws(() => value.verify(duplicate), /PACKAGED_CONFIG_REPRESENTATION_UNSUPPORTED/);
});

test('pinned Metro dotenv context maps are rejected even when their values could match', (t) => {
  const value = fixture(t);
  const { getContextModuleTemplate } = requireMobile(path.join(
    path.dirname(requireMobile.resolve('metro/package.json')), 'src/lib/contextModuleTemplates.js'));
  const context = getContextModuleTemplate('sync', value.root, [path.join(value.root, '.env.local')]);
  assert.match(context, /"\.env\.local":/);
  const bundle = value.compile({ extra: context });
  assert.throws(() => value.verify(bundle), /PACKAGED_CONFIG_REPRESENTATION_UNSUPPORTED/);
});

test('malformed headers, unsupported flags/version/opcodes, truncation and empty files fail closed', (t) => {
  const value = fixture(t);
  const original = fs.readFileSync(value.compile());
  const mutations = [
    (bytes) => { bytes.writeUInt32LE(99, 8); },
    (bytes) => { bytes[112] = 1; },
    (bytes) => { bytes.writeUInt32LE(0xffffffff, 40); },
    (bytes) => { bytes.writeUInt32LE(0xffffffff, 60); },
    (bytes) => { bytes.writeUInt32LE(0xffffffff, 88); },
    (bytes) => { bytes.writeUInt32LE(0xffffffff, 36); },
  ];
  for (const mutate of mutations) {
    const bytes = Buffer.from(original);
    mutate(bytes);
    crypto.createHash('sha1').update(bytes.subarray(0, -20)).digest().copy(bytes, bytes.length - 20);
    assert.throws(() => readHermesLiteralTables(bytes), /PACKAGED_CONFIG_REPRESENTATION_UNSUPPORTED/);
  }
  const invalidOpcode = Buffer.from(original);
  const tables = readHermesLiteralTables(original);
  const providerIndex = tables.functions.findIndex((fn) => fn.name === 'MobileRuntimeProvider');
  const header = 128 + providerIndex * 12;
  const smallOffset = original.readUInt32LE(header) & 0x1ffffff;
  const name = (original.readUInt32LE(header + 4) >>> 14) & 255;
  const offset = original[header + 11] & 32
    ? original.readUInt32LE(smallOffset | (name << 24)) : smallOffset;
  invalidOpcode[offset] = 255;
  crypto.createHash('sha1').update(invalidOpcode.subarray(0, -20)).digest().copy(invalidOpcode, invalidOpcode.length - 20);
  assert.throws(() => readHermesRuntimeConfig(invalidOpcode), /PACKAGED_CONFIG_REPRESENTATION_UNSUPPORTED/);
  for (const bytes of [Buffer.alloc(0), original.subarray(0, -1), Buffer.alloc(200), Buffer.from('console.log("unsupported text bundle")')]) {
    const target = path.join(value.root, 'malformed.hbc');
    fs.writeFileSync(target, bytes, { mode: 0o600 });
    assert.throws(() => value.verify(target));
  }
});

test('repeated object reads share one aggregate literal expansion budget', (t) => {
  const value = fixture(t, 'android');
  const bytes = fs.readFileSync(value.compile());
  const probe = readHermesLiteralTables(bytes);
  const provider = probe.functions.find((fn) => fn.name === 'MobileRuntimeProvider').instructions();
  const factory = provider.filter((instruction) => /^CreateClosure/.test(instruction.name))
    .map((instruction) => probe.functions[instruction.args[2]].instructions())
    .find((instructions) => instructions.some((instruction) => instruction.args.includes('createProductionMobileRuntime')));
  const objectInstruction = factory.filter((instruction) => /^NewObjectWithBuffer(?:Long)?$/.test(instruction.name))
    .find((instruction) => probe.object(instruction.args[1], instruction.args[2]).keys.includes('openVault'));
  const [, shape, offset] = objectInstruction.args;
  const expected = probe.object(shape, offset);
  assert.equal(expected.keys.length, 5);
  const tables = readHermesLiteralTables(bytes);
  // The 300,000-item contract includes both keys and values, across every
  // call. Re-reading the same five-field object must not reset that budget.
  for (let count = 0; count < 30000; count += 1) {
    assert.deepEqual(tables.object(shape, offset), expected);
  }
  for (let count = 0; count < 2; count += 1) {
    assert.throws(() => tables.object(shape, offset), /PACKAGED_CONFIG_REPRESENTATION_UNSUPPORTED/);
  }
  assert.deepEqual(readHermesLiteralTables(bytes).object(shape, offset), expected);
});

test('metadata, symlink and CLI errors are rejected without exposing arbitrary input', (t) => {
  const value = fixture(t);
  const bundle = value.compile();
  assert.throws(() => verifyEmbeddedConfig({ ...value, bundle, nonce: '2'.repeat(32) }), /PACKAGED_CONFIG_INPUT_INVALID/);
  const link = path.join(value.root, 'symlink.hbc');
  fs.symlinkSync(bundle, link);
  assert.throws(() => value.verify(link), /PACKAGED_CONFIG_INPUT_INVALID/);
  const contents = JSON.parse(fs.readFileSync(value.config, 'utf8'));
  fs.writeFileSync(value.config, JSON.stringify({ ...contents, uploadHostname: '<REDACTED>' }));
  assert.throws(() => value.verify(bundle), /PACKAGED_CONFIG_INPUT_INVALID/);
  const result = spawnSync(process.execPath, [path.join(directory, 'verify-embedded-config.mjs'),
    '--bundle', 'PRIVATE\nTOKEN', '--config', value.config, '--manifest', value.manifest,
    '--nonce', nonce, '--platform', 'ios'], { encoding: 'utf8', timeout: 5000 });
  assert.equal(result.status, 1);
  assert.equal(result.stdout, '');
  assert.equal(result.stderr, 'PACKAGED_CONFIG_INPUT_INVALID\n');
});


test('iOS embedded dev-false Hermes -Og binds literal values through the provider closure', (t) => {
  const value = fixture(t, 'ios');
  const compile = (overrides = {}) => value.compile({ dev: false, optimization: '-Og', ...overrides });
  assert.equal(value.verify(compile()).format, 'hermes-98-inline-og');
  assert.throws(() => value.verify(compile({ apiOrigin: 'https://127.0.0.1:54123/',
    extra: `global.decoy=${JSON.stringify(api)};` })), /PACKAGED_API_ORIGIN_MISMATCH/);
  assert.throws(() => value.verify(compile({ attachmentOrigin: 'https://neryth-bundle-probe-b.local:54121/' })),
    /PACKAGED_ATTACHMENT_ORIGIN_MISMATCH/);
  assert.throws(() => value.verify(compile({ extra: 'global.decoy="https://127.0.0.1:54123/";' })),
    /PACKAGED_CONFIG_AMBIGUOUS/);
  for (const source of [
    providerSource.replace('return createProductionMobileRuntime({\n      apiOrigin,',
      'return createProductionMobileRuntime({\n      apiOrigin,\n      ...injected,'),
    providerSource.replace('return createProductionMobileRuntime({\n      apiOrigin,',
      "return createProductionMobileRuntime({\n      apiOrigin,\n      ...(global.override ? { apiOrigin: 'https://wrong-origin.example/' } : {}),"),
    providerSource.replace('const apiOrigin = process.env.EXPO_PUBLIC_NERYTH_API_ORIGIN;',
      'let apiOrigin = process.env.EXPO_PUBLIC_NERYTH_API_ORIGIN; if (global.override) apiOrigin = global.override;'),
    providerSource.replace('createProductionMobileRuntime({', 'differentFactory({'),
  ]) {
    assert.throws(() => value.verify(compile({ source })), /PACKAGED_CONFIG_REPRESENTATION_UNSUPPORTED/);
  }
  assert.throws(() => value.verify(compile({
    extra: 'global.other=function(){ function MobileRuntimeProvider(){ return 1; } return MobileRuntimeProvider; };',
  })), /PACKAGED_CONFIG_REPRESENTATION_UNSUPPORTED/);
});

test('Hermes -Og binds the factory lexical environment and rejects intervening register clobbers', (t) => {
  const value = fixture(t, 'ios');
  for (const dev of [true, false]) {
    const original = fs.readFileSync(value.compile({ dev, optimization: '-Og', wrapModule: true }));
    const tables = readHermesLiteralTables(original);
    const providerIndex = tables.functions.findIndex((fn) => fn.name === 'MobileRuntimeProvider');
    const provider = tables.functions[providerIndex].instructions();
    const closure = provider.filter((instruction) => /^CreateClosure/.test(instruction.name))
      .find((instruction) => tables.functions[instruction.args[2]].instructions()
        .some((candidate) => candidate.args[3] === 'createProductionMobileRuntime'));
    const factoryIndex = closure.args[2];
    const factory = tables.functions[factoryIndex].instructions();
    const outer = provider.find((instruction) => instruction.name === 'GetParentEnvironment');
    const parent = factory.find((instruction) => instruction.name === 'GetParentEnvironment');
    const providerClobber = provider.find((instruction) => instruction.name === 'LoadConstUndefined');
    const factoryClobber = factory.find((instruction) => instruction.name === 'LoadConstUndefined');
    const factoryAlias = factory.find((instruction) => instruction.name === 'Mov');
    const environmentLookup = factory.find((instruction) => instruction.name === 'GetEnvironment');
    assert.ok(environmentLookup, 'Module-wrapped provider must retain the actual Metro ancestor lookup');
    const otherEnvironmentRegister = outer.args[0] === closure.args[1]
      ? (closure.args[1] + 1) % tables.functions[providerIndex].frameSize : outer.args[0];
    assert.notEqual(otherEnvironmentRegister, closure.args[1]);
    const bodyOffset = (index) => {
      const header = 128 + index * 12;
      const offset = original.readUInt32LE(header) & 0x1ffffff;
      const name = (original.readUInt32LE(header + 4) >>> 14) & 255;
      return original[header + 11] & 32 ? original.readUInt32LE(offset | (name << 24)) : offset;
    };
    assert.equal(closure.name, 'CreateClosure');
    assert.equal(readHermesRuntimeConfig(original).apiOrigin, api);
    for (const [label, index, instruction, operandOffset, register] of [
      ['different closure environment', providerIndex, closure, 2, otherEnvironmentRegister],
      ['provider environment clobber', providerIndex, providerClobber, 1, closure.args[1]],
      ['factory parent environment clobber', factoryIndex, factoryClobber, 1, parent.args[0]],
      ['different parent depth', factoryIndex, parent, 2, 1],
      ['factory environment alias', factoryIndex, factoryAlias, 2, parent.args[0]],
      ['factory depth-zero environment alias', factoryIndex, environmentLookup, 3, 0],
    ]) {
      const bytes = Buffer.from(original);
      bytes[bodyOffset(index) + instruction.address + operandOffset] = register;
      crypto.createHash('sha1').update(bytes.subarray(0, -20)).digest().copy(bytes, bytes.length - 20);
      assert.throws(() => readHermesRuntimeConfig(bytes), /PACKAGED_CONFIG_REPRESENTATION_UNSUPPORTED/,
        `${label}, dev=${dev}`);
    }
  }
});

test('Hermes -Og rejects writes to the captured API slot inside the runtime factory', (t) => {
  const value = fixture(t, 'ios');
  const source = providerSource.replace('const apiOrigin = process.env.EXPO_PUBLIC_NERYTH_API_ORIGIN;',
    'let apiOrigin = process.env.EXPO_PUBLIC_NERYTH_API_ORIGIN;').replace(
    'const runtime = useMemo(() => {', 'const runtime = useMemo(() => {\n    apiOrigin = global.override;');
  assert.notEqual(source, providerSource);
  assert.ok(source.includes('apiOrigin = global.override;'));
  for (const dev of [true, false]) {
    assert.throws(() => value.verify(value.compile({ dev, optimization: '-Og', source })),
      /PACKAGED_CONFIG_REPRESENTATION_UNSUPPORTED/, `factory assignment, dev=${dev}`);
  }
});

for (const [platform, dev, optimization] of [['android', false, '-O'], ['ios', true, '-Og'], ['ios', false, '-Og']]) {
  test(`process-owned ${platform} dev=${dev} retains the actual factory config binding`, (t) => {
    const value = fixture(t, platform);
    const compile = (overrides = {}) => value.compile({ source: currentProviderSource, dev, optimization, wrapModule: true, ...overrides });
    assert.equal(value.verify(compile()).status, 'VERIFIED');
    const unusedJsx = currentProviderSource.replace('return injected', 'const ignored = <ProcessRuntimeProvider>{children}</ProcessRuntimeProvider>; return injected').replace(': <ProcessRuntimeProvider>{children}</ProcessRuntimeProvider>;', ': <OtherProvider>{children}</OtherProvider>;');
    assert.throws(() => value.verify(compile({ source: unusedJsx })), /PACKAGED_CONFIG_REPRESENTATION_UNSUPPORTED/);
    assert.throws(() => value.verify(compile({ apiOrigin: 'https://127.0.0.1:54123/', extra: `global.decoy=${JSON.stringify(api)};` })), /PACKAGED_API_ORIGIN_MISMATCH/);
    assert.throws(() => value.verify(compile({ attachmentOrigin: 'https://neryth-bundle-probe-b.local:54121/' })), /PACKAGED_ATTACHMENT_ORIGIN_MISMATCH/);
    assert.throws(() => value.verify(compile({ extra: 'global.decoy="https://127.0.0.1:54123/";' })), /PACKAGED_CONFIG_AMBIGUOUS/);
    for (const [from, to] of [
      ['return createProductionMobileRuntime({\n        apiOrigin,', 'return createProductionMobileRuntime({\n        apiOrigin,\n        ...global.override,'],
      ['return createProductionMobileRuntime({\n        apiOrigin,', "return createProductionMobileRuntime({\n        apiOrigin,\n        ...(global.override ? { apiOrigin: 'https://wrong-origin.example/' } : {}),"],
      ['getRuntimeProviderOwner(e2eSecretStore', 'differentOwner(e2eSecretStore'],
      ['owner={owner}', 'owner={global.otherOwner}'],
      ['<ProcessRuntimeProvider>{children}</ProcessRuntimeProvider>', '<OtherProvider>{children}</OtherProvider>'],
      ['const owner = useMemo(() => {', 'const owner = differentMemo(() => {'],
      ['return injected', 'const ignored = <ProcessRuntimeProvider>{children}</ProcessRuntimeProvider>; return injected'],
      ['return createProductionMobileRuntime({', 'return differentFactory({'],
    ]) {
      const source = currentProviderSource.replace(from, to);
      assert.notEqual(source, currentProviderSource, `mutation must apply: ${from}`);
      assert.throws(() => value.verify(compile({ source })), /PACKAGED_CONFIG_REPRESENTATION_UNSUPPORTED/);
    }
  });
}

for (const [platform, dev, optimization] of [['android', false, '-O'], ['ios', true, '-Og'], ['ios', false, '-Og']]) {
  test(`process-owned ${platform} dev=${dev} rejects broken owner calls and lexical captures`, (t) => {
    const value = fixture(t, platform);
    const original = fs.readFileSync(value.compile({ source: currentProviderSource, dev, optimization, wrapModule: true }));
    const tables = readHermesLiteralTables(original);
    const providerIndex = tables.functions.findIndex((fn) => fn.name === 'ProcessRuntimeProvider');
    const provider = tables.functions[providerIndex].instructions();
    const closure = provider.find((instruction) => instruction.name === 'CreateClosure');
    const memoIndex = closure.args[2];
    const memo = tables.functions[memoIndex].instructions();
    const factoryClosure = memo.find((instruction) => instruction.name === 'CreateClosure');
    const factoryIndex = factoryClosure.args[2];
    const factory = tables.functions[factoryIndex].instructions();
    const parent = memo.find((instruction) => instruction.name === 'GetParentEnvironment' && instruction.args[1] === 0);
    const ownerCall = memo.find((instruction) => instruction.name === 'Call4');
    const useMemoCall = provider.find((instruction) => instruction.name === 'Call3' && instruction.args[3] === closure.args[0]);
    const bodyOffset = (index) => {
      const header = 128 + index * 12;
      const offset = original.readUInt32LE(header) & 0x1ffffff;
      const name = (original.readUInt32LE(header + 4) >>> 14) & 255;
      return original[header + 11] & 32 ? original.readUInt32LE(offset | (name << 24)) : offset;
    };
    const mutations = [
      ['provider capture register', providerIndex, closure, 2, (closure.args[1] + 1) % tables.functions[providerIndex].frameSize],
      ['useMemo callback register', providerIndex, useMemoCall, 4, (closure.args[0] + 1) % tables.functions[providerIndex].frameSize],
      ['memo ancestor depth', memoIndex, parent, 2, 1],
      ['factory capture register', memoIndex, factoryClosure, 2, (factoryClosure.args[1] + 1) % tables.functions[memoIndex].frameSize],
      ['owner factory argument', memoIndex, ownerCall, 6, (factoryClosure.args[0] + 1) % tables.functions[memoIndex].frameSize],
      ['unused owner result', memoIndex, memo.at(-1), 1, (ownerCall.args[0] + 1) % tables.functions[memoIndex].frameSize],
    ];
    if (optimization === '-Og') {
      const environment = memo.find((instruction) => instruction.name === 'CreateEnvironment');
      const apiDefinition = factory.findIndex((instruction) => instruction.name === 'DefineOwnById' && instruction.args[3] === 'apiOrigin');
      const apiParent = factory[apiDefinition - 2];
      const apiLoad = factory[apiDefinition - 1];
      assert.equal(apiParent.name, 'GetEnvironment');
      mutations.push(['nonempty intermediary environment', memoIndex, environment, 3, 1],
        ['wrong API ancestor', factoryIndex, apiParent, 3, 2],
        ['wrong API slot', factoryIndex, apiLoad, 3, apiLoad.args[2] + 1]);
    }
    assert.equal(readHermesRuntimeConfig(original).apiOrigin, api);
    for (const [label, index, instruction, operand, replacement] of mutations) {
      assert.ok(instruction, label);
      const bytes = Buffer.from(original);
      const offset = bodyOffset(index) + instruction.address + operand;
      assert.notEqual(bytes[offset], replacement, label);
      bytes[offset] = replacement;
      crypto.createHash('sha1').update(bytes.subarray(0, -20)).digest().copy(bytes, bytes.length - 20);
      assert.throws(() => readHermesRuntimeConfig(bytes), /PACKAGED_CONFIG_REPRESENTATION_UNSUPPORTED/, label);
    }
    if (optimization === '-Og') {
      const source = currentProviderSource.replace('const apiOrigin = process.env.EXPO_PUBLIC_NERYTH_API_ORIGIN;',
        'let apiOrigin = process.env.EXPO_PUBLIC_NERYTH_API_ORIGIN;').replace('const owner = useMemo(() => {',
        'const owner = useMemo(() => { apiOrigin = global.override;');
      assert.ok(source.includes('apiOrigin = global.override;'));
      assert.throws(() => value.verify(value.compile({ source, dev, optimization, wrapModule: true })), /PACKAGED_CONFIG_REPRESENTATION_UNSUPPORTED/);
    }
  });
}
