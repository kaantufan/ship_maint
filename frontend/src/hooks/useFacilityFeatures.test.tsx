/**
 * UNIT TEST — useFacilityFeatures hook
 *
 * Test edilen davranışlar:
 *   1. currentFacilityId yokken query disabled — features tüm flag'ler false
 *   2. API success → features map doğru kuruluyor (sadece returned olanlar true)
 *   3. ALL_FEATURES kapsamı: response'da olmayan feature otomatik false
 *   4. isLoading state doğru
 *   5. RBAC: hook hiçbir auth kontrolü yapmıyor (responsibility ayrımı)
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import React from 'react';

// ─── Hoisted mocks ──────────────────────────────────────────────
const { mockApi, mockFacilityStore } = vi.hoisted(() => ({
    mockApi: { get: vi.fn() },
    mockFacilityStore: { currentFacilityId: null as string | null },
}));

vi.mock('../services/client', () => ({ default: mockApi }));
vi.mock('../store/facilityStore', () => ({
    useFacilityStore: <T,>(selector: (s: typeof mockFacilityStore) => T): T =>
        selector(mockFacilityStore),
}));

import { useFacilityFeatures } from './useFacilityFeatures';

// ─── Test wrapper ───────────────────────────────────────────────
function makeWrapper() {
    const qc = new QueryClient({
        defaultOptions: {
            queries: { retry: false, gcTime: 0, staleTime: 0 },
        },
    });
    return ({ children }: { children: React.ReactNode }) => (
        <QueryClientProvider client={qc}>{children}</QueryClientProvider>
    );
}

describe('useFacilityFeatures', () => {
    beforeEach(() => {
        mockApi.get.mockReset();
        mockFacilityStore.currentFacilityId = null;
    });

    it('returns all features as false when no facility is selected', async () => {
        mockFacilityStore.currentFacilityId = null;

        const { result } = renderHook(() => useFacilityFeatures(), {
            wrapper: makeWrapper(),
        });

        // No API call should be made
        expect(mockApi.get).not.toHaveBeenCalled();

        // All features should default to false
        expect(result.current.features.SLA).toBe(false);
        expect(result.current.features.CERTIFICATES).toBe(false);
        expect(result.current.features.WORK_ORDERS).toBe(false);
    });

    it('fetches features when facility is selected', async () => {
        mockFacilityStore.currentFacilityId = 'facility-1';
        mockApi.get.mockResolvedValueOnce({
            data: {
                data: {
                    sector: 'MARITIME',
                    features: ['WORK_ORDERS', 'CERTIFICATES', 'SLA'],
                },
            },
        });

        const { result } = renderHook(() => useFacilityFeatures(), {
            wrapper: makeWrapper(),
        });

        await waitFor(() => {
            expect(result.current.features.SLA).toBe(true);
        });

        expect(mockApi.get).toHaveBeenCalledWith('/facilities/facility-1/features');
        expect(result.current.features.WORK_ORDERS).toBe(true);
        expect(result.current.features.CERTIFICATES).toBe(true);
    });

    it('sets non-returned features to false (deny-by-default)', async () => {
        mockFacilityStore.currentFacilityId = 'facility-2';
        mockApi.get.mockResolvedValueOnce({
            data: {
                data: {
                    sector: 'AGRICULTURE',
                    features: ['WORK_ORDERS', 'CHECKLIST'], // narrow set
                },
            },
        });

        const { result } = renderHook(() => useFacilityFeatures(), {
            wrapper: makeWrapper(),
        });

        await waitFor(() => {
            expect(result.current.features.WORK_ORDERS).toBe(true);
        });

        // Features NOT in response must be false
        expect(result.current.features.CERTIFICATES).toBe(false);
        expect(result.current.features.SLA).toBe(false);
        expect(result.current.features.SURVEYS).toBe(false);
        expect(result.current.features.COMPLIANCE).toBe(false);
    });

    it('exposes isLoading=true while fetching', async () => {
        mockFacilityStore.currentFacilityId = 'facility-3';
        let resolveFn: (v: any) => void;
        mockApi.get.mockReturnValueOnce(
            new Promise((resolve) => {
                resolveFn = resolve;
            })
        );

        const { result } = renderHook(() => useFacilityFeatures(), {
            wrapper: makeWrapper(),
        });

        // Initially loading
        await waitFor(() => {
            expect(result.current.isLoading).toBe(true);
        });

        resolveFn!({
            data: { data: { sector: 'DEFAULT', features: ['WORK_ORDERS'] } },
        });

        await waitFor(() => {
            expect(result.current.isLoading).toBe(false);
        });
    });

    it('returns the active sector along with features', async () => {
        mockFacilityStore.currentFacilityId = 'facility-4';
        mockApi.get.mockResolvedValueOnce({
            data: {
                data: { sector: 'ENERGY', features: ['WORK_ORDERS', 'COMPLIANCE'] },
            },
        });

        const { result } = renderHook(() => useFacilityFeatures(), {
            wrapper: makeWrapper(),
        });

        await waitFor(() => {
            expect(result.current.sector).toBe('ENERGY');
        });
    });
});
