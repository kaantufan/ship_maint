#!/usr/bin/env node

import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

const root = resolve(new URL('../..', import.meta.url).pathname);
const metadataPath = resolve(process.argv[2] ?? `${root}/docs/mobile-v1/store/metadata.json`);
const schemaPath = resolve(process.argv[3] ?? `${root}/docs/mobile-v1/store/metadata.schema.json`);

const limits = {
  apple: {
    name: 30,
    subtitle: 30,
    promotionalText: 170,
    description: 4000,
    keywords: 100,
    whatsNew: 4000,
  },
  google: {
    title: 30,
    shortDescription: 80,
    fullDescription: 4000,
  },
};

const requiredLocales = ['en', 'tr', 'ar'];
const plannedLocales = ['de', 'es', 'fr', 'ja', 'ko', 'pt', 'ru', 'zh'];
const placeholderPattern = /(?:\bTODO\b|\bTBD\b|\bFIXME\b|\bREPLACE(?:_ME| AT RUNTIME)?\b|example\.com|lorem ipsum|your[_ -]?(?:app|company|url|token))/iu;
const unsupportedClaimPatterns = [
  /background synchronization/iu,
  /arka plan eşitleme/iu,
  /المزامنة في الخلفية/iu,
];
const secretPatterns = [
  /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/u,
  /\bsk-(?:live|proj)-[A-Za-z0-9_-]{12,}\b/u,
  /\bAKIA[0-9A-Z]{16}\b/u,
  /\bgh[opsu]_[A-Za-z0-9]{30,}\b/u,
  /\bxox[baprs]-[A-Za-z0-9-]{20,}\b/u,
];

const errors = [];
const charCount = (value) => Array.from(value).length;
const sameSet = (actual, expected) => actual.length === expected.length && expected.every((value) => actual.includes(value));

function assert(condition, message) {
  if (!condition) errors.push(message);
}

function validateObject(value, path, keys) {
  assert(value !== null && typeof value === 'object' && !Array.isArray(value), `${path} must be an object`);
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return;
  const actual = Object.keys(value).sort();
  assert(sameSet(actual, [...keys].sort()), `${path} keys must be exactly: ${keys.join(', ')}`);
}

let metadata;
let schema;
let rawMetadata;
try {
  rawMetadata = await readFile(metadataPath, 'utf8');
  metadata = JSON.parse(rawMetadata);
} catch (error) {
  console.error(`FAIL: metadata is not readable JSON: ${error.message}`);
  process.exit(1);
}

try {
  schema = JSON.parse(await readFile(schemaPath, 'utf8'));
} catch (error) {
  console.error(`FAIL: schema is not readable JSON: ${error.message}`);
  process.exit(1);
}

assert(schema?.$schema === 'https://json-schema.org/draft/2020-12/schema', 'schema must declare JSON Schema draft 2020-12');
assert(schema?.type === 'object' && schema?.additionalProperties === false, 'schema root must be a closed object');
validateObject(metadata, 'metadata', ['$schema', 'schemaVersion', 'status', 'productModel', 'localizationStrategy', 'locales']);
assert(metadata?.$schema === './metadata.schema.json', 'metadata.$schema must bind the committed store metadata schema');
assert(metadata?.schemaVersion === 1, 'schemaVersion must be 1');
assert(metadata?.status === 'DRAFT_NOT_SUBMITTED', 'status must remain DRAFT_NOT_SUBMITTED');

validateObject(metadata?.productModel, 'productModel', ['listing', 'access', 'inAppPurchases', 'advertising', 'trackingAuthorization']);
assert(metadata?.productModel?.listing === 'PUBLIC', 'listing must be PUBLIC');
assert(metadata?.productModel?.access === 'INVITE_ONLY_B2B', 'access must be INVITE_ONLY_B2B');
for (const key of ['inAppPurchases', 'advertising', 'trackingAuthorization']) {
  assert(metadata?.productModel?.[key] === false, `productModel.${key} must be false`);
}

validateObject(metadata?.localizationStrategy, 'localizationStrategy', ['submissionReadyDrafts', 'humanTranscreationRequired', 'sourceLocale']);
assert(sameSet(metadata?.localizationStrategy?.submissionReadyDrafts ?? [], requiredLocales), 'submissionReadyDrafts must contain exactly en, tr, ar');
assert(sameSet(metadata?.localizationStrategy?.humanTranscreationRequired ?? [], plannedLocales), 'humanTranscreationRequired must contain the other eight supported locales');
assert(metadata?.localizationStrategy?.sourceLocale === 'en', 'sourceLocale must be en');
assert(sameSet(Object.keys(metadata?.locales ?? {}), requiredLocales), 'locales must contain exactly en, tr, ar');

for (const locale of requiredLocales) {
  const entry = metadata?.locales?.[locale];
  validateObject(entry, `locales.${locale}`, ['apple', 'google']);
  for (const [store, fields] of Object.entries(limits)) {
    validateObject(entry?.[store], `locales.${locale}.${store}`, Object.keys(fields));
    for (const [field, max] of Object.entries(fields)) {
      const value = entry?.[store]?.[field];
      assert(typeof value === 'string' && value.trim().length > 0, `${locale}.${store}.${field} must be non-empty text`);
      if (typeof value === 'string') {
        const length = charCount(value);
        assert(length <= max, `${locale}.${store}.${field} is ${length}/${max} Unicode code points`);
        assert(!placeholderPattern.test(value), `${locale}.${store}.${field} contains placeholder text`);
        for (const pattern of unsupportedClaimPatterns) {
          assert(!pattern.test(value), `${locale}.${store}.${field} claims background synchronization without a commissioned background runtime`);
        }
        for (const pattern of secretPatterns) {
          assert(!pattern.test(value), `${locale}.${store}.${field} resembles a live secret`);
        }
      }
    }
  }
  const keywords = entry?.apple?.keywords;
  if (typeof keywords === 'string') {
    assert(!keywords.includes(', '), `${locale}.apple.keywords must not waste space after commas`);
    assert(new Set(keywords.split(',').map((item) => item.trim().toLocaleLowerCase(locale))).size === keywords.split(',').length, `${locale}.apple.keywords contains duplicates`);
  }
}

for (const pattern of secretPatterns) {
  assert(!pattern.test(rawMetadata), 'metadata file resembles a live secret');
}

if (errors.length > 0) {
  console.error(`FAIL: store metadata validation found ${errors.length} issue(s):`);
  for (const error of errors) console.error(`- ${error}`);
  process.exit(1);
}

console.log('PASS: metadata JSON, closed schema contract, EN/TR/AR completeness, 11-locale strategy, store limits, placeholders, and secret patterns');
for (const locale of requiredLocales) {
  const { apple, google } = metadata.locales[locale];
  console.log(`${locale}: Apple name ${charCount(apple.name)}/30, subtitle ${charCount(apple.subtitle)}/30, promo ${charCount(apple.promotionalText)}/170, keywords ${charCount(apple.keywords)}/100; Google title ${charCount(google.title)}/30, short ${charCount(google.shortDescription)}/80`);
}
