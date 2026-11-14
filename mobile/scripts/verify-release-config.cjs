'use strict';

const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');

const PRODUCTION_PROFILES = Object.freeze(['production', 'production-apk']);
const RESERVED_HOSTS = Object.freeze([
  'localhost', 'local', 'invalid', 'example', 'test', 'home.arpa',
  'example.com', 'example.net', 'example.org',
]);
const RELEASE_FLAGS = Object.freeze([
  'EXPO_PUBLIC_NERYTH_DEVELOPMENT_PREVIEW',
  'EXPO_PUBLIC_NERYTH_E2E_SENTINEL',
  'EXPO_PUBLIC_NERYTH_E2E_SIMULATOR_UNLOCK',
  'EXPO_PUBLIC_NERYTH_ANDROID_E2E_EMBEDDED_DEBUG',
  'EXPO_PUBLIC_NERYTH_IOS_E2E_EMBEDDED_DEBUG',
  'EXPO_PUBLIC_NERYTH_E2E_ATTACHMENT_ORIGIN',
  'NERYTH_MOBILE_E2E_ANDROID_BUNDLE_SENTINEL',
  'NERYTH_MOBILE_E2E_IOS_BUNDLE_SENTINEL',
  'NERYTH_MOBILE_E2E_ANDROID_CA_SENTINEL',
  'NERYTH_MOBILE_E2E_RUN_NONCE',
  'NERYTH_MOBILE_E2E_RUN_ROOT',
  'NERYTH_MOBILE_E2E_CA_CERT_FILE',
]);

function enabled(value) {
  if (value == null) return false;
  const normalized = String(value).trim().toLowerCase();
  return normalized !== '' && !['0', 'false', 'off', 'no'].includes(normalized);
}

function addUrlError(errors, value, options) {
  const { code, originOnly } = options;
  if (!value || /(?:placeholder|change[-_ ]?me)/iu.test(String(value))) {
    errors.add(`${code}_MISSING_OR_PLACEHOLDER`);
    return;
  }

  let parsed;
  try {
    parsed = new URL(String(value));
  } catch {
    errors.add(`${code}_INVALID`);
    return;
  }

  const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/gu, '').replace(/\.+$/gu, '');
  if (parsed.protocol !== 'https:') errors.add(`${code}_HTTPS_REQUIRED`);
  if (parsed.username || parsed.password) errors.add(`${code}_CREDENTIALS_FORBIDDEN`);
  if (parsed.search) errors.add(`${code}_QUERY_FORBIDDEN`);
  if (parsed.hash) errors.add(`${code}_HASH_FORBIDDEN`);
  if (
    RESERVED_HOSTS.some((reserved) => hostname === reserved || hostname.endsWith(`.${reserved}`))
    || net.isIP(hostname) !== 0
    || !hostname.includes('.')
  ) errors.add(`${code}_LOCAL_OR_PLACEHOLDER_HOST`);
  if (originOnly && parsed.pathname !== '/') errors.add(`${code}_ORIGIN_REQUIRED`);
}

function loadJson(file, errorCode, errors) {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      errors.add(errorCode);
      return null;
    }
    return parsed;
  } catch {
    errors.add(errorCode);
    return null;
  }
}

function resolveProfile(profiles, name, errors, visiting = new Set()) {
  const profile = Object.hasOwn(profiles, name) ? profiles[name] : undefined;
  if (!profile || typeof profile !== 'object' || Array.isArray(profile)) {
    const code = name === 'production' ? 'EAS_PROFILE_PRODUCTION_MISSING'
      : name === 'production-apk' ? 'EAS_PROFILE_PRODUCTION_APK_MISSING'
        : 'EAS_PROFILE_PARENT_MISSING';
    errors.add(code);
    return null;
  }
  if (visiting.has(name)) {
    errors.add('EAS_PROFILE_INHERITANCE_INVALID');
    return null;
  }
  if (!profile.extends) return { ...profile };
  if (typeof profile.extends !== 'string') {
    errors.add('EAS_PROFILE_INHERITANCE_INVALID');
    return null;
  }
  visiting.add(name);
  const parent = resolveProfile(profiles, profile.extends, errors, visiting);
  visiting.delete(name);
  return parent ? { ...parent, ...profile, android: { ...parent.android, ...profile.android } } : null;
}

function validateProfiles(root, errors) {
  const eas = loadJson(path.join(root, 'eas.json'), 'EAS_CONFIG_INVALID', errors);
  if (!eas) return;
  if (!eas.build || typeof eas.build !== 'object' || Array.isArray(eas.build)) {
    errors.add('EAS_CONFIG_INVALID');
    return;
  }

  const production = resolveProfile(eas.build, 'production', errors);
  const apk = resolveProfile(eas.build, 'production-apk', errors);
  if (production) {
    if (production.environment !== 'production') errors.add('EAS_PRODUCTION_ENVIRONMENT_REQUIRED');
    if (production.developmentClient !== false) errors.add('EAS_PRODUCTION_DEV_CLIENT_FORBIDDEN');
    if (production.distribution !== 'store') errors.add('EAS_PRODUCTION_DISTRIBUTION_INVALID');
    if (production.android?.buildType !== 'app-bundle') errors.add('EAS_PRODUCTION_AAB_REQUIRED');
  }
  if (apk) {
    if (eas.build['production-apk']?.extends !== 'production') errors.add('EAS_PRODUCTION_APK_INHERITANCE_REQUIRED');
    if (apk.environment !== 'production') errors.add('EAS_PRODUCTION_APK_ENVIRONMENT_REQUIRED');
    if (apk.developmentClient !== false) errors.add('EAS_PRODUCTION_APK_DEV_CLIENT_FORBIDDEN');
    if (apk.distribution !== 'internal') errors.add('EAS_PRODUCTION_APK_DISTRIBUTION_INVALID');
    if (apk.android?.buildType !== 'apk') errors.add('EAS_PRODUCTION_APK_BUILD_TYPE_REQUIRED');
  }
}

function validateAndroidProvider(env, root, errors) {
  const supplied = env.GOOGLE_SERVICES_JSON;
  if (!supplied) {
    errors.add('ANDROID_FIREBASE_FILE_REQUIRED');
    return;
  }
  const file = path.isAbsolute(supplied) ? supplied : path.resolve(root, supplied);
  const provider = loadJson(file, 'ANDROID_FIREBASE_FILE_INVALID', errors);
  if (!provider) return;
  const matchesPackage = Array.isArray(provider.client) && provider.client.some((client) => (
    client?.client_info?.android_client_info?.package_name === 'com.neryth.cmms'
  ));
  if (!matchesPackage) errors.add('ANDROID_FIREBASE_PACKAGE_MISMATCH');
}

function validateReleaseConfig(env, { platform, root, requireWorkerInputs = true }) {
  const profile = env.EAS_BUILD_PROFILE;
  if (!PRODUCTION_PROFILES.includes(profile)) return Object.freeze({ ok: true, errors: Object.freeze([]) });

  const errors = new Set();
  validateProfiles(root, errors);
  if ((requireWorkerInputs || platform !== undefined) && !['android', 'ios'].includes(platform)) {
    errors.add('EAS_BUILD_PLATFORM_REQUIRED');
  }

  addUrlError(errors, env.EXPO_PUBLIC_NERYTH_API_ORIGIN, {
    code: 'API_ORIGIN', originOnly: true,
  });
  // Optional override: without it the app opens the in-app legal copies on neryth.com (src/presentation/externalUrl.ts).
  if (env.EXPO_PUBLIC_NERYTH_PRIVACY_URL) {
    addUrlError(errors, env.EXPO_PUBLIC_NERYTH_PRIVACY_URL, {
      code: 'PRIVACY_URL', originOnly: false,
    });
  }

  if (!env.EXPO_PUBLIC_NERYTH_EAS_PROJECT_ID) errors.add('EAS_PROJECT_ID_REQUIRED');
  else if (
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(env.EXPO_PUBLIC_NERYTH_EAS_PROJECT_ID)
    || env.EXPO_PUBLIC_NERYTH_EAS_PROJECT_ID === '00000000-0000-4000-8000-000000000000'
  ) {
    errors.add('EAS_PROJECT_ID_INVALID');
  }

  for (const name of RELEASE_FLAGS) {
    if (enabled(env[name])) errors.add(`RELEASE_FLAG_${name}_ENABLED`);
  }
  if (requireWorkerInputs && platform === 'android') validateAndroidProvider(env, root, errors);

  const codes = Object.freeze([...errors].sort());
  return Object.freeze({ ok: codes.length === 0, errors: codes });
}

function run() {
  const root = path.resolve(__dirname, '..');
  const result = validateReleaseConfig(process.env, {
    platform: process.env.EAS_BUILD_PLATFORM,
    root,
  });
  if (!result.ok) {
    process.stderr.write(`Neryth release configuration rejected: ${result.errors.join(', ')}\n`);
    process.exitCode = 1;
  }
}

module.exports = { PRODUCTION_PROFILES, RELEASE_FLAGS, validateReleaseConfig };

if (require.main === module) run();
