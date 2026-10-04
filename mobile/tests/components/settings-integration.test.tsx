import { act } from '@testing-library/react-native';
import { I18nManager } from 'react-native';

const mockStorageGetItemSync = jest.fn(() => JSON.stringify({
  version: 1,
  locale: 'ar',
  themePreference: 'dark',
  motionPreference: 'reduce',
}));
const mockStorageSetItemSync = jest.fn((_key: string, _value: string): void => undefined);

jest.mock('expo-sqlite/kv-store', () => ({
  SQLiteStorage: jest.fn(() => ({
    getItemSync: mockStorageGetItemSync,
    setItemSync: mockStorageSetItemSync,
  })),
}));

type ThemeModule = typeof import('@/design/theme');
type I18nModule = typeof import('@/i18n');
type SettingsModule = typeof import('@/store/settingsPersistence');
type StoreModule = typeof import('@/store/uiStore');

let themeModule: ThemeModule;
let i18nModule: I18nModule;
let settingsModule: SettingsModule;
let storeModule: StoreModule;

beforeAll(() => {
  jest.isolateModules(() => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    themeModule = require('@/design/theme') as ThemeModule;
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    i18nModule = require('@/i18n') as I18nModule;
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    settingsModule = require('@/store/settingsPersistence') as SettingsModule;
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    storeModule = require('@/store/uiStore') as StoreModule;
  });
});

afterEach(() => {
  jest.restoreAllMocks();
  mockStorageSetItemSync.mockReset();
});

test('hydrates i18n, theme, and motion before their first consumer render', () => {
  expect(i18nModule.default.language).toBe('ar');
  expect(storeModule.useUIStore.getState()).toMatchObject({
    themePreference: 'dark',
    motionPreference: 'reduce',
  });
});

test('uses live system color changes only while theme preference is system', () => {
  expect(themeModule.resolveColorMode('system', 'light')).toBe('light');
  expect(themeModule.resolveColorMode('system', 'dark')).toBe('dark');
  expect(themeModule.resolveColorMode('dark', 'light')).toBe('dark');
  expect(themeModule.resolveColorMode('light', 'dark')).toBe('light');
});

test('maps motion preference to system or always and never overrides a system reduction', () => {
  expect(themeModule.toReanimatedReduceMotion('system')).toBe('system');
  expect(themeModule.toReanimatedReduceMotion('reduce')).toBe('always');
});

test('keeps theme and motion state unchanged when a native settings write fails', () => {
  const previous = storeModule.useUIStore.getState();
  mockStorageSetItemSync.mockImplementation(() => {
    throw new Error('disk full');
  });

  const themeResult = storeModule.useUIStore.getState().setThemePreference('light');
  const motionResult = storeModule.useUIStore.getState().setMotionPreference('system');

  expect(themeResult.ok).toBe(false);
  expect(motionResult.ok).toBe(false);
  expect(storeModule.useUIStore.getState().themePreference).toBe(previous.themePreference);
  expect(storeModule.useUIStore.getState().motionPreference).toBe(previous.motionPreference);
  expect(storeModule.useUIStore.getState().settingsErrorCode).toBe('SETTINGS_WRITE_FAILED');
});

test('persists locale before native direction and i18n change', async () => {
  mockStorageSetItemSync.mockReset();
  jest.replaceProperty(I18nManager, 'isRTL', true);
  const allowRTL = jest.spyOn(I18nManager, 'allowRTL').mockImplementation();
  const forceRTL = jest.spyOn(I18nManager, 'forceRTL').mockImplementation();
  const changeLanguage = jest.spyOn(i18nModule.default, 'changeLanguage');

  let status: Awaited<ReturnType<typeof i18nModule.changeAppLocale>> | undefined;
  await act(async () => {
    status = await i18nModule.changeAppLocale('en');
  });

  expect(status).toMatchObject({
    locale: 'en',
    nativeRTL: true,
    requestedRTL: false,
    requiresRestart: true,
  });
  expect(mockStorageSetItemSync.mock.invocationCallOrder[0]).toBeLessThan(
    allowRTL.mock.invocationCallOrder[0]!,
  );
  expect(allowRTL.mock.invocationCallOrder[0]).toBeLessThan(
    changeLanguage.mock.invocationCallOrder[0]!,
  );
  expect(forceRTL).toHaveBeenCalledWith(false);
});

test('does not change language or native direction when locale persistence fails', async () => {
  await act(async () => i18nModule.default.changeLanguage('ar'));
  mockStorageSetItemSync.mockImplementation(() => {
    throw new Error('disk full');
  });
  const allowRTL = jest.spyOn(I18nManager, 'allowRTL').mockImplementation();
  const forceRTL = jest.spyOn(I18nManager, 'forceRTL').mockImplementation();

  await expect(i18nModule.changeAppLocale('en')).rejects.toBeInstanceOf(
    i18nModule.SettingsPersistenceError,
  );

  expect(i18nModule.default.language).toBe('ar');
  expect(allowRTL).not.toHaveBeenCalled();
  expect(forceRTL).not.toHaveBeenCalled();
});

test('rolls durable locale and native direction back when direction preparation fails', async () => {
  await act(async () => i18nModule.changeAppLocale('en'));
  mockStorageSetItemSync.mockClear();
  // A durable locale can differ from the active native direction until restart.
  // Rollback must restore the process direction instead of inferring it from locale.
  jest.replaceProperty(I18nManager, 'isRTL', true);
  jest.spyOn(I18nManager, 'allowRTL').mockImplementation();
  const forceRTL = jest.spyOn(I18nManager, 'forceRTL')
    .mockImplementationOnce(() => { throw new Error('native direction rejected'); })
    .mockImplementation();

  await expect(i18nModule.changeAppLocale('ar')).rejects.toThrow('native direction rejected');

  const persistedRows = mockStorageSetItemSync.mock.calls.map(([, raw]) => JSON.parse(raw));
  expect(persistedRows.map(({ active, pendingLocale }) => ({
    activeLocale: active.locale,
    pendingLocale,
  }))).toEqual([
    { activeLocale: 'en', pendingLocale: 'ar' },
    { activeLocale: 'en', pendingLocale: null },
  ]);
  expect(forceRTL).toHaveBeenLastCalledWith(true);
  expect(i18nModule.default.language).toBe('en');
});

test('rolls durable locale, direction, and language back when i18n change rejects', async () => {
  await act(async () => i18nModule.changeAppLocale('en'));
  mockStorageSetItemSync.mockClear();
  jest.replaceProperty(I18nManager, 'isRTL', false);
  jest.spyOn(I18nManager, 'allowRTL').mockImplementation();
  const forceRTL = jest.spyOn(I18nManager, 'forceRTL').mockImplementation();
  const changeLanguage = jest.spyOn(i18nModule.default, 'changeLanguage')
    .mockRejectedValueOnce(new Error('i18n activation rejected'));

  await expect(i18nModule.changeAppLocale('ar')).rejects.toThrow('i18n activation rejected');

  const persistedRows = mockStorageSetItemSync.mock.calls.map(([, raw]) => JSON.parse(raw));
  expect(persistedRows.map(({ active, pendingLocale }) => ({
    activeLocale: active.locale,
    pendingLocale,
  }))).toEqual([
    { activeLocale: 'en', pendingLocale: 'ar' },
    { activeLocale: 'en', pendingLocale: null },
  ]);
  expect(forceRTL).toHaveBeenNthCalledWith(1, true);
  expect(forceRTL).toHaveBeenLastCalledWith(false);
  expect(changeLanguage).toHaveBeenLastCalledWith('en');
  expect(i18nModule.default.language).toBe('en');
});

test('keeps the prior locale authoritative when activation and pending cleanup both fail', async () => {
  await act(async () => i18nModule.changeAppLocale('en'));
  mockStorageSetItemSync.mockClear();
  jest.replaceProperty(I18nManager, 'isRTL', false);
  jest.spyOn(I18nManager, 'allowRTL').mockImplementation();
  const forceRTL = jest.spyOn(I18nManager, 'forceRTL').mockImplementation();
  jest.spyOn(i18nModule.default, 'changeLanguage')
    .mockRejectedValueOnce(new Error('i18n activation rejected'));
  mockStorageSetItemSync
    .mockImplementationOnce(() => undefined)
    .mockImplementation(() => { throw new Error('pending cleanup rejected'); });

  await expect(i18nModule.changeAppLocale('ar')).rejects.toBeInstanceOf(
    i18nModule.SettingsPersistenceError,
  );

  const staged = JSON.parse(mockStorageSetItemSync.mock.calls[0]![1]);
  expect(staged).toMatchObject({
    version: 2,
    active: { locale: 'en' },
    pendingLocale: 'ar',
  });
  expect(settingsModule.getSettingsSnapshot().locale).toBe('en');
  expect(forceRTL).toHaveBeenLastCalledWith(false);
  expect(i18nModule.default.language).toBe('en');
});

test('restores the prior runtime when locale activation succeeds but commit and cleanup fail', async () => {
  await act(async () => i18nModule.changeAppLocale('en'));
  mockStorageSetItemSync.mockClear();
  jest.replaceProperty(I18nManager, 'isRTL', false);
  jest.spyOn(I18nManager, 'allowRTL').mockImplementation();
  const forceRTL = jest.spyOn(I18nManager, 'forceRTL').mockImplementation();
  const changeLanguage = jest.spyOn(i18nModule.default, 'changeLanguage');
  mockStorageSetItemSync
    .mockImplementationOnce(() => undefined)
    .mockImplementation(() => { throw new Error('durable commit rejected'); });

  await expect(i18nModule.changeAppLocale('ar')).rejects.toBeInstanceOf(
    i18nModule.SettingsPersistenceError,
  );

  const staged = JSON.parse(mockStorageSetItemSync.mock.calls[0]![1]);
  expect(staged).toMatchObject({
    version: 2,
    active: { locale: 'en' },
    pendingLocale: 'ar',
  });
  expect(settingsModule.getSettingsSnapshot().locale).toBe('en');
  expect(forceRTL).toHaveBeenNthCalledWith(1, true);
  expect(forceRTL).toHaveBeenLastCalledWith(false);
  expect(changeLanguage).toHaveBeenLastCalledWith('en');
  expect(i18nModule.default.language).toBe('en');
});

test('reports AR to LTR and LTR to AR native restart requirements honestly', () => {
  expect(i18nModule.getLocaleDirectionStatus('ar', false).requiresRestart).toBe(true);
  expect(i18nModule.getLocaleDirectionStatus('en', true).requiresRestart).toBe(true);
  expect(i18nModule.getLocaleDirectionStatus('ar', true).requiresRestart).toBe(false);
  expect(i18nModule.getLocaleDirectionStatus('en', false).requiresRestart).toBe(false);
});
