/**
 * Branding Store — Zustand store for white-label branding state.
 * Persists branding data and applies CSS custom properties.
 */
import { create } from 'zustand';
import { persist } from 'zustand/middleware';

export interface BrandingData {
    companyName?: string;
    subdomain?: string | null;
    brandingVersion?: string | null;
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

const DEFAULT_FAVICON_URL = '/favicon.svg';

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

    // Always write a favicon. Otherwise Tenant A's custom icon survives after
    // logout and visually brands Tenant B's login/session.
    let link = document.querySelector<HTMLLinkElement>('link[rel~="icon"]');
    if (!link) {
        link = document.createElement('link');
        link.rel = 'icon';
        document.head.appendChild(link);
    }
    if (branding.faviconUrl) {
        link.removeAttribute('type');
        link.setAttribute('href', branding.faviconUrl);
    } else {
        link.type = 'image/svg+xml';
        link.setAttribute('href', DEFAULT_FAVICON_URL);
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
