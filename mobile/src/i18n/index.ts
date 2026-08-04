import { getLocales } from 'expo-localization';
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

export const SUPPORTED_LOCALES = ['en', 'tr', 'de', 'es', 'fr', 'ja', 'ko', 'pt', 'ru', 'zh', 'ar'] as const;
export type SupportedLocale = (typeof SUPPORTED_LOCALES)[number];
export const RTL_LOCALES = new Set(['ar']);

const resources = { en, tr, de, es, fr, ja, ko, pt, ru, zh, ar };

export const normalizeLocale = (languageTag?: string): SupportedLocale => {
  const languageCode = languageTag?.split('-')[0]?.toLowerCase();
  return SUPPORTED_LOCALES.find((locale) => locale === languageCode) ?? 'en';
};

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
  I18nManager.allowRTL(true);
  I18nManager.swapLeftAndRightInRTL(true);
  const status = getLocaleDirectionStatus(languageTag);
  if (status.requiresRestart) I18nManager.forceRTL(status.requestedRTL);
  return status;
};

export const changeAppLocale = async (languageTag: string): Promise<LocaleDirectionStatus> => {
  const status = prepareNativeDirection(languageTag);
  // The application-wide instance owns locale changes and reports restart requirements.
  // eslint-disable-next-line import/no-named-as-default-member
  await i18n.changeLanguage(status.locale);
  return status;
};

const deviceLocale = normalizeLocale(getLocales()[0]?.languageTag);
prepareNativeDirection(deviceLocale);

// The default i18next instance owns plugin registration for this application.
// eslint-disable-next-line import/no-named-as-default-member
void i18n.use(initReactI18next).init({
  resources: Object.fromEntries(
    Object.entries(resources).map(([locale, translation]) => [locale, { translation }])
  ),
  lng: deviceLocale,
  fallbackLng: 'en',
  supportedLngs: [...SUPPORTED_LOCALES],
  interpolation: { escapeValue: false },
});

export default i18n;
