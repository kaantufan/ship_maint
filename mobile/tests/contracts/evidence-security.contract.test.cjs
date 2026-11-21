const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const root = path.resolve(__dirname, '../..');
const read = (relative) => fs.readFileSync(path.join(root, relative), 'utf8');
const pkg = require(path.join(root, 'package.json'));
const app = require(path.join(root, 'app.json')).expo;

test('pins Expo 57 camera and image re-encoding without gallery dependencies', () => {
  assert.equal(pkg.dependencies['expo-camera'], '~57.0.6');
  assert.equal(pkg.dependencies['expo-image-manipulator'], '~57.0.21');
  assert.equal(pkg.dependencies['expo-media-library'], undefined);
  assert.equal(pkg.dependencies['expo-image-picker'], undefined);
  assert.equal(app.ios.infoPlist.NSPhotoLibraryUsageDescription, undefined);
  assert.ok(app.android.blockedPermissions.includes('android.permission.READ_MEDIA_IMAGES'));
});

test('captures only after ready and disables EXIF and processing shortcuts', () => {
  const source = read('src/components/EvidenceCamera.tsx');
  assert.match(source, /if \(!ready \|\| busy \|\| !camera\.current\) return/);
  assert.match(source, /exif: false/);
  assert.match(source, /skipProcessing: false/);
  assert.match(source, /base64: false/);
  assert.doesNotMatch(source, /MediaLibrary|ImagePicker|saveToLibrary/);
});

test('uses random-nonce native AES-GCM and ThisDeviceOnly evidence keys', () => {
  const native = read('src/evidence/native.ts');
  const secureStore = read('src/security/secureStore.ts');
  const pipeline = read('src/evidence/pipeline.ts');
  assert.match(native, /Crypto\.aesEncryptAsync/);
  assert.match(native, /nonce: \{ bytes: nonce \}/);
  assert.match(native, /tagLength: 16/);
  assert.match(native, /expoSecureSecretStore\.get\(name, 'VAULT_KEY'\)/);
  assert.match(native, /expoSecureSecretStore\.set\(name, value, 'VAULT_KEY'\)/);
  assert.match(secureStore, /WHEN_UNLOCKED_THIS_DEVICE_ONLY/);
  assert.match(secureStore, /secretClass === 'BIOMETRIC_VAULT_KEY'/);
  assert.match(secureStore, /secretClass === 'BIOMETRIC_SIGNING_KEY'/);
  assert.match(secureStore, /requireAuthentication: access\?\.requireAuthentication \?\? biometricAlias/);
  assert.doesNotMatch(secureStore, /secretClass === 'VAULT_KEY' \|\| secretClass === 'SIGNING_KEY'/);
  assert.match(pipeline, /randomBytes\(12\)/);
  assert.match(pipeline, /inspectSanitizedJpeg\(plaintext\)/);
  assert.match(pipeline, /plaintextSha256: inspected\.sha256/);
});

test('keeps upload intents ephemeral and v2 init retries stable', () => {
  const source = read('src/evidence/upload.ts');
  assert.match(source, /clientEvidenceId: input\.evidence\.clientEvidenceId/);
  assert.match(source, /idempotencyKey: input\.evidence\.idempotencyKey/);
  assert.doesNotMatch(source, /objectKey/);
  assert.doesNotMatch(read('src/evidence/pipeline.ts'), /url|multipartIntent|objectKey/);
});

test('does not claim a server queue before evidence is remotely available', () => {
  const source = read('src/features/work-execution/coordinator.ts');
  const upload = read('src/evidence/upload.ts');
  assert.match(source, /status: 'PENDING_EVIDENCE'/);
  assert.match(source, /draft\.status !== 'PENDING_EVIDENCE'/);
  assert.match(source, /sealQueuedBatch/);
  assert.match(source, /availableAttachments\.length !== evidenceItems\.length/);
  assert.match(source, /availableAttachments\.some\(\(receipt\) => !isAvailableAttachmentReceipt\(receipt\)\)/);
  assert.match(source, /attachmentBindings = evidenceItems\.map/);
  assert.match(source, /EVIDENCE_DESCRIPTOR_APPEND/);
  assert.match(upload, /AvailableAttachmentReceipt/);
  assert.match(upload, /ATTACHMENT_RECEIPT_PERSISTENCE_FAILED/);
  assert.match(upload, /receipt\.state === 'AVAILABLE'/);
  assert.ok(source.indexOf("draft.status !== 'PENDING_EVIDENCE'") < source.indexOf('await sealQueuedBatch({'));
});

test('contains no evidence secret, URL or plaintext logging', () => {
  const sources = fs.readdirSync(path.join(root, 'src/evidence'))
    .filter((file) => file.endsWith('.ts'))
    .map((file) => read(path.join('src/evidence', file)))
    .join('\n');
  assert.doesNotMatch(sources, /console\.|logger\.|SecureStore.*console|plaintext.*console/i);
});

test('uses one deterministic focus announcement for biometric recovery states', () => {
  const source = read('src/components/SecureUnlockGate.tsx');
  assert.match(source, /AccountStateFocusHeading focusKey=\{effectiveState\}/);
  assert.doesNotMatch(source, /accessibilityLiveRegion="polite"/);
  assert.match(source, /BIOMETRIC_RETRY/);
  assert.match(source, /secure-unlock-password-fallback/);
});
