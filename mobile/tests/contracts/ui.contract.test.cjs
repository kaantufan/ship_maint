const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const mobileRoot = path.resolve(__dirname, '../..');
const tokens = require(path.join(mobileRoot, 'src/design/tokens.json'));
const navigation = require(path.join(mobileRoot, 'src/navigation/routes.json'));
const fixtures = require(path.join(mobileRoot, 'src/fixtures/foundation.json'));

const luminance = (hex) => {
  const channels = hex.slice(1).match(/.{2}/g).map((value) => Number.parseInt(value, 16) / 255);
  const linear = channels.map((value) => value <= 0.04045
    ? value / 12.92
    : ((value + 0.055) / 1.055) ** 2.4);
  return (0.2126 * linear[0]) + (0.7152 * linear[1]) + (0.0722 * linear[2]);
};

const contrast = (foreground, background) => {
  const [lighter, darker] = [luminance(foreground), luminance(background)].sort((a, b) => b - a);
  return (lighter + 0.05) / (darker + 0.05);
};

test('enforces operational touch, row, scaling, and breakpoint invariants', () => {
  assert.ok(tokens.size.minimumTouchTarget >= 48);
  assert.ok(tokens.size.minimumOperationalRow >= 56);
  assert.ok(tokens.type.maximumScale >= 2);
  assert.ok(tokens.breakpoint.tablet >= 768);
});

test('keeps all required text pairs at WCAG AA contrast', () => {
  for (const mode of ['light', 'dark']) {
    const palette = tokens.color[mode];
    assert.ok(contrast(palette.text, palette.background) >= 4.5, `${mode} primary text`);
    assert.ok(contrast(palette.mutedText, palette.surface) >= 4.5, `${mode} muted text`);
    assert.ok(contrast(palette.onAction, palette.action) >= 4.5, `${mode} action label`);
    assert.ok(contrast(palette.critical, palette.surface) >= 4.5, `${mode} critical text`);
  }
});

test('keeps the status, surface and disabled token pairs readable', () => {
  for (const mode of ['light', 'dark']) {
    const palette = tokens.color[mode];
    for (const background of ['successBg', 'warningBg', 'criticalBg', 'infoBg', 'neutralBg', 'surfaceAlt']) {
      assert.ok(contrast(palette.text, palette[background]) >= 4.5, `${mode} text on ${background}`);
    }
    assert.ok(contrast(palette.mutedText, palette.surfaceAlt) >= 4.5, `${mode} muted text on surfaceAlt`);
    // ListRow disabled reasons use mutedText on surfaceAlt (disabledText there is only ~4.2:1), and busy button labels use text on disabledBg.
    assert.ok(contrast(palette.text, palette.disabledBg) >= 4.5, `${mode} busy label on disabledBg`);
    assert.ok(contrast(palette.onAction, palette.critical) >= 4.5, `${mode} danger label on critical`);
    // Chip icons are non-text graphics: 3:1 is required.
    for (const [icon, background] of [['success', 'successBg'], ['warning', 'warningBg'], ['critical', 'criticalBg'], ['action', 'infoBg']]) {
      assert.ok(contrast(palette[icon], palette[background]) >= tokens.accessibility.minimumNonTextContrast, `${mode} ${icon} icon on ${background}`);
    }
    // WCAG 1.4.3 exempts inactive controls, so disabled labels only need to stay perceivable (light is about 3.9:1).
    assert.ok(contrast(palette.disabledText, palette.disabledBg) >= 3, `${mode} disabled label`);
  }
  assert.equal(tokens.radius.card, 14);
  assert.ok(tokens.size.answer >= 72);
});

test('defines an elevation token group: soft shadow in light, none in dark, with visible card borders', () => {
  const { light, dark } = tokens.elevation;
  assert.equal(light.card.shadowColor, '#0B1F33');
  assert.ok(light.card.shadowOpacity >= 0.08 && light.card.shadowOpacity <= 0.12);
  assert.ok(light.card.shadowRadius >= 12 && light.card.shadowRadius <= 16);
  assert.equal(light.card.shadowOffset.height, 6);
  assert.equal(light.card.elevation, 3);
  for (const group of ['card', 'raised']) {
    assert.equal(dark[group].shadowOpacity, 0, `dark ${group} has no shadow`);
    assert.equal(dark[group].elevation, 0, `dark ${group} has no Android elevation`);
  }
  assert.equal(dark.card.surface, 'surfaceAlt');
  // Card edges must read against what they sit on (glare): the light card border clearly separates from white and the page background,
  // and the dark card border is lighter than the dark page.
  assert.ok(contrast(tokens.color.light.border, tokens.color.light.surface) >= 2);
  assert.ok(contrast(light.card.borderColor, tokens.color.light.surface) >= 2.5);
  assert.ok(contrast(dark.card.borderColor, tokens.color.dark[dark.card.surface]) >= 3);
  assert.ok(luminance(dark.card.borderColor) > luminance(tokens.color.dark.border));
});

test('keeps five route IDs; Approvals is role-gated; QR stays contextual', () => {
  assert.equal(navigation.tabs.length, 5);
  assert.deepEqual(navigation.tabs.map(({ id }) => id), ['my-work', 'work', 'assets', 'inbox', 'more']);
  assert.ok(!navigation.tabs.some(({ id }) => id === 'qr'));
  assert.equal(navigation.contextualActions.qr.parent, 'assets');
});

test('hides role-gated tabs with an exact href null and gives every tab stack the shared options', () => {
  const layout = fs.readFileSync(path.join(mobileRoot, 'src/app/(tabs)/_layout.tsx'), 'utf8');
  assert.match(layout, /canReviewWork\(/);
  assert.match(layout, /href:/);
  assert.match(layout, /initialRouteName="\(home\)"/);
  const tabsDir = path.join(mobileRoot, 'src/app/(tabs)');
  const stackLayouts = fs.readdirSync(tabsDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => path.join(tabsDir, entry.name, '_layout.tsx'));
  assert.deepEqual(stackLayouts.map((file) => path.basename(path.dirname(file))).sort(),
    ['(home)', 'assets', 'inbox', 'more', 'work']);
  for (const file of stackLayouts) {
    assert.match(fs.readFileSync(file, 'utf8'), /useTabStackScreenOptions/, file);
  }
  const options = fs.readFileSync(path.join(mobileRoot, 'src/navigation/stackScreenOptions.ts'), 'utf8');
  assert.match(options, /Platform\.OS === 'android' \? 'none' : 'default'/);
});

test('always models operational context and honest sync states', () => {
  assert.deepEqual(fixtures.context.requiredFields, [
    'facility',
    'identity',
    'connection',
    'lastSuccessfulSync',
    'saveState',
  ]);
  assert.deepEqual(fixtures.saveStates, ['saved', 'pending', 'syncing', 'needsAction']);
  assert.deepEqual(
    {
      facility: fixtures.context.facility,
      identity: fixtures.context.identity,
      connection: fixtures.context.connection,
      lastSuccessfulSync: fixtures.context.lastSuccessfulSync,
      saveState: fixtures.context.saveState,
    },
    {
      facility: null,
      identity: null,
      connection: 'unknown',
      lastSuccessfulSync: null,
      saveState: null,
    }
  );
  assert.deepEqual(fixtures.galleryStates, [
    'loading',
    'empty',
    'offlineNoCache',
    'stale',
    'permissionDenied',
    'interruptedDraft',
    'queued',
    'partialUpload',
    'conflict',
    'rejected',
    'recovered',
  ]);
});

test('ships accessible labels and test IDs on foundation controls', () => {
  const sourceFiles = [
    'src/components/AppScaffold.tsx',
    'src/components/AssetsBoard.tsx',
    'src/components/OperationalContext.tsx',
    'src/components/StateGallery.tsx',
    'src/app/(tabs)/assets/index.tsx',
  ].map((file) => fs.readFileSync(path.join(mobileRoot, file), 'utf8')).join('\n');

  for (const testID of ['operational-context', 'facility-context', 'identity-context', 'connection-context',
    'last-sync-context', 'save-state-context', 'state-gallery', 'contextual-qr-action']) {
    assert.match(sourceFiles, new RegExp(`testID=[{]?['\"]${testID}`));
  }
  assert.match(sourceFiles, /accessibilityLabel=/);
  assert.match(sourceFiles, /accessibilityRole=/);
});

test('field projection failures never mislabel no-cache auth or protocol errors as stale data', () => {
  const panel = fs.readFileSync(path.join(mobileRoot, 'src/components/FieldStatePanel.tsx'), 'utf8');
  const projection = fs.readFileSync(path.join(mobileRoot, 'src/components/FieldProjectionState.tsx'), 'utf8');
  assert.match(panel, /'unavailable'/);
  assert.match(projection, /MobileApiError/);
  assert.match(projection, /\[401, 403\]\.includes\(error\.status\)/);
  assert.match(projection, /state="unavailable"/);
  assert.doesNotMatch(projection, /error[\s\S]{0,200}state="stale"/);
});

test('scopes every field query cache key and device-bound recovery projection to exact authority', () => {
  const source = fs.readFileSync(path.join(mobileRoot, 'src/field/queries.ts'), 'utf8');
  const queryKeys = [...source.matchAll(/queryKey:\s*\[([\s\S]*?)\],/g)].map((match) => match[1]);
  assert.equal(queryKeys.length, 8);
  for (const key of queryKeys) {
    for (const dimension of ['scope.companyId', 'scope.principalId', 'scope.facilityId', 'scope.authzVersion']) {
      assert.match(key, new RegExp(dimension.replace('.', '\\.')));
    }
  }
  for (const projection of ["'inbox'", "'sync-recovery-receipts'"]) {
    const key = queryKeys.find((candidate) => candidate.includes(projection));
    assert.ok(key, `${projection} query key`);
    assert.match(key, /scope\.deviceId/);
  }
  assert.match(source, /companyId: projectionScope\?\.companyId/);
  assert.match(source, /principalId: projectionScope\?\.principalId/);
  assert.match(source, /facilityId: projectionScope\?\.facilityId/);
  assert.match(source, /authzVersion: projectionScope\?\.authzVersion/);
});
