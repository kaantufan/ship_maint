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

test('document and signature ownership flights participate in bounded logout quiescence', () => {
  const composition = read('src/runtime/composition.ts');
  const captureStart = composition.indexOf('async protectDocument(');
  const captureEnd = composition.indexOf('private trackEvidenceCaptureFlight', captureStart);
  const captureLifecycle = composition.slice(captureStart, captureEnd);
  const settleStart = composition.indexOf('private async settleLogoutFlights(');
  const settleEnd = composition.indexOf('private async settleAuthorityFlights()', settleStart);
  const settleLifecycle = composition.slice(settleStart, settleEnd);
  const quiesceStart = composition.indexOf('private async quiesceLogoutFlights(', settleEnd);
  const quiesceEnd = composition.indexOf('logout(): Promise<void>', quiesceStart);
  const quiesceLifecycle = composition.slice(quiesceStart, quiesceEnd);

  assert.ok(captureStart >= 0 && captureEnd > captureStart);
  assert.ok(settleStart >= 0 && settleEnd > settleStart);
  assert.ok(quiesceStart >= 0 && quiesceEnd > quiesceStart);

  assert.match(composition, /private readonly evidenceCaptureFlights = new Set<Promise<unknown>>\(\)/);
  assert.match(captureLifecycle, /protectDocument[\s\S]*trackEvidenceCaptureFlight/);
  assert.match(captureLifecycle, /protectSignature[\s\S]*trackEvidenceCaptureFlight/);
  assert.match(composition, /trackEvidenceCaptureFlight<T>[\s\S]*\.finally\(\(\) => \{[\s\S]*evidenceCaptureFlights\.delete/);
  assert.match(settleLifecycle, /private async settleLogoutFlights\(\s*exclusion\?: Promise<unknown> \| readonly Promise<unknown>\[\],?\s*\): Promise<void>/);
  assert.match(settleLifecycle, /\.\.\.this\.evidenceCaptureFlights/);
  assert.match(settleLifecycle, /\.\.\.this\.vaultOperationFlights/);
  assert.match(settleLifecycle, /const excluded = exclusion[\s\S]*flights\.filter\(\(flight\) => !excluded\.has\(flight\)\)/);
  assert.match(quiesceLifecycle, /private async quiesceLogoutFlights\(\s*exclusion\?: Promise<unknown> \| readonly Promise<unknown>\[\],?\s*\): Promise<boolean>/);
  assert.match(quiesceLifecycle, /this\.settleLogoutFlights\(exclusion\)/);
});

test('work submission envelope derives one exact operation ceiling and validates durable authz twice', () => {
  const types = read('src/features/work-execution/types.ts');
  const repository = read('src/features/work-execution/repository.ts');
  const coordinator = read('src/features/work-execution/coordinator.ts');

  assert.match(types, /MAX_WORK_SUBMISSION_OPERATION_IDS = MAX_WORK_CHECKLIST_ITEMS[\s\S]*\+ MAX_EVIDENCE_ITEMS[\s\S]*\+ MAX_WORK_OPTIONAL_FINAL_OPERATIONS[\s\S]*\+ 2/);
  assert.match(repository, /submissionOperationIds: z\.array\(UuidSchema\)\.min\(1\)\.max\(MAX_WORK_SUBMISSION_OPERATION_IDS\)/);
  assert.match(coordinator, /json_type\(payload_json,'\$\.authzVersion'\)='integer'[\s\S]*json_extract\(payload_json,'\$\.authzVersion'\)=\?/);
  assert.match(coordinator, /payload\.authzVersion === draft\.authzVersion/);
});

test('evidence draft mutations are scope-checked, serialized, capped, and persist before discard', () => {
  const runner = read('src/components/WorkExecutionRunner.tsx');
  const repository = read('src/features/work-execution/repository.ts');
  const removeStart = runner.indexOf('const removeProtectedEvidence =');
  const removeEnd = runner.indexOf('const begin =', removeStart);
  const removeLifecycle = runner.slice(removeStart, removeEnd);

  assert.match(runner, /draftMutationTail/);
  assert.match(runner, /queueTransitionLocked\.current = true[\s\S]*await serializeDraftMutation/);
  assert.match(runner, /if \(queueTransitionLocked\.current\) return Promise\.resolve\(\)/);
  assert.match(runner, /evidenceMatchesDraft\(protectedEvidence!, current\)/);
  assert.match(runner, /currentEvidence\.length >= MAX_EVIDENCE_ITEMS/);
  assert.match(removeLifecycle, /await commitDraftUpdate\(next, current\)[\s\S]*await onDiscardEvidence\(removed\)/);
  assert.match(repository, /sync_state=\? AND base_version=\? AND updated_at=\?/);
  assert.match(runner, /workExecution\.evidence\.removeNamed/);
});
