/**
 * useBranding — React hook for fetching and applying white-label branding.
 * Uses TanStack Query to fetch branding data from the API and applies it
 * to the Zustand store which then sets CSS custom properties on the DOM.
 */
import { useEffect } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { brandingAPI } from '../services/api';
import { queryKeys } from '../services/queryKeys';
import { useBrandingStore, DEFAULT_BRANDING } from '../store/brandingStore';

// ─── Public branding (Login page, unauthenticated) ────────────────────
export function usePublicBranding(subdomain?: string) {
    const { setBranding, applyToDOM, branding } = useBrandingStore();

    const query = useQuery({
        queryKey: queryKeys.branding.public(subdomain),
        queryFn: () => brandingAPI.getPublic(subdomain),
        staleTime: 60 * 60 * 1000, // 1 hour
        gcTime: 2 * 60 * 60 * 1000,
        retry: 1,
    });

    useEffect(() => {
        if (query.data) {
            const d = query.data;
            setBranding({
                companyName: d.companyName,
                primaryColor: d.primaryColor || DEFAULT_BRANDING.primaryColor,
                secondaryColor: d.secondaryColor || DEFAULT_BRANDING.secondaryColor,
                accentColor: d.accentColor || DEFAULT_BRANDING.accentColor,
                appTitle: d.appTitle || DEFAULT_BRANDING.appTitle,
                logoUrl: d.logoUrl || null,
                faviconUrl: d.faviconUrl || null,
                loginBgImage: d.loginBgImage || null,
                supportEmail: d.supportEmail || null,
                supportUrl: d.supportUrl || null,
            });
        }
    }, [query.data, setBranding]);

    // Apply stored branding on mount (from persisted store)
    useEffect(() => {
        applyToDOM();
    }, [applyToDOM]);

    return { branding, isLoading: query.isLoading, error: query.error };
}

// ─── Authenticated branding (Layout, Settings) ───────────────────────
export function useBranding() {
    const { setBranding, applyToDOM, branding, isLoaded } = useBrandingStore();

    const query = useQuery({
        queryKey: queryKeys.branding.current(),
        queryFn: () => brandingAPI.get(),
        staleTime: 10 * 60 * 1000, // 10 minutes
        gcTime: 30 * 60 * 1000,
    });

    useEffect(() => {
        if (query.data) {
            const d = query.data;
            setBranding({
                companyName: d.companyName,
                primaryColor: d.primaryColor || DEFAULT_BRANDING.primaryColor,
                secondaryColor: d.secondaryColor || DEFAULT_BRANDING.secondaryColor,
                accentColor: d.accentColor || DEFAULT_BRANDING.accentColor,
                appTitle: d.appTitle || DEFAULT_BRANDING.appTitle,
                logoUrl: d.logoUrl || null,
                faviconUrl: d.faviconUrl || null,
                loginBgImage: d.loginBgImage || null,
                supportEmail: d.supportEmail || null,
                supportUrl: d.supportUrl || null,
            });
        }
    }, [query.data, setBranding]);

    // Apply stored branding on mount
    useEffect(() => {
        applyToDOM();
    }, [applyToDOM]);

    return { branding, isLoaded, isLoading: query.isLoading, refetch: query.refetch };
}

// ─── Branding mutations (Settings page) ──────────────────────────────
export function useBrandingMutations() {
    const queryClient = useQueryClient();
    const { setBranding, resetBranding } = useBrandingStore();

    const invalidate = () => {
        queryClient.invalidateQueries({ queryKey: queryKeys.branding.current() });
    };

    const updateBranding = useMutation({
        mutationFn: (data: {
            primaryColor?: string;
            secondaryColor?: string;
            accentColor?: string;
            appTitle?: string;
            supportEmail?: string | null;
            supportUrl?: string | null;
        }) => brandingAPI.update({
            ...data,
            supportEmail: data.supportEmail ?? undefined,
            supportUrl: data.supportUrl ?? undefined,
        }),
        onSuccess: (response: any) => {
            setBranding(response);
            invalidate();
        },
    });

    const uploadLogo = useMutation({
        mutationFn: (file: File) => brandingAPI.uploadLogo(file),
        onSuccess: (response: any) => {
            setBranding({ logoUrl: response.logoUrl });
            invalidate();
        },
    });

    const uploadFavicon = useMutation({
        mutationFn: (file: File) => brandingAPI.uploadFavicon(file),
        onSuccess: (response: any) => {
            setBranding({ faviconUrl: response.faviconUrl });
            invalidate();
        },
    });

    const uploadLoginBg = useMutation({
        mutationFn: (file: File) => brandingAPI.uploadLoginBg(file),
        onSuccess: (response: any) => {
            setBranding({ loginBgImage: response.loginBgImage });
            invalidate();
        },
    });

    const deleteLogo = useMutation({
        mutationFn: () => brandingAPI.deleteLogo(),
        onSuccess: () => {
            setBranding({ logoUrl: null });
            invalidate();
        },
    });

    const resetAll = useMutation({
        mutationFn: () => brandingAPI.reset(),
        onSuccess: () => {
            resetBranding();
            invalidate();
        },
    });

    return {
        updateBranding,
        uploadLogo,
        uploadFavicon,
        uploadLoginBg,
        deleteLogo,
        resetAll,
    };
}
