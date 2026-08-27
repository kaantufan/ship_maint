const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const mobileRoot = path.resolve(__dirname, '../..');
const source = (relativePath) => fs.readFileSync(path.join(mobileRoot, relativePath), 'utf8');

test('uses one dedicated bounded versioned SQLite preference row', () => {
  const persistence = source('src/store/settingsPersistence.ts');

  assert.match(persistence, /new SQLiteStorage\('NerythPreferences'\)/);
  assert.match(persistence, /getItemSync/);
  assert.match(persistence, /setItemSync/);
  assert.match(persistence, /record\.version === 1/);
  assert.match(persistence, /version:\s*2/);
  assert.match(persistence, /active/);
  assert.match(persistence, /pendingLocale/);
  assert.match(persistence, /return parseAppSettings\(record\.active\)/);
  assert.match(persistence, /MAX_SETTINGS_ROW_LENGTH/);
  assert.doesNotMatch(persistence, /removeItem|clearSync/);
});

test('hydrates i18n and Zustand from the same synchronous settings authority', () => {
  const persistence = source('src/store/settingsPersistence.ts');
  const i18n = source('src/i18n/index.ts');
  const store = source('src/store/uiStore.ts');

  assert.match(persistence, /initialSettingsLoad/);
  assert.match(i18n, /initialSettingsLoad\.settings\.locale/);
  assert.match(store, /initialSettingsLoad\.settings\.themePreference/);
  assert.match(store, /initialSettingsLoad\.settings\.motionPreference/);
});

test('surfaces a localized accessible write failure without publishing the requested setting', () => {
  const scaffold = source('src/components/AppScaffold.tsx');
  const store = source('src/store/uiStore.ts');

  assert.match(store, /settingsErrorCode: result\.error\.code/);
  assert.match(scaffold, /accessibilityRole="alert"/);
  assert.match(scaffold, /t\('field\.more\.actionFailed'\)/);
  assert.match(scaffold, /testID="settings-persistence-error"/);
});

test('keeps the biometric vault authoritative and reduced motion fail-safe', () => {
  const persistence = source('src/store/settingsPersistence.ts');
  const theme = source('src/design/theme.ts');
  const layout = source('src/app/_layout.tsx');

  assert.doesNotMatch(persistence, /biometric/i);
  assert.match(theme, /preference === 'reduce' \? 'always' : 'system'/);
  assert.doesNotMatch(theme, /['"]never['"]/);
  assert.match(layout, /ReducedMotionConfig/);
});
