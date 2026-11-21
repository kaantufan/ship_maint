import { createInstance } from 'i18next';
import { initReactI18next } from 'react-i18next';
const i18n = createInstance();
const files = import.meta.glob('../src/i18n/locales/*.json', { eager: true, import: 'default' });
const resources = Object.fromEntries(Object.entries(files).map(([file, translation]) => [file.split('/').at(-1).replace('.json', ''), { translation }]));
await i18n.use(initReactI18next).init({ resources, lng: new URLSearchParams(location.search).get('lang') || 'tr', fallbackLng: 'en', interpolation: { escapeValue: false } });
export const getLocaleDirectionStatus = () => ({ requiresRestart: false });
export default i18n;
