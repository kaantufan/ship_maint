const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const root = path.resolve(__dirname, '../..');
const read = (relative) => fs.readFileSync(path.join(root, relative), 'utf8');

test('multi-evidence core allows only canonical JPEG, PNG, and PDF', () => {
  const types = read('src/evidence/types.ts');
  const pipeline = read('src/evidence/pipeline.ts');
  assert.match(types, /'PHOTO' \| 'FILE' \| 'SIGNATURE'/);
  assert.match(types, /'image\/jpeg' \| 'image\/png' \| 'application\/pdf'/);
  assert.match(types, /MAX_EVIDENCE_ITEMS = 10/);
  assert.doesNotMatch(types, /video\/mp4/);
  assert.match(pipeline, /version: 2/);
  assert.match(pipeline, /plaintextByteSize/);
  assert.match(pipeline, /displayName/);
});

test('document picker bytes cross an immediate app-owned copy boundary', () => {
  const document = read('src/evidence/document.ts');
  const native = read('src/evidence/native.ts');
  assert.match(document, /copyImmediately\(input\.asset\.uri, ownedUri\)/);
  assert.match(document, /isOwnedUri\(ownedUri\)/);
  assert.match(native, /copyToCacheDirectory: true/);
  assert.match(native, /importPdfDocumentToOwnedCache/);
  assert.doesNotMatch(document, /from ['"](?:.*database|.*AsyncStorage|.*SecureStore)|payload_json|INSERT INTO/i);
});

test('signature upload material is canonical PNG, never SVG or raw strokes', () => {
  const signature = read('src/evidence/signature.ts');
  const png = read('src/evidence/png.ts');
  assert.match(signature, /sanitizeSignaturePng/);
  assert.match(png, /IDAT/);
  assert.match(png, /IEND/);
  assert.doesNotMatch(`${signature}\n${png}`, /upload.*stroke|upload.*svg|image\/svg\+xml/i);
});
