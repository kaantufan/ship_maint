const mockStorageGetItemSync = jest.fn((_key: string): string | null => null);
const mockStorageSetItemSync = jest.fn((_key: string, _value: string): void => undefined);
const mockSQLiteStorage = jest.fn(() => ({
  getItemSync: mockStorageGetItemSync,
  setItemSync: mockStorageSetItemSync,
}));
let mockDeviceLanguageTag = 'en-US';

jest.mock('expo-sqlite/kv-store', () => ({
  SQLiteStorage: mockSQLiteStorage,
}));

jest.mock('expo-localization', () => ({
  getLocales: () => [{ languageTag: mockDeviceLanguageTag }],
}));

type SettingsModule = typeof import('@/store/settingsPersistence');

function loadSettingsModule(): SettingsModule {
  let settingsModule: SettingsModule | undefined;
  jest.isolateModules(() => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    settingsModule = require('@/store/settingsPersistence') as SettingsModule;
  });
  if (!settingsModule) throw new Error('Settings module did not load');
  return settingsModule;
}

beforeEach(() => {
  mockDeviceLanguageTag = 'en-US';
  mockStorageGetItemSync.mockReset().mockReturnValue(null);
  mockStorageSetItemSync.mockReset();
  mockSQLiteStorage.mockClear();
});

test('hydrates one versioned row synchronously before consumers load', () => {
  mockStorageGetItemSync.mockReturnValue(JSON.stringify({
    version: 1,
    locale: 'ar',
    themePreference: 'dark',
    motionPreference: 'reduce',
  }));

  const settings = loadSettingsModule();

  expect(mockSQLiteStorage).toHaveBeenCalledTimes(1);
  expect(mockSQLiteStorage).toHaveBeenCalledWith('NerythPreferences');
  expect(mockStorageGetItemSync).toHaveBeenCalledWith(settings.SETTINGS_STORAGE_KEY);
  expect(settings.initialSettingsLoad).toEqual({
    source: 'persisted',
    settings: {
      locale: 'ar',
      themePreference: 'dark',
      motionPreference: 'reduce',
    },
  });
  expect(settings.getSettingsSnapshot()).toEqual(settings.initialSettingsLoad.settings);
});

test('uses device locale and safe system defaults when no row exists', () => {
  mockDeviceLanguageTag = 'tr-TR';

  const settings = loadSettingsModule();

  expect(settings.initialSettingsLoad).toEqual({
    source: 'defaults',
    reason: 'missing',
    settings: {
      locale: 'tr',
      themePreference: 'system',
      motionPreference: 'system',
    },
  });
});

test.each([
  ['malformed', '{'],
  ['future', JSON.stringify({ version: 3, locale: 'ar', themePreference: 'dark', motionPreference: 'reduce' })],
  ['unknown key', JSON.stringify({ version: 1, locale: 'ar', themePreference: 'dark', motionPreference: 'reduce', biometricEnabled: true })],
  ['invalid enum', JSON.stringify({ version: 1, locale: 'ar', themePreference: 'amoled', motionPreference: 'reduce' })],
  ['invalid pending locale', JSON.stringify({
    version: 2,
    active: { locale: 'en', themePreference: 'system', motionPreference: 'system' },
    pendingLocale: 'unsupported',
  })],
  ['invalid active envelope', JSON.stringify({
    version: 2,
    active: { locale: 'en', themePreference: 'system', motionPreference: 'system', extra: true },
    pendingLocale: null,
  })],
  ['oversize', 'x'.repeat(2_049)],
])('fails safe without deleting a %s row', (_caseName, raw) => {
  mockDeviceLanguageTag = 'de-DE';
  mockStorageGetItemSync.mockReturnValue(raw);

  const settings = loadSettingsModule();

  expect(settings.initialSettingsLoad).toEqual({
    source: 'defaults',
    reason: 'invalid',
    settings: {
      locale: 'de',
      themePreference: 'system',
      motionPreference: 'system',
    },
  });
  expect(mockStorageSetItemSync).not.toHaveBeenCalled();
});

test('loads the active settings and ignores an interrupted pending locale transition', () => {
  mockDeviceLanguageTag = 'tr-TR';
  mockStorageGetItemSync.mockReturnValue(JSON.stringify({
    version: 2,
    active: {
      locale: 'en',
      themePreference: 'dark',
      motionPreference: 'reduce',
    },
    pendingLocale: 'ar',
  }));

  const settings = loadSettingsModule();

  expect(settings.initialSettingsLoad).toEqual({
    source: 'persisted',
    settings: {
      locale: 'en',
      themePreference: 'dark',
      motionPreference: 'reduce',
    },
  });
  expect(settings.getSettingsSnapshot()).toEqual(settings.initialSettingsLoad.settings);
  expect(mockStorageSetItemSync).not.toHaveBeenCalled();
});

test('contains native read failures and does not crash or overwrite the row', () => {
  mockDeviceLanguageTag = 'ja-JP';
  mockStorageGetItemSync.mockImplementation(() => {
    throw new Error('native database unavailable');
  });

  const settings = loadSettingsModule();

  expect(settings.initialSettingsLoad).toMatchObject({
    source: 'defaults',
    reason: 'read-failed',
    settings: { locale: 'ja', themePreference: 'system', motionPreference: 'system' },
  });
  expect(mockStorageSetItemSync).not.toHaveBeenCalled();
});

test('writes durably before publishing memory and exposes a localizable typed failure', () => {
  const settings = loadSettingsModule();
  mockStorageSetItemSync.mockImplementation(() => {
    throw new Error('disk full');
  });

  const result = settings.persistThemePreference('dark');

  expect(result).toEqual({
    ok: false,
    error: {
      code: 'SETTINGS_WRITE_FAILED',
      translationKey: 'field.more.actionFailed',
    },
  });
  expect(settings.getSettingsSnapshot().themePreference).toBe('system');
});

test('serializes rapid updates from the last durable snapshot without losing fields', () => {
  const settings = loadSettingsModule();

  expect(settings.persistThemePreference('dark').ok).toBe(true);
  expect(settings.persistLocale('ar').ok).toBe(true);
  expect(settings.persistMotionPreference('reduce').ok).toBe(true);

  expect(mockStorageSetItemSync).toHaveBeenCalledTimes(3);
  expect(JSON.parse(mockStorageSetItemSync.mock.calls[0]![1])).toEqual({
    version: 2,
    active: {
      locale: 'en',
      themePreference: 'dark',
      motionPreference: 'system',
    },
    pendingLocale: null,
  });
  expect(JSON.parse(mockStorageSetItemSync.mock.calls[2]![1])).toEqual({
    version: 2,
    active: {
      locale: 'ar',
      themePreference: 'dark',
      motionPreference: 'reduce',
    },
    pendingLocale: null,
  });
  expect(settings.getSettingsSnapshot()).toEqual({
    locale: 'ar',
    themePreference: 'dark',
    motionPreference: 'reduce',
  });
});

test('preserves a pending locale envelope across theme and motion writes until commit', () => {
  const settings = loadSettingsModule();

  expect(settings.beginLocaleTransition('ar').ok).toBe(true);
  expect(settings.persistThemePreference('dark').ok).toBe(true);
  expect(settings.persistMotionPreference('reduce').ok).toBe(true);
  expect(settings.commitLocaleTransition('ar').ok).toBe(true);

  const rows = mockStorageSetItemSync.mock.calls.map(([, raw]) => JSON.parse(raw));
  expect(rows.map(({ active, pendingLocale }) => ({ active, pendingLocale }))).toEqual([
    {
      active: { locale: 'en', themePreference: 'system', motionPreference: 'system' },
      pendingLocale: 'ar',
    },
    {
      active: { locale: 'en', themePreference: 'dark', motionPreference: 'system' },
      pendingLocale: 'ar',
    },
    {
      active: { locale: 'en', themePreference: 'dark', motionPreference: 'reduce' },
      pendingLocale: 'ar',
    },
    {
      active: { locale: 'ar', themePreference: 'dark', motionPreference: 'reduce' },
      pendingLocale: null,
    },
  ]);
  expect(settings.getSettingsSnapshot()).toEqual({
    locale: 'ar',
    themePreference: 'dark',
    motionPreference: 'reduce',
  });
});

test('rejects a second locale transition without changing the staged authority', () => {
  const settings = loadSettingsModule();

  expect(settings.beginLocaleTransition('ar').ok).toBe(true);
  expect(settings.beginLocaleTransition('de').ok).toBe(false);
  expect(settings.persistLocale('de').ok).toBe(false);

  expect(mockStorageSetItemSync).toHaveBeenCalledTimes(1);
  expect(JSON.parse(mockStorageSetItemSync.mock.calls[0]![1])).toMatchObject({
    active: { locale: 'en' },
    pendingLocale: 'ar',
  });
  expect(settings.getSettingsSnapshot().locale).toBe('en');
});

test('keeps biometric authority out of general preferences', () => {
  const settings = loadSettingsModule();

  settings.persistThemePreference('light');

  const persisted = mockStorageSetItemSync.mock.calls[0]![1];
  expect(persisted.toLowerCase()).not.toContain('biometric');
  expect(settings.getSettingsSnapshot()).not.toHaveProperty('biometricEnabled');
});
