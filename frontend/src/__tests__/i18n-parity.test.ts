/**
 * i18n key-parity test — compares en.json's key set (deep, dot-path) against the
 * other 10 locale files. Fails if any locale is missing a key present in en.json,
 * or has an extra key not present in en.json. Automates the i18n gate for all
 * future feature packages (Paket 8b onwards).
 */
import { describe, it, expect } from 'vitest';
import en from '../i18n/locales/en.json';
import tr from '../i18n/locales/tr.json';
import de from '../i18n/locales/de.json';
import es from '../i18n/locales/es.json';
import fr from '../i18n/locales/fr.json';
import ja from '../i18n/locales/ja.json';
import ko from '../i18n/locales/ko.json';
import pt from '../i18n/locales/pt.json';
import ru from '../i18n/locales/ru.json';
import zh from '../i18n/locales/zh.json';
import ar from '../i18n/locales/ar.json';

const LOCALES: Record<string, object> = { tr, de, es, fr, ja, ko, pt, ru, zh, ar };

function collectKeyPaths(obj: unknown, prefix = ''): string[] {
    if (typeof obj !== 'object' || obj === null || Array.isArray(obj)) {
        return [prefix];
    }
    const paths: string[] = [];
    for (const [key, value] of Object.entries(obj as Record<string, unknown>)) {
        const path = prefix ? `${prefix}.${key}` : key;
        paths.push(...collectKeyPaths(value, path));
    }
    return paths;
}

const enKeys = new Set(collectKeyPaths(en));

describe('i18n key parity — en.json vs all locales', () => {
    for (const [locale, data] of Object.entries(LOCALES)) {
        it(`${locale}.json has no missing or extra keys vs en.json`, () => {
            const localeKeys = new Set(collectKeyPaths(data));

            const missing = [...enKeys].filter((k) => !localeKeys.has(k));
            const extra = [...localeKeys].filter((k) => !enKeys.has(k));

            expect({ missing, extra }).toEqual({ missing: [], extra: [] });
        });

        it(`${locale}.json has no blank user-facing values`, () => {
            const blank = collectKeyPaths(data).filter((key) => {
                const value = key.split('.').reduce<unknown>((current, segment) =>
                    typeof current === 'object' && current !== null
                        ? (current as Record<string, unknown>)[segment]
                        : undefined, data);
                return value === '';
            });
            expect(blank).toEqual([]);
        });
    }
});
