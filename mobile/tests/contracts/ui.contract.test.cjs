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
  // iOS-native control heights: 54pt buttons, 56pt fields and list rows (never below the 48pt touch target).
  assert.equal(tokens.size.button, 54);
  assert.equal(tokens.size.field, 56);
  assert.ok(tokens.size.button >= tokens.size.minimumTouchTarget);
});

test('keeps all required text pairs at WCAG AA contrast on every surface they sit on', () => {
  for (const mode of ['light', 'dark']) {
    const palette = tokens.color[mode];
    for (const background of ['background', 'surface']) {
      assert.ok(contrast(palette.text, palette[background]) >= 4.5, `${mode} primary text on ${background}`);
      assert.ok(contrast(palette.mutedText, palette[background]) >= 4.5, `${mode} muted text on ${background}`);
      // Tone text colours double as error/warning/success copy on the page and on cards.
      for (const tone of ['actionText', 'success', 'warning', 'critical']) {
        assert.ok(contrast(palette[tone], palette[background]) >= 4.5, `${mode} ${tone} text on ${background}`);
      }
    }
    assert.ok(contrast(palette.onAction, palette.action) >= 4.5, `${mode} primary button label`);
    assert.ok(contrast(palette.onAction, palette.criticalFill) >= 4.5, `${mode} danger button label`);
    assert.ok(contrast(palette.text, palette.thumb) >= 4.5, `${mode} selected segment label`);
    assert.ok(contrast(palette.neutralText, palette.neutralBg) >= 4.5, `${mode} neutral chip`);
  }
});

test('keeps the status, surface and disabled token pairs readable', () => {
  for (const mode of ['light', 'dark']) {
    const palette = tokens.color[mode];
    // Tone chips: the tone text colour on its own soft background; state panels put title and message text on the same backgrounds.
    for (const [tone, background] of [['success', 'successBg'], ['warning', 'warningBg'], ['critical', 'criticalBg'], ['actionPressed', 'infoBg'], ['neutralText', 'neutralBg']]) {
      assert.ok(contrast(palette[tone], palette[background]) >= 4.5, `${mode} ${tone} chip text on ${background}`);
    }
    for (const background of ['successBg', 'warningBg', 'criticalBg', 'infoBg', 'neutralBg', 'surfaceAlt']) {
      assert.ok(contrast(palette.text, palette[background]) >= 4.5, `${mode} text on ${background}`);
      assert.ok(contrast(palette.mutedText, palette[background]) >= 4.5, `${mode} muted text on ${background}`);
    }
    assert.ok(contrast(palette.actionText, palette.infoBg) >= 4.5, `${mode} tint text on infoBg`);
    // Busy button labels use text on disabledBg.
    assert.ok(contrast(palette.text, palette.disabledBg) >= 4.5, `${mode} busy label on disabledBg`);
    // Chip icons and the selected tab are non-text graphics: 3:1 is required.
    for (const [icon, background] of [['success', 'successBg'], ['warning', 'warningBg'], ['critical', 'criticalBg'], ['actionPressed', 'infoBg'],
      ['action', 'surface'], ['action', 'background']]) {
      assert.ok(contrast(palette[icon], palette[background]) >= tokens.accessibility.minimumNonTextContrast, `${mode} ${icon} on ${background}`);
    }
    // Text fields keep a visible edge even though cards have none; the soft decorative border does not have to.
    for (const background of ['surface', 'background']) {
      assert.ok(contrast(palette.fieldBorder, palette[background]) >= tokens.accessibility.minimumNonTextContrast, `${mode} field edge on ${background}`);
    }
    // WCAG 1.4.3 exempts inactive controls, so disabled labels only need to stay perceivable.
    assert.ok(contrast(palette.disabledText, palette.disabledBg) >= 3, `${mode} disabled label`);
  }
  assert.ok(tokens.size.answer >= 72);
});

test('is the owner-approved iOS-native palette: grouped gray page, borderless white groups, one tint', () => {
  const { light, dark } = tokens.color;
  assert.deepEqual([light.background, light.surface, light.text, light.mutedText, light.tertiary],
    ['#F2F2F7', '#FFFFFF', '#0B0B0F', '#5F6068', '#A0A1A8']);
  assert.deepEqual([light.action, light.actionPressed, light.infoBg], ['#0A7A99', '#075E76', '#E3F3F7']);
  assert.deepEqual([light.successFill, light.warningFill, light.criticalFill], ['#23A552', '#C77700', '#D93A2F']);
  assert.deepEqual([light.success, light.critical, light.successBg, light.warningBg, light.criticalBg], ['#17703A', '#B3221A', '#E2F5E7', '#FFF1DC', '#FDE8E6']);
  assert.equal(light.separator, 'rgba(60, 60, 67, 0.22)');
  assert.deepEqual([dark.background, dark.surface, dark.surfaceAlt, dark.text], ['#000000', '#1C1C1E', '#2C2C2E', '#FFFFFF']);
  assert.equal(dark.separator, 'rgba(84, 84, 88, 0.65)');
  assert.equal(dark.action, '#3CC3E0');
  // The dark #A3B1C0-style heavy card borders are gone: the decorative border is a light gray (a card edge nearly invisible on the page).
  assert.ok(contrast(light.border, light.background) < 1.3);
  for (const mode of ['light', 'dark']) {
    // Tint-filled controls use the on-action colour, which is dark in dark mode.
    assert.ok(luminance(tokens.color[mode].onAction) > 0.5 === (mode === 'light'), `${mode} on-action polarity`);
  }
});

test('defines the type scale, radii and elevation of the system', () => {
  assert.deepEqual(Object.fromEntries(Object.entries(tokens.typography).map(([name, { fontSize, lineHeight }]) => [name, [fontSize, lineHeight]])), {
    largeTitle: [34, 41], title1: [28, 34], title2: [22, 28], headline: [17, 22], body: [17, 22],
    callout: [16, 21], subhead: [15, 20], footnote: [13, 18], caption: [12, 16],
  });
  assert.equal(tokens.typography.largeTitle.letterSpacing, -0.4);
  assert.deepEqual([tokens.radius.card, tokens.radius.control, tokens.radius.tile, tokens.radius.answerTile, tokens.radius.md, tokens.radius.thumb],
    [16, 14, 18, 22, 10, 8]);
  assert.equal(tokens.radius.pill, 999);

  const { light, dark } = tokens.elevation;
  // Cards are white-on-gray: no shadow, no border. Only the primary button, selected answer tile, segment thumb and logo cast a faint tint shadow.
  assert.equal(light.card.surface, 'surface');
  assert.equal(light.card.shadowOpacity, 0);
  assert.equal(light.card.elevation, 0);
  assert.equal(light.card.borderColor, undefined);
  assert.equal(light.raised.shadowColor, tokens.color.light.action);
  assert.ok(light.raised.shadowOpacity > 0 && light.raised.shadowOpacity <= 0.3);
  assert.ok(light.tile.shadowOpacity > 0 && light.tile.shadowOpacity <= 0.3);
  assert.ok(light.thumb.shadowOpacity > 0 && light.thumb.shadowOpacity <= 0.12);
  assert.deepEqual(Object.keys(light).sort(), Object.keys(dark).sort());
  for (const group of Object.keys(dark)) {
    assert.equal(dark[group].shadowOpacity, 0, `dark ${group} has no shadow`);
    assert.equal(dark[group].elevation, 0, `dark ${group} has no Android elevation`);
  }
  assert.equal(dark.card.surface, 'surface');
});

test('shared components use the 600/700 weights and read tokens instead of hex literals', () => {
  const shared = ['Button', 'FieldRecordCard', 'ListSection', 'SegmentedControl', 'StatusLabel', 'OperationalContext', 'AppScaffold',
    'AccessibleStateMessage', 'SuccessNotice', 'Skeleton', 'StartupView', 'MobileSignIn', 'NavigationTab', 'AssignedWorkList',
    // Part B: the work home and step surfaces follow the same discipline.
    'WorkHome', 'StepProgress', 'AnswerTile', 'WorkStepParts', 'WorkExecutionRunner', 'ProductionMyWork', 'ActionDock', 'motion/index'];
  for (const name of shared) {
    const source = fs.readFileSync(path.join(mobileRoot, `src/components/${name}.tsx`), 'utf8');
    assert.doesNotMatch(source, /fontWeight:\s*'[89]00'/, `${name} still uses a heavy weight`);
    assert.doesNotMatch(source, /#[0-9A-Fa-f]{6}\b|rgba\(/, `${name} hard-codes a colour`);
  }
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
