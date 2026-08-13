#!/usr/bin/env node

'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { readdirSync, readFileSync } = require('node:fs');
const { join, resolve } = require('node:path');
const test = require('node:test');

const mobileRoot = resolve(__dirname, '../..');
const imageSizePath = join(mobileRoot, 'node_modules/image-size');
const vendorRoot = join(mobileRoot, 'vendor/image-size');

const hostileInputs = [
  {
    name: 'ICNS zero-length entry',
    bytes: [
      0x69, 0x63, 0x6e, 0x73, 0x00, 0x00, 0x00, 0x10,
      0x69, 0x63, 0x70, 0x34, 0x00, 0x00, 0x00, 0x00,
    ],
  },
  {
    name: 'HEIF zero-size nested box',
    bytes: [
      0x00, 0x00, 0x00, 0x10, 0x66, 0x74, 0x79, 0x70,
      0x61, 0x76, 0x69, 0x66, 0x00, 0x00, 0x00, 0x00,
      0x00, 0x00, 0x00, 0x20, 0x6d, 0x65, 0x74, 0x61,
      0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
      0x6a, 0x75, 0x6e, 0x6b, 0x00, 0x00, 0x00, 0x00,
      0x00, 0x00, 0x00, 0x08, 0x69, 0x70, 0x72, 0x70,
    ],
  },
  {
    name: 'JXL zero-size partial stream',
    bytes: [
      0x00, 0x00, 0x00, 0x0c, 0x4a, 0x58, 0x4c, 0x20,
      0x0d, 0x0a, 0x87, 0x0a,
      0x00, 0x00, 0x00, 0x10, 0x66, 0x74, 0x79, 0x70,
      0x6a, 0x78, 0x6c, 0x20, 0x00, 0x00, 0x00, 0x00,
      0x00, 0x00, 0x00, 0x00, 0x6a, 0x78, 0x6c, 0x70,
      0x00, 0x00, 0x00, 0x00,
    ],
  },
];

function invokeImageSize(bytes) {
  return spawnSync(process.execPath, ['-e', `
    const imageSize = require(${JSON.stringify(imageSizePath)});
    try {
      imageSize(Buffer.from(${JSON.stringify(bytes)}));
      process.stdout.write('unexpected success');
      process.exit(91);
    } catch (error) {
      process.stdout.write(error.name + ': ' + error.message);
    }
  `], {
    encoding: 'utf8',
    timeout: 1000,
  });
}

for (const input of hostileInputs) {
  test(`patched image-size rejects ${input.name} without blocking`, () => {
    const child = invokeImageSize(input.bytes);
    assert.equal(child.signal, null, `${input.name} must terminate instead of timing out`);
    assert.equal(child.status, 0, child.stderr || child.stdout);
    assert.match(child.stdout, /(?:invalid|unsupported|no codestream)/iu, `${input.name} must fail closed`);
  });
}

test('Metro asset sizing reaches the vendored parser and hostile content still terminates', () => {
  const child = spawnSync(process.execPath, ['-e', `
    const { dirname, join } = require('node:path');
    const metroRoot = dirname(require.resolve('metro/package.json'));
    const { getAssetSize } = require(join(metroRoot, 'src/Assets.js'));
    const input = Buffer.from(${JSON.stringify(hostileInputs[0].bytes)});
    try {
      getAssetSize('png', input, 'hostile.png');
      process.exit(93);
    } catch (error) {
      process.stdout.write(error.name + ': ' + error.message);
    }
  `], {
    cwd: mobileRoot,
    encoding: 'utf8',
    timeout: 1000,
  });
  assert.equal(child.signal, null, 'Metro hostile asset sizing must not time out');
  assert.equal(child.status, 0, child.stderr || child.stdout);
  assert.match(child.stdout, /invalid ICNS entry length/iu);
});

test('patched image-size preserves legitimate PNG parsing through the installed dependency', () => {
  const child = spawnSync(process.execPath, ['-e', `
    const imageSize = require(${JSON.stringify(imageSizePath)});
    const input = require('node:fs').readFileSync(${JSON.stringify(join(mobileRoot, 'assets/icon.png'))});
    const result = imageSize(input);
    if (!(result.width > 0 && result.height > 0 && result.type === 'png')) process.exit(92);
    process.stdout.write(JSON.stringify(result));
  `], {
    encoding: 'utf8',
    timeout: 1000,
  });
  assert.equal(child.signal, null, 'legitimate PNG parsing must not time out');
  assert.equal(child.status, 0, child.stderr || child.stdout);
});

test('installed image-size is the repository-vendored reviewed fork', () => {
  const installed = require(join(imageSizePath, 'package.json'));
  const provenance = JSON.parse(readFileSync(join(vendorRoot, 'PROVENANCE.json'), 'utf8'));
  assert.equal(installed.name, 'image-size');
  assert.equal(installed.version, '2.0.3-neryth.0');
  assert.equal(provenance.upstream.name, 'image-size');
  assert.equal(provenance.upstream.version, '1.2.1');
  assert.equal(provenance.schemaVersion, 1);
  assert.equal(
    createVendorDigest(vendorRoot),
    provenance.securityPatch.patchedTreeSha256,
    'vendored tree must match its reviewed digest',
  );
  assert.equal(
    require('node:crypto').createHash('sha256').update(readFileSync(join(vendorRoot, 'LICENSE'))).digest('hex'),
    provenance.upstream.licenseSha256,
  );
});

function createVendorDigest(directory) {
  const hash = require('node:crypto').createHash('sha256');
  const visit = (current, relative = '') => {
    for (const entry of readdirSync(current, { withFileTypes: true }).sort((left, right) => left.name.localeCompare(right.name))) {
      const childRelative = relative ? `${relative}/${entry.name}` : entry.name;
      if (childRelative === 'PROVENANCE.json') continue;
      const child = join(current, entry.name);
      if (entry.isDirectory()) visit(child, childRelative);
      else {
        assert.equal(entry.isFile(), true, `${childRelative} must be a regular file`);
        hash.update(childRelative).update('\0').update(readFileSync(child)).update('\0');
      }
    }
  };
  visit(directory);
  return hash.digest('hex');
}
