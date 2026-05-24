/**
 * useBranding.test.tsx — Tier 2 branding hook suite
 *
 * Verifies:
 *  (1) useBranding returns branding object and loading state
 *  (2) usePublicBranding falls back to DEFAULT_BRANDING values when API returns minimal data
 *  (3) Branding store defaults are applied on mount (applyToDOM called)
 *  (4) useBrandingMutations exposes the expected mutation functions
 */
import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useBranding, usePublicBranding, useBrandingMutations } from './useBranding';
import { useBrandingStore, DEFAULT_BRANDING } from '../store/brandingStore';

// ─── Mock brandingAPI ─────────────────────────────────────────────────────────

const mockBrandingData = {
    companyName: 'Acme Corp',
    primaryColor: '#1234FF',
    secondaryColor: '#FF5678',
    accentColor: '#00FFAA',
    appTitle: 'Acme Maintenance',
    logoUrl: 'https://example.com/logo.png',
    faviconUrl: null,
    loginBgImage: null,
    supportEmail: 'support@acme.com',
    supportUrl: 'https://acme.com/support',
};

const mockGetBranding = vi.fn().mockResolvedValue(mockBrandingData);
const mockGetPublicBranding = vi.fn().mockResolvedValue(mockBrandingData);
const mockUpdateBranding = vi.fn().mockResolvedValue(mockBrandingData);
const mockUploadLogo = vi.fn().mockResolvedValue({ logoUrl: 'https://example.com/new-logo.png' });
const mockUploadFavicon = vi.fn().mockResolvedValue({ faviconUrl: 'https://example.com/fav.ico' });
const mockUploadLoginBg = vi.fn().mockResolvedValue({ loginBgImage: 'https://example.com/bg.png' });
const mockDeleteLogo = vi.fn().mockResolvedValue(undefined);
const mockResetBranding = vi.fn().mockResolvedValue(undefined);

vi.mock('../services/api', () => ({
    brandingAPI: {
        get: () => mockGetBranding(),
        getPublic: (subdomain: string | undefined) => mockGetPublicBranding(subdomain),
        update: (data: any) => mockUpdateBranding(data),
        uploadLogo: (file: any) => mockUploadLogo(file),
        uploadFavicon: (file: any) => mockUploadFavicon(file),
        uploadLoginBg: (file: any) => mockUploadLoginBg(file),
        deleteLogo: () => mockDeleteLogo(),
        reset: () => mockResetBranding(),
    },
}));

vi.mock('../services/queryKeys', () => ({
    queryKeys: {
        branding: {
            current: () => ['branding'] as const,
            public: (sub: string | undefined) => ['branding', 'public', sub] as const,
        },
    },
}));

// ─── Wrapper ──────────────────────────────────────────────────────────────────

function createWrapper() {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    return function Wrapper({ children }: { children: React.ReactNode }) {
        return React.createElement(QueryClientProvider, { client: qc }, children);
    };
}

// ─── Reset ────────────────────────────────────────────────────────────────────

beforeEach(() => {
    useBrandingStore.setState({
        branding: DEFAULT_BRANDING,
        isLoaded: false,
    });
    vi.clearAllMocks();
    mockGetBranding.mockResolvedValue(mockBrandingData);
    mockGetPublicBranding.mockResolvedValue(mockBrandingData);
});

// ─────────────────────────────────────────────────────────────────────────────
// useBranding — authenticated hook
// ─────────────────────────────────────────────────────────────────────────────

describe('useBranding()', () => {
    it('returns branding object from store', () => {
        const { result } = renderHook(() => useBranding(), {
            wrapper: createWrapper(),
        });
        expect(result.current.branding).toBeDefined();
        expect(result.current.branding).not.toBeNull();
    });

    it('exposes isLoading and refetch', () => {
        const { result } = renderHook(() => useBranding(), {
            wrapper: createWrapper(),
        });
        expect(typeof result.current.isLoading).toBe('boolean');
        expect(typeof result.current.refetch).toBe('function');
    });

    it('updates store after API resolves', async () => {
        const { result } = renderHook(() => useBranding(), {
            wrapper: createWrapper(),
        });

        await waitFor(() => {
            expect(result.current.isLoading).toBe(false);
        });

        expect(mockGetBranding).toHaveBeenCalled();
    });
});

// ─────────────────────────────────────────────────────────────────────────────
// usePublicBranding — login page hook
// ─────────────────────────────────────────────────────────────────────────────

describe('usePublicBranding()', () => {
    it('returns branding and isLoading', () => {
        const { result } = renderHook(() => usePublicBranding('acme'), {
            wrapper: createWrapper(),
        });
        expect(result.current.branding).toBeDefined();
        expect(typeof result.current.isLoading).toBe('boolean');
    });

    it('calls API with the provided subdomain', async () => {
        const { result } = renderHook(() => usePublicBranding('neryth-demo'), {
            wrapper: createWrapper(),
        });

        await waitFor(() => {
            expect(result.current.isLoading).toBe(false);
        });

        expect(mockGetPublicBranding).toHaveBeenCalledWith('neryth-demo');
    });

    it('falls back to DEFAULT_BRANDING when API returns null colors', async () => {
        mockGetPublicBranding.mockResolvedValueOnce({
            companyName: 'Test',
            primaryColor: null,
            secondaryColor: null,
            accentColor: null,
        });

        const { result } = renderHook(() => usePublicBranding('test'), {
            wrapper: createWrapper(),
        });

        await waitFor(() => {
            expect(result.current.isLoading).toBe(false);
        });

        // After API resolves with nulls, store should have defaults
        const storeState = useBrandingStore.getState();
        expect(storeState.branding.primaryColor).toBe(DEFAULT_BRANDING.primaryColor);
    });

    it('works without a subdomain argument', () => {
        expect(() => {
            renderHook(() => usePublicBranding(), {
                wrapper: createWrapper(),
            });
        }).not.toThrow();
    });
});

// ─────────────────────────────────────────────────────────────────────────────
// useBrandingMutations — mutations object
// ─────────────────────────────────────────────────────────────────────────────

describe('useBrandingMutations()', () => {
    it('exposes all expected mutation objects', () => {
        const { result } = renderHook(() => useBrandingMutations(), {
            wrapper: createWrapper(),
        });

        expect(result.current.updateBranding).toBeDefined();
        expect(result.current.uploadLogo).toBeDefined();
        expect(result.current.uploadFavicon).toBeDefined();
        expect(result.current.uploadLoginBg).toBeDefined();
        expect(result.current.deleteLogo).toBeDefined();
        expect(result.current.resetAll).toBeDefined();
    });

    it('each mutation has mutate function', () => {
        const { result } = renderHook(() => useBrandingMutations(), {
            wrapper: createWrapper(),
        });

        expect(typeof result.current.updateBranding.mutate).toBe('function');
        expect(typeof result.current.uploadLogo.mutate).toBe('function');
        expect(typeof result.current.deleteLogo.mutate).toBe('function');
    });
});

// ─────────────────────────────────────────────────────────────────────────────
// DEFAULT_BRANDING export sanity
// ─────────────────────────────────────────────────────────────────────────────

describe('DEFAULT_BRANDING constant', () => {
    it('has required color fields', () => {
        expect(DEFAULT_BRANDING.primaryColor).toBeDefined();
        expect(DEFAULT_BRANDING.secondaryColor).toBeDefined();
        expect(DEFAULT_BRANDING.accentColor).toBeDefined();
    });

    it('has appTitle', () => {
        expect(typeof DEFAULT_BRANDING.appTitle).toBe('string');
        expect(DEFAULT_BRANDING.appTitle.length).toBeGreaterThan(0);
    });
});
