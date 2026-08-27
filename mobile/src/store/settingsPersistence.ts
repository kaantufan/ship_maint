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

type PersistedSettingsV2 = Readonly<{
  version: 2;
  active: AppSettings;
  pendingLocale: SupportedLocale | null;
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

const APP_SETTINGS_KEYS = [
  'locale',
  'themePreference',
  'motionPreference',
] as const;

const SETTINGS_V1_KEYS = ['version', ...APP_SETTINGS_KEYS] as const;
const SETTINGS_V2_KEYS = ['version', 'active', 'pendingLocale'] as const;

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

function parseAppSettings(value: unknown): AppSettings | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record);
  if (keys.length !== APP_SETTINGS_KEYS.length
    || !keys.every((key) => (APP_SETTINGS_KEYS as readonly string[]).includes(key))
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
}

function parseSettings(raw: string): AppSettings | null {
  if (raw.length > MAX_SETTINGS_ROW_LENGTH) return null;

  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null;

    const record = parsed as Record<string, unknown>;
    const keys = Object.keys(record);
    if (record.version === 1) {
      if (keys.length !== SETTINGS_V1_KEYS.length
        || !keys.every((key) => (SETTINGS_V1_KEYS as readonly string[]).includes(key))) {
        return null;
      }
      return parseAppSettings({
        locale: record.locale,
        themePreference: record.themePreference,
        motionPreference: record.motionPreference,
      });
    }
    if (record.version !== 2
      || keys.length !== SETTINGS_V2_KEYS.length
      || !keys.every((key) => (SETTINGS_V2_KEYS as readonly string[]).includes(key))
      || (record.pendingLocale !== null && !isSupportedLocale(record.pendingLocale))) return null;
    return parseAppSettings(record.active);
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
let currentPendingLocale: SupportedLocale | null = null;

export function getSettingsSnapshot(): AppSettings {
  return currentSettings;
}

function writeSettingsRow(
  active: AppSettings,
  pendingLocale: SupportedLocale | null,
): boolean {
  if (!settingsStorage) return false;

  const persisted: PersistedSettingsV2 = {
    version: 2,
    active,
    pendingLocale,
  };
  const serialized = JSON.stringify(persisted);
  if (serialized.length > MAX_SETTINGS_ROW_LENGTH) return false;

  try {
    settingsStorage.setItemSync(SETTINGS_STORAGE_KEY, serialized);
  } catch {
    return false;
  }
  return true;
}

function settingsWriteSuccess(): SettingsMutationResult {
  return Object.freeze({ ok: true, settings: currentSettings });
}

function persistSettings(nextSettings: AppSettings): SettingsMutationResult {
  if (!writeSettingsRow(nextSettings, currentPendingLocale)) return settingsWriteFailure();

  currentSettings = Object.freeze({ ...nextSettings });
  return settingsWriteSuccess();
}

export function persistLocale(locale: SupportedLocale): SettingsMutationResult {
  if (currentPendingLocale !== null) return settingsWriteFailure();
  return persistSettings({ ...currentSettings, locale });
}

export function beginLocaleTransition(locale: SupportedLocale): SettingsMutationResult {
  if (currentPendingLocale !== null) return settingsWriteFailure();
  if (!writeSettingsRow(currentSettings, locale)) return settingsWriteFailure();
  currentPendingLocale = locale;
  return settingsWriteSuccess();
}

export function commitLocaleTransition(locale: SupportedLocale): SettingsMutationResult {
  if (currentPendingLocale !== locale) return settingsWriteFailure();
  const nextSettings = Object.freeze({ ...currentSettings, locale });
  if (!writeSettingsRow(nextSettings, null)) return settingsWriteFailure();
  currentSettings = nextSettings;
  currentPendingLocale = null;
  return settingsWriteSuccess();
}

export function rollbackLocaleTransition(): SettingsMutationResult {
  const rolledBack = writeSettingsRow(currentSettings, null);
  currentPendingLocale = null;
  return rolledBack ? settingsWriteSuccess() : settingsWriteFailure();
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
