import assert from 'node:assert/strict';
import { copyFile, cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { MEDIA_BUDGETS, checkMedia, readImageDimensions } from './media-check.mjs';

const sourceDir = path.resolve('scripts/landing/public-src');
const manifestPath = path.resolve('scripts/landing/private-media/media-provenance.json');

async function withTempManifest(mutator, assertion) {
  const root = await mkdtemp(path.join(tmpdir(), 'landing-media-manifest-'));
  try {
    const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
    await mutator(manifest);
    const candidate = path.join(root, 'media-provenance.json');
    await writeFile(candidate, JSON.stringify(manifest));
    await assertion(candidate);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

test('committed GPT Image pack has the exact derivative, provenance, dimensions and budget contract', async () => {
  const result = await checkMedia();
  assert.equal(result.assets, 13);
  assert.equal(result.checked, 157);
  assert.equal(result.checked, Object.keys(MEDIA_BUDGETS).length);
  assert.ok(result.bytes < 8 * 1024 * 1024);
});

test('JPEG parser reads public fallback and social-card intrinsic dimensions', async () => {
  const hero = await readFile(path.join(sourceDir, 'media/home-hero-1500.jpg'));
  const social = await readFile(path.join(sourceDir, 'meta/social-card.jpg'));
  assert.deepEqual(readImageDimensions(hero, '.jpg'), { width: 1500, height: 844 });
  assert.deepEqual(readImageDimensions(social, '.jpg'), { width: 1200, height: 630 });
});

test('media gate rejects missing provenance and unsafe customer or embedded-text flags', async () => {
  await withTempManifest(
    (manifest) => { manifest.assets.pop(); },
    (candidate) => assert.rejects(() => checkMedia({ manifestPath: candidate }), /missing or extra media provenance asset/),
  );
  await withTempManifest(
    (manifest) => { manifest.assets[0].containsCustomerData = true; },
    (candidate) => assert.rejects(() => checkMedia({ manifestPath: candidate }), /unsafe media provenance flags/),
  );
  await withTempManifest(
    (manifest) => { manifest.assets[0].containsEmbeddedText = true; },
    (candidate) => assert.rejects(() => checkMedia({ manifestPath: candidate }), /unsafe media provenance flags/),
  );
});

test('media gate rejects master or derivative SHA-256 drift', async () => {
  await withTempManifest(
    (manifest) => { manifest.assets[0].masterSha256 = '0'.repeat(64); },
    (candidate) => assert.rejects(() => checkMedia({ manifestPath: candidate }), /master SHA-256 mismatch/),
  );
  await withTempManifest(
    (manifest) => { manifest.assets[0].derivatives[0].sha256 = '0'.repeat(64); },
    (candidate) => assert.rejects(() => checkMedia({ manifestPath: candidate }), /media provenance linkage mismatch/),
  );
});

test('media gate rejects local paths in private provenance', async () => {
  await withTempManifest(
    (manifest) => { manifest.assets[0].generationPrompt.subject = '/Users/example/private prompt'; },
    (candidate) => assert.rejects(() => checkMedia({ manifestPath: candidate }), /absolute local path/),
  );
});

test('media gate rejects original PNG, provenance or prompt files in public media roots', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'landing-media-public-'));
  try {
    await cp(sourceDir, root, { recursive: true });
    await copyFile(path.resolve('scripts/landing/private-media/masters/home-hero.png'), path.join(root, 'media/home-hero.png'));
    await assert.rejects(() => checkMedia({ sourceDir: root }), /private media leaked into public source/);
    await rm(path.join(root, 'media/home-hero.png'));
    await writeFile(path.join(root, 'meta/prompt.txt'), 'private prompt');
    await assert.rejects(() => checkMedia({ sourceDir: root }), /private media leaked into public source|public media set mismatch/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('media gate rejects JPEG metadata segments before provenance comparison', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'landing-media-metadata-'));
  try {
    await cp(sourceDir, root, { recursive: true });
    const target = path.join(root, 'meta/social-card.jpg');
    const original = await readFile(target);
    const payload = Buffer.from('Exif\0\0unsafe', 'ascii');
    const header = Buffer.from([0xff, 0xe1, 0x00, payload.length + 2]);
    await writeFile(target, Buffer.concat([original.subarray(0, 2), header, payload, original.subarray(2)]));
    await assert.rejects(() => checkMedia({ sourceDir: root }), /media metadata leak/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
