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
    const realLocation = window.location;

    beforeEach(() => {
        vi.clearAllMocks();
        // Ending a signed-in session sends the browser to the login page.
        Object.defineProperty(window, 'location', {
            value: { pathname: '/work-orders/wo-1', search: '', hash: '', href: 'http://localhost/work-orders/wo-1' },
            configurable: true,
            writable: true,
        });
        localStorage.clear();
        document.cookie = 'csrf-token=unit-csrf-token; Path=/';
        removeOriginLockManager();
    });

    afterEach(() => {
        vi.useRealTimers();
        Object.defineProperty(window, 'location', { value: realLocation, configurable: true, writable: true });
        Object.defineProperty(navigator, 'onLine', { value: true, configurable: true });
        removeOriginLockManager();
        localStorage.clear();
        document.cookie = 'csrf-token=; Max-Age=0; Path=/';
        vi.resetModules();
    });

    it('bootstraps the CSRF cookie before rotating a cookie-only session', async () => {
        installOriginLockManager();
        document.cookie = 'csrf-token=; Max-Age=0; Path=/';
        refreshClient.get.mockImplementation(async (url: string) => {
            if (url === '/csrf-token') {
                document.cookie = 'csrf-token=issued-csrf-token; Path=/';
                return { data: { success: true } };
            }
            return {
                data: { data: { ...userFixture, company: { name: 'Current Company' } } },
            };
        });
        refreshClient.post.mockResolvedValue({
            data: { data: { accessToken: 'new-access' } },
        });
        const tab = await loadTabContext();
        tab.authStore.useAuthStore.getState().login('old-access', 'old-refresh', userFixture);

        await expect(tab.sessionRefresh.refreshAndHydrateSession()).resolves.toBe('new-access');

        expect(refreshClient.get.mock.calls[0]).toEqual(['/csrf-token']);
        expect(refreshClient.post).toHaveBeenCalledWith('/auth/refresh', {}, {
            headers: { 'X-CSRF-Token': 'issued-csrf-token' },
        });
    });

    it('rebuilds an absent client identity only from refresh and profile authority', async () => {
        installOriginLockManager();
        refreshClient.post.mockResolvedValue({
            data: { data: { accessToken: 'cookie-bootstrap-access' } },
        });
        refreshClient.get.mockResolvedValue({
            data: {
                data: {
                    ...userFixture,
                    company: { name: 'Recovered Company' },
                },
            },
        });
        const tab = await loadTabContext();

        expect(tab.authStore.useAuthStore.getState()).toMatchObject({
            isAuthenticated: false,
            token: null,
            user: null,
        });

        await expect(tab.sessionRefresh.bootstrapSessionFromCookies())
            .resolves.toBe('cookie-bootstrap-access');

        expect(tab.authStore.useAuthStore.getState()).toMatchObject({
            isAuthenticated: true,
            token: 'cookie-bootstrap-access',
            refreshToken: null,
            user: {
                id: 'user-1',
                companyId: 'company-1',
                companyName: 'Recovered Company',
            },
        });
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
                    data: {
                        data: {
                            accessToken: `access-${sequence}`,
                        },
                    },
                };
            } finally {
                activeRequests -= 1;
            }
        });
        refreshClient.get.mockResolvedValue({
            data: { data: { ...userFixture, company: { name: 'Current Company' } } },
        });

        const tabA = await loadTabContext();
        tabA.authStore.useAuthStore.getState().login('old-access-a', 'stale-refresh-a', userFixture);
        const tabB = await loadTabContext();
        tabB.authStore.useAuthStore.getState().login('old-access-b', 'stale-refresh-b', userFixture);

        const tabARefresh = tabA.sessionRefresh.refreshAndHydrateSession();
        const tabBRefresh = tabB.sessionRefresh.refreshAndHydrateSession();

        await vi.waitFor(() => expect(refreshClient.post).toHaveBeenCalled());
        await Promise.resolve();
        const callsBeforeFirstRotationFinished = refreshClient.post.mock.calls.length;
        firstRequestMayFinish.resolve();

        await expect(Promise.all([tabARefresh, tabBRefresh])).resolves.toEqual([
            'access-1',
            'access-2',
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
        expect(tabA.authStore.useAuthStore.getState()).toMatchObject({
            token: 'access-1',
            refreshToken: null,
        });
        expect(tabB.authStore.useAuthStore.getState()).toMatchObject({
            token: 'access-2',
            refreshToken: null,
        });
        // Two answered refreshes leave no "outcome unknown" record behind.
        expect(localStorage.getItem('neryth-auth-refresh-outcome-unknown')).toBeNull();
    });

    it('hydrates the access token and current user from a cookie-only refresh response', async () => {
        installOriginLockManager();
        refreshClient.post.mockResolvedValue({
            data: { data: { accessToken: 'new-access' } },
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
        tab.authStore.useAuthStore.getState().login('old-access', 'stale-refresh', userFixture);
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

        await expect(tab.sessionRefresh.refreshAndHydrateSession()).resolves.toBe('new-access');

        expect(refreshClient.post).toHaveBeenCalledWith(
            '/auth/refresh',
            {},
            expect.objectContaining({ headers: expect.any(Object) }),
        );
        expect(refreshClient.get).toHaveBeenCalledWith('/auth/me', {
            headers: { Authorization: 'Bearer new-access' },
        });
        const state = tab.authStore.useAuthStore.getState();
        expect(state.token).toBe('new-access');
        expect(state.refreshToken).toBeNull();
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
                data: { data: { accessToken: 'winner-access' } },
            };
        });
        refreshClient.get.mockResolvedValue({
            data: { data: { ...userFixture, company: { name: 'Current Company' } } },
        });
        const tab = await loadTabContext();
        tab.authStore.useAuthStore.getState().login('old-access', 'old-refresh', userFixture);

        const refresh = tab.sessionRefresh.refreshAndHydrateSession();
        await vi.advanceTimersByTimeAsync(1_551);

        await expect(refresh).resolves.toBe('winner-access');
        expect(refreshClient.post).toHaveBeenCalledTimes(6);
        expect(tab.authStore.useAuthStore.getState()).toMatchObject({
            token: 'winner-access',
            refreshToken: null,
        });
    });

    it('ends the session with the notice and drops the cookie when a rotation stays pending inside the grace window', async () => {
        vi.useFakeTimers();
        vi.spyOn(Math, 'random').mockReturnValue(0);
        installOriginLockManager();
        const rotationConflict = {
            response: {
                status: 409,
                data: { error: { code: 'REFRESH_ALREADY_ROTATED' } },
            },
        };
        refreshClient.post.mockImplementation(async (url: string) => {
            if (url === '/auth/logout') return { data: { success: true } };
            throw rotationConflict;
        });
        const tab = await loadTabContext();
        tab.authStore.useAuthStore.getState().login('existing-access', 'existing-refresh', userFixture);

        const observed = tab.sessionRefresh.refreshAndHydrateSession()
            .catch((error: unknown) => error);
        await vi.advanceTimersByTimeAsync(31_000);

        await expect(observed).resolves.toBeInstanceOf(
            tab.sessionRefresh.ConcurrentRotationPendingError,
        );
        // Logout revokes this browser's token chain and clears the cookie, so it never reaches the stolen-token check.
        expect(refreshClient.post.mock.calls[refreshClient.post.mock.calls.length - 1]?.[0]).toBe('/auth/logout');
        expect(tab.authStore.useAuthStore.getState()).toMatchObject({ isAuthenticated: false, token: null, user: null });
        expect(window.location.href).toBe('/login?reason=expired&next=%2Fwork-orders%2Fwo-1');
        expect(refreshClient.get).not.toHaveBeenCalled();
    });

    it('publishes the refreshed tokens and /me principal in one atomic store transition', async () => {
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
            data: { data: { accessToken: 'new-access' } },
        });
        refreshClient.get.mockImplementation(() => meMayFinish.promise);
        const tab = await loadTabContext();
        tab.authStore.useAuthStore.getState().login('old-access', 'old-refresh', userFixture);

        const refresh = tab.sessionRefresh.refreshAndHydrateSession();
        await vi.waitFor(() => expect(refreshClient.get).toHaveBeenCalledTimes(1));

        expect(tab.authStore.useAuthStore.getState()).toMatchObject({
            token: 'old-access',
            refreshToken: null,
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
        await expect(refresh).resolves.toBe('new-access');
        expect(tab.authStore.useAuthStore.getState()).toMatchObject({
            token: 'new-access',
            refreshToken: null,
            user: { role: 'MANAGER', companyName: 'Current Company' },
        });
    });

    it('does not let a late refresh overwrite a newer same-tab login', async () => {
        installOriginLockManager();
        const meMayFinish = deferred<{
            data: { data: typeof userFixture & { company: { name: string } } };
        }>();
        refreshClient.post.mockResolvedValue({
            data: { data: { accessToken: 'stale-access' } },
        });
        refreshClient.get.mockImplementation(() => meMayFinish.promise);
        const tab = await loadTabContext();
        tab.authStore.useAuthStore.getState().login('old-access', 'old-refresh', userFixture);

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
        tab.authStore.useAuthStore.getState().login(
            'replacement-access',
            'replacement-refresh',
            replacementUser,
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
            token: 'replacement-access',
            refreshToken: null,
            user: { id: 'user-2', companyId: 'company-2' },
            isAuthenticated: true,
        });
    });

    it('logs out when the server refuses the refresh and releases the coordinator for a later retry', async () => {
        installOriginLockManager();
        refreshClient.post
            .mockRejectedValueOnce(Object.assign(new Error('refresh rejected'), { response: { status: 401 } }))
            .mockResolvedValueOnce({
                data: { data: { accessToken: 'recovered-access' } },
            });
        refreshClient.get.mockResolvedValue({
            data: { data: { ...userFixture, company: { name: 'Recovered Company' } } },
        });
        const tab = await loadTabContext();
        tab.authStore.useAuthStore.getState().login('old-access', 'old-refresh', userFixture);

        await expect(tab.sessionRefresh.refreshAndHydrateSession()).rejects.toThrow('refresh rejected');
        expect(tab.authStore.useAuthStore.getState()).toMatchObject({
            token: null,
            refreshToken: null,
            user: null,
            isAuthenticated: false,
        });

        tab.authStore.useAuthStore.getState().login('retry-access', 'retry-refresh', userFixture);
        await expect(tab.sessionRefresh.refreshAndHydrateSession()).resolves.toBe('recovered-access');
        expect(refreshClient.post).toHaveBeenCalledTimes(2);
    });

    it.each([
        ['a lost connection', Object.assign(new Error('Network Error'), { code: 'ERR_NETWORK' })],
        ['a timeout', Object.assign(new Error('timeout of 30000ms exceeded'), { code: 'ECONNABORTED' })],
        ['a server error', Object.assign(new Error('Request failed with status code 503'), { response: { status: 503 } })],
    ])('keeps the session when the refresh fails with %s', async (_label, failure) => {
        installOriginLockManager();
        refreshClient.post.mockRejectedValueOnce(failure);
        const tab = await loadTabContext();
        tab.authStore.useAuthStore.getState().login('old-access', 'old-refresh', userFixture);

        await expect(tab.sessionRefresh.refreshAndHydrateSession()).rejects.toBe(failure);
        expect(tab.authStore.useAuthStore.getState()).toMatchObject({
            token: 'old-access',
            user: { id: 'user-1' },
            isAuthenticated: true,
        });
        tab.sessionRefresh._resetSessionRefreshForTesting();
    });

    describe('after a refresh that got no answer (the server may have replaced the cookie)', () => {
        const timeout = () => Object.assign(new Error('timeout of 20000ms exceeded'), { code: 'ECONNABORTED' });
        const rotationConflict = { response: { status: 409, data: { error: { code: 'REFRESH_ALREADY_ROTATED' } } } };
        /** Records when each /auth/refresh and /auth/logout was sent; the first refresh times out after 20 s. */
        const answer = (later: (url: string) => Promise<unknown>) => {
            const sent: Array<{ url: string; at: number }> = [];
            let first = true;
            refreshClient.post.mockImplementation((url: string) => {
                sent.push({ url, at: Date.now() });
                if (url === '/auth/refresh' && first) {
                    first = false;
                    return new Promise((_resolve, reject) => window.setTimeout(() => reject(timeout()), 20_000));
                }
                return later(url);
            });
            return sent;
        };
        const start = async () => {
            vi.useFakeTimers();
            vi.spyOn(Math, 'random').mockReturnValue(0);
            installOriginLockManager();
            refreshClient.get.mockResolvedValue({ data: { data: { ...userFixture, company: { name: 'Company' } } } });
            const tab = await loadTabContext();
            tab.authStore.useAuthStore.getState().login('old-access', 'old-refresh', userFixture);
            const startedAt = Date.now();
            const first = tab.sessionRefresh.refreshAndHydrateSession().catch((error: unknown) => error);
            await vi.advanceTimersByTimeAsync(20_000);
            await expect(first).resolves.toMatchObject({ code: 'ECONNABORTED' });
            return { tab, startedAt };
        };

        it('the request never rotated the cookie: asks once more and the session goes on unnoticed', async () => {
            const sent = answer(async () => ({ data: { data: { accessToken: 'new-access' } } }));
            const { tab } = await start();
            expect(tab.authStore.useAuthStore.getState()).toMatchObject({ isAuthenticated: true, token: 'old-access' });

            await vi.advanceTimersByTimeAsync(2_000);

            expect(sent.map((call) => call.url)).toEqual(['/auth/refresh', '/auth/refresh']);
            expect(tab.authStore.useAuthStore.getState()).toMatchObject({ isAuthenticated: true, token: 'new-access' });
            expect(window.location.href).toBe('http://localhost/work-orders/wo-1');
        });

        it('the answer was lost after the server rotated: ends the session with the notice inside the grace window', async () => {
            const sent = answer(async (url) => {
                if (url === '/auth/logout') return { data: { success: true } };
                throw rotationConflict;
            });
            const { tab, startedAt } = await start();

            await vi.advanceTimersByTimeAsync(15_000);

            const refreshes = sent.filter((call) => call.url === '/auth/refresh');
            expect(refreshes.length).toBeGreaterThan(2);
            // The server forgives the old cookie for 45 s; nothing is sent to /auth/refresh 30 s after the lost one.
            expect(Math.max(...refreshes.map((call) => call.at)) - startedAt).toBeLessThan(30_000);
            expect(sent[sent.length - 1]?.url).toBe('/auth/logout');
            expect(tab.authStore.useAuthStore.getState()).toMatchObject({ isAuthenticated: false, token: null });
            expect(window.location.href).toBe('/login?reason=expired&next=%2Fwork-orders%2Fwo-1');
        });

        it('asks once more only: a second unanswered refresh is not followed up again', async () => {
            const sent = answer(async () => { throw timeout(); });
            const { tab } = await start();

            await vi.advanceTimersByTimeAsync(60_000);

            expect(sent.map((call) => call.url)).toEqual(['/auth/refresh', '/auth/refresh']);
            expect(tab.authStore.useAuthStore.getState()).toMatchObject({ isAuthenticated: true, token: 'old-access' });
        });

        it.each([
            ['the logout is answered', async () => ({ data: { success: true } }), false],
            ['the link is still down', async () => { throw timeout(); }, true],
        ])('too late to ask, the next refresh never sends the cookie and drops it instead: %s', async (_label, logout, keepsSession) => {
            Object.defineProperty(navigator, 'onLine', { value: false, configurable: true });
            const sent = answer(async (url) => (url === '/auth/logout' ? logout() : { data: { data: { accessToken: 'never' } } }));
            const { tab } = await start();
            await vi.advanceTimersByTimeAsync(15_000);
            expect(sent.map((call) => call.url)).toEqual(['/auth/refresh']);

            Object.defineProperty(navigator, 'onLine', { value: true, configurable: true });
            await tab.sessionRefresh.refreshAndHydrateSession().catch(() => undefined);

            expect(sent.map((call) => call.url)).toEqual(['/auth/refresh', '/auth/logout']);
            expect(tab.authStore.useAuthStore.getState().isAuthenticated).toBe(keepsSession);
            expect(window.location.href).toBe(keepsSession
                ? 'http://localhost/work-orders/wo-1'
                : '/login?reason=expired&next=%2Fwork-orders%2Fwo-1');
        });

        it.each([
            ['the start comes after the server\'s 45 s: it drops the cookie through logout, never /auth/refresh', 45_000, ['/auth/refresh', '/auth/logout'], false],
            ['the start comes inside the window: it asks once and goes on', 10_000, ['/auth/refresh', '/auth/refresh'], true],
        ])('a tab closed while its refresh was on the way leaves the record; %s', async (_label, later, urls, signedIn) => {
            vi.useFakeTimers();
            installOriginLockManager();
            const sent: string[] = [];
            refreshClient.post.mockImplementation((url: string) => {
                sent.push(url);
                return new Promise(() => undefined); // The tab is gone before any answer.
            });
            const closing = await loadTabContext();
            closing.authStore.useAuthStore.getState().login('old-access', 'old-refresh', userFixture);
            const remembered = localStorage.getItem('auth-storage');
            void closing.sessionRefresh.refreshAndHydrateSession();
            await vi.advanceTimersByTimeAsync(0);
            expect(sent).toEqual(['/auth/refresh']);
            expect(localStorage.getItem('neryth-auth-refresh-outcome-unknown')).not.toBeNull();

            // Next start: the remembered identity is back, without a token; the closed tab's lock went with it.
            await vi.advanceTimersByTimeAsync(later);
            installOriginLockManager();
            refreshClient.post.mockImplementation(async (url: string) => {
                sent.push(url);
                return url === '/auth/logout' ? { data: { success: true } } : { data: { data: { accessToken: 'new-access' } } };
            });
            refreshClient.get.mockResolvedValue({ data: { data: { ...userFixture, company: { name: 'Company' } } } });
            // Tabs left over from earlier tests react to sign-in broadcasts; restore this browser's own snapshot.
            localStorage.setItem('auth-storage', remembered ?? '');
            const next = await loadTabContext();
            expect(next.authStore.useAuthStore.getState()).toMatchObject({ isAuthenticated: true, token: null });
            await next.sessionRefresh.refreshAndHydrateSession().catch(() => undefined);

            expect(sent).toEqual(urls);
            expect(next.authStore.useAuthStore.getState().isAuthenticated).toBe(signedIn);
            expect(localStorage.getItem('neryth-auth-refresh-outcome-unknown')).toBeNull();
        });

        it.each([
            ['a 401 (the server cleared the cookie)', { response: { status: 401 } }, false],
            ['a 403 (CSRF: turned away before any rotation)', { response: { status: 403 } }, false],
            ['a 429 (rate limit)', { response: { status: 429 } }, false],
            ['a 502 from a proxy', { response: { status: 502 } }, true],
            ['no answer', { code: 'ERR_NETWORK' }, true],
            ['a 2xx without a token (not the server\'s answer)', 'no-token', true],
        ])('after %s the record is kept only if the cookie may have been replaced', async (_label, outcome, kept) => {
            installOriginLockManager();
            refreshClient.post.mockImplementation(async () => {
                if (outcome === 'no-token') return { data: '<html>captive portal</html>' };
                throw Object.assign(new Error('failed'), outcome);
            });
            const tab = await loadTabContext();
            tab.authStore.useAuthStore.getState().login('old-access', 'old-refresh', userFixture);

            await tab.sessionRefresh.refreshAndHydrateSession().catch(() => undefined);

            expect(localStorage.getItem('neryth-auth-refresh-outcome-unknown') !== null).toBe(kept);
            tab.sessionRefresh._resetSessionRefreshForTesting();
        });

        it('a 403 after an earlier unanswered refresh keeps the earlier record', async () => {
            installOriginLockManager();
            refreshClient.post
                .mockRejectedValueOnce(Object.assign(new Error('Network Error'), { code: 'ERR_NETWORK' }))
                .mockRejectedValueOnce(Object.assign(new Error('forbidden'), { response: { status: 403 } }));
            const tab = await loadTabContext();
            tab.authStore.useAuthStore.getState().login('old-access', 'old-refresh', userFixture);
            await tab.sessionRefresh.refreshAndHydrateSession().catch(() => undefined);
            const first = localStorage.getItem('neryth-auth-refresh-outcome-unknown');

            tab.authStore.useAuthStore.setState({ isAuthenticated: true, user: userFixture, token: 'old-access' });
            await tab.sessionRefresh.refreshAndHydrateSession().catch(() => undefined);

            expect(first).not.toBeNull();
            expect(localStorage.getItem('neryth-auth-refresh-outcome-unknown')).toBe(first);
            tab.sessionRefresh._resetSessionRefreshForTesting();
        });

        it('a clock that moved back inside the window counts as too late', async () => {
            vi.useFakeTimers();
            const sent = answer(async (url) => (url === '/auth/logout' ? { data: { success: true } } : { data: { data: { accessToken: 'never' } } }));
            Object.defineProperty(navigator, 'onLine', { value: false, configurable: true });
            const { tab, startedAt } = await start();

            vi.setSystemTime(startedAt - 60_000); // the ship's clock is corrected backwards
            Object.defineProperty(navigator, 'onLine', { value: true, configurable: true });
            await tab.sessionRefresh.refreshAndHydrateSession().catch(() => undefined);

            expect(sent.map((call) => call.url)).toEqual(['/auth/refresh', '/auth/logout']);
        });

        it('a new sign-in sets a new cookie, so the old unknown outcome is forgotten', async () => {
            const sent = answer(async () => ({ data: { data: { accessToken: 'fresh-access' } } }));
            Object.defineProperty(navigator, 'onLine', { value: false, configurable: true });
            const { tab } = await start();
            await vi.advanceTimersByTimeAsync(15_000);

            tab.authStore.useAuthStore.getState().login('signed-in-again', 'r', userFixture);
            await expect(tab.sessionRefresh.refreshAndHydrateSession()).resolves.toBe('fresh-access');

            expect(sent.map((call) => call.url)).toEqual(['/auth/refresh', '/auth/refresh']);
        });
    });

    it('logs out when the profile read after a refresh is refused', async () => {
        installOriginLockManager();
        refreshClient.post.mockResolvedValueOnce({ data: { data: { accessToken: 'new-access' } } });
        refreshClient.get.mockRejectedValueOnce(Object.assign(new Error('forbidden'), { response: { status: 403 } }));
        const tab = await loadTabContext();
        tab.authStore.useAuthStore.getState().login('old-access', 'old-refresh', userFixture);

        await expect(tab.sessionRefresh.refreshAndHydrateSession()).rejects.toThrow('forbidden');
        expect(tab.authStore.useAuthStore.getState().isAuthenticated).toBe(false);
    });

    it('keeps module-local singleflight as the fallback when Web Locks is unavailable', async () => {
        removeOriginLockManager();
        const requestMayFinish = deferred();
        refreshClient.post.mockImplementation(async () => {
            await requestMayFinish.promise;
            return {
                data: { data: { accessToken: 'fallback-access' } },
            };
        });
        refreshClient.get.mockResolvedValue({
            data: { data: { ...userFixture, company: { name: 'Fallback Company' } } },
        });
        const tab = await loadTabContext();
        tab.authStore.useAuthStore.getState().login('old-access', 'old-refresh', userFixture);

        const first = tab.sessionRefresh.refreshAndHydrateSession();
        const second = tab.sessionRefresh.refreshAndHydrateSession();
        expect(second).toBe(first);
        await vi.waitFor(() => expect(refreshClient.post).toHaveBeenCalledTimes(1));
        requestMayFinish.resolve();

        await expect(Promise.all([first, second])).resolves.toEqual([
            'fallback-access',
            'fallback-access',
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
                    data: {
                        data: {
                            accessToken: `lease-access-${sequence}`,
                        },
                    },
                };
            } finally {
                activeRequests -= 1;
            }
        });
        refreshClient.get.mockResolvedValue({
            data: { data: { ...userFixture, company: { name: 'Lease Company' } } },
        });

        const tabA = await loadTabContext();
        tabA.authStore.useAuthStore.getState().login('old-a', 'old-refresh-a', userFixture);
        const tabB = await loadTabContext();
        tabB.authStore.useAuthStore.getState().login('old-b', 'old-refresh-b', userFixture);

        const first = tabA.sessionRefresh.refreshAndHydrateSession();
        const second = tabB.sessionRefresh.refreshAndHydrateSession();
        await vi.waitFor(() => expect(refreshClient.post).toHaveBeenCalledTimes(1));
        await new Promise((resolve) => window.setTimeout(resolve, 75));
        expect(refreshClient.post).toHaveBeenCalledTimes(1);
        firstRequestMayFinish.resolve();

        await expect(Promise.all([first, second])).resolves.toEqual([
            'lease-access-1',
            'lease-access-2',
        ]);
        expect(maxConcurrentRequests).toBe(1);
        expect(observedCookieGenerations).toEqual([0, 1]);
        expect(tabA.authStore.useAuthStore.getState().token).toBe('lease-access-1');
        expect(tabB.authStore.useAuthStore.getState().token).toBe('lease-access-2');
        expect(localStorage.getItem('neryth-auth-refresh-lease')).toBeNull();
    });
});
