import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import i18n, { loadRemoteLocale, primeLocaleCache } from './index';
import en from './locales/en.json';
import tr from './locales/tr.json';
import es from './locales/es.json';
import zh from './locales/zh.json';
import de from './locales/de.json';
import ru from './locales/ru.json';
import fr from './locales/fr.json';
import ja from './locales/ja.json';
import ko from './locales/ko.json';
import pt from './locales/pt.json';
import ar from './locales/ar.json';

const activeLocales = { en, tr, es, zh, de, ru, fr, ja, ko, pt, ar } as const;

describe('i18n locale loading', () => {
    it('renders the bundled English fallback without suspending the React root', () => {
        expect(i18n.options.react?.useSuspense).toBe(false);
        expect(i18n.hasResourceBundle('en', 'translation')).toBe(true);
    });

    it('sets RTL metadata for Arabic and restores LTR for the next locale', async () => {
        const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
            new Response(JSON.stringify(ar), {
                status: 200,
                headers: { 'Content-Type': 'application/json' },
            })
        );

        try {
            await i18n.changeLanguage('ar');
            expect(document.documentElement.lang).toBe('ar');
            expect(document.documentElement.dir).toBe('rtl');
            await i18n.changeLanguage('en');
            expect(document.documentElement.lang).toBe('en');
            expect(document.documentElement.dir).toBe('ltr');
        } finally {
            fetchSpy.mockRestore();
        }
    });

    it('falls back consistently and retries a failed locale in the same session', async () => {
        await i18n.changeLanguage('en');

        const backendConnector = i18n.services.backendConnector as unknown as {
            state: Record<string, number>;
            backend: {
                read: (
                    language: string,
                    namespace: string,
                    callback: (error: Error | string | null, data: Record<string, unknown>) => void
                ) => void;
            };
        };
        delete backendConnector.state['tr|translation'];

        let turkishAttempts = 0;
        const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
            turkishAttempts += 1;
            if (turkishAttempts === 1) {
                throw new Error('simulated locale network failure');
            }

            return new Response(JSON.stringify(tr), {
                status: 200,
                headers: { 'Content-Type': 'application/json' },
            });
        });

        try {
            await i18n.changeLanguage('tr');
            expect(turkishAttempts).toBe(1);
            await vi.waitFor(() => expect(i18n.language).toBe('en'));

            expect(document.documentElement.lang).toBe('en');
            expect(localStorage.getItem('i18nextLng')).toBe('en');
            expect(backendConnector.state['tr|translation']).toBe(0);

            await i18n.changeLanguage('tr');

            expect(turkishAttempts).toBe(2);
            expect(i18n.language).toBe('tr');
            expect(i18n.t('common.save')).toBe(tr.common.save);
            expect(document.documentElement.lang).toBe('tr');
        } finally {
            fetchSpy.mockRestore();
        }
    });

    it.each(Object.entries(activeLocales))(
        'loads the %s translation bundle on demand',
        async (language, locale) => {
            const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
                new Response(JSON.stringify(locale), {
                    status: 200,
                    headers: { 'Content-Type': 'application/json' },
                })
            );

            try {
                await i18n.changeLanguage(language);
            } finally {
                fetchSpy.mockRestore();
            }

            expect(i18n.t('common.save')).toBe(locale.common.save);
            expect(document.documentElement.lang).toBe(language);
        }
    );
});

type CacheDouble = {
    match: ReturnType<typeof vi.fn>;
    put: ReturnType<typeof vi.fn>;
    delete: ReturnType<typeof vi.fn>;
    keys: ReturnType<typeof vi.fn>;
};

function installCache(overrides: Partial<CacheDouble> = {}) {
    const cache: CacheDouble = {
        match: vi.fn().mockResolvedValue(undefined),
        put: vi.fn().mockResolvedValue(undefined),
        delete: vi.fn().mockResolvedValue(true),
        keys: vi.fn().mockResolvedValue([]),
        ...overrides,
    };
    const open = vi.fn().mockResolvedValue(cache);
    vi.stubGlobal('caches', { open });
    return { cache, open };
}

function jsonResponse(payload: unknown, status = 200) {
    return new Response(JSON.stringify(payload), {
        status,
        headers: { 'Content-Type': 'application/json' },
    });
}

describe('locale values', () => {
    // A filler once wrote enum names letter by letter ("C O M P L E T E D") into 8 locales.
    it('never holds an enum name split into letters', () => {
        const spaced = /^(?:[A-Z]_? ){2,}[A-Z_]+$/;
        const found: string[] = [];
        const walk = (value: unknown, path: string) => {
            if (typeof value === 'string') {
                if (spaced.test(value)) found.push(path);
            } else if (value && typeof value === 'object') {
                for (const [key, child] of Object.entries(value)) walk(child, `${path}.${key}`);
            }
        };
        for (const [locale, bundle] of Object.entries(activeLocales)) walk(bundle, locale);
        expect(found).toEqual([]);
    });

    // The same filler also wrote a key's own name as its value ("Delete Confirm", "Subtitle").
    it('never holds the key name spelled out where English says something else', () => {
        const enValues = new Map<string, string>();
        const flatten = (value: unknown, path: string[], visit: (path: string[], value: string) => void) => {
            if (typeof value === 'string') visit(path, value);
            else if (value && typeof value === 'object') {
                for (const [key, child] of Object.entries(value)) flatten(child, [...path, key], visit);
            }
        };
        flatten(en, [], (path, value) => enValues.set(path.join('.'), value));
        const found: string[] = [];
        for (const [locale, bundle] of Object.entries(activeLocales)) {
            if (locale === 'en') continue;
            flatten(bundle, [], (path, value) => {
                const segment = path[path.length - 1];
                if (segment.length < 3) return;
                const spelled = segment.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/_/g, ' ');
                const titled = spelled.replace(/(^| )([a-z])/g, (_match, space: string, letter: string) => space + letter.toUpperCase());
                if ((value === spelled || value === titled) && value !== enValues.get(path.join('.'))) {
                    found.push(`${locale}.${path.join('.')}`);
                }
            });
        }
        expect(found).toEqual([]);
    });

    it('translates every survey status in every locale', () => {
        const keys = Object.keys(en.surveys.statuses).sort();
        for (const [locale, bundle] of Object.entries(activeLocales)) {
            const statuses = bundle.surveys.statuses as Record<string, string>;
            expect(Object.keys(statuses).sort(), locale).toEqual(keys);
            for (const key of keys) expect(statuses[key], `${locale}.${key}`).not.toBe(key);
        }
    });
});

describe('locale asset cache resilience', () => {
    afterEach(() => {
        vi.useRealTimers();
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
    });

    it('serves a valid cached locale without a network request', async () => {
        const { cache, open } = installCache({
            match: vi.fn().mockResolvedValue(jsonResponse({ common: { save: 'Kaydet' } })),
        });
        const fetchSpy = vi.spyOn(globalThis, 'fetch');

        await expect(loadRemoteLocale('tr')).resolves.toEqual({
            default: { common: { save: 'Kaydet' } },
        });

        expect(open).toHaveBeenCalledWith('neryth-i18n-v1');
        expect(cache.match).toHaveBeenCalledOnce();
        expect(fetchSpy).not.toHaveBeenCalled();
    });

    it('deletes a corrupt cache entry and recovers from the network', async () => {
        const { cache } = installCache({
            match: vi.fn().mockResolvedValue(new Response('{invalid json')),
        });
        const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
            jsonResponse({ common: { save: 'Guardar' } })
        );

        await expect(loadRemoteLocale('es')).resolves.toEqual({
            default: { common: { save: 'Guardar' } },
        });

        expect(cache.delete).toHaveBeenCalledOnce();
        expect(fetchSpy).toHaveBeenCalledOnce();
        expect(cache.put).toHaveBeenCalledOnce();
    });

    it('still recovers when corrupt cache deletion and replacement both fail', async () => {
        const { cache } = installCache({
            match: vi.fn().mockResolvedValue(jsonResponse([])),
            delete: vi.fn().mockRejectedValue(new Error('cache is read-only')),
            put: vi.fn().mockRejectedValue(new Error('cache quota exceeded')),
        });
        vi.spyOn(globalThis, 'fetch').mockResolvedValue(
            jsonResponse({ common: { save: 'Speichern' } })
        );

        await expect(loadRemoteLocale('de')).resolves.toEqual({
            default: { common: { save: 'Speichern' } },
        });
        expect(cache.delete).toHaveBeenCalledOnce();
        expect(cache.put).toHaveBeenCalledOnce();
    });

    it('falls back to the network when Cache Storage cannot be opened or read', async () => {
        const open = vi.fn().mockRejectedValue(new Error('cache unavailable'));
        vi.stubGlobal('caches', { open });
        const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
            jsonResponse({ common: { save: 'Enregistrer' } })
        );

        await expect(loadRemoteLocale('fr')).resolves.toEqual({
            default: { common: { save: 'Enregistrer' } },
        });
        expect(open).toHaveBeenCalledOnce();
        expect(fetchSpy).toHaveBeenCalledOnce();

        const { cache } = installCache({
            match: vi.fn().mockRejectedValue(new Error('cache read failed')),
        });
        fetchSpy.mockResolvedValue(jsonResponse({ common: { save: 'Salvar' } }));

        await expect(loadRemoteLocale('pt')).resolves.toEqual({
            default: { common: { save: 'Salvar' } },
        });
        expect(cache.match).toHaveBeenCalledOnce();
    });

    it('rejects non-success and invalid locale responses', async () => {
        installCache();
        const fetchSpy = vi.spyOn(globalThis, 'fetch')
            .mockResolvedValueOnce(jsonResponse({ error: 'missing' }, 503))
            .mockResolvedValueOnce(jsonResponse(null));

        await expect(loadRemoteLocale('ja')).rejects.toThrow(
            'Locale request failed (503): ja'
        );
        await expect(loadRemoteLocale('ko')).rejects.toThrow('Invalid locale payload: ko');
        expect(fetchSpy).toHaveBeenCalledTimes(2);
    });

    it('aborts a locale request at the load timeout', async () => {
        vi.useFakeTimers();
        installCache();
        vi.spyOn(globalThis, 'fetch').mockImplementation((_input, init) => (
            new Promise((_resolve, reject) => {
                init?.signal?.addEventListener('abort', () => {
                    reject(new DOMException('Aborted', 'AbortError'));
                });
            })
        ));

        const result = expect(loadRemoteLocale('ru')).rejects.toThrow(
            'Locale load timed out: ru'
        );
        await vi.runAllTimersAsync();
        await result;
    });

    it('primes every current locale and removes only stale cached assets', async () => {
        const staleRequest = new Request('https://example.test/old-locale.json');
        const { cache } = installCache({
            match: vi.fn().mockImplementation(async () => jsonResponse({ ready: true })),
            keys: vi.fn().mockResolvedValue([staleRequest]),
        });
        const fetchSpy = vi.spyOn(globalThis, 'fetch');

        await expect(primeLocaleCache()).resolves.toBeUndefined();

        expect(fetchSpy).not.toHaveBeenCalled();
        expect(cache.keys).toHaveBeenCalledOnce();
        expect(cache.delete).toHaveBeenCalledWith(staleRequest);
    });

    it('keeps cache priming best-effort after background request failures', async () => {
        const { cache } = installCache();
        const fetchSpy = vi.spyOn(globalThis, 'fetch').mockRejectedValue(
            new Error('offline')
        );

        await expect(primeLocaleCache()).resolves.toBeUndefined();

        expect(fetchSpy).toHaveBeenCalledTimes(10);
        expect(cache.keys).not.toHaveBeenCalled();
    });

    it('does not clean old cache entries while a preferred locale is excluded', async () => {
        const staleRequest = new Request('https://example.test/old-locale.json');
        const { cache } = installCache({
            match: vi.fn().mockImplementation(async () => jsonResponse({ ready: true })),
            keys: vi.fn().mockResolvedValue([staleRequest]),
        });

        await expect(primeLocaleCache('tr')).resolves.toBeUndefined();

        expect(cache.keys).not.toHaveBeenCalled();
        expect(cache.delete).not.toHaveBeenCalled();
    });
});

afterAll(async () => {
    await i18n.changeLanguage('en');
    localStorage.removeItem('i18nextLng');
});
