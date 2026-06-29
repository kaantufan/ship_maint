/**
 * Branding Store — Zustand store for white-label branding state.
 * Persists branding data and applies CSS custom properties.
 */
import { create } from 'zustand';
import { persist } from 'zustand/middleware';

export interface BrandingData {
    companyName?: string;
    primaryColor: string;
    secondaryColor: string;
    accentColor: string;
    appTitle: string;
    logoUrl: string | null;
    faviconUrl: string | null;
    loginBgImage: string | null;
    supportEmail: string | null;
    supportUrl: string | null;
}

export const DEFAULT_BRANDING: BrandingData = {
    primaryColor: '#1B2A4A',
    secondaryColor: '#111113',
    accentColor: '#0E7490',
    appTitle: 'Neryth',
    logoUrl: null,
    faviconUrl: null,
    loginBgImage: null,
    supportEmail: null,
    supportUrl: null,
};

interface BrandingStore {
    branding: BrandingData;
    isLoaded: boolean;
    setBranding: (data: Partial<BrandingData>) => void;
    resetBranding: () => void;
    applyToDOM: () => void;
}

/**
 * Generate a color palette from a single hex color.
 * Creates lighter and darker variants for Tailwind-style usage.
 */
function hexToHSL(hex: string): { h: number; s: number; l: number } {
    const result = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex);
    if (!result) return { h: 0, s: 0, l: 0 };

    let r = parseInt(result[1], 16) / 255;
    let g = parseInt(result[2], 16) / 255;
    let b = parseInt(result[3], 16) / 255;

    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    let h = 0, s = 0;
    const l = (max + min) / 2;

    if (max !== min) {
        const d = max - min;
        s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
        switch (max) {
            case r: h = ((g - b) / d + (g < b ? 6 : 0)) / 6; break;
            case g: h = ((b - r) / d + 2) / 6; break;
            case b: h = ((r - g) / d + 4) / 6; break;
        }
    }

    return { h: Math.round(h * 360), s: Math.round(s * 100), l: Math.round(l * 100) };
}

function hslToHex(h: number, s: number, l: number): string {
    const _s = s / 100;
    const _l = l / 100;
    const a = _s * Math.min(_l, 1 - _l);
    const f = (n: number) => {
        const k = (n + h / 30) % 12;
        const color = _l - a * Math.max(Math.min(k - 3, 9 - k, 1), -1);
        return Math.round(255 * color).toString(16).padStart(2, '0');
    };
    return `#${f(0)}${f(8)}${f(4)}`;
}

function generatePalette(baseHex: string): Record<string, string> {
    const { h, s } = hexToHSL(baseHex);
    return {
        '50':  hslToHex(h, Math.min(s, 80), 96),
        '100': hslToHex(h, Math.min(s, 80), 90),
        '200': hslToHex(h, Math.min(s, 75), 80),
        '300': hslToHex(h, Math.min(s, 70), 65),
        '400': hslToHex(h, Math.min(s, 65), 55),
        '500': hslToHex(h, s, 45),
        '600': hslToHex(h, Math.min(s + 5, 100), 38),
        '700': baseHex, // base color maps to 700
        '800': hslToHex(h, Math.min(s + 10, 100), 28),
        '900': hslToHex(h, Math.min(s + 10, 100), 22),
        '950': hslToHex(h, Math.min(s + 10, 100), 14),
    };
}

/**
 * Convert hex to "R G B" string for CSS custom properties (Tailwind alpha support)
 */
function hexToRGB(hex: string): string {
    const result = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex);
    if (!result) return '0 0 0';
    return `${parseInt(result[1], 16)} ${parseInt(result[2], 16)} ${parseInt(result[3], 16)}`;
}

/**
 * Apply branding colors as CSS custom properties on :root
 * Values are stored as RGB channels "R G B" for Tailwind opacity modifier support.
 */
function applyBrandingToDOM(branding: BrandingData) {
    const root = document.documentElement;

    // Generate primary palette from primaryColor
    const primaryPalette = generatePalette(branding.primaryColor);
    Object.entries(primaryPalette).forEach(([shade, hex]) => {
        root.style.setProperty(`--color-primary-${shade}`, hexToRGB(hex));
    });

    // Generate accent palette from accentColor
    const accentPalette = generatePalette(branding.accentColor);
    Object.entries(accentPalette).forEach(([shade, hex]) => {
        root.style.setProperty(`--color-accent-${shade}`, hexToRGB(hex));
    });

    // Secondary color (sidebar bg) — as RGB channels
    root.style.setProperty('--color-secondary', hexToRGB(branding.secondaryColor));

    // Sidebar accent uses primary-500
    root.style.setProperty('--color-sidebar-accent', hexToRGB(primaryPalette['500']));

    // Update document title
    document.title = branding.appTitle || 'Neryth';

    // Update favicon if provided
    if (branding.faviconUrl) {
        const link = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
        if (link) {
            link.href = branding.faviconUrl;
        }
    }

    // Update theme-color meta
    const themeColorMeta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]:not([media])') ||
                           document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
    if (themeColorMeta) {
        themeColorMeta.content = branding.primaryColor;
    }
}

export const useBrandingStore = create<BrandingStore>()(
    persist(
        (set, get) => ({
            branding: { ...DEFAULT_BRANDING },
            isLoaded: false,

            setBranding: (data: Partial<BrandingData>) => {
                const updated = { ...get().branding, ...data };
                set({ branding: updated, isLoaded: true });
                applyBrandingToDOM(updated);
            },

            resetBranding: () => {
                set({ branding: { ...DEFAULT_BRANDING }, isLoaded: true });
                applyBrandingToDOM(DEFAULT_BRANDING);
            },

            applyToDOM: () => {
                applyBrandingToDOM(get().branding);
            },
        }),
        {
            name: 'branding-store',
            partialize: (state) => ({ branding: state.branding }),
        }
    )
);
