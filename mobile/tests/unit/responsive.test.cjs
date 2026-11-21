const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const ts = require('typescript');

const mobileRoot = path.resolve(__dirname, '../..');
const sourcePath = path.join(mobileRoot, 'src/design/responsive.ts');

function loadResponsiveModule() {
  const source = fs.readFileSync(sourcePath, 'utf8');
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    fileName: sourcePath,
  }).outputText;
  const loaded = { exports: {} };
  Function('exports', 'module', 'require', '__filename', '__dirname', compiled)(
    loaded.exports,
    loaded,
    require,
    sourcePath,
    path.dirname(sourcePath),
  );
  return loaded.exports;
}

test('resolves the required phone, tablet, and wide viewport matrix', () => {
  const { resolveResponsiveLayout } = loadResponsiveModule();
  assert.deepEqual(
    [
      [360, 800],
      [768, 1024],
      [1024, 768],
      [1280, 800],
    ].map(([width, height]) => resolveResponsiveLayout({ width, height, fontScale: 1 })),
    [
      { contentWidth: 328, horizontalPadding: 16, layout: 'phone', columns: 1, scaledText: false },
      { contentWidth: 704, horizontalPadding: 32, layout: 'tablet', columns: 2, scaledText: false },
      { contentWidth: 960, horizontalPadding: 32, layout: 'tablet', columns: 2, scaledText: false },
      { contentWidth: 1120, horizontalPadding: 32, layout: 'wide', columns: 3, scaledText: false },
    ],
  );
});

test('collapses to one column and tighter gutters at 200 percent text', () => {
  const { resolveResponsiveLayout } = loadResponsiveModule();
  assert.deepEqual(resolveResponsiveLayout({ width: 768, height: 1024, fontScale: 2 }), {
    contentWidth: 736,
    horizontalPadding: 16,
    layout: 'tablet',
    columns: 1,
    scaledText: true,
  });
});

test('bounds photo and QR surfaces by content width, height, and tablet maxima', () => {
  const { CAPTURE_LIMITS, resolveCaptureFrame } = loadResponsiveModule();
  for (const viewport of [
    { width: 360, height: 800, fontScale: 1 },
    { width: 768, height: 1024, fontScale: 2 },
    { width: 1024, height: 768, fontScale: 1 },
    { width: 1280, height: 800, fontScale: 1 },
  ]) {
    const photo = resolveCaptureFrame(viewport, 'photo');
    const qr = resolveCaptureFrame(viewport, 'qr');
    assert.ok(photo.width <= CAPTURE_LIMITS.photoMaximumWidth);
    assert.ok(photo.height <= viewport.height - CAPTURE_LIMITS.minimumVerticalChrome * viewport.fontScale);
    assert.equal(photo.height, Math.floor(photo.width * 4 / 3));
    assert.ok(qr.width <= CAPTURE_LIMITS.qrMaximumWidth);
    assert.equal(qr.height, qr.width);
  }
  assert.deepEqual(resolveCaptureFrame({ width: 360, height: 800, fontScale: 1 }, 'qr'), {
    width: 328,
    height: 328,
  });
});

test('rejects non-finite and non-positive viewport metrics', () => {
  const { resolveResponsiveLayout, resolveCaptureFrame } = loadResponsiveModule();
  assert.throws(() => resolveResponsiveLayout({ width: -1, height: 800, fontScale: 1 }), /viewport/i);
  assert.throws(() => resolveResponsiveLayout({ width: 360, height: NaN, fontScale: 1 }), /viewport/i);
  assert.throws(() => resolveCaptureFrame({ width: 360, height: 800, fontScale: 0 }, 'qr'), /viewport/i);
  assert.throws(
    () => resolveCaptureFrame({ width: 360, height: 800, fontScale: 1 }, 'video'),
    /capture kind/i,
  );
});
