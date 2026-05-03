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

// S1-T17: 6 active languages exposed to users; AR/FR/JA/KO/PT bundles kept for future re-enable.
// LanguageDetector picks from navigator (browser preferred lang); falls back to EN if not in supportedLngs.
const SUPPORTED_LANGUAGES = ['en', 'tr', 'es', 'zh', 'de', 'ru'] as const;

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
