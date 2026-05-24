/**
 * useDashboardLayout.test.tsx — Tier 2 dashboard layout hook suite
 *
 * Verifies:
 *  (1) Without facilityId: query is disabled, layouts=[], currentLayout=DEFAULT
 *  (2) With facilityId: query is enabled, returns layouts from API
 *  (3) switchLayout() changes currentLayoutId
 *  (4) saveLayout() calls API mutation
 *  (5) createLayout() delegates to saveMutation
 *  (6) deleteLayout() guards against deleting last layout
 */
import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useDashboardLayout } from './useDashboardLayout';

// ─── Mock dashboardLayoutAPI ──────────────────────────────────────────────────

const layout1 = {
    id: 'layout-1',
    userId: 'u-1',
    facilityId: 'fac-1',
    name: 'Main Dashboard',
    isDefault: true,
    widgets: [],
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
};

const layout2 = {
    id: 'layout-2',
    userId: 'u-1',
    facilityId: 'fac-1',
    name: 'Operations',
    isDefault: false,
    widgets: [],
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
};

const mockGetAll = vi.fn().mockResolvedValue([layout1, layout2]);
const mockSave = vi.fn().mockResolvedValue(layout1);
const mockDelete = vi.fn().mockResolvedValue(undefined);

vi.mock('../services/api', () => ({
    dashboardLayoutAPI: {
        getAll: (facilityId: string | undefined) => mockGetAll(facilityId),
        save: (layout: any) => mockSave(layout),
        delete: (id: string) => mockDelete(id),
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
    vi.clearAllMocks();
    mockGetAll.mockResolvedValue([layout1, layout2]);
    mockSave.mockResolvedValue(layout1);
    mockDelete.mockResolvedValue(undefined);
});

// ─────────────────────────────────────────────────────────────────────────────
// No facilityId — query disabled
// ─────────────────────────────────────────────────────────────────────────────

describe('useDashboardLayout — without facilityId', () => {
    it('layouts is empty when facilityId is undefined', () => {
        const { result } = renderHook(() => useDashboardLayout(undefined), {
            wrapper: createWrapper(),
        });
        expect(result.current.layouts).toEqual([]);
    });

    it('does not call API when facilityId is not provided', () => {
        renderHook(() => useDashboardLayout(undefined), {
            wrapper: createWrapper(),
        });
        expect(mockGetAll).not.toHaveBeenCalled();
    });

    it('currentLayout falls back to DEFAULT_LAYOUT', () => {
        const { result } = renderHook(() => useDashboardLayout(undefined), {
            wrapper: createWrapper(),
        });
        expect(result.current.currentLayout.name).toBe('Default Dashboard');
        expect(result.current.currentLayout.id).toBe('default');
    });
});

// ─────────────────────────────────────────────────────────────────────────────
// With facilityId — query enabled
// ─────────────────────────────────────────────────────────────────────────────

describe('useDashboardLayout — with facilityId', () => {
    it('calls API with facilityId', async () => {
        const { result } = renderHook(() => useDashboardLayout('fac-1'), {
            wrapper: createWrapper(),
        });

        await waitFor(() => {
            expect(result.current.isLoading).toBe(false);
        });

        expect(mockGetAll).toHaveBeenCalledWith('fac-1');
    });

    it('returns layouts from API', async () => {
        const { result } = renderHook(() => useDashboardLayout('fac-1'), {
            wrapper: createWrapper(),
        });

        await waitFor(() => {
            expect(result.current.layouts.length).toBe(2);
        });
    });

    it('exposes isLoading, error, isSaving, isDeleting', () => {
        const { result } = renderHook(() => useDashboardLayout('fac-1'), {
            wrapper: createWrapper(),
        });
        expect(typeof result.current.isLoading).toBe('boolean');
        expect(typeof result.current.isSaving).toBe('boolean');
        expect(typeof result.current.isDeleting).toBe('boolean');
    });
});

// ─────────────────────────────────────────────────────────────────────────────
// switchLayout()
// ─────────────────────────────────────────────────────────────────────────────

describe('useDashboardLayout — switchLayout()', () => {
    it('changes currentLayoutId', async () => {
        const { result } = renderHook(() => useDashboardLayout('fac-1'), {
            wrapper: createWrapper(),
        });

        await waitFor(() => { expect(result.current.isLoading).toBe(false); });

        act(() => {
            result.current.switchLayout('layout-2');
        });

        expect(result.current.currentLayoutId).toBe('layout-2');
    });

    it('currentLayout reflects the switched layout', async () => {
        const { result } = renderHook(() => useDashboardLayout('fac-1'), {
            wrapper: createWrapper(),
        });

        await waitFor(() => { expect(result.current.layouts.length).toBe(2); });

        act(() => {
            result.current.switchLayout('layout-2');
        });

        expect(result.current.currentLayout.name).toBe('Operations');
    });
});

// ─────────────────────────────────────────────────────────────────────────────
// saveLayout()
// ─────────────────────────────────────────────────────────────────────────────

describe('useDashboardLayout — saveLayout()', () => {
    it('calls API save with layout data', async () => {
        const { result } = renderHook(() => useDashboardLayout('fac-1'), {
            wrapper: createWrapper(),
        });

        await waitFor(() => { expect(result.current.isLoading).toBe(false); });

        await act(async () => {
            await result.current.saveLayout(layout1);
        });

        expect(mockSave).toHaveBeenCalledWith(
            expect.objectContaining({ id: 'layout-1' })
        );
    });
});

// ─────────────────────────────────────────────────────────────────────────────
// deleteLayout() — guard
// ─────────────────────────────────────────────────────────────────────────────

describe('useDashboardLayout — deleteLayout() guard', () => {
    it('throws when only one layout exists', async () => {
        mockGetAll.mockResolvedValue([layout1]);
        const { result } = renderHook(() => useDashboardLayout('fac-1'), {
            wrapper: createWrapper(),
        });

        await waitFor(() => { expect(result.current.layouts.length).toBe(1); });

        await expect(
            act(async () => {
                await result.current.deleteLayout('layout-1');
            })
        ).rejects.toThrow('Cannot delete the last layout');
    });

    it('calls API when multiple layouts exist', async () => {
        const { result } = renderHook(() => useDashboardLayout('fac-1'), {
            wrapper: createWrapper(),
        });

        await waitFor(() => { expect(result.current.layouts.length).toBe(2); });

        await act(async () => {
            await result.current.deleteLayout('layout-2');
        });

        expect(mockDelete).toHaveBeenCalledWith('layout-2');
    });
});

// ─────────────────────────────────────────────────────────────────────────────
// createLayout()
// ─────────────────────────────────────────────────────────────────────────────

describe('useDashboardLayout — createLayout()', () => {
    it('calls API save with the new layout name', async () => {
        const { result } = renderHook(() => useDashboardLayout('fac-1'), {
            wrapper: createWrapper(),
        });

        await waitFor(() => { expect(result.current.isLoading).toBe(false); });

        await act(async () => {
            await result.current.createLayout('Custom Dashboard');
        });

        expect(mockSave).toHaveBeenCalledWith(
            expect.objectContaining({ name: 'Custom Dashboard' })
        );
    });
});
