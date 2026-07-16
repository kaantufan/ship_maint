import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { refreshClient } = vi.hoisted(() => ({
    refreshClient: {
        post: vi.fn(),
        get: vi.fn(),
    },
}));

vi.mock('axios', () => ({
    default: {
        create: vi.fn(() => refreshClient),
    },
}));

interface Deferred<T = void> {
    promise: Promise<T>;
    resolve: (value: T | PromiseLike<T>) => void;
    reject: (reason?: unknown) => void;
}

function deferred<T = void>(): Deferred<T> {
    let resolve!: Deferred<T>['resolve'];
    let reject!: Deferred<T>['reject'];
    const promise = new Promise<T>((resolvePromise, rejectPromise) => {
        resolve = resolvePromise;
        reject = rejectPromise;
    });
    return { promise, resolve, reject };
}

function installOriginLockManager() {
    let tail: Promise<void> = Promise.resolve();
    const request = vi.fn((
        name: string,
        optionsOrCallback: LockOptions | ((lock: Lock | null) => unknown),
        maybeCallback?: (lock: Lock | null) => unknown,
    ) => {
        const callback = typeof optionsOrCallback === 'function'
            ? optionsOrCallback
            : maybeCallback;
        if (!callback) throw new Error('Lock callback is required');

        const execution = tail.then(() => callback({ name, mode: 'exclusive' } as Lock));
        tail = execution.then(() => undefined, () => undefined);
        return execution;
    });
    const lockManager = {
        request,
        query: vi.fn(async () => ({ held: [], pending: [] })),
    } as unknown as LockManager;

    Object.defineProperty(navigator, 'locks', {
        configurable: true,
        value: lockManager,
    });
    return { lockManager, request };
}

function removeOriginLockManager() {
    Reflect.deleteProperty(navigator, 'locks');
}

async function loadTabContext() {
    vi.resetModules();
    const authStore = await import('../store/authStore');
    const sessionRefresh = await import('./sessionRefresh');
    const queryClient = await import('./queryClient');
    const facilityStore = await import('../store/facilityStore');
    const selectionStore = await import('../store/selectionStore');
    return { authStore, sessionRefresh, queryClient, facilityStore, selectionStore };
}

const userFixture = {
    id: 'user-1',
    email: 'user@neryth.test',
    name: 'User',
    role: 'ADMIN' as const,
    companyId: 'company-1',
    companyName: 'Old Company',
};

describe('session refresh coordination', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        localStorage.clear();
        removeOriginLockManager();
    });

    afterEach(() => {
        vi.useRealTimers();
        removeOriginLockManager();
        localStorage.clear();
        vi.resetModules();
    });

    it('serializes two isolated tab contexts through the origin lock and refreshes from the current cookie', async () => {
        const { request } = installOriginLockManager();
        const firstRequestMayFinish = deferred();
        let cookieGeneration = 0;
        let requestSequence = 0;
        let activeRequests = 0;
        let maxConcurrentRequests = 0;
        const observedCookieGenerations: number[] = [];
        const requestBodies: unknown[] = [];

        refreshClient.post.mockImplementation(async (_url: string, body: unknown) => {
            const sequence = ++requestSequence;
            requestBodies.push(body);
            observedCookieGenerations.push(cookieGeneration);
            activeRequests += 1;
            maxConcurrentRequests = Math.max(maxConcurrentRequests, activeRequests);
            try {
                if (sequence === 1) await firstRequestMayFinish.promise;
                cookieGeneration += 1;
                return {
                    data: { success: true, data: null },
                };
            } finally {
                activeRequests -= 1;
            }
        });
        refreshClient.get.mockResolvedValue({
            data: { data: { ...userFixture, company: { name: 'Current Company' } } },
        });

        const tabA = await loadTabContext();
        tabA.authStore.useAuthStore.getState().login(userFixture);
        const tabB = await loadTabContext();
        tabB.authStore.useAuthStore.getState().login(userFixture);

        const tabARefresh = tabA.sessionRefresh.refreshAndHydrateSession();
        const tabBRefresh = tabB.sessionRefresh.refreshAndHydrateSession();

        await vi.waitFor(() => expect(refreshClient.post).toHaveBeenCalled());
        await Promise.resolve();
        const callsBeforeFirstRotationFinished = refreshClient.post.mock.calls.length;
        firstRequestMayFinish.resolve();

        await expect(Promise.all([tabARefresh, tabBRefresh])).resolves.toEqual([
            undefined,
            undefined,
        ]);

        expect(callsBeforeFirstRotationFinished).toBe(1);
        expect(maxConcurrentRequests).toBe(1);
        expect(observedCookieGenerations).toEqual([0, 1]);
        expect(requestBodies).toEqual([{}, {}]);
        expect(request).toHaveBeenCalledTimes(2);
        expect(request.mock.calls.map(([name]) => name)).toEqual([
            'neryth-auth-refresh',
            'neryth-auth-refresh',
        ]);
        expect(tabA.authStore.useAuthStore.getState().user?.id).toBe('user-1');
        expect(tabB.authStore.useAuthStore.getState().user?.id).toBe('user-1');
    });

    it('hydrates the current user after a cookie-only refresh', async () => {
        installOriginLockManager();
        refreshClient.post.mockResolvedValue({
            data: { success: true, data: null },
        });
        refreshClient.get.mockResolvedValue({
            data: {
                data: {
                    ...userFixture,
                    role: 'MANAGER',
                    company: { name: 'Current Company', terminology: { facility: 'Vessel' } },
                },
            },
        });
        const tab = await loadTabContext();
        tab.authStore.useAuthStore.getState().login(userFixture);
        tab.queryClient.appQueryClient.setQueryData(['personnel'], {
            data: [{ email: 'admin-only@tenant.test' }],
        });
        tab.facilityStore.useFacilityStore.getState().setCurrentFacility({
            id: 'facility-1',
            name: 'Admin Facility',
            sector: 'MARITIME',
            isActive: true,
            isDeleted: false,
        });
        tab.selectionStore.useSelectionStore.getState().setSelectionMode(true);
        tab.selectionStore.useSelectionStore.getState().selectAll(['person-1']);

        await expect(tab.sessionRefresh.refreshAndHydrateSession()).resolves.toBeUndefined();

        expect(refreshClient.post).toHaveBeenCalledWith(
            '/auth/refresh',
            {},
            expect.objectContaining({ headers: expect.any(Object) }),
        );
        expect(refreshClient.get).toHaveBeenCalledWith('/auth/me');
        const state = tab.authStore.useAuthStore.getState();
        expect(state.user).toMatchObject({
            id: 'user-1',
            role: 'MANAGER',
            companyName: 'Current Company',
            terminology: { facility: 'Vessel' },
        });
        expect(tab.queryClient.appQueryClient.getQueryData(['personnel'])).toBeUndefined();
        expect(tab.facilityStore.useFacilityStore.getState().currentFacilityId).toBeNull();
        expect(tab.selectionStore.useSelectionStore.getState()).toMatchObject({
            selectedIds: [],
            isSelectionMode: false,
        });
    });

    it('keeps retrying a committed concurrent rotation until the delayed cookie arrives', async () => {
        vi.useFakeTimers();
        vi.spyOn(Math, 'random').mockReturnValue(0);
        installOriginLockManager();
        let attempts = 0;
        refreshClient.post.mockImplementation(async () => {
            attempts += 1;
            if (attempts <= 5) {
                throw {
                    response: {
                        status: 409,
                        data: { error: { code: 'REFRESH_ALREADY_ROTATED' } },
                    },
                };
            }
            return {
                data: { success: true, data: null },
            };
        });
        refreshClient.get.mockResolvedValue({
            data: { data: { ...userFixture, company: { name: 'Current Company' } } },
        });
        const tab = await loadTabContext();
        tab.authStore.useAuthStore.getState().login(userFixture);

        const refresh = tab.sessionRefresh.refreshAndHydrateSession();
        await vi.advanceTimersByTimeAsync(1_551);

        await expect(refresh).resolves.toBeUndefined();
        expect(refreshClient.post).toHaveBeenCalledTimes(6);
        expect(tab.authStore.useAuthStore.getState()).toMatchObject({
            isAuthenticated: true,
            user: { id: 'user-1' },
        });
    });

    it('stops inside the server grace window without clearing the existing session', async () => {
        vi.useFakeTimers();
        vi.spyOn(Math, 'random').mockReturnValue(0);
        installOriginLockManager();
        const rotationConflict = {
            response: {
                status: 409,
                data: { error: { code: 'REFRESH_ALREADY_ROTATED' } },
            },
        };
        refreshClient.post.mockRejectedValue(rotationConflict);
        const tab = await loadTabContext();
        tab.authStore.useAuthStore.getState().login(userFixture);

        const observed = tab.sessionRefresh.refreshAndHydrateSession()
            .catch((error: unknown) => error);
        await vi.advanceTimersByTimeAsync(31_000);

        await expect(observed).resolves.toBeInstanceOf(
            tab.sessionRefresh.ConcurrentRotationPendingError,
        );
        expect(tab.authStore.useAuthStore.getState()).toMatchObject({
            isAuthenticated: true,
            user: { id: 'user-1' },
        });
        expect(refreshClient.get).not.toHaveBeenCalled();
    });

    it('publishes the refreshed /me principal in one atomic store transition', async () => {
        installOriginLockManager();
        const meMayFinish = deferred<{
            data: {
                data: Omit<typeof userFixture, 'role'> & {
                    role: 'MANAGER';
                    company: { name: string };
                };
            };
        }>();
        refreshClient.post.mockResolvedValue({
            data: { success: true, data: null },
        });
        refreshClient.get.mockImplementation(() => meMayFinish.promise);
        const tab = await loadTabContext();
        tab.authStore.useAuthStore.getState().login(userFixture);

        const refresh = tab.sessionRefresh.refreshAndHydrateSession();
        await vi.waitFor(() => expect(refreshClient.get).toHaveBeenCalledTimes(1));

        expect(tab.authStore.useAuthStore.getState()).toMatchObject({
            user: { role: 'ADMIN' },
        });

        meMayFinish.resolve({
            data: {
                data: {
                    ...userFixture,
                    role: 'MANAGER',
                    company: { name: 'Current Company' },
                },
            },
        });
        await expect(refresh).resolves.toBeUndefined();
        expect(tab.authStore.useAuthStore.getState()).toMatchObject({
            user: { role: 'MANAGER', companyName: 'Current Company' },
        });
    });

    it('does not let a late refresh overwrite a newer same-tab login', async () => {
        installOriginLockManager();
        const meMayFinish = deferred<{
            data: { data: typeof userFixture & { company: { name: string } } };
        }>();
        refreshClient.post.mockResolvedValue({
            data: { success: true, data: null },
        });
        refreshClient.get.mockImplementation(() => meMayFinish.promise);
        const tab = await loadTabContext();
        tab.authStore.useAuthStore.getState().login(userFixture);

        const observedRefresh = tab.sessionRefresh.refreshAndHydrateSession()
            .catch((error: unknown) => error);
        await vi.waitFor(() => expect(refreshClient.get).toHaveBeenCalledTimes(1));

        const replacementUser = {
            ...userFixture,
            id: 'user-2',
            email: 'replacement@neryth.test',
            companyId: 'company-2',
            companyName: 'Replacement Company',
        };
        tab.authStore.useAuthStore.getState().login(replacementUser,
        );
        meMayFinish.resolve({
            data: {
                data: {
                    ...userFixture,
                    company: { name: 'Stale Company' },
                },
            },
        });

        const error = await observedRefresh;
        expect(error).toBeInstanceOf(tab.sessionRefresh.SessionSupersededError);
        expect(tab.authStore.useAuthStore.getState()).toMatchObject({
            user: { id: 'user-2', companyId: 'company-2' },
            isAuthenticated: true,
        });
    });

    it('logs out on refresh failure and releases the coordinator for a later retry', async () => {
        installOriginLockManager();
        refreshClient.post
            .mockRejectedValueOnce(new Error('refresh rejected'))
            .mockResolvedValueOnce({
                data: { success: true, data: null },
            });
        refreshClient.get.mockResolvedValue({
            data: { data: { ...userFixture, company: { name: 'Recovered Company' } } },
        });
        const tab = await loadTabContext();
        tab.authStore.useAuthStore.getState().login(userFixture);

        await expect(tab.sessionRefresh.refreshAndHydrateSession()).rejects.toThrow('refresh rejected');
        expect(tab.authStore.useAuthStore.getState()).toMatchObject({
            user: null,
            isAuthenticated: false,
        });

        tab.authStore.useAuthStore.getState().login(userFixture);
        await expect(tab.sessionRefresh.refreshAndHydrateSession()).resolves.toBeUndefined();
        expect(refreshClient.post).toHaveBeenCalledTimes(2);
    });

    it('keeps module-local singleflight as the fallback when Web Locks is unavailable', async () => {
        removeOriginLockManager();
        const requestMayFinish = deferred();
        refreshClient.post.mockImplementation(async () => {
            await requestMayFinish.promise;
            return {
                data: { success: true, data: null },
            };
        });
        refreshClient.get.mockResolvedValue({
            data: { data: { ...userFixture, company: { name: 'Fallback Company' } } },
        });
        const tab = await loadTabContext();
        tab.authStore.useAuthStore.getState().login(userFixture);

        const first = tab.sessionRefresh.refreshAndHydrateSession();
        const second = tab.sessionRefresh.refreshAndHydrateSession();
        expect(second).toBe(first);
        await vi.waitFor(() => expect(refreshClient.post).toHaveBeenCalledTimes(1));
        requestMayFinish.resolve();

        await expect(Promise.all([first, second])).resolves.toEqual([
            undefined,
            undefined,
        ]);
        expect(refreshClient.post).toHaveBeenCalledTimes(1);
    });

    it('serializes two real tab modules with a fenced lease when Web Locks is unavailable', async () => {
        removeOriginLockManager();
        const firstRequestMayFinish = deferred();
        let requestSequence = 0;
        let activeRequests = 0;
        let maxConcurrentRequests = 0;
        const observedCookieGenerations: number[] = [];
        let cookieGeneration = 0;

        refreshClient.post.mockImplementation(async () => {
            const sequence = ++requestSequence;
            observedCookieGenerations.push(cookieGeneration);
            activeRequests += 1;
            maxConcurrentRequests = Math.max(maxConcurrentRequests, activeRequests);
            try {
                if (sequence === 1) await firstRequestMayFinish.promise;
                cookieGeneration += 1;
                return {
                    data: { success: true, data: null },
                };
            } finally {
                activeRequests -= 1;
            }
        });
        refreshClient.get.mockResolvedValue({
            data: { data: { ...userFixture, company: { name: 'Lease Company' } } },
        });

        const tabA = await loadTabContext();
        tabA.authStore.useAuthStore.getState().login(userFixture);
        const tabB = await loadTabContext();
        tabB.authStore.useAuthStore.getState().login(userFixture);

        const first = tabA.sessionRefresh.refreshAndHydrateSession();
        const second = tabB.sessionRefresh.refreshAndHydrateSession();
        await vi.waitFor(() => expect(refreshClient.post).toHaveBeenCalledTimes(1));
        await new Promise((resolve) => window.setTimeout(resolve, 75));
        expect(refreshClient.post).toHaveBeenCalledTimes(1);
        firstRequestMayFinish.resolve();

        await expect(Promise.all([first, second])).resolves.toEqual([
            undefined,
            undefined,
        ]);
        expect(maxConcurrentRequests).toBe(1);
        expect(observedCookieGenerations).toEqual([0, 1]);
        expect(tabA.authStore.useAuthStore.getState().user?.id).toBe('user-1');
        expect(tabB.authStore.useAuthStore.getState().user?.id).toBe('user-1');
        expect(localStorage.getItem('neryth-auth-refresh-lease')).toBeNull();
    });
});
