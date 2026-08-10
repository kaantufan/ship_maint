const fs = require('node:fs');
const path = require('node:path');
const {
  AndroidConfig,
  withStringsXml,
} = require('expo/config-plugins');

const ENGLISH_LOCALE_PATH = path.join('native-locales', 'en.json');
const DEFAULT_STRING_NAMES = Object.freeze([
  'neryth_biometric_permission_reason',
  'neryth_camera_permission_reason',
]);

function assertExactKeys(value, expected, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)
      || JSON.stringify(Object.keys(value).sort()) !== JSON.stringify([...expected].sort())) {
    throw new Error(`Neryth ${label} must contain the exact reviewed keys`);
  }
}

function validateDefaultStrings(strings, label) {
  assertExactKeys(strings, DEFAULT_STRING_NAMES, label);
  for (const [name, value] of Object.entries(strings)) {
    if (typeof value !== 'string' || value.trim() !== value || value.length < 20 || value.length > 500
        || /[\u0000-\u001f\u007f]/.test(value)) {
      throw new Error(`Neryth English Android permission string is invalid: ${name}`);
    }
  }
  return strings;
}

function readEnglishAndroidStrings(projectRoot) {
  if (typeof projectRoot !== 'string' || !path.isAbsolute(projectRoot)) {
    throw new Error('Neryth Android default strings require an absolute project root');
  }
  const canonicalRoot = fs.realpathSync(projectRoot);
  if (canonicalRoot !== projectRoot) {
    throw new Error('Neryth Android default strings require a canonical project root');
  }
  const source = path.join(canonicalRoot, ENGLISH_LOCALE_PATH);
  const stat = fs.lstatSync(source);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size === 0 || stat.size > 64 * 1024
      || fs.realpathSync(source) !== source) {
    throw new Error('Neryth English native locale source is unsafe');
  }

  let locale;
  try {
    locale = JSON.parse(fs.readFileSync(source, 'utf8'));
  } catch {
    throw new Error('Neryth English native locale source is invalid JSON');
  }
  validateDefaultStrings(locale.android, 'English Android permission source');
  return Object.freeze({ ...locale.android });
}

function mergeDefaultAndroidStrings(document, strings) {
  validateDefaultStrings(strings, 'default Android permission strings');
  if (!document || typeof document !== 'object' || Array.isArray(document)) {
    throw new Error('Neryth Android strings document is invalid');
  }
  if (!document.resources || typeof document.resources !== 'object'
      || Array.isArray(document.resources)) {
    throw new Error('Neryth Android strings resources are invalid');
  }
  const existing = document.resources.string ?? [];
  if (!Array.isArray(existing)) {
    throw new Error('Neryth Android strings collection is invalid');
  }

  for (const name of DEFAULT_STRING_NAMES) {
    const matches = existing.filter((entry) => entry?.$?.name === name);
    if (matches.length > 1) {
      throw new Error(`Neryth Android default string is duplicated: ${name}`);
    }
    if (matches.length === 1) {
      const entry = matches[0];
      const attributes = Object.keys(entry.$).sort();
      const allowedAttributes = entry.$.translatable === 'true'
        ? ['name', 'translatable']
        : ['name'];
      if (entry._ !== strings[name]
          || JSON.stringify(attributes) !== JSON.stringify(allowedAttributes)) {
        throw new Error(`Neryth Android default string conflicts with generated resources: ${name}`);
      }
    }
  }

  return AndroidConfig.Strings.setStringItem(
    DEFAULT_STRING_NAMES.map((name) => ({ $: { name }, _: strings[name] })),
    document,
  );
}

function withNerythDefaultAndroidStrings(config) {
  return withStringsXml(config, (mod) => {
    const strings = readEnglishAndroidStrings(mod.modRequest.projectRoot);
    mod.modResults = mergeDefaultAndroidStrings(mod.modResults, strings);
    return mod;
  });
}

module.exports = withNerythDefaultAndroidStrings;
module.exports.DEFAULT_STRING_NAMES = DEFAULT_STRING_NAMES;
module.exports.ENGLISH_LOCALE_PATH = ENGLISH_LOCALE_PATH;
module.exports.mergeDefaultAndroidStrings = mergeDefaultAndroidStrings;
module.exports.readEnglishAndroidStrings = readEnglishAndroidStrings;
