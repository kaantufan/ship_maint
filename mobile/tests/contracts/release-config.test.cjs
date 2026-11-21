'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const mobileRoot = path.resolve(__dirname, '../..');
const configFactory = require(path.join(mobileRoot, 'app.config.js'));
const staticConfig = require(path.join(mobileRoot, 'app.json')).expo;
const { RELEASE_FLAGS, validateReleaseConfig } = require(path.join(mobileRoot, 'scripts/verify-release-config.cjs'));

const PROJECT_ID = '123e4567-e89b-42d3-a456-426614174000';

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
}

function makeRoot(overrides = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-release-config-'));
  const eas = {
    build: {
      production: {
        environment: 'production',
        developmentClient: false,
        distribution: 'store',
        android: { buildType: 'app-bundle' },
      },
      'production-apk': {
        extends: 'production',
        environment: 'production',
        developmentClient: false,
        distribution: 'internal',
        android: { buildType: 'apk' },
      },
    },
  };
  writeJson(path.join(root, 'eas.json'), { ...eas, ...overrides });
  writeJson(path.join(root, 'google-services.json'), {
    project_info: { project_id: 'synthetic-project' },
    client: [{ client_info: { android_client_info: { package_name: 'com.neryth.cmms' } } }],
  });
  return root;
}

function productionEnv(root, profile = 'production') {
  return {
    EAS_BUILD_PROFILE: profile,
    EXPO_PUBLIC_NERYTH_API_ORIGIN: 'https://api.neryth.com',
    EXPO_PUBLIC_NERYTH_PRIVACY_URL: 'https://neryth.com/en/privacy/',
    EXPO_PUBLIC_NERYTH_EAS_PROJECT_ID: PROJECT_ID,
    GOOGLE_SERVICES_JSON: path.join(root, 'google-services.json'),
    EXPO_PUBLIC_NERYTH_DEVELOPMENT_PREVIEW: '0',
  };
}

function validate(env, root, ...platform) {
  return validateReleaseConfig(env, { root, platform: platform.length ? platform[0] : 'android' });
}


function withConfigEnv(env, action) {
  const previous = { ...process.env };
  try {
    for (const name of [
      'EAS_BUILD', 'EAS_BUILD_PROFILE', 'EAS_BUILD_PLATFORM',
      'EXPO_PUBLIC_NERYTH_API_ORIGIN', 'EXPO_PUBLIC_NERYTH_PRIVACY_URL',
      'EXPO_PUBLIC_NERYTH_EAS_PROJECT_ID', 'GOOGLE_SERVICES_JSON', ...RELEASE_FLAGS,
    ]) delete process.env[name];
    Object.assign(process.env, env);
    return action();
  } finally {
    for (const key of Object.keys(process.env)) if (!(key in previous)) delete process.env[key];
    Object.assign(process.env, previous);
  }
}

test('accepts synthetic production AAB and inherited production APK profiles', (t) => {
  const root = makeRoot();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  assert.deepEqual(validate(productionEnv(root), root), { ok: true, errors: [] });
  assert.deepEqual(validate(productionEnv(root, 'production-apk'), root), { ok: true, errors: [] });
});

test('requires both production profiles and explicit safe inheritance', (t) => {
  const root = makeRoot({ build: { production: {
    environment: 'production', developmentClient: false, distribution: 'store',
    android: { buildType: 'app-bundle' },
  } } });
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  assert.ok(validate(productionEnv(root), root).errors.includes('EAS_PROFILE_PRODUCTION_APK_MISSING'));

  const unsafeRoot = makeRoot();
  t.after(() => fs.rmSync(unsafeRoot, { recursive: true, force: true }));
  const eas = JSON.parse(fs.readFileSync(path.join(unsafeRoot, 'eas.json'), 'utf8'));
  delete eas.build['production-apk'].extends;
  writeJson(path.join(unsafeRoot, 'eas.json'), eas);
  assert.ok(validate(productionEnv(unsafeRoot, 'production-apk'), unsafeRoot).errors.includes(
    'EAS_PRODUCTION_APK_INHERITANCE_REQUIRED',
  ));
});

test('rejects a parseable EAS document without a build map', (t) => {
  const root = makeRoot({ build: null });
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  assert.ok(validate(productionEnv(root), root).errors.includes('EAS_CONFIG_INVALID'));
});

test('rejects non-object EAS roots and non-string profile inheritance', (t) => {
  for (const [index, value] of [null, false, 0, [], 'production'].entries()) {
    const root = makeRoot();
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    writeJson(path.join(root, 'eas.json'), value);
    assert.ok(validate(productionEnv(root), root).errors.includes('EAS_CONFIG_INVALID'), String(index));
  }

  const inheritanceRoot = makeRoot();
  t.after(() => fs.rmSync(inheritanceRoot, { recursive: true, force: true }));
  const eas = JSON.parse(fs.readFileSync(path.join(inheritanceRoot, 'eas.json'), 'utf8'));
  eas.build['production-apk'].extends = { profile: 'production' };
  writeJson(path.join(inheritanceRoot, 'eas.json'), eas);
  const result = validate(productionEnv(inheritanceRoot, 'production-apk'), inheritanceRoot);
  assert.ok(result.errors.includes('EAS_PROFILE_INHERITANCE_INVALID'));
  assert.equal(result.errors.every((code) => typeof code === 'string'), true);
});

test('production builds require an explicit supported platform', (t) => {
  const root = makeRoot();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  assert.ok(validateReleaseConfig(productionEnv(root), { root, platform: undefined }).errors.includes(
    'EAS_BUILD_PLATFORM_REQUIRED',
  ));
  assert.deepEqual(validate(productionEnv(root), root, 'ios'), { ok: true, errors: [] });
});

test('the privacy URL override is optional but still validated when present', (t) => {
  const root = makeRoot();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const { EXPO_PUBLIC_NERYTH_PRIVACY_URL: _omitted, ...withoutOverride } = productionEnv(root);
  assert.deepEqual(validate(withoutOverride, root, 'ios'), { ok: true, errors: [] });
  assert.ok(validate({ ...withoutOverride, EXPO_PUBLIC_NERYTH_PRIVACY_URL: 'http://neryth.com/privacy' }, root).errors
    .includes('PRIVACY_URL_HTTPS_REQUIRED'));
});

test('development and local production exports remain provider-free and offline', (t) => {
  const root = makeRoot();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const env of [{}, { NODE_ENV: 'production' }, { EAS_BUILD_PROFILE: 'development' }]) {
    assert.deepEqual(validate(env, root, undefined), { ok: true, errors: [] });
  }
});

test('rejects insecure, placeholder, local, IP and credential-bearing URLs with redacted codes', (t) => {
  const root = makeRoot();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const cases = [
    ['http://api.neryth.com', 'API_ORIGIN_HTTPS_REQUIRED'],
    ['https://app.example.invalid', 'API_ORIGIN_LOCAL_OR_PLACEHOLDER_HOST'],
    ['https://localhost', 'API_ORIGIN_LOCAL_OR_PLACEHOLDER_HOST'],
    ['https://localhost.', 'API_ORIGIN_LOCAL_OR_PLACEHOLDER_HOST'],
    ['https://service.local.', 'API_ORIGIN_LOCAL_OR_PLACEHOLDER_HOST'],
    ['https://intranet', 'API_ORIGIN_LOCAL_OR_PLACEHOLDER_HOST'],
    ['https://127.0.0.1', 'API_ORIGIN_LOCAL_OR_PLACEHOLDER_HOST'],
    ['https://[::1]', 'API_ORIGIN_LOCAL_OR_PLACEHOLDER_HOST'],
    ['https://[::ffff:127.0.0.1]', 'API_ORIGIN_LOCAL_OR_PLACEHOLDER_HOST'],
    ['https://user:secret@api.neryth.com', 'API_ORIGIN_CREDENTIALS_FORBIDDEN'],
    ['https://api.neryth.com/v1', 'API_ORIGIN_ORIGIN_REQUIRED'],
    ['https://api.neryth.com?tenant=private', 'API_ORIGIN_QUERY_FORBIDDEN'],
    ['https://api.neryth.com#private', 'API_ORIGIN_HASH_FORBIDDEN'],
  ];
  for (const [url, expected] of cases) {
    const env = { ...productionEnv(root), EXPO_PUBLIC_NERYTH_API_ORIGIN: url };
    const result = validate(env, root);
    assert.ok(result.errors.includes(expected), `${expected} for synthetic case`);
    assert.equal(JSON.stringify(result).includes(url), false);
    assert.equal(JSON.stringify(result).includes('secret'), false);
  }
});

test('legal URL allows a path but rejects query, hash and local hosts', (t) => {
  const root = makeRoot();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  assert.deepEqual(validate(productionEnv(root), root), { ok: true, errors: [] });
  for (const [url, code] of [
    ['https://neryth.com/privacy?account=1', 'PRIVACY_URL_QUERY_FORBIDDEN'],
    ['https://neryth.com/privacy#mobile', 'PRIVACY_URL_HASH_FORBIDDEN'],
    ['https://10.0.0.1/privacy', 'PRIVACY_URL_LOCAL_OR_PLACEHOLDER_HOST'],
  ]) {
    const result = validate({ ...productionEnv(root), EXPO_PUBLIC_NERYTH_PRIVACY_URL: url }, root);
    assert.ok(result.errors.includes(code));
  }
});

test('rejects every enabled preview, E2E and debug release control', (t) => {
  const root = makeRoot();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const name of [
    'EXPO_PUBLIC_NERYTH_DEVELOPMENT_PREVIEW',
    'EXPO_PUBLIC_NERYTH_E2E_SENTINEL',
    'EXPO_PUBLIC_NERYTH_E2E_SIMULATOR_UNLOCK',
    'EXPO_PUBLIC_NERYTH_ANDROID_E2E_EMBEDDED_DEBUG',
    'EXPO_PUBLIC_NERYTH_E2E_ATTACHMENT_ORIGIN',
    'NERYTH_MOBILE_E2E_ANDROID_CA_SENTINEL',
  ]) {
    const result = validate({ ...productionEnv(root), [name]: 'enabled' }, root);
    assert.ok(result.errors.includes(`RELEASE_FLAG_${name}_ENABLED`));
  }
});

test('validates the EAS UUID without returning supplied values', (t) => {
  const root = makeRoot();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const invalid = 'not-a-project-id-private';
  const result = validate({ ...productionEnv(root), EXPO_PUBLIC_NERYTH_EAS_PROJECT_ID: invalid }, root);
  assert.ok(result.errors.includes('EAS_PROJECT_ID_INVALID'));
  assert.equal(JSON.stringify(result).includes(invalid), false);
  assert.ok(validate({
    ...productionEnv(root),
    EXPO_PUBLIC_NERYTH_EAS_PROJECT_ID: '00000000-0000-4000-8000-000000000000',
  }, root).errors.includes('EAS_PROJECT_ID_INVALID'));
});

test('Android provider must exist, parse and match the immutable package', (t) => {
  const root = makeRoot();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const missing = validate({ ...productionEnv(root), GOOGLE_SERVICES_JSON: '' }, root);
  assert.ok(missing.errors.includes('ANDROID_FIREBASE_FILE_REQUIRED'));

  const malformedFile = path.join(root, 'malformed.json');
  fs.writeFileSync(malformedFile, '{private malformed', { mode: 0o600 });
  const malformed = validate({ ...productionEnv(root), GOOGLE_SERVICES_JSON: malformedFile }, root);
  assert.ok(malformed.errors.includes('ANDROID_FIREBASE_FILE_INVALID'));
  assert.equal(JSON.stringify(malformed).includes(malformedFile), false);

  const mismatchFile = path.join(root, 'mismatch.json');
  writeJson(mismatchFile, { client: [{ client_info: { android_client_info: {
    package_name: 'com.example.wrong',
  } } }] });
  const mismatch = validate({ ...productionEnv(root), GOOGLE_SERVICES_JSON: mismatchFile }, root);
  assert.ok(mismatch.errors.includes('ANDROID_FIREBASE_PACKAGE_MISMATCH'));
  assert.equal(JSON.stringify(mismatch).includes('com.example.wrong'), false);

  for (const [index, value] of [null, false, 0, [], 'provider'].entries()) {
    const invalidRootFile = path.join(root, `invalid-root-${index}.json`);
    writeJson(invalidRootFile, value);
    const invalidRoot = validate({
      ...productionEnv(root), GOOGLE_SERVICES_JSON: invalidRootFile,
    }, root);
    assert.ok(invalidRoot.errors.includes('ANDROID_FIREBASE_FILE_INVALID'));
    assert.equal(JSON.stringify(invalidRoot).includes(invalidRootFile), false);
  }
});

test('dynamic config preserves static config and mutates only supplied release fields', () => {
  const previous = { ...process.env };
  try {
    for (const name of [
      'EAS_BUILD_PROFILE', 'EAS_BUILD_PLATFORM', 'EXPO_PUBLIC_NERYTH_EAS_PROJECT_ID',
      'GOOGLE_SERVICES_JSON',
    ]) delete process.env[name];
    assert.deepEqual(configFactory({ config: {} }), staticConfig);

    process.env.EXPO_PUBLIC_NERYTH_EAS_PROJECT_ID = PROJECT_ID;
    process.env.GOOGLE_SERVICES_JSON = './synthetic-provider.json';
    const configured = configFactory({ config: {} });
    assert.equal(configured.extra.eas.projectId, PROJECT_ID);
    assert.equal(configured.android.googleServicesFile, path.join(mobileRoot, 'synthetic-provider.json'));
    assert.deepEqual(
      { ...configured, extra: undefined, android: { ...configured.android, googleServicesFile: undefined } },
      { ...staticConfig, extra: undefined, android: { ...staticConfig.android, googleServicesFile: undefined } },
    );
  } finally {
    for (const key of Object.keys(process.env)) if (!(key in previous)) delete process.env[key];
    Object.assign(process.env, previous);
  }
});


test('missing inherited profile names are redacted and inherited object properties are ignored', (t) => {
  for (const parent of ['PRIVATE_TOKEN_SENTINEL', 'PRIVATE\nTOKEN_SENTINEL', '__proto__']) {
    const root = makeRoot();
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const eas = JSON.parse(fs.readFileSync(path.join(root, 'eas.json'), 'utf8'));
    eas.build.production.extends = parent;
    writeJson(path.join(root, 'eas.json'), eas);
    const result = validate(productionEnv(root), root, 'ios');
    assert.deepEqual(result, { ok: false, errors: ['EAS_PROFILE_PARENT_MISSING'] });
    assert.equal(JSON.stringify(result).includes(parent), false);
    assert.equal(JSON.stringify(result).includes('PRIVATE'), false);
  }
});

test('reserved DNS names cannot commission a release API or privacy URL', (t) => {
  const root = makeRoot();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const host of [
    'example', 'api.neryth.example', 'api.neryth.test', 'home.arpa', 'api.home.arpa',
    'example.com', 'api.example.com', 'example.net', 'api.example.net',
    'example.org', 'api.example.org', 'API.HOME.ARPA.', 'API.EXAMPLE.COM.',
  ]) {
    for (const [name, code, suffix] of [
      ['EXPO_PUBLIC_NERYTH_API_ORIGIN', 'API_ORIGIN', ''],
      ['EXPO_PUBLIC_NERYTH_PRIVACY_URL', 'PRIVACY_URL', '/privacy'],
    ]) {
      const result = validate({ ...productionEnv(root), [name]: `https://${host}${suffix}` }, root);
      assert.ok(result.errors.includes(`${code}_LOCAL_OR_PLACEHOLDER_HOST`), `${name}: ${host}`);
    }
  }
});

test('example environment keeps local config free of a missing Firebase file', () => {
  const exampleEnv = Object.fromEntries(fs.readFileSync(path.join(mobileRoot, '.env.example'), 'utf8')
    .split(/\r?\n/u).filter((line) => /^[A-Z_]+=/.test(line))
    .map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]));
  withConfigEnv(exampleEnv, () => {
    const configured = configFactory({ config: {} });
    assert.equal(configured.android.googleServicesFile, undefined);
    assert.equal(configured.android.package, 'com.neryth.cmms');
  });
});

test('local EAS config resolution defers worker-only platform and secret file requirements', (t) => {
  const root = makeRoot();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const env = productionEnv(root);
  delete env.GOOGLE_SERVICES_JSON;
  delete env.EAS_BUILD_PROFILE;
  withConfigEnv(env, () => {
    const configured = configFactory({ config: {} });
    assert.equal(configured.extra.eas.projectId, PROJECT_ID);
    assert.equal(configured.android.googleServicesFile, undefined);
  });
  // A manually selected profile can still validate public inputs locally.
  env.EAS_BUILD_PROFILE = 'production';
  withConfigEnv(env, () => {
    assert.equal(configFactory({ config: {} }).android.googleServicesFile, undefined);
    process.env.EXPO_PUBLIC_NERYTH_API_ORIGIN = 'https://api.neryth.test';
    assert.throws(() => configFactory({ config: {} }), /API_ORIGIN_LOCAL_OR_PLACEHOLDER_HOST/);
  });
  withConfigEnv({ ...env, EAS_BUILD: 'true' }, () => {
    assert.throws(() => configFactory({ config: {} }), /EAS_BUILD_PLATFORM_REQUIRED/);
    process.env.EAS_BUILD_PLATFORM = 'android';
    assert.throws(() => configFactory({ config: {} }), /ANDROID_FIREBASE_FILE_REQUIRED/);
    process.env.GOOGLE_SERVICES_JSON = path.join(root, 'google-services.json');
    assert.equal(configFactory({ config: {} }).android.googleServicesFile, process.env.GOOGLE_SERVICES_JSON);
  });
});

test('the production pre-install CLI always enforces full worker inputs', (t) => {
  const root = makeRoot();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const env = productionEnv(root);
  delete env.GOOGLE_SERVICES_JSON;
  const script = path.join(mobileRoot, 'scripts/verify-release-config.cjs');
  for (const workerFlag of [undefined, 'false', 'true']) {
    const commandEnv = { ...env, ...(workerFlag ? { EAS_BUILD: workerFlag } : {}) };
    const missingPlatform = spawnSync(process.execPath, [script], {
      env: commandEnv, encoding: 'utf8', timeout: 5000,
    });
    assert.equal(missingPlatform.status, 1);
    assert.match(missingPlatform.stderr, /EAS_BUILD_PLATFORM_REQUIRED/);
    const missingProvider = spawnSync(process.execPath, [script], {
      env: { ...commandEnv, EAS_BUILD_PLATFORM: 'android' }, encoding: 'utf8', timeout: 5000,
    });
    assert.equal(missingProvider.status, 1);
    assert.match(missingProvider.stderr, /ANDROID_FIREBASE_FILE_REQUIRED/);
    assert.equal(missingProvider.stderr.includes(root), false);
  }
});


test('both production profiles reject each iOS embedded build control on both platforms', (t) => {
  const root = makeRoot();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const profile of ['production', 'production-apk']) {
    for (const platform of ['ios', 'android']) {
      for (const [name, value] of [
        ['EXPO_PUBLIC_NERYTH_IOS_E2E_EMBEDDED_DEBUG', 'NERYTH_DISPOSABLE_IOS_EMBEDDED_DEBUG'],
        ['NERYTH_MOBILE_E2E_IOS_BUNDLE_SENTINEL', 'NERYTH_DISPOSABLE_IOS_EMBEDDED_BUNDLE_BUILD'],
      ]) {
        const result = validate({ ...productionEnv(root, profile), [name]: value }, root, platform);
        assert.ok(result.errors.includes(`RELEASE_FLAG_${name}_ENABLED`), `${profile}:${platform}:${name}`);
      }
    }
  }
});
