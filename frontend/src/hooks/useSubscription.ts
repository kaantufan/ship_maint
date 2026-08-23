import { useQuery } from '@tanstack/react-query';
import { subscriptionAPI } from '../services/api/subscription';

const SUBSCRIPTION_QUERY_KEY = ['subscription', 'summary'] as const;
const SUBSCRIPTION_USAGE_QUERY_KEY = ['subscription', 'usage'] as const;

export function useSubscription() {
    const summaryQuery = useQuery({
        queryKey: SUBSCRIPTION_QUERY_KEY,
        queryFn: subscriptionAPI.getSummary,
        staleTime: 60_000,
        retry: 1,
    });
    const usageQuery = useQuery({
        queryKey: SUBSCRIPTION_USAGE_QUERY_KEY,
        queryFn: subscriptionAPI.getUsage,
        staleTime: 60_000,
        retry: 1,
    });

    return {
        summary: summaryQuery.data,
        usage: usageQuery.data,
        isLoading: summaryQuery.isLoading || usageQuery.isLoading,
        isError: summaryQuery.isError || usageQuery.isError,
        refetch: () => Promise.all([summaryQuery.refetch(), usageQuery.refetch()]),
    };
}
