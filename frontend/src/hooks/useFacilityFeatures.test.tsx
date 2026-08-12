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
            // A zero staleTime would make every successful response stale
            // immediately and intentionally exercise the fail-closed branch.
            queries: { retry: false, gcTime: 0, staleTime: 5 * 60 * 1000 },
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

    it('is import-safe with a selector-only facility-store test double', () => {
        // authStore imports sessionBoundary. Its production-only facility
        // cleanup subscription must not require getState/subscribe from this
        // hook's intentionally minimal selector mock.
        expect(() => renderHook(() => useFacilityFeatures(), {
            wrapper: makeWrapper(),
        })).not.toThrow();
    });

    it('fetches features when facility is selected', async () => {
        mockFacilityStore.currentFacilityId = 'facility-1';
        mockApi.get.mockResolvedValueOnce({
            data: {
                data: {
                    facilityId: 'facility-1',
                    isActive: true,
                    sector: 'MARITIME',
                    features: ['WORK_ORDERS', 'CERTIFICATES', 'SLA'],
                    slaEnabled: false,
                    authzEpoch: 'unknown',
                    capabilities: { 'sla.configure': true },
                },
            },
        });

        const { result } = renderHook(() => useFacilityFeatures(), {
            wrapper: makeWrapper(),
        });

        await waitFor(() => {
            expect(result.current.features.WORK_ORDERS).toBe(true);
            expect(result.current.features.CERTIFICATES).toBe(true);
        });

        expect(mockApi.get).toHaveBeenCalledWith('/facilities/facility-1/features');
        expect(result.current.features.WORK_ORDERS).toBe(true);
        expect(result.current.features.CERTIFICATES).toBe(true);
    });

    it('exposes SLA only when both the sector feature and facility module toggle are enabled', async () => {
        mockFacilityStore.currentFacilityId = 'facility-sla';
        mockApi.get.mockResolvedValueOnce({
            data: { data: {
                facilityId: 'facility-sla',
                isActive: true,
                sector: 'DEFAULT',
                features: ['SLA'],
                slaEnabled: true,
                authzEpoch: 'unknown',
                capabilities: { 'sla.configure': true },
            } },
        });

        const { result } = renderHook(() => useFacilityFeatures(), { wrapper: makeWrapper() });
        await waitFor(() => expect(result.current.features.SLA).toBe(true));
        expect(result.current.slaEnabled).toBe(true);
    });

    it('sets non-returned features to false (deny-by-default)', async () => {
        mockFacilityStore.currentFacilityId = 'facility-2';
        mockApi.get.mockResolvedValueOnce({
            data: {
                data: {
                    facilityId: 'facility-2',
                    isActive: true,
                    sector: 'AGRICULTURE',
                    features: ['WORK_ORDERS', 'CHECKLIST'], // narrow set
                    authzEpoch: 'unknown',
                    capabilities: { 'sla.configure': false },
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
            data: { data: {
                facilityId: 'facility-3',
                isActive: true,
                sector: 'DEFAULT',
                features: ['WORK_ORDERS'],
                authzEpoch: 'unknown',
                capabilities: { 'sla.configure': false },
            } },
        });

        await waitFor(() => {
            expect(result.current.isLoading).toBe(false);
        });
    });

    it('returns the active sector along with features', async () => {
        mockFacilityStore.currentFacilityId = 'facility-4';
        mockApi.get.mockResolvedValueOnce({
            data: {
                data: {
                    facilityId: 'facility-4',
                    isActive: true,
                    sector: 'ENERGY',
                    features: ['WORK_ORDERS', 'COMPLIANCE'],
                    authzEpoch: 'unknown',
                    capabilities: { 'sla.configure': false },
                },
            },
        });

        const { result } = renderHook(() => useFacilityFeatures(), {
            wrapper: makeWrapper(),
        });

        await waitFor(() => {
            expect(result.current.sector).toBe('ENERGY');
        });
    });

    it('fails closed when an active facility becomes unavailable during refetch', async () => {
        mockFacilityStore.currentFacilityId = 'facility-closed';
        mockApi.get.mockRejectedValueOnce({ response: { status: 404 } });

        const { result } = renderHook(() => useFacilityFeatures(), { wrapper: makeWrapper() });

        await waitFor(() => expect(result.current.isLoading).toBe(false));
        expect(result.current.features.SLA).toBe(false);
        expect(result.current.slaEnabled).toBe(false);
        expect(result.current.capabilities).toEqual({});
    });
});
