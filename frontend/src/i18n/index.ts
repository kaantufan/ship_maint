import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import LanguageDetector from 'i18next-browser-languagedetector';

import en from './locales/en.json';
import tr from './locales/tr.json';
import es from './locales/es.json';
import fr from './locales/fr.json';
import de from './locales/de.json';
import pt from './locales/pt.json';
import ar from './locales/ar.json';
import zh from './locales/zh.json';
import ja from './locales/ja.json';
import ru from './locales/ru.json';
import ko from './locales/ko.json';

const resources = {
    en: { translation: en },
    tr: { translation: tr },
    es: { translation: es },
    fr: { translation: fr },
    de: { translation: de },
    pt: { translation: pt },
    ar: { translation: ar },
    zh: { translation: zh },
    ja: { translation: ja },
    ru: { translation: ru },
    ko: { translation: ko },
};

// V7.6: 10 active LTR languages exposed to users (S1-T17's 6 + fr/ja/ko/pt after the
// full-translation sweep brought all bundles to key+value parity). AR stays bundled at
// parity but hidden until an RTL layout pass — exposing half-mirrored RTL would look broken.
// LanguageDetector picks from navigator (browser preferred lang); falls back to EN if not in supportedLngs.
const SUPPORTED_LANGUAGES = ['en', 'tr', 'es', 'zh', 'de', 'ru', 'fr', 'ja', 'ko', 'pt'] as const;

i18n
    .use(LanguageDetector)
    .use(initReactI18next)
    .init({
        resources,
        fallbackLng: 'en',
        supportedLngs: SUPPORTED_LANGUAGES as unknown as string[],
        nonExplicitSupportedLngs: true, // 'tr-TR' → 'tr', 'en-US' → 'en'
        load: 'languageOnly',           // strip region (en-GB → en)
        interpolation: {
            escapeValue: false,
        },
        detection: {
            order: ['localStorage', 'navigator', 'htmlTag'],
            caches: ['localStorage'],
            lookupLocalStorage: 'i18nextLng',
        },
        // V7.6: surface missing keys loudly in dev — silent fallbacks hide i18n rot.
        saveMissing: import.meta.env.DEV,
        missingKeyHandler: import.meta.env.DEV
            ? (lngs, _ns, key) => {
                  // eslint-disable-next-line no-console
                  console.warn(`[i18n] missing key "${key}" for ${lngs.join(',')}`);
              }
            : undefined,
    });

// RTL support: set dir attribute on language change
const RTL_LANGUAGES = ['ar'];

const updateDirection = (lng: string) => {
    const dir = RTL_LANGUAGES.includes(lng) ? 'rtl' : 'ltr';
    document.documentElement.setAttribute('dir', dir);
    document.documentElement.setAttribute('lang', lng);
};

i18n.on('languageChanged', updateDirection);
// Set initial direction
updateDirection(i18n.language || 'en');

export default i18n;
