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

export type AuthorizationPrincipalPreservation = false | 'active' | 'fetching';

/**
 * Stop in-flight reads before removing every query and mutation carrying data
 * from the current session. Auth store transitions are intentionally
 * synchronous, so cancellation is initiated (and AbortSignals flip) before
 * the cache is cleared. External authorization stores additionally enforce
 * their own monotonic boundary token and never rely on cancellation alone.
 */
export function resetSessionQueryCache({
    preserveAuthorizationPrincipal = false,
}: {
    preserveAuthorizationPrincipal?: AuthorizationPrincipalPreservation;
} = {}): void {
    if (!preserveAuthorizationPrincipal) {
        void appQueryClient.cancelQueries();
        appQueryClient.clear();
        return;
    }

    const shouldRemoveQuery = (query: {
        queryKey: readonly unknown[];
        getObserversCount: () => number;
        state: { fetchStatus: string };
    }) => {
        const isActivePrincipal = (
            query.queryKey[0] === 'auth-principal'
            && query.getObserversCount() > 0
        );
        const shouldPreserve = isActivePrincipal && (
            preserveAuthorizationPrincipal === 'active'
            || query.state.fetchStatus === 'fetching'
        );
        return !shouldPreserve;
    };
    void appQueryClient.cancelQueries({ predicate: shouldRemoveQuery });
    appQueryClient.removeQueries({ predicate: shouldRemoveQuery });
    appQueryClient.getMutationCache().clear();
}
