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
 * Apply tenant identity to the DOM (title + favicon).
 * Color customization was frozen in V7.6 — the CSS variables it set had zero
 * consumers (Tailwind palettes are hardcoded), so only identity remains live.
 */
function applyBrandingToDOM(branding: BrandingData) {
    // Update document title
    document.title = branding.appTitle || 'Neryth';

    // Update favicon if provided
    if (branding.faviconUrl) {
        const link = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
        if (link) {
            link.href = branding.faviconUrl;
        }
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
