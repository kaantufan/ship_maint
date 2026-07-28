import React from 'react';
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { CAPABILITY_KEYS, type CapabilityMap } from '../config/capabilityRegistry';

const { mockApi, mockAuthApi, mockAuth, mockFacility, mockNetwork } = vi.hoisted(() => ({
    mockApi: { get: vi.fn() },
    mockAuthApi: { me: vi.fn() },
    mockAuth: { user: null as any },
    mockFacility: { currentFacilityId: null as string | null },
    mockNetwork: { isOnline: true, onlineGeneration: 0 },
}));

vi.mock('../services/client', () => ({ default: mockApi }));
vi.mock('../services/api', () => ({ authAPI: mockAuthApi }));
vi.mock('../store/authStore', () => ({
    useAuthStore: <T,>(selector: (state: typeof mockAuth) => T): T => selector(mockAuth),
}));
vi.mock('../store/facilityStore', () => ({
    useFacilityStore: <T,>(selector: (state: typeof mockFacility) => T): T => selector(mockFacility),
}));
vi.mock('../store/networkStore', () => ({
    useNetworkStore: Object.assign(
        <T,>(selector: (state: typeof mockNetwork) => T): T => selector(mockNetwork),
        { getState: () => mockNetwork },
    ),
}));

import { useCapabilities } from './useCapabilities';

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
            authzEpoch: 'epoch-a',
            capabilities: { [CAPABILITY_KEYS.WORK_ORDERS_READ]: true },
        };
        mockFacility.currentFacilityId = 'facility-a';
        mockNetwork.isOnline = true;
        mockNetwork.onlineGeneration = 0;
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

        expect(mockApi.get).toHaveBeenCalledWith('/facilities/facility-a/features');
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
        const queryKey = ['facility-features', 'facility-a', 'user-a', 'epoch-a', 0];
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
            queryKey: ['facility-features', 'facility-a', 'user-a', 'epoch-a', 0],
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
                mockAuth.user = { ...mockAuth.user, id: 'user-b' };
            },
        },
        {
            name: 'authorization epoch change',
            changeIdentity: () => {
                mockAuth.user = { ...mockAuth.user, authzEpoch: 'epoch-b' };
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
            ['facility-features', 'facility-a', 'user-a', 'epoch-a', 0],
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
                mockAuth.user = { ...mockAuth.user, id: 'user-b' };
            },
        },
        {
            name: 'authorization epoch change',
            changeIdentity: () => {
                mockAuth.user = { ...mockAuth.user, authzEpoch: 'epoch-b' };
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
