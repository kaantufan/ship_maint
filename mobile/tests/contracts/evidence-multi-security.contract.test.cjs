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

test('document picker bytes cross a preflighted bounded app-owned copy boundary', () => {
  const document = read('src/evidence/document.ts');
  const native = read('src/evidence/native.ts');
  const composition = read('src/runtime/composition.ts');
  assert.match(document, /copyImmediately\(sourceUri, ownedUri, declaredByteSize\)/);
  assert.match(document, /isOwnedUri\(ownedUri\)/);
  assert.match(native, /copyToCacheDirectory: false/);
  assert.match(native, /readableStream/);
  assert.doesNotMatch(native, /\.copy\(/);
  assert.match(native, /importPdfDocumentToOwnedCache/);
  assert.match(native, /export function sweepOwnedEvidenceTransients/);
  assert.match(native, /sweepOwnedTransientPlaintext\(files\)/);
  assert.match(composition, /sweepEvidencePlaintext: sweepOwnedEvidenceTransients/);
  assert.match(composition, /private ensureEvidencePlaintextCleanup\(forceFresh = false\): Promise<void>/);
  assert.match(composition, /evidencePlaintextCleanupConfirmed/);
  assert.match(composition, /private async finishLocalLogout\(\)[\s\S]*await this\.ensureEvidencePlaintextCleanup\(true\)/);
  const coldStart = composition.slice(
    composition.indexOf('private async executeStart()'),
    composition.indexOf('async signIn('),
  );
  assert.ok(
    coldStart.indexOf('await this.ensureEvidencePlaintextCleanup()')
      < coldStart.indexOf('loadActiveVaultSlot(this.secrets)'),
    'persistent evidence plaintext must be swept before the first vault locator read',
  );
  assert.doesNotMatch(document, /from ['"](?:.*database|.*AsyncStorage|.*SecureStore)|payload_json|INSERT INTO/i);
});

test('integrated shared init schema requires v2 kind and keeps v1 exact', async () => {
  const { MobileAttachmentInitRequestSchema } = await import('@neryth/shared/mobile');
  const base = {
    protocolVersion: 2,
    schemaVersion: 1,
    clientEvidenceId: '00000000-0000-4000-8000-000000000001',
    idempotencyKey: '00000000-0000-4000-8000-000000000001',
    facilityId: '00000000-0000-4000-8000-000000000002',
    entityType: 'WorkOrder',
    entityId: '00000000-0000-4000-8000-000000000003',
    fileName: 'manual.pdf',
    mimeType: 'application/pdf',
    byteSize: 64,
    sha256: 'a'.repeat(64),
  };
  assert.equal(MobileAttachmentInitRequestSchema.safeParse({ ...base, evidenceKind: 'FILE' }).success, true);
  assert.equal(MobileAttachmentInitRequestSchema.safeParse(base).success, false);
  assert.equal(MobileAttachmentInitRequestSchema.safeParse({ ...base, protocolVersion: 1 }).success, true);
  assert.equal(MobileAttachmentInitRequestSchema.safeParse({ ...base, protocolVersion: 1, evidenceKind: 'FILE' }).success, false);
});

test('signature upload material is canonical PNG, never SVG or raw strokes', () => {
  const signature = read('src/evidence/signature.ts');
  const png = read('src/evidence/png.ts');
  assert.match(signature, /sanitizeSignaturePng/);
  assert.match(png, /IDAT/);
  assert.match(png, /IEND/);
  assert.doesNotMatch(`${signature}\n${png}`, /upload.*stroke|upload.*svg|image\/svg\+xml/i);
});
