const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const mobileRoot = path.resolve(__dirname, '../..');
const read = (relativePath) => fs.readFileSync(path.join(mobileRoot, relativePath), 'utf8');

test('critical issue model is exhaustive, semantic, and excludes raw server copy', () => {
  const source = read('src/presentation/criticalScreenStates.ts');
  for (const kind of ['OFFLINE', 'FORBIDDEN', 'SERVER_ERROR', 'RATE_LIMITED', 'UNAVAILABLE']) {
    assert.match(source, new RegExp(`'${kind}'`));
  }
  assert.match(source, /resolveCriticalScreenIssue/);
  assert.match(source, /normalizeRetryAfter/);
  assert.doesNotMatch(source, /error\.message|message:\s*error|rawMessage/);
});

test('accessibility primitive requires caller-localized copy and non-color semantics', () => {
  const source = read('src/components/AccessibleStateMessage.tsx');
  assert.match(source, /title:\s*string/);
  assert.match(source, /message:\s*string/);
  assert.match(source, /accessibilityLiveRegion/);
  assert.match(source, /accessibilityRole/);
  assert.match(source, /borderWidth:\s*2/);
  assert.match(source, /-icon/);
  assert.doesNotMatch(source, /useTranslation|t\(/);
});

test('responsive capture policy has explicit photo, QR, text-scale, and width bounds', () => {
  const source = read('src/design/responsive.ts');
  assert.match(source, /photoMaximumWidth/);
  assert.match(source, /qrMaximumWidth/);
  assert.match(source, /fontScale/);
  assert.match(source, /contentMaximum/);
  assert.match(source, /resolveCaptureFrame/);
});
