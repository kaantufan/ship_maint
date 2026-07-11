import i18n, { type BackendModule, type ReadCallback } from 'i18next';
import { initReactI18next } from 'react-i18next';
import LanguageDetector from 'i18next-browser-languagedetector';

import en from './locales/en.json';

// V7.6: 10 active LTR languages exposed to users (S1-T17's 6 + fr/ja/ko/pt after the
// full-translation sweep brought all bundles to key+value parity). AR stays maintained at
// parity but unregistered until an RTL layout pass — exposing half-mirrored RTL would look broken.
// LanguageDetector picks from navigator (browser preferred lang); falls back to EN if not in supportedLngs.
const SUPPORTED_LANGUAGES = ['en', 'tr', 'es', 'zh', 'de', 'ru', 'fr', 'ja', 'ko', 'pt'] as const;
type SupportedLanguage = (typeof SUPPORTED_LANGUAGES)[number];
export type RemoteLanguage = Exclude<SupportedLanguage, 'en'>;
type LocaleModule = { default: Record<string, unknown> };
type I18nWithPendingLanguage = typeof i18n & { isLanguageChangingTo?: string };

const FALLBACK_LANGUAGE: SupportedLanguage = 'en';
const LOCALE_LOAD_TIMEOUT_MS = 8_000;
const LOCALE_CACHE_NAME = 'neryth-i18n-v1';

function normalizeLanguage(language?: string | null): SupportedLanguage | null {
    const normalized = language?.trim().toLowerCase().split(/[-_]/)[0];
    return SUPPORTED_LANGUAGES.find((supported) => supported === normalized) || null;
}

function detectPreferredLanguage(): SupportedLanguage {
    const candidates: Array<string | null | undefined> = [];

    try {
        candidates.push(globalThis.localStorage?.getItem('i18nextLng'));
    } catch {
        // Storage can be unavailable in hardened/private browser contexts.
    }

    if (typeof navigator !== 'undefined') {
        candidates.push(...(navigator.languages || []), navigator.language);
    }

    if (typeof document !== 'undefined') {
        candidates.push(document.documentElement.lang);
    }

    for (const candidate of candidates) {
        const supported = normalizeLanguage(candidate);
        if (supported) return supported;
    }

    return FALLBACK_LANGUAGE;
}

// English is part of the application shell. Vite emits the other locales as immutable,
// hashed JSON assets. Fetching them instead of importing JavaScript chunks makes a failed
// request genuinely retryable in the same tab (browsers may cache a failed module import).
const localeUrls: Record<RemoteLanguage, string> = {
    tr: new URL('./locales/tr.json', import.meta.url).href,
    es: new URL('./locales/es.json', import.meta.url).href,
    zh: new URL('./locales/zh.json', import.meta.url).href,
    de: new URL('./locales/de.json', import.meta.url).href,
    ru: new URL('./locales/ru.json', import.meta.url).href,
    fr: new URL('./locales/fr.json', import.meta.url).href,
    ja: new URL('./locales/ja.json', import.meta.url).href,
    ko: new URL('./locales/ko.json', import.meta.url).href,
    pt: new URL('./locales/pt.json', import.meta.url).href,
};

async function openLocaleCache(): Promise<Cache | null> {
    try {
        if (typeof globalThis.caches === 'undefined') return null;
        return await globalThis.caches.open(LOCALE_CACHE_NAME);
    } catch {
        return null;
    }
}

async function parseLocaleResponse(
    response: Response,
    language: RemoteLanguage
): Promise<Record<string, unknown>> {
    const translations: unknown = await response.json();
    if (!translations || typeof translations !== 'object' || Array.isArray(translations)) {
        throw new Error(`Invalid locale payload: ${language}`);
    }
    return translations as Record<string, unknown>;
}

export async function loadRemoteLocale(language: RemoteLanguage): Promise<LocaleModule> {
    const url = localeUrls[language];
    const cache = await openLocaleCache();
    let cachedResponse: Response | undefined;

    try {
        cachedResponse = await cache?.match(url);
    } catch {
        // Fall through to the network when Cache Storage is temporarily unavailable.
    }

    if (cachedResponse) {
        try {
            return { default: await parseLocaleResponse(cachedResponse, language) };
        } catch {
            try {
                await cache?.delete(url);
            } catch {
                // Continue to the network even if a corrupt cache entry cannot be removed.
            }
        }
    }

    const controller = new AbortController();
    const timeoutId = globalThis.setTimeout(() => controller.abort(), LOCALE_LOAD_TIMEOUT_MS);

    try {
        const response = await fetch(url, {
            cache: 'force-cache',
            credentials: 'same-origin',
            signal: controller.signal,
        });

        if (!response.ok) {
            throw new Error(`Locale request failed (${response.status}): ${language}`);
        }

        const cacheResponse = response.clone();
        const translations = await parseLocaleResponse(response, language);

        try {
            await cache?.put(url, cacheResponse);
        } catch {
            // A full/private cache must not turn a successful locale request into failure.
        }

        return { default: translations };
    } catch (error: unknown) {
        if (controller.signal.aborted) {
            throw new Error(`Locale load timed out: ${language}`);
        }
        throw error;
    } finally {
        globalThis.clearTimeout(timeoutId);
    }
}

function loadLocale(language: SupportedLanguage): Promise<LocaleModule> {
    if (language === 'en') {
        return Promise.resolve({ default: en });
    }

    return loadRemoteLocale(language);
}

export async function primeLocaleCache(excludedLanguage?: RemoteLanguage): Promise<void> {
    const cache = await openLocaleCache();
    if (!cache) return;

    const languages = Object.keys(localeUrls) as RemoteLanguage[];
    await Promise.allSettled(
        languages
            .filter((language) => language !== excludedLanguage)
            .map(async (language) => {
                try {
                    if (await cache.match(localeUrls[language])) return;
                } catch {
                    // Let the normal loader handle a temporarily unavailable cache.
                }
                await loadRemoteLocale(language);
            })
    );

    // Keep the previous release's locale assets until every current locale is cached.
    // This avoids destroying a working offline set during a partial/failed deployment.
    if (excludedLanguage) return;

    try {
        const currentUrls = Object.values(localeUrls);
        const currentResponses = await Promise.all(
            currentUrls.map((url) => cache.match(url))
        );
        if (currentResponses.some((response) => !response)) return;

        const currentUrlSet = new Set(currentUrls);
        const cachedRequests = await cache.keys();
        await Promise.all(
            cachedRequests
                .filter((request) => !currentUrlSet.has(request.url))
                .map((request) => cache.delete(request))
        );
    } catch {
        // Cache maintenance is best-effort and must never affect language switching.
    }
}

const localeBackend: BackendModule = {
    type: 'backend',
    init: () => undefined,
    read: (language: string, _namespace: string, callback: ReadCallback) => {
        const normalizedLanguage = normalizeLanguage(language) || FALLBACK_LANGUAGE;

        void loadLocale(normalizedLanguage)
            .then(({ default: translations }) => callback(null, translations))
            .catch((error: unknown) => {
                const loadError = error instanceof Error
                    ? error
                    : new Error(`Failed to load locale: ${normalizedLanguage}`);

                // An error plus data leaves i18next's backend state retryable (state 0)
                // instead of permanently failed (state -1). maxRetries is disabled below;
                // a later user selection starts a fresh fetch request in the same tab.
                callback(loadError, {});
            });
    },
};

// Capture the detector preference before initializing in English. Starting i18next in a
// known, bundled language keeps the application shell, language selector, and document
// metadata consistent while a preferred locale is fetched in the background.
const preferredLanguage = detectPreferredLanguage();

const initialization = i18n
    .use(LanguageDetector)
    .use(localeBackend)
    .use(initReactI18next)
    .init({
        lng: FALLBACK_LANGUAGE,
        resources: { en: { translation: en } },
        partialBundledLanguages: true,
        fallbackLng: FALLBACK_LANGUAGE,
        supportedLngs: SUPPORTED_LANGUAGES as unknown as string[],
        nonExplicitSupportedLngs: true, // 'tr-TR' → 'tr', 'en-US' → 'en'
        load: 'languageOnly',           // strip region (en-GB → en)
        maxRetries: 0,
        interpolation: {
            escapeValue: false,
        },
        react: {
            // English is bundled, so render it immediately instead of suspending the
            // entire React root while an optional locale chunk is in flight.
            useSuspense: false,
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
i18n.on('failedLoading', (language) => {
    const failedLanguage = normalizeLanguage(language);
    if (!failedLanguage || failedLanguage === FALLBACK_LANGUAGE) return;

    const pendingLanguage = normalizeLanguage(
        (i18n as I18nWithPendingLanguage).isLanguageChangingTo
    );
    const activeLanguage = normalizeLanguage(i18n.language);

    // Ignore a stale/background failure when the user has already requested or loaded
    // another locale. Otherwise, explicitly select English so UI, <html lang>, and the
    // detector cache all describe the translations currently on screen.
    if (pendingLanguage !== failedLanguage && activeLanguage !== failedLanguage) return;
    void i18n.changeLanguage(FALLBACK_LANGUAGE);
});

// Set initial metadata before React mounts, then load the detected preference without
// blocking the English application shell.
updateDirection(FALLBACK_LANGUAGE);
void initialization
    .then(async () => {
        if (preferredLanguage !== FALLBACK_LANGUAGE) {
            await i18n.changeLanguage(preferredLanguage);
        }

        if (import.meta.env.MODE !== 'test') {
            const failedPreferredLanguage = preferredLanguage !== FALLBACK_LANGUAGE
                && normalizeLanguage(i18n.language) !== preferredLanguage
                ? preferredLanguage
                : undefined;
            void primeLocaleCache(failedPreferredLanguage);
        }
    })
    .catch(() => {
        // English resources are bundled; keep the already-renderable fallback active.
        void i18n.changeLanguage(FALLBACK_LANGUAGE);
    });

export default i18n;
