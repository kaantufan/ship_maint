import { useState, useEffect, useCallback } from 'react';

type Theme = 'light' | 'dark' | 'system';

const STORAGE_KEY = 'theme-preference';

function getSystemTheme(): 'light' | 'dark' {
    if (typeof window === 'undefined') return 'light';
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

let themeSwitchTimer: ReturnType<typeof setTimeout> | null = null;

function applyTheme(theme: Theme) {
    const root = document.documentElement;
    const resolved = theme === 'system' ? getSystemTheme() : theme;
    const isAlready = root.classList.contains('dark') === (resolved === 'dark');
    if (isAlready) return;

    // A1 (v7.4): a theme flip invalidates every CSS transition/animation at once
    // on a large DOM, which can lock the main thread for seconds. Suspend all
    // transitions/animations during the flip, re-enable right after.
    root.classList.add('theme-switching');
    if (themeSwitchTimer) clearTimeout(themeSwitchTimer);

    requestAnimationFrame(() => {
        if (resolved === 'dark') {
            root.classList.add('dark');
        } else {
            root.classList.remove('dark');
        }
        themeSwitchTimer = setTimeout(() => {
            root.classList.remove('theme-switching');
            themeSwitchTimer = null;
        }, 150);
    });
}

export function useTheme() {
    // v7.5 Nordic: yeni kullanıcıya LIGHT varsayılan; kayıtlı tercih korunur.
    const [theme, setThemeState] = useState<Theme>(() => {
        const stored = localStorage.getItem(STORAGE_KEY) as Theme | null;
        return stored || 'light';
    });

    const [resolvedTheme, setResolvedTheme] = useState<'light' | 'dark'>(() => {
        const stored = localStorage.getItem(STORAGE_KEY) as Theme | null;
        const t = stored || 'light';
        return t === 'system' ? getSystemTheme() : t;
    });

    const setTheme = useCallback((newTheme: Theme) => {
        setThemeState(newTheme);
        localStorage.setItem(STORAGE_KEY, newTheme);
        applyTheme(newTheme);
        setResolvedTheme(newTheme === 'system' ? getSystemTheme() : newTheme);
    }, []);

    const toggleTheme = useCallback(() => {
        const next = resolvedTheme === 'light' ? 'dark' : 'light';
        setTheme(next);
    }, [resolvedTheme, setTheme]);

    useEffect(() => {
        applyTheme(theme);

        if (theme === 'system') {
            const mq = window.matchMedia('(prefers-color-scheme: dark)');
            const handler = () => {
                applyTheme('system');
                setResolvedTheme(getSystemTheme());
            };
            mq.addEventListener('change', handler);
            return () => mq.removeEventListener('change', handler);
        }
    }, [theme]);

    return { theme, resolvedTheme, setTheme, toggleTheme };
}
