import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import { I18nManager } from 'react-native';

import ar from './locales/ar.json';
import de from './locales/de.json';
import en from './locales/en.json';
import es from './locales/es.json';
import fr from './locales/fr.json';
import ja from './locales/ja.json';
import ko from './locales/ko.json';
import pt from './locales/pt.json';
import ru from './locales/ru.json';
import tr from './locales/tr.json';
import zh from './locales/zh.json';
import {
  beginLocaleTransition,
  commitLocaleTransition,
  getSettingsSnapshot,
  initialSettingsLoad,
  normalizeLocale,
  rollbackLocaleTransition,
  SettingsPersistenceError,
  SUPPORTED_LOCALES,
  type SupportedLocale,
} from '@/store/settingsPersistence';

export {
  normalizeLocale,
  SettingsPersistenceError,
  SUPPORTED_LOCALES,
  type SupportedLocale,
} from '@/store/settingsPersistence';
export const RTL_LOCALES = new Set(['ar']);

const resources = { en, tr, de, es, fr, ja, ko, pt, ru, zh, ar };

export interface LocaleDirectionStatus {
  locale: SupportedLocale;
  nativeRTL: boolean;
  requestedRTL: boolean;
  requiresRestart: boolean;
}

export const getLocaleDirectionStatus = (
  languageTag: string,
  nativeRTL = I18nManager.isRTL
): LocaleDirectionStatus => {
  const locale = normalizeLocale(languageTag);
  const requestedRTL = RTL_LOCALES.has(locale);
  return {
    locale,
    nativeRTL,
    requestedRTL,
    requiresRestart: requestedRTL !== nativeRTL,
  };
};

export const prepareNativeDirection = (languageTag: string): LocaleDirectionStatus => {
  const status = getLocaleDirectionStatus(languageTag);
  I18nManager.allowRTL(status.requestedRTL);
  I18nManager.forceRTL(status.requestedRTL);
  I18nManager.swapLeftAndRightInRTL(true);
  return status;
};

export const changeAppLocale = async (languageTag: string): Promise<LocaleDirectionStatus> => {
  const locale = normalizeLocale(languageTag);
  const previousLocale = getSettingsSnapshot().locale;
  const previousLanguage = normalizeLocale(i18n.resolvedLanguage ?? i18n.language ?? previousLocale);
  const previousNativeRTL = I18nManager.isRTL;
  const persistence = beginLocaleTransition(locale);
  if (!persistence.ok) throw new SettingsPersistenceError(persistence.error);

  try {
    const status = prepareNativeDirection(locale);
    // The application-wide instance owns locale changes and reports restart requirements.
    // eslint-disable-next-line import/no-named-as-default-member
    await i18n.changeLanguage(status.locale);
    const committed = commitLocaleTransition(locale);
    if (!committed.ok) throw new SettingsPersistenceError(committed.error);
    return status;
  } catch (activationError) {
    let rollbackError: unknown = null;
    const durableRollback = rollbackLocaleTransition();
    if (!durableRollback.ok) rollbackError = new SettingsPersistenceError(durableRollback.error);
    try {
      I18nManager.allowRTL(previousNativeRTL);
      I18nManager.forceRTL(previousNativeRTL);
      I18nManager.swapLeftAndRightInRTL(true);
    } catch (error) {
      rollbackError ??= error;
    }
    try {
      // eslint-disable-next-line import/no-named-as-default-member
      await i18n.changeLanguage(previousLanguage);
    } catch (error) {
      rollbackError ??= error;
    }
    throw rollbackError ?? activationError;
  }
};

const initialLocale = initialSettingsLoad.settings.locale;
prepareNativeDirection(initialLocale);

// The default i18next instance owns plugin registration for this application.
// eslint-disable-next-line import/no-named-as-default-member
void i18n.use(initReactI18next).init({
  resources: Object.fromEntries(
    Object.entries(resources).map(([locale, translation]) => [locale, { translation }])
  ),
  lng: initialLocale,
  fallbackLng: 'en',
  supportedLngs: [...SUPPORTED_LOCALES],
  interpolation: { escapeValue: false },
});

export default i18n;
