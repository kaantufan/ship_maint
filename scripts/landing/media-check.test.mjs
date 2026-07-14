import assert from 'node:assert/strict';
import { copyFile, mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { MEDIA_BUDGETS, checkMedia } from './media-check.mjs';

const sourceDir = path.resolve('scripts/landing/public-src/img');

test('committed hero media has provenance, intrinsic dimensions, and safe budgets', async () => {
  const result = await checkMedia();
  assert.equal(result.checked, Object.keys(MEDIA_BUDGETS).length);
});

test('media gate rejects missing provenance', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'landing-media-'));
  try {
    const manifest = JSON.parse(await readFile(path.join(sourceDir, 'media-provenance.json'), 'utf8'));
    for (const file of [...Object.keys(MEDIA_BUDGETS), 'media-provenance.json']) {
      await copyFile(path.join(sourceDir, file), path.join(root, file));
    }
    manifest.assets = manifest.assets.slice(1);
    await writeFile(path.join(root, 'media-provenance.json'), JSON.stringify(manifest));
    await assert.rejects(() => checkMedia({ sourceDir, manifestPath: path.join(root, 'media-provenance.json') }), /missing media provenance/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('media gate rejects customer-data and embedded-text flags', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'landing-media-'));
  try {
    const manifest = JSON.parse(await readFile(path.join(sourceDir, 'media-provenance.json'), 'utf8'));
    await mkdir(root, { recursive: true });
    for (const file of [...Object.keys(MEDIA_BUDGETS), 'media-provenance.json']) await copyFile(path.join(sourceDir, file), path.join(root, file));
    manifest.assets[0].containsCustomerData = true;
    await writeFile(path.join(root, 'media-provenance.json'), JSON.stringify(manifest));
    await assert.rejects(() => checkMedia({ sourceDir: root, manifestPath: path.join(root, 'media-provenance.json') }), /invalid media provenance containsCustomerData/);
    manifest.assets[0].containsCustomerData = false;
    manifest.assets[0].containsEmbeddedText = true;
    await writeFile(path.join(root, 'media-provenance.json'), JSON.stringify(manifest));
    await assert.rejects(() => checkMedia({ sourceDir: root, manifestPath: path.join(root, 'media-provenance.json') }), /invalid media provenance containsEmbeddedText/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('media gate rejects EXIF-like marker bytes', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'landing-media-'));
  try {
    for (const file of [...Object.keys(MEDIA_BUDGETS), 'media-provenance.json']) await copyFile(path.join(sourceDir, file), path.join(root, file));
    const original = await readFile(path.join(root, 'hero-field-1500.webp'));
    await writeFile(path.join(root, 'hero-field-1500.webp'), Buffer.concat([original, Buffer.from('Exif', 'ascii')]));
    await assert.rejects(() => checkMedia({ sourceDir: root, manifestPath: path.join(root, 'media-provenance.json') }), /media budget exceeded|media metadata leak/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
