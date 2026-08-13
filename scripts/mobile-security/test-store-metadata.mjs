#!/usr/bin/env node

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const root = resolve(new URL('../..', import.meta.url).pathname);
const validator = join(root, 'scripts/mobile-security/validate-store-metadata.mjs');
const metadataPath = join(root, 'docs/mobile-v1/store/metadata.json');
const schemaPath = join(root, 'docs/mobile-v1/store/metadata.schema.json');
const original = JSON.parse(readFileSync(metadataPath, 'utf8'));
const temporary = mkdtempSync(join(tmpdir(), 'neryth-store-metadata-test-'));

function expectRejected(name, metadata, pattern) {
  const path = join(temporary, `${name}.json`);
  writeFileSync(path, `${JSON.stringify(metadata, null, 2)}\n`, { mode: 0o600 });
  const result = spawnSync('node', [validator, path, schemaPath], { cwd: root, encoding: 'utf8' });
  assert.notEqual(result.status, 0, `${name} must fail closed`);
  assert.match(result.stderr, pattern);
}

try {
  const valid = spawnSync('node', [validator, metadataPath, schemaPath], { cwd: root, encoding: 'utf8' });
  assert.equal(valid.status, 0, valid.stderr || valid.stdout);

  expectRejected('unknown-root-field', { ...original, submissionReady: true }, /metadata keys must be exactly/u);
  expectRejected(
    'unknown-localization-field',
    { ...original, localizationStrategy: { ...original.localizationStrategy, autoTranslate: true } },
    /localizationStrategy keys must be exactly/u,
  );
  expectRejected('schema-redirection', { ...original, $schema: 'https://attacker.invalid/schema.json' }, /metadata\.\$schema must bind/u);
  expectRejected('unsupported-background-claim', {
    ...original,
    locales: {
      ...original.locales,
      en: {
        ...original.locales.en,
        apple: { ...original.locales.en.apple, description: `${original.locales.en.apple.description} Background synchronization.` },
      },
    },
  }, /claims background synchronization/u);
  expectRejected('missing-arabic-locale', {
    ...original,
    locales: { en: original.locales.en, tr: original.locales.tr },
  }, /locales must contain exactly en, tr, ar/u);
  expectRejected('over-limit-title', {
    ...original,
    locales: {
      ...original.locales,
      en: {
        ...original.locales.en,
        google: { ...original.locales.en.google, title: 'N'.repeat(31) },
      },
    },
  }, /en\.google\.title is 31\/30/u);
  expectRejected('secret-shaped-copy', {
    ...original,
    locales: {
      ...original.locales,
      en: {
        ...original.locales.en,
        apple: { ...original.locales.en.apple, promotionalText: ['sk', 'proj', 'hostilemetadatafixture12345'].join('-') },
      },
    },
  }, /resembles a live secret/u);
  expectRejected('duplicate-keywords', {
    ...original,
    locales: {
      ...original.locales,
      en: {
        ...original.locales.en,
        apple: { ...original.locales.en.apple, keywords: 'cmms,CMMS' },
      },
    },
  }, /keywords contains duplicates/u);

  console.log('PASS: valid metadata accepted; unknown/schema/locale/limit/secret/duplicate/unsupported-claim cases fail closed');
} finally {
  rmSync(temporary, { recursive: true, force: true });
}
