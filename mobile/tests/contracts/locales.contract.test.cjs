const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const mobileRoot = path.resolve(__dirname, '../..');
const localeRoot = path.join(mobileRoot, 'src/i18n/locales');
const localeCodes = ['en', 'tr', 'de', 'es', 'fr', 'ja', 'ko', 'pt', 'ru', 'zh', 'ar'];

const flatten = (value, prefix = '') =>
  Object.entries(value).flatMap(([key, child]) => {
    const next = prefix ? `${prefix}.${key}` : key;
    return child && typeof child === 'object'
      ? flatten(child, next)
      : [[next, child]];
  });

const placeholders = (value) => [...String(value).matchAll(/{{\s*([\w.]+)\s*}}/g)]
  .map((match) => match[1])
  .sort();

test('has exact key and placeholder parity across all 11 locales', () => {
  const resources = Object.fromEntries(localeCodes.map((locale) => [
    locale,
    JSON.parse(fs.readFileSync(path.join(localeRoot, `${locale}.json`), 'utf8')),
  ]));
  const baseEntries = flatten(resources.en);
  const baseKeys = baseEntries.map(([key]) => key);

  assert.deepEqual(fs.readdirSync(localeRoot).filter((file) => file.endsWith('.json')).sort(),
    localeCodes.map((locale) => `${locale}.json`).sort());

  for (const locale of localeCodes) {
    const entries = flatten(resources[locale]);
    assert.deepEqual(entries.map(([key]) => key), baseKeys, `${locale} key parity`);
    for (let index = 0; index < entries.length; index += 1) {
      assert.equal(typeof entries[index][1], 'string');
      assert.ok(entries[index][1].trim().length > 0, `${locale}:${entries[index][0]} is empty`);
      assert.deepEqual(placeholders(entries[index][1]), placeholders(baseEntries[index][1]),
        `${locale}:${entries[index][0]} placeholder parity`);
    }
  }
});

test('resolves every literal translation call and has no literal Text children', () => {
  const sourceFiles = fs.readdirSync(path.join(mobileRoot, 'src'), { recursive: true })
    .filter((file) => /\.(ts|tsx)$/.test(file))
    .map((file) => path.join(mobileRoot, 'src', file));
  const source = sourceFiles.map((file) => fs.readFileSync(file, 'utf8')).join('\n');
  const englishKeys = new Set(flatten(JSON.parse(fs.readFileSync(path.join(localeRoot, 'en.json'), 'utf8')))
    .map(([key]) => key));

  for (const match of source.matchAll(/\bt\(\s*['"]([^'"]+)['"]/g)) {
    assert.ok(englishKeys.has(match[1]), `missing English key: ${match[1]}`);
  }

  assert.doesNotMatch(source, /<Text(?:\s[^>]*)?>\s*[A-Za-zÀ-ž][^<{]*<\/Text>/);
});

test('ships localized supervisor review controls, receipt time, and safe failure copy', () => {
  for (const locale of localeCodes) {
    const resource = JSON.parse(fs.readFileSync(path.join(localeRoot, `${locale}.json`), 'utf8'));
    for (const [name, value] of Object.entries({
      reviewComment: resource.field?.work?.reviewComment,
      reviewCommentPlaceholder: resource.field?.work?.reviewCommentPlaceholder,
      approve: resource.field?.work?.approve,
      requestCorrection: resource.field?.work?.requestCorrection,
      commandFailed: resource.field?.work?.commandFailed,
      receiptAt: resource.workExecution?.sync?.receiptAt,
    })) {
      assert.equal(typeof value, 'string', `${locale} ${name}`);
      assert.ok(value.trim().length > 0, `${locale} ${name} is empty`);
    }
  }
});

test('ships real localized device recovery and delivery denial copy without English fallbacks', () => {
  const resources = Object.fromEntries(localeCodes.map((locale) => [
    locale,
    JSON.parse(fs.readFileSync(path.join(localeRoot, `${locale}.json`), 'utf8')),
  ]));
  const english = Object.fromEntries([
    ...flatten(resources.en.devices, 'devices'),
    ...flatten(resources.en.deliveryNotice, 'deliveryNotice'),
  ]);
  for (const locale of localeCodes.filter((code) => code !== 'en')) {
    const candidate = Object.fromEntries([
      ...flatten(resources[locale].devices, 'devices'),
      ...flatten(resources[locale].deliveryNotice, 'deliveryNotice'),
    ]);
    assert.deepEqual(Object.keys(candidate), Object.keys(english), `${locale} device copy key parity`);
    for (const [key, value] of Object.entries(candidate)) {
      assert.ok(value.trim().length > 0, `${locale}:${key} is empty`);
      assert.notEqual(value, english[key], `${locale}:${key} copied the English fallback`);
      assert.notEqual(value.toLowerCase(), key.toLowerCase(), `${locale}:${key} echoed its key`);
      assert.deepEqual(placeholders(value), placeholders(english[key]), `${locale}:${key} placeholder parity`);
    }
  }
});

test('ships real localized account and privacy recovery copy without English fallbacks', () => {
  const resources = Object.fromEntries(localeCodes.map((locale) => [
    locale,
    JSON.parse(fs.readFileSync(path.join(localeRoot, `${locale}.json`), 'utf8')),
  ]));
  const criticalEntries = (resource) => Object.fromEntries([
    ...flatten(resource.accountDetails, 'accountDetails'),
    ...['currentPassword', 'deletionReason', 'deletionAccepted'].map((key) => [
      `field.more.${key}`, resource.field.more[key],
    ]),
    ...['lastVerified', 'requestedAt'].map((key) => [
      `accountAccess.privacy.${key}`, resource.accountAccess.privacy[key],
    ]),
    ...['recoveryTitle', 'recoveryBody'].map((key) => [
      `accountAccess.privacy.status.${key}`, resource.accountAccess.privacy.status[key],
    ]),
  ]);
  const english = criticalEntries(resources.en);

  for (const locale of localeCodes.filter((code) => code !== 'en')) {
    const candidate = criticalEntries(resources[locale]);
    assert.deepEqual(Object.keys(candidate), Object.keys(english), `${locale} account copy key parity`);
    for (const [key, value] of Object.entries(candidate)) {
      assert.ok(value.trim().length > 0, `${locale}:${key} is empty`);
      assert.notEqual(value, english[key], `${locale}:${key} copied the English fallback`);
      assert.deepEqual(placeholders(value), placeholders(english[key]), `${locale}:${key} placeholder parity`);
    }
  }
});

test('ships localized server and bounded rate-limit state copy in every locale', () => {
  const resources = Object.fromEntries(localeCodes.map((locale) => [
    locale,
    JSON.parse(fs.readFileSync(path.join(localeRoot, `${locale}.json`), 'utf8')),
  ]));
  const keys = ['serverError.title', 'serverError.description', 'rateLimited.title',
    'rateLimited.description', 'rateLimited.retryAfter'];
  const criticalEntries = (resource) => Object.fromEntries(keys.map((key) => {
    const [state, field] = key.split('.');
    return [`states.${key}`, resource.states?.[state]?.[field]];
  }));
  const english = criticalEntries(resources.en);

  for (const locale of localeCodes) {
    const candidate = criticalEntries(resources[locale]);
    assert.deepEqual(Object.keys(candidate), Object.keys(english), `${locale} critical state key parity`);
    for (const [key, value] of Object.entries(candidate)) {
      assert.equal(typeof value, 'string', `${locale}:${key}`);
      assert.ok(value.trim().length > 0, `${locale}:${key} is empty`);
      assert.deepEqual(placeholders(value), placeholders(english[key]), `${locale}:${key} placeholder parity`);
      if (locale !== 'en') assert.notEqual(value, english[key], `${locale}:${key} copied the English fallback`);
    }
  }
});

// Values that may equal English. Placeholder-only values (no letters outside {{...}}) are exempt automatically.
const untranslatedAllowlist = {
  '*:app.name': 'product name',
  '*:workExecution.biometric.promptSubtitle': 'product name shown in the OS biometric prompt',
  'ja:workspace.domainPlaceholder': 'hostname example stays ASCII',
  'ko:workspace.domainPlaceholder': 'hostname example stays ASCII',
  'ru:workspace.domainPlaceholder': 'hostname example stays ASCII',
  'zh:workspace.domainPlaceholder': 'hostname example stays ASCII',
  'ar:workspace.domainPlaceholder': 'hostname example stays ASCII',
  'de:context.online': 'standard German UI loanword',
  'de:context.offline': 'standard German UI loanword',
  'de:context.details': 'identical German word',
  'de:field.assets.systemValue': 'identical German word',
  'pt:context.online': 'standard Portuguese UI loanword',
  'pt:context.offline': 'standard Portuguese UI loanword',
  'es:workExecution.checklist.NO': 'identical Spanish word',
  'es:field.sectors.DEFAULT': 'identical Spanish word',
  'es:workExecution.meter.hours': 'unit symbol "h"',
  'fr:workExecution.meter.hours': 'unit symbol "h"',
  'pt:workExecution.meter.hours': 'unit symbol "h"',
  'fr:navigation.notifications': 'identical French word',
  'fr:screens.notificationTitle': 'identical French word',
  'fr:workExecution.evidence.kind.PHOTO': 'identical French word',
  'fr:workExecution.evidence.kind.SIGNATURE': 'identical French word',
  'fr:workExecution.actions.pause': 'identical French word',
  'fr:field.sectors.MARITIME': 'identical French word',
  'fr:field.sectors.AGRICULTURE': 'identical French word',
  'fr:field.sectors.CONSTRUCTION': 'identical French word',
  'fr:field.requests.descriptionLabel': 'identical French word',
};

test('ships every UI string translated in all non-English locales', () => {
  const resources = Object.fromEntries(localeCodes.map((locale) => [
    locale,
    Object.fromEntries(flatten(JSON.parse(fs.readFileSync(path.join(localeRoot, `${locale}.json`), 'utf8')))),
  ]));
  const hasLetters = (value) => /\p{L}/u.test(String(value).replace(/{{[^}]*}}/g, ''));
  const used = new Set();

  for (const locale of localeCodes.filter((code) => code !== 'en')) {
    for (const [key, english] of Object.entries(resources.en)) {
      if (resources[locale][key] !== english || !hasLetters(english)) continue;
      const entry = [`${locale}:${key}`, `*:${key}`].find((candidate) => candidate in untranslatedAllowlist);
      assert.ok(entry, `${locale}:${key} is still the English text: ${JSON.stringify(english)}`);
      used.add(entry);
    }
  }

  for (const [entry, reason] of Object.entries(untranslatedAllowlist)) {
    assert.ok(reason.length > 0, `${entry} needs a reason`);
    assert.ok(used.has(entry), `stale allowlist entry: ${entry}`);
  }
});
