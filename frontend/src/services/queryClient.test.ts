import { QueryObserver } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { appQueryClient, resetSessionQueryCache } from './queryClient';

describe('resetSessionQueryCache', () => {
    beforeEach(() => {
        appQueryClient.clear();
    });

    afterEach(() => {
        appQueryClient.clear();
        vi.restoreAllMocks();
    });

    it('cancels and clears all queries and mutations by default', () => {
        appQueryClient.setQueryData(['work-orders'], [{ id: 'work-1' }]);
        appQueryClient.getMutationCache().build(appQueryClient, {
            mutationFn: async () => undefined,
            mutationKey: ['update-work-order'],
        });
        const cancel = vi.spyOn(appQueryClient, 'cancelQueries');

        resetSessionQueryCache();

        expect(cancel).toHaveBeenCalledWith();
        expect(appQueryClient.getQueryCache().getAll()).toHaveLength(0);
        expect(appQueryClient.getMutationCache().getAll()).toHaveLength(0);
    });

    it('preserves only an observed authorization principal in active mode', () => {
        appQueryClient.setQueryData(['auth-principal'], { id: 'user-1' });
        appQueryClient.setQueryData(['work-orders'], [{ id: 'work-1' }]);
        const observer = new QueryObserver(appQueryClient, {
            queryKey: ['auth-principal'],
        });
        const unsubscribe = observer.subscribe(() => undefined);

        resetSessionQueryCache({ preserveAuthorizationPrincipal: 'active' });

        expect(appQueryClient.getQueryData(['auth-principal'])).toEqual({ id: 'user-1' });
        expect(appQueryClient.getQueryData(['work-orders'])).toBeUndefined();
        unsubscribe();
    });

    it('does not preserve an unobserved authorization snapshot', () => {
        appQueryClient.setQueryData(['auth-principal'], { id: 'stale-user' });

        resetSessionQueryCache({ preserveAuthorizationPrincipal: 'active' });

        expect(appQueryClient.getQueryData(['auth-principal'])).toBeUndefined();
    });

    it('preserves an observed principal only while fetching in fetching mode', async () => {
        let finish: (() => void) | undefined;
        const observer = new QueryObserver(appQueryClient, {
            queryKey: ['auth-principal'],
            queryFn: () => new Promise<{ id: string }>((resolve) => {
                finish = () => resolve({ id: 'user-1' });
            }),
        });
        const unsubscribe = observer.subscribe(() => undefined);
        expect(observer.getCurrentResult().fetchStatus).toBe('fetching');

        resetSessionQueryCache({ preserveAuthorizationPrincipal: 'fetching' });
        expect(appQueryClient.getQueryCache().find({ queryKey: ['auth-principal'] })).toBeDefined();

        finish?.();
        await vi.waitFor(() => expect(observer.getCurrentResult().fetchStatus).toBe('idle'));
        resetSessionQueryCache({ preserveAuthorizationPrincipal: 'fetching' });
        expect(appQueryClient.getQueryCache().find({ queryKey: ['auth-principal'] })).toBeUndefined();
        unsubscribe();
    });
});
