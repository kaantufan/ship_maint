import i18n from 'i18next';
import type { Locale } from 'date-fns';
import { enUS, tr, es, de, ru, zhCN, fr, ja, ko, ptBR, arSA } from 'date-fns/locale';

/**
 * dateLocale (v7.4 A4, extended V7.6) — single source for date-fns locales.
 * Keeps relative times ("5 minutes ago" / "5 dakika önce") and formatted
 * dates in sync with the active UI language. All 11 bundled languages are
 * mapped; anything else falls back to English.
 */
const DATE_LOCALES: Record<string, Locale> = {
    en: enUS,
    tr,
    es,
    de,
    ru,
    zh: zhCN,
    fr,
    ja,
    ko,
    pt: ptBR,
    ar: arSA,
};

export function getDateLocale(): Locale {
    const lang = (i18n.language || 'en').split('-')[0];
    return DATE_LOCALES[lang] ?? enUS;
}
