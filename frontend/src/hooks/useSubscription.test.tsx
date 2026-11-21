import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { mockUseQuery, mockSubscriptionAPI } = vi.hoisted(() => ({
    mockUseQuery: vi.fn(),
    mockSubscriptionAPI: { getSummary: vi.fn(), getUsage: vi.fn() },
}));
vi.mock('@tanstack/react-query', () => ({ useQuery: mockUseQuery }));
vi.mock('../services/api/subscription', () => ({ subscriptionAPI: mockSubscriptionAPI }));

import { useSubscription } from './useSubscription';

describe('useSubscription', () => {
    beforeEach(() => vi.clearAllMocks());

    it('binds the summary and usage queries to stable tenant query contracts', async () => {
        const summaryRefetch = vi.fn().mockResolvedValue('summary-refetched');
        const usageRefetch = vi.fn().mockResolvedValue('usage-refetched');
        mockUseQuery
            .mockReturnValueOnce({ data: { id: 'summary' }, isLoading: false, isError: false, refetch: summaryRefetch })
            .mockReturnValueOnce({ data: { id: 'usage' }, isLoading: true, isError: false, refetch: usageRefetch });

        const { result } = renderHook(() => useSubscription());
        expect(mockUseQuery).toHaveBeenNthCalledWith(1, {
            queryKey: ['subscription', 'summary'],
            queryFn: mockSubscriptionAPI.getSummary,
            staleTime: 60_000,
            retry: 1,
            enabled: true,
        });
        expect(mockUseQuery).toHaveBeenNthCalledWith(2, {
            queryKey: ['subscription', 'usage'],
            queryFn: mockSubscriptionAPI.getUsage,
            staleTime: 60_000,
            retry: 1,
            enabled: true,
        });
        expect(result.current).toMatchObject({ summary: { id: 'summary' }, usage: { id: 'usage' }, isLoading: true, isError: false });
        await expect(result.current.refetch()).resolves.toEqual(['summary-refetched', 'usage-refetched']);
    });

    it('disables both queries and combines either error state', () => {
        mockUseQuery
            .mockReturnValueOnce({ data: undefined, isLoading: false, isError: true, refetch: vi.fn() })
            .mockReturnValueOnce({ data: undefined, isLoading: false, isError: false, refetch: vi.fn() });
        const { result } = renderHook(() => useSubscription({ enabled: false }));
        expect(mockUseQuery.mock.calls[0]![0].enabled).toBe(false);
        expect(mockUseQuery.mock.calls[1]![0].enabled).toBe(false);
        expect(result.current.isError).toBe(true);
    });
});
