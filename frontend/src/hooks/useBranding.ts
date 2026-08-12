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
    const { setBranding, resetBranding, applyToDOM, branding } = useBrandingStore();

    const query = useQuery({
        queryKey: queryKeys.branding.public(subdomain),
        queryFn: () => brandingAPI.getPublic(subdomain),
        // Public responses contain time-bounded signed URLs. Revalidate every
        // login mount so a tenant identity change is never held in client cache.
        staleTime: 0,
        gcTime: 10 * 60 * 1000,
        refetchOnMount: 'always',
        retry: 1,
    });

    useEffect(() => {
        if (query.data) {
            const d = query.data;
            setBranding({
                companyName: d.companyName,
                subdomain: d.subdomain || subdomain || null,
                brandingVersion: d.brandingVersion || null,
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
        } else if (query.isError) {
            resetBranding();
        }
    }, [query.data, query.isError, resetBranding, setBranding, subdomain]);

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
                subdomain: d.subdomain || null,
                brandingVersion: d.brandingVersion || null,
                primaryColor: d.primaryColor || DEFAULT_BRANDING.primaryColor,
                secondaryColor: d.secondaryColor || DEFAULT_BRANDING.secondaryColor,
                accentColor: d.accentColor || DEFAULT_BRANDING.accentColor,
                appTitle: d.appTitle || DEFAULT_BRANDING.appTitle,
                logoUrl: d.logoSignedUrl || null,
                faviconUrl: d.faviconSignedUrl || null,
                loginBgImage: d.loginBgSignedUrl || null,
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
    const { setBranding, resetBranding, branding } = useBrandingStore();

    const invalidate = () => {
        queryClient.invalidateQueries({ queryKey: queryKeys.branding.current() });
    };

    const invalidatePublic = (subdomain: unknown) => {
        if (typeof subdomain === 'string' && subdomain.length > 0) {
            queryClient.invalidateQueries({ queryKey: queryKeys.branding.public(subdomain) });
        }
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
            invalidatePublic(response.subdomain);
        },
    });

    const uploadLogo = useMutation({
        mutationFn: (file: File) => brandingAPI.uploadLogo(file),
        onSuccess: (response: any) => {
            setBranding({ logoUrl: response.url || null, subdomain: response.subdomain, brandingVersion: response.brandingVersion });
            invalidate();
            invalidatePublic(response.subdomain);
        },
    });

    const uploadFavicon = useMutation({
        mutationFn: (file: File) => brandingAPI.uploadFavicon(file),
        onSuccess: (response: any) => {
            setBranding({ faviconUrl: response.url || null, subdomain: response.subdomain, brandingVersion: response.brandingVersion });
            invalidate();
            invalidatePublic(response.subdomain);
        },
    });

    const uploadLoginBg = useMutation({
        mutationFn: (file: File) => brandingAPI.uploadLoginBg(file),
        onSuccess: (response: any) => {
            setBranding({ loginBgImage: response.url || null, subdomain: response.subdomain, brandingVersion: response.brandingVersion });
            invalidate();
            invalidatePublic(response.subdomain);
        },
    });

    const deleteLogo = useMutation({
        mutationFn: () => brandingAPI.deleteLogo(),
        onSuccess: () => {
            setBranding({ logoUrl: null });
            invalidate();
            invalidatePublic(branding.subdomain);
        },
    });

    const resetAll = useMutation({
        mutationFn: () => brandingAPI.reset(),
        onSuccess: () => {
            resetBranding();
            invalidate();
            invalidatePublic(branding.subdomain);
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
