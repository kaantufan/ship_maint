import { getLocales } from 'expo-localization';
import { SQLiteStorage } from 'expo-sqlite/kv-store';

export const SUPPORTED_LOCALES = [
  'en',
  'tr',
  'de',
  'es',
  'fr',
  'ja',
  'ko',
  'pt',
  'ru',
  'zh',
  'ar',
] as const;

export type SupportedLocale = (typeof SUPPORTED_LOCALES)[number];
export type ThemePreference = 'system' | 'light' | 'dark';
export type MotionPreference = 'system' | 'reduce';

export type AppSettings = Readonly<{
  locale: SupportedLocale;
  themePreference: ThemePreference;
  motionPreference: MotionPreference;
}>;

type PersistedSettingsV1 = Readonly<AppSettings & {
  version: 1;
}>;

export const SETTINGS_STORAGE_KEY = 'app-settings-v1';
export const MAX_SETTINGS_ROW_LENGTH = 2_048;

export type SettingsErrorCode = 'SETTINGS_WRITE_FAILED';

export type SettingsMutationResult =
  | Readonly<{ ok: true; settings: AppSettings }>
  | Readonly<{
    ok: false;
    error: Readonly<{
      code: SettingsErrorCode;
      translationKey: 'field.more.actionFailed';
    }>;
  }>;

export type SettingsLoadResult =
  | Readonly<{ source: 'persisted'; settings: AppSettings }>
  | Readonly<{
    source: 'defaults';
    reason: 'missing' | 'invalid' | 'read-failed';
    settings: AppSettings;
  }>;

type SettingsStorage = Pick<SQLiteStorage, 'getItemSync' | 'setItemSync'>;

const SETTINGS_KEYS = [
  'version',
  'locale',
  'themePreference',
  'motionPreference',
] as const;

const SETTINGS_WRITE_ERROR = Object.freeze({
  code: 'SETTINGS_WRITE_FAILED',
  translationKey: 'field.more.actionFailed',
} as const);

function settingsWriteFailure(): SettingsMutationResult {
  return Object.freeze({ ok: false, error: SETTINGS_WRITE_ERROR });
}

const isSupportedLocale = (value: unknown): value is SupportedLocale => (
  typeof value === 'string'
  && (SUPPORTED_LOCALES as readonly string[]).includes(value)
);

const isThemePreference = (value: unknown): value is ThemePreference => (
  value === 'system' || value === 'light' || value === 'dark'
);

const isMotionPreference = (value: unknown): value is MotionPreference => (
  value === 'system' || value === 'reduce'
);

export const normalizeLocale = (languageTag?: string): SupportedLocale => {
  const languageCode = languageTag?.split('-')[0]?.toLowerCase();
  return SUPPORTED_LOCALES.find((locale) => locale === languageCode) ?? 'en';
};

function safeDeviceLocale(): SupportedLocale {
  try {
    return normalizeLocale(getLocales()[0]?.languageTag);
  } catch {
    return 'en';
  }
}

function defaultSettings(): AppSettings {
  return Object.freeze({
    locale: safeDeviceLocale(),
    themePreference: 'system',
    motionPreference: 'system',
  });
}

function parseSettings(raw: string): AppSettings | null {
  if (raw.length > MAX_SETTINGS_ROW_LENGTH) return null;

  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null;

    const record = parsed as Record<string, unknown>;
    const keys = Object.keys(record);
    if (keys.length !== SETTINGS_KEYS.length
      || !keys.every((key) => (SETTINGS_KEYS as readonly string[]).includes(key))) {
      return null;
    }
    if (record.version !== 1
      || !isSupportedLocale(record.locale)
      || !isThemePreference(record.themePreference)
      || !isMotionPreference(record.motionPreference)) {
      return null;
    }

    return Object.freeze({
      locale: record.locale,
      themePreference: record.themePreference,
      motionPreference: record.motionPreference,
    });
  } catch {
    return null;
  }
}

function openSettingsStorage(): SettingsStorage | null {
  try {
    return new SQLiteStorage('NerythPreferences');
  } catch {
    return null;
  }
}

const settingsStorage = openSettingsStorage();

function loadInitialSettings(): SettingsLoadResult {
  const defaults = defaultSettings();
  if (!settingsStorage) {
    return Object.freeze({ source: 'defaults', reason: 'read-failed', settings: defaults });
  }

  try {
    const raw = settingsStorage.getItemSync(SETTINGS_STORAGE_KEY);
    if (raw === null) {
      return Object.freeze({ source: 'defaults', reason: 'missing', settings: defaults });
    }
    const parsed = parseSettings(raw);
    return parsed
      ? Object.freeze({ source: 'persisted', settings: parsed })
      : Object.freeze({ source: 'defaults', reason: 'invalid', settings: defaults });
  } catch {
    return Object.freeze({ source: 'defaults', reason: 'read-failed', settings: defaults });
  }
}

export const initialSettingsLoad = loadInitialSettings();
let currentSettings = initialSettingsLoad.settings;

export function getSettingsSnapshot(): AppSettings {
  return currentSettings;
}

function persistSettings(nextSettings: AppSettings): SettingsMutationResult {
  if (!settingsStorage) return settingsWriteFailure();

  const persisted: PersistedSettingsV1 = {
    version: 1,
    locale: nextSettings.locale,
    themePreference: nextSettings.themePreference,
    motionPreference: nextSettings.motionPreference,
  };
  const serialized = JSON.stringify(persisted);
  if (serialized.length > MAX_SETTINGS_ROW_LENGTH) return settingsWriteFailure();

  try {
    settingsStorage.setItemSync(SETTINGS_STORAGE_KEY, serialized);
  } catch {
    return settingsWriteFailure();
  }

  currentSettings = Object.freeze({ ...nextSettings });
  return Object.freeze({ ok: true, settings: currentSettings });
}

export function persistLocale(locale: SupportedLocale): SettingsMutationResult {
  return persistSettings({ ...currentSettings, locale });
}

export function persistThemePreference(
  themePreference: ThemePreference,
): SettingsMutationResult {
  return persistSettings({ ...currentSettings, themePreference });
}

export function persistMotionPreference(
  motionPreference: MotionPreference,
): SettingsMutationResult {
  return persistSettings({ ...currentSettings, motionPreference });
}

export class SettingsPersistenceError extends Error {
  readonly code: SettingsErrorCode;
  readonly translationKey: 'field.more.actionFailed';

  constructor(error: Extract<SettingsMutationResult, { ok: false }>['error']) {
    super(error.code);
    this.name = 'SettingsPersistenceError';
    this.code = error.code;
    this.translationKey = error.translationKey;
  }
}
