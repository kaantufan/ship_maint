import React from 'react';
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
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
vi.mock('../services/api', () => ({
    authAPI: {
        me: async (...args: unknown[]) => {
            const response = await mockAuthApi.me(...args);
            if (!response?.data) return response;
            return {
                ...response,
                data: {
                    email: 'user-a@neryth.test',
                    name: 'User A',
                    role: 'ADMIN',
                    companyId: 'company-a',
                    companyName: 'Company A',
                    facilityAssignments: [],
                    partAssignments: [],
                    ...response.data,
                },
            };
        },
    },
}));
vi.mock('../store/authStore', () => ({
    isAuthoritativeAuthorizationPrincipal: (user: {
        authzEpoch?: unknown;
        capabilities?: unknown;
        facilityAssignments?: unknown;
        partAssignments?: unknown;
    }) => (
        typeof user.authzEpoch === 'string'
        && Boolean(user.capabilities)
        && Array.isArray(user.facilityAssignments)
        && Array.isArray(user.partAssignments)
    ),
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
    capabilitySnapshotKey,
    getCapabilitySnapshotBoundaryToken,
    invalidateCapabilitySnapshotBoundary,
    MAX_CAPABILITY_SNAPSHOTS_PER_IDENTITY_GENERATION,
    recordCapabilitySnapshot,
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

const EXPECTED_CAPABILITY_QUERY_GC_TIME_MS = 5 * 60 * 1000;

function capabilitySnapshotIdentity(facilityId: string | null) {
    return {
        companyId: 'company-a',
        actorId: 'user-a',
        authzEpoch: 'epoch-a',
        sessionEpoch: 0,
        facilityId,
        onlineGeneration: 0,
    };
}

function seedSelectionRaceSnapshots(
    currentSelectedFacilityId: string,
    staleSelectedFacilityId: string,
): void {
    const boundaryToken = getCapabilitySnapshotBoundaryToken();
    const facilityIds = [
        currentSelectedFacilityId,
        staleSelectedFacilityId,
        ...Array.from({ length: 14 }, (_, index) => `facility-filler-${index}`),
    ];
    for (const facilityId of facilityIds) {
        expect(recordCapabilitySnapshot(
            capabilitySnapshotIdentity(facilityId),
            completeCapabilities({ [CAPABILITY_KEYS.WORK_ORDERS_READ]: true }),
            boundaryToken,
        )).toBe(true);
    }
    expect(Object.keys(useCapabilitySnapshotStore.getState().snapshots)).toHaveLength(
        MAX_CAPABILITY_SNAPSHOTS_PER_IDENTITY_GENERATION,
    );
}

function expectCurrentSelectionProtectedAfterDelayedRecord(
    currentSelectedFacilityId: string,
    staleSelectedFacilityId: string,
    delayedFacilityId: string | null,
): void {
    const snapshots = useCapabilitySnapshotStore.getState().snapshots;
    expect(Object.keys(snapshots)).toHaveLength(
        MAX_CAPABILITY_SNAPSHOTS_PER_IDENTITY_GENERATION,
    );
    expect(snapshots[capabilitySnapshotKey(
        capabilitySnapshotIdentity(currentSelectedFacilityId),
    )]).toBeDefined();
    expect(snapshots[capabilitySnapshotKey(
        capabilitySnapshotIdentity(staleSelectedFacilityId),
    )]).toBeUndefined();
    expect(snapshots[capabilitySnapshotKey(
        capabilitySnapshotIdentity(delayedFacilityId),
    )]).toBeDefined();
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

    it('protects the current selection when a delayed explicit facility response reaches eviction', async () => {
        const client = new QueryClient({
            defaultOptions: { queries: { retry: false, gcTime: 0 } },
        });
        const delayedFacilityId = 'facility-delayed';
        const staleSelectedFacilityId = 'facility-a';
        const currentSelectedFacilityId = 'facility-current';
        const delayed = deferred<{ data: { data: {
            facilityId: string;
            authzEpoch: string;
            capabilities: CapabilityMap;
        } } }>();
        mockApi.get.mockReturnValueOnce(delayed.promise);
        const hook = renderHook(() => useCapabilities(delayedFacilityId), {
            wrapper: createWrapper(client),
        });
        await waitFor(() => expect(client.isFetching()).toBe(1));
        seedSelectionRaceSnapshots(currentSelectedFacilityId, staleSelectedFacilityId);

        mockFacility.currentFacilityId = currentSelectedFacilityId;
        hook.rerender();
        delayed.resolve({ data: { data: {
            facilityId: delayedFacilityId,
            authzEpoch: 'epoch-a',
            capabilities: completeCapabilities({ [CAPABILITY_KEYS.WORK_ORDERS_READ]: true }),
        } } });

        await waitFor(() => expect(client.isFetching()).toBe(0));
        expectCurrentSelectionProtectedAfterDelayedRecord(
            currentSelectedFacilityId,
            staleSelectedFacilityId,
            delayedFacilityId,
        );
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

    it('protects the current selection when a delayed global response reaches eviction', async () => {
        const client = new QueryClient({
            defaultOptions: { queries: { retry: false, gcTime: 0 } },
        });
        const staleSelectedFacilityId = 'facility-a';
        const currentSelectedFacilityId = 'facility-current';
        const delayed = deferred<{ data: {
            id: string;
            authzEpoch: string;
            capabilities: CapabilityMap;
        } }>();
        mockAuthApi.me.mockReturnValueOnce(delayed.promise);
        const hook = renderHook(() => useCapabilities(null), {
            wrapper: createWrapper(client),
        });
        await waitFor(() => expect(client.isFetching()).toBe(1));
        seedSelectionRaceSnapshots(currentSelectedFacilityId, staleSelectedFacilityId);

        mockFacility.currentFacilityId = currentSelectedFacilityId;
        hook.rerender();
        delayed.resolve({ data: {
            id: 'user-a',
            authzEpoch: 'epoch-a',
            capabilities: completeCapabilities({ [CAPABILITY_KEYS.FACILITIES_READ]: true }),
        } });

        await waitFor(() => expect(client.isFetching()).toBe(0));
        expectCurrentSelectionProtectedAfterDelayedRecord(
            currentSelectedFacilityId,
            staleSelectedFacilityId,
            null,
        );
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

    it('collects inactive facility capability queries after a finite window and keeps the active query', async () => {
        vi.useFakeTimers();
        const client = new QueryClient({
            defaultOptions: { queries: { retry: false } },
        });
        mockApi.get.mockImplementation(async (url: string) => {
            const facilityId = url.split('/')[2];
            return { data: { data: {
                facilityId,
                authzEpoch: 'epoch-a',
                capabilities: completeCapabilities({
                    [CAPABILITY_KEYS.WORK_ORDERS_READ]: true,
                }),
            } } };
        });

        try {
            mockFacility.currentFacilityId = 'facility-0';
            const hook = renderHook(
                ({ facilityId }: { facilityId: string }) => useCapabilities(facilityId),
                {
                    initialProps: { facilityId: 'facility-0' },
                    wrapper: createWrapper(client),
                },
            );
            for (let index = 0; index <= MAX_CAPABILITY_SNAPSHOTS_PER_IDENTITY_GENERATION; index += 1) {
                const facilityId = `facility-${index}`;
                if (index > 0) {
                    mockFacility.currentFacilityId = facilityId;
                    hook.rerender({ facilityId });
                }
                await act(async () => {
                    await vi.advanceTimersByTimeAsync(0);
                });
                expect(client.getQueryState([
                    'facility-features',
                    facilityId,
                    'user-a',
                    'epoch-a',
                    0,
                    0,
                ])?.status).toBe('success');
            }

            const capabilityQueries = () => client.getQueryCache().getAll()
                .filter((query) => query.queryKey[0] === 'facility-features');
            expect(capabilityQueries()).toHaveLength(
                MAX_CAPABILITY_SNAPSHOTS_PER_IDENTITY_GENERATION + 1,
            );

            await act(async () => {
                await vi.advanceTimersByTimeAsync(EXPECTED_CAPABILITY_QUERY_GC_TIME_MS - 1);
            });
            expect(capabilityQueries()).toHaveLength(
                MAX_CAPABILITY_SNAPSHOTS_PER_IDENTITY_GENERATION + 1,
            );

            await act(async () => {
                await vi.advanceTimersByTimeAsync(1);
            });
            expect(capabilityQueries().map((query) => query.queryKey[1])).toEqual([
                `facility-${MAX_CAPABILITY_SNAPSHOTS_PER_IDENTITY_GENERATION}`,
            ]);

            hook.unmount();
            await act(async () => {
                await vi.advanceTimersByTimeAsync(EXPECTED_CAPABILITY_QUERY_GC_TIME_MS);
            });
            expect(capabilityQueries()).toHaveLength(0);
        } finally {
            client.clear();
            vi.useRealTimers();
        }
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
            .filter((key) => key[0] === 'facility-features' || key[0] === 'auth-principal');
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
