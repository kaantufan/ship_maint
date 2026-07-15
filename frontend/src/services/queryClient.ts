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
 * from the current session. Query cancellation is initiated synchronously, so
 * a late response from the prior principal cannot recreate cleared cache data.
 */
export function resetSessionQueryCache(): void {
    void appQueryClient.cancelQueries();
    appQueryClient.clear();
}
