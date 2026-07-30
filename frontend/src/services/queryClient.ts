import { QueryClient } from '@tanstack/react-query';

export const appQueryClient = new QueryClient({
    defaultOptions: {
        queries: {
            staleTime: 1000 * 30,
            retry: 1,
            refetchOnWindowFocus: true,
        },
    },
});

/**
 * Stop in-flight reads before removing every query and mutation carrying data
 * from the current session. Auth store transitions are intentionally
 * synchronous, so cancellation is initiated (and AbortSignals flip) before
 * the cache is cleared. External authorization stores additionally enforce
 * their own monotonic boundary token and never rely on cancellation alone.
 */
export function resetSessionQueryCache(): void {
    void appQueryClient.cancelQueries();
    appQueryClient.clear();
}
