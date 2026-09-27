#!/usr/bin/env node

'use strict';

const assert = require('node:assert/strict');
const { Buffer } = require('node:buffer');
const { spawnSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} = require('node:fs');
const { tmpdir } = require('node:os');
const { join, resolve } = require('node:path');
const test = require('node:test');
const { verifyBundledAssets } = require('../../scripts/verify-bundled-assets.cjs');

const mobileRoot = resolve(__dirname, '../..');
const validPng = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);

function sha256(value) {
  return createHash('sha256').update(value).digest('hex');
}

function fixture(name, assetName, bytes, options = {}) {
  const root = mkdtempSync(join(tmpdir(), `neryth-asset-${name}-`));
  mkdirSync(join(root, 'assets'), { recursive: true });
  mkdirSync(join(root, 'src'), { recursive: true });
  mkdirSync(join(root, 'plugins'), { recursive: true });
  mkdirSync(join(root, 'scripts'), { recursive: true });
  writeFileSync(join(root, 'app.json'), `${JSON.stringify({ expo: { icon: `./assets/${assetName}` } })}\n`);
  const assetPath = join(root, 'assets', assetName);
  if (options.symlink) {
    const target = join(root, 'outside.png');
    writeFileSync(target, bytes);
    symlinkSync(target, assetPath);
  } else {
    writeFileSync(assetPath, bytes);
  }
  writeFileSync(join(root, 'scripts', 'bundled-assets.manifest.json'), `${JSON.stringify({
    schemaVersion: 1,
    assets: [{ path: `assets/${assetName}`, sha256: sha256(bytes), usage: 'app-config' }],
  })}\n`);
  return root;
}

function expectRejected(name, assetName, bytes, pattern, options) {
  const root = fixture(name, assetName, bytes, options);
  try {
    assert.throws(() => verifyBundledAssets(root), pattern);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test('reviewed repository asset inventory is exact and magic-bound', () => {
  const result = verifyBundledAssets(mobileRoot);
  assert.equal(result.assets, 11);
  assert.equal(result.appConfigAssets, 5);
  assert.equal(result.staticImports, 1);
});

test('asset policy rejects disguised disabled formats, empty files, symlinks, extensions, and invalid SVG', () => {
  expectRejected('icns', 'evil.png', Buffer.from([0x69, 0x63, 0x6e, 0x73, 0, 0, 0, 16]), /ICNS magic is forbidden/u);
  expectRejected('heif', 'evil.png', Buffer.from([0, 0, 0, 16, 0x66, 0x74, 0x79, 0x70, 0x68, 0x65, 0x69, 0x63]), /forbidden ISO-BMFF heic brand/u);
  expectRejected('jxl-stream', 'evil.png', Buffer.from([0xff, 0x0a, 0, 0]), /JXL stream magic is forbidden/u);
  expectRejected('jxl-container', 'evil.png', Buffer.from([0, 0, 0, 12, 0x4a, 0x58, 0x4c, 0x20, 0x0d, 0x0a, 0x87, 0x0a]), /JXL container magic is forbidden/u);
  expectRejected('empty', 'empty.png', Buffer.alloc(0), /empty assets are forbidden/u);
  expectRejected('symlink', 'linked.png', validPng, /symlinks are forbidden/u, { symlink: true });
  expectRejected('extension', 'payload.icns', Buffer.from('icns'), /extension is not allowlisted/u);
  expectRejected('svg', 'fake.svg', Buffer.from('<html></html>'), /does not contain a leading SVG/u);
});

test('Metro config disables vulnerable parsers before any hostile image-size call', () => {
  const cases = [
    ['icns', [0x69, 0x63, 0x6e, 0x73, 0, 0, 0, 16, 0, 0, 0, 0], /disabled file type: icns/u],
    ['heif', [0, 0, 0, 16, 0x66, 0x74, 0x79, 0x70, 0x68, 0x65, 0x69, 0x63, 0, 0, 0, 0], /disabled file type: heif/u],
    ['jxl', [0, 0, 0, 12, 0x4a, 0x58, 0x4c, 0x20, 0x0d, 0x0a, 0x87, 0x0a, 0, 0, 0, 20, 0x66, 0x74, 0x79, 0x70, 0x6a, 0x78, 0x6c, 0x20, 0, 0, 0, 0, 0x6a, 0x78, 0x6c, 0x20], /disabled file type: jxl/u],
    ['jxl-stream', [0xff, 0x0a, 0, 0], /disabled file type: jxl-stream/u],
  ];
  for (const [name, bytes, pattern] of cases) {
    const child = spawnSync(process.execPath, ['-e', `
      const config = require(${JSON.stringify(join(mobileRoot, 'metro.config.cjs'))});
      if (config.__nerythAssetHardening?.schemaVersion !== 1) process.exit(92);
      const imageSize = require(${JSON.stringify(join(mobileRoot, 'node_modules/image-size'))}).default;
      try { imageSize(Buffer.from(${JSON.stringify(bytes)})); process.exit(93); }
      catch (error) { process.stdout.write(error.message); }
    `], { encoding: 'utf8', timeout: 3000 });
    assert.equal(child.signal, null, `${name} parser must terminate rather than time out`);
    assert.equal(child.status, 0, child.stderr || child.stdout);
    assert.match(child.stdout, pattern);
  }

  const control = spawnSync(process.execPath, ['-e', `
    const config = require(${JSON.stringify(join(mobileRoot, 'metro.config.cjs'))});
    if (config.__nerythAssetHardening?.verifiedAssets !== 11) process.exit(92);
    const imageSize = require(${JSON.stringify(join(mobileRoot, 'node_modules/image-size'))}).default;
    const result = imageSize(require('node:fs').readFileSync(${JSON.stringify(join(mobileRoot, 'assets/icon.png'))}));
    if (!(result.width > 0 && result.height > 0)) process.exit(93);
  `], { encoding: 'utf8', timeout: 3000 });
  assert.equal(control.signal, null, 'valid PNG control must not time out');
  assert.equal(control.status, 0, control.stderr || control.stdout);
});

test('Metro config preserves every Expo default source and asset extension', () => {
  const child = spawnSync(process.execPath, ['-e', `
    const config = require(${JSON.stringify(join(mobileRoot, 'metro.config.cjs'))});
    const defaults = require(${JSON.stringify(join(mobileRoot, 'node_modules/expo/metro-config'))}).getDefaultConfig(${JSON.stringify(mobileRoot)});
    for (const key of ['assetExts', 'sourceExts']) {
      const actual = [...config.resolver[key]].sort();
      const expected = [...defaults.resolver[key]].sort();
      if (JSON.stringify(actual) !== JSON.stringify(expected)) {
        process.stderr.write(key + ' differs from Expo defaults');
        process.exit(94);
      }
    }
  `], { encoding: 'utf8', timeout: 3000 });
  assert.equal(child.signal, null, 'Expo default-extension compatibility check must not time out');
  assert.equal(child.status, 0, child.stderr || child.stdout);
});
