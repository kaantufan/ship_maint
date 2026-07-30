import React from 'react';
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider, QueryObserver } from '@tanstack/react-query';
import { CAPABILITY_KEYS, type CapabilityMap } from '../config/capabilityRegistry';

interface MockCapabilityUser {
    id: string;
    companyId: string;
    authzEpoch?: string;
    capabilities?: CapabilityMap;
}

const { mockApi, mockAuthApi, mockAuth, mockFacility, mockNetwork } = vi.hoisted(() => ({
    mockApi: { get: vi.fn() },
    mockAuthApi: { me: vi.fn() },
    mockAuth: { user: null as MockCapabilityUser | null, sessionEpoch: 0 },
    mockFacility: { currentFacilityId: null as string | null },
    mockNetwork: { isOnline: true, onlineGeneration: 0 },
}));

vi.mock('../services/client', () => ({ default: mockApi }));
vi.mock('../services/api', () => ({ authAPI: mockAuthApi }));
vi.mock('../store/authStore', () => ({
    useAuthStore: Object.assign(
        <T,>(selector: (state: typeof mockAuth) => T): T => selector(mockAuth),
        { getState: () => mockAuth },
    ),
}));
vi.mock('../store/facilityStore', () => ({
    useFacilityStore: Object.assign(
        <T,>(selector: (state: typeof mockFacility) => T): T => selector(mockFacility),
        { getState: () => mockFacility },
    ),
}));
vi.mock('../store/networkStore', () => ({
    useNetworkStore: Object.assign(
        <T,>(selector: (state: typeof mockNetwork) => T): T => selector(mockNetwork),
        { getState: () => mockNetwork },
    ),
}));

import { useCapabilities } from './useCapabilities';
import {
    invalidateCapabilitySnapshotBoundary,
    useCapabilitySnapshotStore,
} from '../store/capabilitySnapshotStore';

function createWrapper(client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
})) {
    return function QueryWrapper({ children }: { children: React.ReactNode }) {
        return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
    };
}

function wrapper({ children }: { children: React.ReactNode }) {
    const client = new QueryClient({
        defaultOptions: { queries: { retry: false, gcTime: 0 } },
    });
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

function completeCapabilities(overrides: CapabilityMap = {}): CapabilityMap {
    return {
        ...Object.fromEntries(Object.values(CAPABILITY_KEYS).map((key) => [key, false])),
        ...overrides,
    } as CapabilityMap;
}

function deferred<T>() {
    let resolve!: (value: T) => void;
    let reject!: (reason?: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
}

describe('useCapabilities', () => {
    beforeEach(() => {
        mockApi.get.mockReset();
        mockAuthApi.me.mockReset();
        mockAuth.user = {
            id: 'user-a',
            companyId: 'company-a',
            authzEpoch: 'epoch-a',
            capabilities: { [CAPABILITY_KEYS.WORK_ORDERS_READ]: true },
        };
        mockAuth.sessionEpoch = 0;
        mockFacility.currentFacilityId = 'facility-a';
        mockNetwork.isOnline = true;
        mockNetwork.onlineGeneration = 0;
        invalidateCapabilitySnapshotBoundary();
    });

    it('loads actor/facility capabilities and exposes the authorization epoch', async () => {
        mockApi.get.mockResolvedValueOnce({
            data: {
                data: {
                    facilityId: 'facility-a',
                    authzEpoch: 'epoch-a',
                    capabilities: completeCapabilities({ [CAPABILITY_KEYS.WORK_ORDERS_READ]: true }),
                },
            },
        });

        const { result } = renderHook(() => useCapabilities(), { wrapper });
        await waitFor(() => expect(result.current.isLoading).toBe(false));

        expect(mockApi.get).toHaveBeenCalledWith(
            '/facilities/facility-a/features',
            { signal: expect.any(AbortSignal) },
        );
        expect(result.current.can(CAPABILITY_KEYS.WORK_ORDERS_READ)).toBe(true);
        expect(result.current.can(CAPABILITY_KEYS.FLEET_READ)).toBe(false);
        expect(result.current.authzEpoch).toBe('epoch-a');
    });

    it('uses actor and authz epoch in the query identity', async () => {
        mockApi.get.mockResolvedValueOnce({ data: { data: { capabilities: {} } } });
        const { result } = renderHook(() => useCapabilities(), { wrapper });
        await waitFor(() => expect(result.current.isLoading).toBe(false));

        // The query cache must distinguish this actor/epoch from another user
        // even when the facility id is identical.
        expect(result.current.facilityId).toBe('facility-a');
        expect(result.current.authzEpoch).toBe('epoch-a');
    });

    it('fails closed while the facility capability request fails', async () => {
        mockApi.get.mockRejectedValueOnce(new Error('503'));
        const { result } = renderHook(() => useCapabilities(), { wrapper });
        await waitFor(() => expect(result.current.isError).toBe(true));
        expect(result.current.can(CAPABILITY_KEYS.INVENTORY_WRITE)).toBe(false);
    });

    it('fails closed for a partial facility payload instead of merging global permissions', async () => {
        mockApi.get.mockResolvedValueOnce({ data: { data: {
            facilityId: 'facility-a', authzEpoch: 'epoch-a',
            capabilities: { [CAPABILITY_KEYS.WORK_ORDERS_READ]: true },
        } } });
        const { result } = renderHook(() => useCapabilities(), { wrapper });
        await waitFor(() => expect(result.current.isLoading).toBe(false));
        expect(result.current.can(CAPABILITY_KEYS.WORK_ORDERS_READ)).toBe(false);
        expect(result.current.hasAuthoritativeSnapshot).toBe(false);
    });

    it('fails closed when the response belongs to an older authorization epoch', async () => {
        mockApi.get.mockResolvedValueOnce({ data: { data: {
            facilityId: 'facility-a', authzEpoch: 'epoch-old',
            capabilities: completeCapabilities({ [CAPABILITY_KEYS.WORK_ORDERS_READ]: true }),
        } } });
        const { result } = renderHook(() => useCapabilities(), { wrapper });
        await waitFor(() => expect(result.current.isLoading).toBe(false));
        expect(result.current.can(CAPABILITY_KEYS.WORK_ORDERS_READ)).toBe(false);
        expect(result.current.authzEpoch).toBe('epoch-a');
    });

    it('fails closed during an actual background refetch even when React Query retains the old data', async () => {
        const client = new QueryClient({
            defaultOptions: { queries: { retry: false, gcTime: 0, staleTime: 0 } },
        });
        const freshSnapshot = {
            data: {
                data: {
                    facilityId: 'facility-a',
                    authzEpoch: 'epoch-a',
                    capabilities: completeCapabilities({ [CAPABILITY_KEYS.WORK_ORDERS_READ]: true }),
                },
            },
        };
        mockApi.get.mockResolvedValueOnce(freshSnapshot);

        const { result } = renderHook(() => useCapabilities(), { wrapper: createWrapper(client) });
        await waitFor(() => expect(result.current.can(CAPABILITY_KEYS.WORK_ORDERS_READ)).toBe(true));

        const pending = deferred<typeof freshSnapshot>();
        mockApi.get.mockReturnValueOnce(pending.promise);
        const queryKey = ['facility-features', 'facility-a', 'user-a', 'epoch-a', 0, 0];
        const refetch = client.refetchQueries({ queryKey, exact: true });
        await waitFor(() => expect(result.current.isFetching).toBe(true));

        expect(result.current.can(CAPABILITY_KEYS.WORK_ORDERS_READ)).toBe(false);
        expect(result.current.hasAuthoritativeSnapshot).toBe(false);

        pending.resolve(freshSnapshot);
        await refetch;
        await waitFor(() => expect(result.current.can(CAPABILITY_KEYS.WORK_ORDERS_READ)).toBe(true));
    });

    it('preserves only same-identity read capabilities while offline during a refetch', async () => {
        const client = new QueryClient({
            defaultOptions: { queries: { retry: false, gcTime: 0 } },
        });
        const freshSnapshot = {
            data: {
                data: {
                    facilityId: 'facility-a',
                    authzEpoch: 'epoch-a',
                    capabilities: completeCapabilities({
                        [CAPABILITY_KEYS.WORK_ORDERS_READ]: true,
                        [CAPABILITY_KEYS.INVENTORY_READ]: true,
                        [CAPABILITY_KEYS.WORK_ORDERS_WRITE]: true,
                        [CAPABILITY_KEYS.INVENTORY_WRITE]: true,
                        [CAPABILITY_KEYS.MATERIAL_REQUESTS_CREATE]: true,
                        [CAPABILITY_KEYS.PROCUREMENT_APPROVE]: true,
                        [CAPABILITY_KEYS.SLA_CONFIGURE]: true,
                    }),
                },
            },
        };
        mockApi.get.mockResolvedValueOnce(freshSnapshot);

        const { result, rerender } = renderHook(() => useCapabilities(), {
            wrapper: createWrapper(client),
        });
        await waitFor(() => expect(result.current.can(CAPABILITY_KEYS.WORK_ORDERS_WRITE)).toBe(true));

        const pending = deferred<typeof freshSnapshot>();
        mockApi.get.mockReturnValueOnce(pending.promise);
        const refetch = client.refetchQueries({
            queryKey: ['facility-features', 'facility-a', 'user-a', 'epoch-a', 0, 0],
            exact: true,
        });
        await waitFor(() => expect(result.current.isFetching).toBe(true));

        mockNetwork.isOnline = false;
        rerender();

        expect(result.current.hasAuthoritativeSnapshot).toBe(true);
        expect(result.current.isFetching).toBe(false);
        expect(result.current.can(CAPABILITY_KEYS.WORK_ORDERS_READ)).toBe(true);
        expect(result.current.can(CAPABILITY_KEYS.INVENTORY_READ)).toBe(true);
        for (const capability of Object.values(CAPABILITY_KEYS)) {
            if (!capability.endsWith('.read')) {
                expect(result.current.can(capability)).toBe(false);
            }
        }
        expect(freshSnapshot.data.data.capabilities[CAPABILITY_KEYS.WORK_ORDERS_WRITE]).toBe(true);

        pending.reject(new Error('offline'));
        await refetch;
        await waitFor(() => expect(result.current.isError).toBe(true));
        expect(result.current.can(CAPABILITY_KEYS.WORK_ORDERS_READ)).toBe(true);
        expect(result.current.can(CAPABILITY_KEYS.WORK_ORDERS_WRITE)).toBe(false);
    });

    it('keeps a validated read route available offline when the live query is reset mid-session', async () => {
        const client = new QueryClient({
            defaultOptions: { queries: { retry: false, gcTime: 0 } },
        });
        const snapshot = {
            data: {
                data: {
                    facilityId: 'facility-a',
                    authzEpoch: 'epoch-a',
                    capabilities: completeCapabilities({
                        [CAPABILITY_KEYS.MATERIAL_REQUESTS_READ]: true,
                        [CAPABILITY_KEYS.MATERIAL_REQUESTS_CREATE]: true,
                    }),
                },
            },
        };
        mockApi.get.mockResolvedValueOnce(snapshot);

        const { result, rerender } = renderHook(() => useCapabilities(), {
            wrapper: createWrapper(client),
        });
        await waitFor(() => expect(
            result.current.can(CAPABILITY_KEYS.MATERIAL_REQUESTS_CREATE),
        ).toBe(true));

        const pending = deferred<typeof snapshot>();
        mockApi.get.mockReturnValueOnce(pending.promise);
        client.clear();
        rerender();
        await waitFor(() => expect(result.current.isFetching).toBe(true));

        mockNetwork.isOnline = false;
        rerender();

        expect(result.current.isLoading).toBe(false);
        expect(result.current.isFetching).toBe(false);
        expect(result.current.hasAuthoritativeSnapshot).toBe(true);
        expect(result.current.can(CAPABILITY_KEYS.MATERIAL_REQUESTS_READ)).toBe(true);
        expect(result.current.can(CAPABILITY_KEYS.MATERIAL_REQUESTS_CREATE)).toBe(false);

        pending.reject(new Error('offline'));
    });

    it.each([
        {
            boundary: 'logout',
            invalidateIdentity: () => {
                mockAuth.user = null;
                mockAuth.sessionEpoch += 1;
            },
        },
        {
            boundary: 'authorization change',
            invalidateIdentity: () => {
                mockAuth.user = { ...mockAuth.user!, authzEpoch: 'epoch-b' };
                mockAuth.sessionEpoch += 1;
            },
        },
        {
            boundary: 'session replacement',
            invalidateIdentity: () => {
                mockAuth.user = {
                    ...mockAuth.user!,
                    id: 'user-b',
                    companyId: 'company-b',
                };
                mockAuth.sessionEpoch += 1;
            },
        },
    ])('does not let a delayed facility response repopulate snapshots after $boundary', async ({
        invalidateIdentity,
    }) => {
        const client = new QueryClient({
            defaultOptions: { queries: { retry: false, gcTime: 0 } },
        });
        const delayed = deferred<{ data: { data: {
            facilityId: string;
            authzEpoch: string;
            capabilities: CapabilityMap;
        } } }>();
        mockApi.get.mockReturnValueOnce(delayed.promise);
        renderHook(() => useCapabilities(), { wrapper: createWrapper(client) });
        await waitFor(() => expect(client.isFetching()).toBe(1));

        let maximumSnapshotCount = 0;
        const unsubscribe = useCapabilitySnapshotStore.subscribe((state) => {
            maximumSnapshotCount = Math.max(
                maximumSnapshotCount,
                Object.keys(state.snapshots).length,
            );
        });
        invalidateIdentity();
        invalidateCapabilitySnapshotBoundary();
        delayed.resolve({ data: { data: {
            facilityId: 'facility-a',
            authzEpoch: 'epoch-a',
            capabilities: completeCapabilities({ [CAPABILITY_KEYS.WORK_ORDERS_READ]: true }),
        } } });

        await waitFor(() => expect(client.isFetching()).toBe(0));
        expect(Object.keys(useCapabilitySnapshotStore.getState().snapshots)).toHaveLength(0);
        expect(maximumSnapshotCount).toBe(0);
        unsubscribe();
    });

    it('passes the TanStack signal to the facility transport and rejects an aborted late response', async () => {
        const client = new QueryClient({
            defaultOptions: { queries: { retry: false, gcTime: 0 } },
        });
        const delayed = deferred<{ data: { data: {
            facilityId: string;
            authzEpoch: string;
            capabilities: CapabilityMap;
        } } }>();
        let requestSignal: AbortSignal | undefined;
        mockApi.get.mockImplementationOnce((
            _url: string,
            config: { signal?: AbortSignal } | undefined,
        ) => {
            requestSignal = config?.signal;
            return delayed.promise;
        });
        renderHook(() => useCapabilities(), { wrapper: createWrapper(client) });
        await waitFor(() => expect(requestSignal).toBeInstanceOf(AbortSignal));

        await client.cancelQueries();
        expect(requestSignal?.aborted).toBe(true);
        delayed.resolve({ data: { data: {
            facilityId: 'facility-a',
            authzEpoch: 'epoch-a',
            capabilities: completeCapabilities({ [CAPABILITY_KEYS.WORK_ORDERS_READ]: true }),
        } } });
        await delayed.promise;
        await Promise.resolve();

        expect(Object.keys(useCapabilitySnapshotStore.getState().snapshots)).toHaveLength(0);
    });

    it('does not let a delayed global response cross a session boundary', async () => {
        const client = new QueryClient({
            defaultOptions: { queries: { retry: false, gcTime: 0 } },
        });
        const delayed = deferred<{ data: {
            id: string;
            authzEpoch: string;
            capabilities: CapabilityMap;
        } }>();
        mockAuthApi.me.mockReturnValueOnce(delayed.promise);
        renderHook(() => useCapabilities(null), { wrapper: createWrapper(client) });
        await waitFor(() => expect(client.isFetching()).toBe(1));

        let maximumSnapshotCount = 0;
        const unsubscribe = useCapabilitySnapshotStore.subscribe((state) => {
            maximumSnapshotCount = Math.max(
                maximumSnapshotCount,
                Object.keys(state.snapshots).length,
            );
        });
        mockAuth.user = null;
        mockAuth.sessionEpoch += 1;
        invalidateCapabilitySnapshotBoundary();
        delayed.resolve({ data: {
            id: 'user-a',
            authzEpoch: 'epoch-a',
            capabilities: completeCapabilities({ [CAPABILITY_KEYS.FACILITIES_READ]: true }),
        } });

        await waitFor(() => expect(client.isFetching()).toBe(0));
        expect(Object.keys(useCapabilitySnapshotStore.getState().snapshots)).toHaveLength(0);
        expect(maximumSnapshotCount).toBe(0);
        unsubscribe();
    });

    it.each([
        {
            name: 'logout',
            changeIdentity: () => {
                mockAuth.user = null;
            },
        },
        {
            name: 'actor change',
            changeIdentity: () => {
                mockAuth.user = { ...mockAuth.user!, id: 'user-b' };
            },
        },
        {
            name: 'authorization epoch change',
            changeIdentity: () => {
                mockAuth.user = { ...mockAuth.user!, authzEpoch: 'epoch-b' };
            },
        },
        {
            name: 'session generation change',
            changeIdentity: () => {
                mockAuth.sessionEpoch += 1;
            },
        },
        {
            name: 'facility switch',
            changeIdentity: () => {
                mockFacility.currentFacilityId = 'facility-b';
            },
        },
    ])('does not reuse the offline read snapshot after $name', async ({ changeIdentity }) => {
        mockApi.get.mockResolvedValueOnce({ data: { data: {
            facilityId: 'facility-a',
            authzEpoch: 'epoch-a',
            capabilities: completeCapabilities({ [CAPABILITY_KEYS.WORK_ORDERS_READ]: true }),
        } } });
        const { result, rerender } = renderHook(() => useCapabilities(), { wrapper });
        await waitFor(() => expect(result.current.can(CAPABILITY_KEYS.WORK_ORDERS_READ)).toBe(true));

        mockNetwork.isOnline = false;
        changeIdentity();
        rerender();

        expect(result.current.can(CAPABILITY_KEYS.WORK_ORDERS_READ)).toBe(false);
        expect(result.current.hasAuthoritativeSnapshot).toBe(false);
    });

    it('denies all capabilities when first mounted offline without a prior complete snapshot', async () => {
        mockNetwork.isOnline = false;

        const { result } = renderHook(() => useCapabilities(), { wrapper });

        expect(mockApi.get).not.toHaveBeenCalled();
        expect(result.current.can(CAPABILITY_KEYS.WORK_ORDERS_READ)).toBe(false);
        expect(result.current.can(CAPABILITY_KEYS.WORK_ORDERS_WRITE)).toBe(false);
        expect(result.current.hasAuthoritativeSnapshot).toBe(false);
        expect(result.current.isLoading).toBe(false);
        expect(result.current.isFetching).toBe(false);
    });

    it('discards a capability response that completes after the connection went offline', async () => {
        const client = new QueryClient({
            defaultOptions: { queries: { retry: false, gcTime: 0 } },
        });
        const pending = deferred<{ data: { data: {
            facilityId: string;
            authzEpoch: string;
            capabilities: CapabilityMap;
        } } }>();
        mockApi.get.mockReturnValueOnce(pending.promise);
        const { result, rerender } = renderHook(() => useCapabilities(), {
            wrapper: createWrapper(client),
        });
        await waitFor(() => expect(result.current.isFetching).toBe(true));

        mockNetwork.isOnline = false;
        rerender();
        pending.resolve({ data: { data: {
            facilityId: 'facility-a',
            authzEpoch: 'epoch-a',
            capabilities: completeCapabilities({ [CAPABILITY_KEYS.WORK_ORDERS_READ]: true }),
        } } });

        await waitFor(() => expect(client.getQueryState(
            ['facility-features', 'facility-a', 'user-a', 'epoch-a', 0, 0],
        )?.status).toBe('error'));
        expect(result.current.can(CAPABILITY_KEYS.WORK_ORDERS_READ)).toBe(false);
        expect(result.current.hasAuthoritativeSnapshot).toBe(false);
    });

    it('keeps an online-validated facility read snapshot across route unmount and offline remount', async () => {
        const client = new QueryClient({
            defaultOptions: { queries: { retry: false, gcTime: 0 } },
        });
        mockApi.get.mockResolvedValueOnce({ data: { data: {
            facilityId: 'facility-a',
            authzEpoch: 'epoch-a',
            capabilities: completeCapabilities({
                [CAPABILITY_KEYS.WORK_ORDERS_READ]: true,
                [CAPABILITY_KEYS.WORK_ORDERS_WRITE]: true,
            }),
        } } });

        const first = renderHook(() => useCapabilities(), { wrapper: createWrapper(client) });
        await waitFor(() => expect(first.result.current.can(CAPABILITY_KEYS.WORK_ORDERS_WRITE)).toBe(true));
        first.unmount();

        mockNetwork.isOnline = false;
        const second = renderHook(() => useCapabilities(), { wrapper: createWrapper(client) });

        expect(second.result.current.can(CAPABILITY_KEYS.WORK_ORDERS_READ)).toBe(true);
        expect(second.result.current.can(CAPABILITY_KEYS.WORK_ORDERS_WRITE)).toBe(false);
        expect(second.result.current.hasAuthoritativeSnapshot).toBe(true);
        expect(mockApi.get).toHaveBeenCalledTimes(1);
    });

    it('prunes only old capability generations across reconnect flaps', async () => {
        const client = new QueryClient({
            defaultOptions: { queries: { retry: false, gcTime: Infinity } },
        });
        client.setQueryData(['workOrders', 'sentinel'], { keep: true });
        const facilitySnapshot = { data: { data: {
            facilityId: 'facility-a',
            authzEpoch: 'epoch-a',
            capabilities: completeCapabilities({
                [CAPABILITY_KEYS.WORK_ORDERS_READ]: true,
                [CAPABILITY_KEYS.WORK_ORDERS_WRITE]: true,
            }),
        } } };
        mockApi.get.mockResolvedValue(facilitySnapshot);

        const hook = renderHook(
            ({ globalContext }: { globalContext: boolean }) => (
                useCapabilities(globalContext ? null : undefined)
            ),
            {
                initialProps: { globalContext: false },
                wrapper: createWrapper(client),
            },
        );
        await waitFor(() => expect(hook.result.current.can(CAPABILITY_KEYS.WORK_ORDERS_WRITE)).toBe(true));

        for (const generation of [1, 2]) {
            mockNetwork.isOnline = false;
            hook.rerender({ globalContext: false });
            expect(hook.result.current.can(CAPABILITY_KEYS.WORK_ORDERS_READ)).toBe(true);

            mockNetwork.isOnline = true;
            mockNetwork.onlineGeneration = generation;
            hook.rerender({ globalContext: false });
            await waitFor(() => expect(hook.result.current.can(CAPABILITY_KEYS.WORK_ORDERS_WRITE)).toBe(true));
        }

        mockAuthApi.me.mockResolvedValueOnce({ data: {
            id: 'user-a',
            authzEpoch: 'epoch-a',
            capabilities: completeCapabilities({ [CAPABILITY_KEYS.SETTINGS_MANAGE]: true }),
        } });
        hook.rerender({ globalContext: true });
        await waitFor(() => expect(hook.result.current.can(CAPABILITY_KEYS.SETTINGS_MANAGE)).toBe(true));

        const capabilityKeys = client.getQueryCache().getAll()
            .map((query) => query.queryKey)
            .filter((key) => key[0] === 'facility-features' || key[0] === 'auth-capabilities');
        expect(capabilityKeys).toHaveLength(2);
        expect(capabilityKeys.every((key) => key[key.length - 1] === 2)).toBe(true);
        const retainedSnapshots = Object.values(
            useCapabilitySnapshotStore.getState().snapshots,
        );
        expect(retainedSnapshots).toHaveLength(2);
        expect(retainedSnapshots.every(
            (snapshot) => snapshot.identity.onlineGeneration === 2,
        )).toBe(true);
        expect(client.getQueryData(['workOrders', 'sentinel'])).toEqual({ keep: true });
    });

    it('does not prune an old-generation capability query while another observer is active', async () => {
        const client = new QueryClient({
            defaultOptions: { queries: { retry: false, gcTime: Infinity } },
        });
        const oldKey = ['facility-features', 'facility-a', 'user-a', 'epoch-a', 0, 0] as const;
        const oldSnapshot = {
            facilityId: 'facility-a',
            authzEpoch: 'epoch-a',
            capabilities: completeCapabilities({ [CAPABILITY_KEYS.WORK_ORDERS_READ]: true }),
        };
        client.setQueryData(oldKey, oldSnapshot);
        const oldObserver = new QueryObserver(client, {
            queryKey: oldKey,
            queryFn: async () => oldSnapshot,
            staleTime: Infinity,
        });
        const unsubscribe = oldObserver.subscribe(() => undefined);

        mockNetwork.onlineGeneration = 1;
        mockAuthApi.me.mockResolvedValueOnce({ data: {
            id: 'user-a',
            authzEpoch: 'epoch-a',
            capabilities: completeCapabilities({ [CAPABILITY_KEYS.SETTINGS_MANAGE]: true }),
        } });
        const hook = renderHook(() => useCapabilities(null), { wrapper: createWrapper(client) });
        await waitFor(() => expect(hook.result.current.can(CAPABILITY_KEYS.SETTINGS_MANAGE)).toBe(true));
        expect(client.getQueryData(oldKey)).toEqual(oldSnapshot);

        unsubscribe();
        mockNetwork.isOnline = false;
        hook.rerender();
        mockNetwork.isOnline = true;
        mockNetwork.onlineGeneration = 2;
        mockAuthApi.me.mockResolvedValueOnce({ data: {
            id: 'user-a',
            authzEpoch: 'epoch-a',
            capabilities: completeCapabilities({ [CAPABILITY_KEYS.SETTINGS_MANAGE]: true }),
        } });
        hook.rerender();
        await waitFor(() => expect(client.getQueryData(oldKey)).toBeUndefined());
    });

    it('requires a successful facility revalidation before reconnect restores any capability', async () => {
        const client = new QueryClient({
            defaultOptions: { queries: { retry: false, gcTime: 0 } },
        });
        const initialSnapshot = { data: { data: {
            facilityId: 'facility-a',
            authzEpoch: 'epoch-a',
            capabilities: completeCapabilities({
                [CAPABILITY_KEYS.WORK_ORDERS_READ]: true,
                [CAPABILITY_KEYS.WORK_ORDERS_WRITE]: true,
            }),
        } } };
        mockApi.get.mockResolvedValueOnce(initialSnapshot);
        const { result, rerender } = renderHook(() => useCapabilities(), {
            wrapper: createWrapper(client),
        });
        await waitFor(() => expect(result.current.can(CAPABILITY_KEYS.WORK_ORDERS_WRITE)).toBe(true));

        mockNetwork.isOnline = false;
        rerender();
        expect(result.current.can(CAPABILITY_KEYS.WORK_ORDERS_READ)).toBe(true);
        expect(result.current.can(CAPABILITY_KEYS.WORK_ORDERS_WRITE)).toBe(false);

        const reconnect = deferred<typeof initialSnapshot>();
        mockApi.get.mockReturnValueOnce(reconnect.promise);
        mockNetwork.isOnline = true;
        mockNetwork.onlineGeneration = 1;
        rerender();
        await waitFor(() => expect(result.current.isFetching).toBe(true));
        expect(result.current.can(CAPABILITY_KEYS.WORK_ORDERS_READ)).toBe(false);
        expect(result.current.can(CAPABILITY_KEYS.WORK_ORDERS_WRITE)).toBe(false);

        reconnect.reject(new Error('503'));
        await waitFor(() => expect(result.current.isError).toBe(true));
        expect(result.current.can(CAPABILITY_KEYS.WORK_ORDERS_READ)).toBe(false);
        expect(result.current.can(CAPABILITY_KEYS.WORK_ORDERS_WRITE)).toBe(false);

        mockApi.get.mockResolvedValueOnce({ data: { data: {
            facilityId: 'facility-a',
            authzEpoch: 'epoch-a',
            capabilities: completeCapabilities({
                [CAPABILITY_KEYS.WORK_ORDERS_READ]: false,
                [CAPABILITY_KEYS.WORK_ORDERS_WRITE]: true,
            }),
        } } });
        await result.current.refetch();
        await waitFor(() => expect(result.current.isError).toBe(false));
        expect(result.current.can(CAPABILITY_KEYS.WORK_ORDERS_READ)).toBe(false);
        expect(result.current.can(CAPABILITY_KEYS.WORK_ORDERS_WRITE)).toBe(true);
    });

    it('revalidates global capabilities by actor and epoch and never exposes global writes offline', async () => {
        const client = new QueryClient({
            defaultOptions: { queries: { retry: false, gcTime: 0 } },
        });
        const globalSnapshot = {
            data: {
                id: 'user-a',
                authzEpoch: 'epoch-a',
                capabilities: completeCapabilities({
                    [CAPABILITY_KEYS.FACILITIES_READ]: true,
                    [CAPABILITY_KEYS.SETTINGS_MANAGE]: true,
                }),
            },
        };
        mockAuthApi.me.mockResolvedValueOnce(globalSnapshot);
        const { result, rerender } = renderHook(() => useCapabilities(null), {
            wrapper: createWrapper(client),
        });
        await waitFor(() => expect(result.current.can(CAPABILITY_KEYS.SETTINGS_MANAGE)).toBe(true));
        expect(mockAuthApi.me).toHaveBeenCalledOnce();
        expect(mockAuthApi.me).toHaveBeenCalledWith({
            signal: expect.any(AbortSignal),
        });

        mockNetwork.isOnline = false;
        rerender();
        expect(result.current.can(CAPABILITY_KEYS.FACILITIES_READ)).toBe(true);
        for (const capability of Object.values(CAPABILITY_KEYS)) {
            if (!capability.endsWith('.read')) {
                expect(result.current.can(capability)).toBe(false);
            }
        }

        const reconnect = deferred<typeof globalSnapshot>();
        mockAuthApi.me.mockReturnValueOnce(reconnect.promise);
        mockNetwork.isOnline = true;
        mockNetwork.onlineGeneration = 1;
        rerender();
        await waitFor(() => expect(result.current.isFetching).toBe(true));
        expect(result.current.can(CAPABILITY_KEYS.FACILITIES_READ)).toBe(false);
        expect(result.current.can(CAPABILITY_KEYS.SETTINGS_MANAGE)).toBe(false);

        reconnect.reject(new Error('503'));
        await waitFor(() => expect(result.current.isError).toBe(true));
        expect(result.current.can(CAPABILITY_KEYS.SETTINGS_MANAGE)).toBe(false);

        mockAuthApi.me.mockResolvedValueOnce(globalSnapshot);
        await result.current.refetch();
        await waitFor(() => expect(result.current.can(CAPABILITY_KEYS.SETTINGS_MANAGE)).toBe(true));
    });

    it.each([
        {
            name: 'actor change',
            changeIdentity: () => {
                mockAuth.user = { ...mockAuth.user!, id: 'user-b' };
            },
        },
        {
            name: 'authorization epoch change',
            changeIdentity: () => {
                mockAuth.user = { ...mockAuth.user!, authzEpoch: 'epoch-b' };
            },
        },
    ])('does not reuse a global offline snapshot after $name', async ({ changeIdentity }) => {
        mockAuthApi.me.mockResolvedValueOnce({ data: {
            id: 'user-a',
            authzEpoch: 'epoch-a',
            capabilities: completeCapabilities({
                [CAPABILITY_KEYS.FACILITIES_READ]: true,
                [CAPABILITY_KEYS.SETTINGS_MANAGE]: true,
            }),
        } });
        const { result, rerender } = renderHook(() => useCapabilities(null), { wrapper });
        await waitFor(() => expect(result.current.can(CAPABILITY_KEYS.SETTINGS_MANAGE)).toBe(true));

        mockNetwork.isOnline = false;
        changeIdentity();
        rerender();

        expect(result.current.can(CAPABILITY_KEYS.FACILITIES_READ)).toBe(false);
        expect(result.current.can(CAPABILITY_KEYS.SETTINGS_MANAGE)).toBe(false);
        expect(result.current.hasAuthoritativeSnapshot).toBe(false);
    });

    it('never carries a previous facility snapshot across a facility identity switch', async () => {
        const client = new QueryClient({
            defaultOptions: { queries: { retry: false, gcTime: 0 } },
        });
        mockApi.get.mockResolvedValueOnce({ data: { data: {
            facilityId: 'facility-a', authzEpoch: 'epoch-a',
            capabilities: completeCapabilities({ [CAPABILITY_KEYS.WORK_ORDERS_READ]: true }),
        } } });
        const { result, rerender } = renderHook(() => useCapabilities(), { wrapper: createWrapper(client) });
        await waitFor(() => expect(result.current.can(CAPABILITY_KEYS.WORK_ORDERS_READ)).toBe(true));

        const pending = deferred<{ data: { data: {
            facilityId: string;
            authzEpoch: string;
            capabilities: CapabilityMap;
        } } }>();
        mockApi.get.mockReturnValueOnce(pending.promise);
        mockFacility.currentFacilityId = 'facility-b';
        rerender();

        await waitFor(() => expect(result.current.facilityId).toBe('facility-b'));
        expect(result.current.can(CAPABILITY_KEYS.WORK_ORDERS_READ)).toBe(false);
        expect(result.current.hasAuthoritativeSnapshot).toBe(false);

        pending.resolve({ data: { data: {
            facilityId: 'facility-b', authzEpoch: 'epoch-a',
            capabilities: completeCapabilities({ [CAPABILITY_KEYS.WORK_ORDERS_READ]: false }),
        } } });
        await waitFor(() => expect(result.current.isLoading).toBe(false));
        expect(result.current.can(CAPABILITY_KEYS.WORK_ORDERS_READ)).toBe(false);
    });

    it('keeps global capabilities only in the explicit no-facility context', async () => {
        mockFacility.currentFacilityId = null;
        mockAuthApi.me.mockResolvedValueOnce({ data: {
            id: 'user-a',
            authzEpoch: 'epoch-a',
            capabilities: completeCapabilities({ [CAPABILITY_KEYS.WORK_ORDERS_READ]: true }),
        } });
        const { result } = renderHook(() => useCapabilities(null), { wrapper });
        await waitFor(() => expect(result.current.can(CAPABILITY_KEYS.WORK_ORDERS_READ)).toBe(true));
        expect(mockAuthApi.me).toHaveBeenCalledOnce();
        expect(result.current.can(CAPABILITY_KEYS.WORK_ORDERS_READ)).toBe(true);
    });
});
