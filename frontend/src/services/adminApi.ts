import axios from 'axios';
import {
    startRegistration,
    type AuthenticationResponseJSON,
    type PublicKeyCredentialCreationOptionsJSON,
    type PublicKeyCredentialRequestOptionsJSON,
} from '@simplewebauthn/browser';
import {
    useAdminStore,
    type AdminAuthLevel,
    type AdminUser,
} from '../store/adminStore';

const API_BASE_URL = import.meta.env.VITE_API_URL || '/api';
export type PasskeyEnforcementMode = 'observe' | 'required';
const ADMIN_PASSKEY_ENFORCEMENT_MODE: PasskeyEnforcementMode =
    import.meta.env.VITE_ADMIN_PASSKEY_ENFORCEMENT_MODE === 'required' ? 'required' : 'observe';

interface AdminApiEnvelope<T> {
    success?: boolean;
    data?: T;
    error?: {
        code?: string;
        message?: string;
    } | string;
}

export interface AdminLoginChallenge {
    loginId: string;
    options: PublicKeyCredentialRequestOptionsJSON;
    requiresPasskey: boolean;
    user: AdminUser;
}

export interface AdminSessionBootstrap {
    accessToken: string;
    user: AdminUser;
    authLevel?: AdminAuthLevel;
    recoveryRestricted?: boolean;
}

export type AdminPasswordLoginResult = AdminSessionBootstrap & {
    mfaRequired?: false;
    mfaSetupRequired?: boolean;
    trustedDevice?: boolean;
} | {
    mfaRequired: true;
    method: 'TOTP';
    challengeToken: string;
};

export interface AdminMeResponse {
    user: AdminUser;
    authLevel: AdminAuthLevel;
    sessionId: string;
}

export interface AdminPasskeyRecord {
    credentialId: string;
    name: string;
    deviceType?: string;
    backedUp?: boolean;
    transports?: string[];
    createdAt?: string;
    lastUsedAt?: string | null;
}

export interface AdminRecoveryStatus {
    hasCodes?: boolean;
    remainingCodes?: number | null;
    totalCodes?: number | null;
    lastRegeneratedAt?: string | null;
    status?: 'ready' | 'missing' | 'unknown';
}

export interface AdminPasskeyInventory {
    passkeys: AdminPasskeyRecord[];
    recovery: AdminRecoveryStatus;
    enforcementMode: PasskeyEnforcementMode;
}

export interface AdminSessionRecord {
    id: string;
    authLevel: AdminAuthLevel;
    userAgent?: string | null;
    ipHash?: string | null;
    createdAt?: string;
    lastSeenAt?: string | null;
    idleExpiresAt?: string;
    absoluteExpiresAt?: string;
    revokedAt?: string | null;
    stepUpAt?: string | null;
    current?: boolean;
}

export interface AdminSessionInventory {
    sessions: AdminSessionRecord[];
}

export interface AdminRecoveryCodesPayload {
    codes: string[];
}

export interface AdminAuthenticatorStatus {
    enabled: boolean;
    setupPending: boolean;
    periodSeconds: number;
    digits: number;
}

export interface AdminTrustedDeviceRecord {
    id: string;
    userAgent?: string | null;
    createdAt: string;
    lastUsedAt: string;
    expiresAt: string;
}

export interface AdminSecurityInventory {
    authenticator: AdminAuthenticatorStatus;
    recovery: AdminRecoveryStatus & { requiredCodes: number };
    trustedDevices: AdminTrustedDeviceRecord[];
    enrollmentRequired: boolean;
}

export interface AdminTotpSetupPayload {
    secret: string;
    otpauthUrl: string;
    qrDataUrl: string;
    periodSeconds: number;
    digits: number;
}

export interface AdminTotpEnablePayload {
    accessToken: string;
    authLevel: AdminAuthLevel;
    recoveryRestricted: boolean;
    recoveryCodes: string[];
}

// Helper to get cookie value
function getCookie(name: string): string | null {
    const value = `; ${document.cookie}`;
    const parts = value.split(`; ${name}=`);
    if (parts.length === 2) return parts.pop()?.split(';').shift() || null;
    return null;
}

const adminApi = axios.create({
    baseURL: API_BASE_URL,
    timeout: 30000,
    headers: {
        'Content-Type': 'application/json',
    },
    withCredentials: true,
});

function extractAdminData<T>(payload: AdminApiEnvelope<T> | T): T {
    if (payload && typeof payload === 'object' && 'data' in (payload as AdminApiEnvelope<T>)) {
        return ((payload as AdminApiEnvelope<T>).data ?? payload) as T;
    }
    return payload as T;
}

const ADMIN_ERROR_MESSAGE_KEYS: Record<string, string> = {
    ADMIN_STEP_UP_REQUIRED: 'admin.errors.stepUpRequired',
    ADMIN_MFA_RATE_LIMITED: 'admin.errors.mfaRateLimited',
    ADMIN_LOGIN_RATE_LIMITED: 'admin.errors.loginRateLimited',
    ADMIN_AUTH_UNAVAILABLE: 'admin.errors.authUnavailable',
    ADMIN_PERMISSION_DENIED: 'admin.errors.permissionDenied',
    FLEET_PILOT_ALREADY_USED: 'admin.errors.fleetPilotAlreadyUsed',
    FLEET_PILOT_TAX_ID_USED: 'admin.errors.fleetPilotTaxIdUsed',
    FLEET_PILOT_TAX_ID_MISMATCH: 'admin.errors.fleetPilotTaxIdMismatch',
    FLEET_PILOT_NOT_ELIGIBLE: 'admin.errors.fleetPilotNotEligible',
    FLEET_PILOT_PLAN_NOT_ALLOWED: 'admin.errors.fleetPilotPlanNotAllowed',
    // Only the fleet pilot start surfaces SUBSCRIPTION_NOT_FOUND (console-created workspaces have no row).
    SUBSCRIPTION_NOT_FOUND: 'admin.errors.fleetPilotNoSubscription',
    FLEET_PILOT_STATE_CONFLICT: 'admin.errors.fleetPilotStateConflict',
    INVALID_FLEET_PILOT_REQUEST: 'admin.errors.fleetPilotInvalidRequest',
    FLEET_PILOT_DATES_LOCKED: 'admin.errors.fleetPilotDatesLocked',
    TENANT_SUSPENDED: 'admin.errors.tenantSuspended',
    INVALID_TENANT_UPDATE: 'admin.errors.invalidTenantUpdate',
    LAST_ACTIVE_ADMIN_REQUIRED: 'admin.errors.lastActiveAdminRequired',
    OWNERSHIP_CHALLENGE_FAILED: 'admin.errors.ownershipChallengeFailed',
    OWNERSHIP_CHALLENGE_EXPIRED: 'admin.errors.ownershipChallengeExpired',
    INVALID_CREDENTIALS: 'admin.login.errors.passwordStepFailed',
    ADMIN_TOTP_INVALID: 'admin.login.errors.authenticatorFailed',
    ADMIN_TOTP_REPLAYED: 'admin.login.errors.authenticatorFailed',
    RECOVERY_CODE_INVALID: 'admin.login.errors.recoveryFailed',
    RECOVERY_CODE_REUSED: 'admin.login.errors.recoveryFailed',
};

/** Translated text for known admin API error codes, else the server message or the fallback. */
export function adminErrorMessage(error: unknown, t: (key: string) => string, fallback: string): string {
    const payload = (error as { response?: { data?: { error?: unknown } } })?.response?.data?.error;
    if (typeof payload === 'string') return payload;
    if (payload && typeof payload === 'object') {
        const { code, message } = payload as { code?: unknown; message?: unknown };
        if (typeof code === 'string' && ADMIN_ERROR_MESSAGE_KEYS[code]) return t(ADMIN_ERROR_MESSAGE_KEYS[code]);
        if (typeof message === 'string') return message;
    }
    return fallback;
}

/** Only same-app admin paths may be used as a post-login destination. */
export function safeAdminReturnPath(path: string | null): string | null {
    return path && /^\/admin(\/|$)/.test(path) && !path.startsWith('/admin/login') ? path : null;
}

function redirectToAdminLogin(reason?: 'step-up' | 'mfa-session-ended') {
    if (typeof window === 'undefined') return;
    const { pathname } = window.location;
    if (!pathname.startsWith('/admin')) return;
    if (pathname.startsWith('/admin/login')) return;
    window.location.assign(reason
        ? `/admin/login?${new URLSearchParams({ reason, next: pathname })}`
        : '/admin/login');
}

export function isAdminBootstrapRoute(url?: string) {
    return Boolean(url && [
        '/auth/admin/login',
        '/auth/admin/login/totp',
        '/auth/admin/login/recovery/verify',
        '/auth/admin/login/passkey/verify',
        '/auth/admin/login/recovery',
        '/auth/admin/session/refresh',
        '/auth/admin/session/step-up/options',
        '/auth/admin/session/step-up/verify',
        '/auth/admin/me',
    ].some((route) => url.includes(route)));
}

/**
 * Resolves true once the server accepted a fresh authenticator code (and the
 * store holds the token it returned), false when the admin cancels. The
 * server stays the authority: the blocked request is simply sent again.
 */
type AdminStepUpPrompt = () => Promise<boolean>;
let stepUpPrompt: AdminStepUpPrompt | null = null;
let stepUpPromise: Promise<boolean> | null = null;

/** Registers the in-place step-up dialog; returns the unregister function. */
export function registerAdminStepUpPrompt(prompt: AdminStepUpPrompt): () => void {
    stepUpPrompt = prompt;
    return () => {
        if (stepUpPrompt === prompt) stepUpPrompt = null;
    };
}

function requestStepUp(prompt: AdminStepUpPrompt): Promise<boolean> {
    // Concurrent blocked requests share one prompt.
    if (!stepUpPromise) {
        stepUpPromise = prompt().catch(() => false).finally(() => { stepUpPromise = null; });
    }
    return stepUpPromise;
}

let refreshPromise: Promise<string | null> | null = null;

async function refreshAdminAccessToken(): Promise<string | null> {
    if (!refreshPromise) {
        refreshPromise = adminAuthAPI.refreshSession()
            .then(async ({ accessToken, user }) => {
                useAdminStore.getState().adminLogin(accessToken, user);
                try {
                    const me = await adminAuthAPI.me();
                    useAdminStore.getState().adminSyncSession({
                        adminUser: me.user,
                        adminAuthLevel: me.authLevel,
                        adminSessionId: me.sessionId,
                        isRecoveryRestricted: me.authLevel === 'RECOVERY' || me.authLevel === 'PASSWORD',
                    });
                } catch {
                    // Access token is refreshed already. If `/auth/admin/me` fails we keep the
                    // session minimal and let the caller surface a section-level error.
                }
                return accessToken;
            })
            .catch(() => {
                useAdminStore.getState().adminLogout();
                return null;
            })
            .finally(() => {
                refreshPromise = null;
            });
    }

    return refreshPromise;
}

// Request interceptor to add admin auth token + CSRF token
adminApi.interceptors.request.use(
    (config) => {
        const token = useAdminStore.getState().adminToken;
        if (token) {
            config.headers.Authorization = `Bearer ${token}`;
        }

        // Add CSRF token for state-changing requests
        const method = (config.method || 'GET').toUpperCase();
        if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) {
            const csrfToken = getCookie('csrf-token');
            if (csrfToken) {
                config.headers['X-CSRF-Token'] = csrfToken;
            }
        }

        return config;
    },
    (error) => Promise.reject(error)
);

// Response interceptor for error handling
adminApi.interceptors.response.use(
    (response) => response,
    async (error) => {
        const status = error.response?.status;
        const originalRequest = error.config as (typeof error.config & { _retry?: boolean; _stepUpRetry?: boolean }) | undefined;
        // A wrong step-up code (401 with a coded error) belongs to the prompt; an expired token
        // on that call (plain-string error) still refreshes like any other request.
        const stepUpCodeRejected = status === 401
            && Boolean(originalRequest?.url?.includes('/auth/admin/totp/step-up'))
            && typeof error.response?.data?.error === 'object';
        const errorCode = typeof error.response?.data?.error === 'object'
            ? error.response.data.error.code
            : undefined;

        // The server revoked this session after too many wrong in-session codes: a refresh
        // or a retry cannot succeed, so sign out and say why on the login page.
        if (status === 401 && errorCode === 'ADMIN_MFA_SESSION_ENDED') {
            useAdminStore.getState().adminLogout();
            redirectToAdminLogin('mfa-session-ended');
            return Promise.reject(error);
        }

        if (status === 401 && originalRequest && !originalRequest._retry && !stepUpCodeRejected && !isAdminBootstrapRoute(originalRequest.url)) {
            originalRequest._retry = true;
            const hasAdminSession = useAdminStore.getState().isAdminAuthenticated || Boolean(originalRequest.headers?.Authorization);
            if (hasAdminSession) {
                const refreshedToken = await refreshAdminAccessToken();
                if (refreshedToken) {
                    originalRequest.headers = originalRequest.headers ?? {};
                    originalRequest.headers.Authorization = `Bearer ${refreshedToken}`;
                    return adminApi(originalRequest);
                }
            }
        }

        if (status === 403 && errorCode === 'ADMIN_STEP_UP_REQUIRED') {
            // An authenticator session can confirm in place; signing in again could reuse a
            // trusted device and come back without a fresh code, so it would loop.
            const prompt = stepUpPrompt;
            if (prompt
                && originalRequest
                && !originalRequest._stepUpRetry
                && !originalRequest.url?.includes('/auth/admin/totp/step-up')
                && useAdminStore.getState().adminAuthLevel === 'PASSWORD_TOTP') {
                originalRequest._stepUpRetry = true;
                if (await requestStepUp(prompt)) {
                    const token = useAdminStore.getState().adminToken;
                    originalRequest.headers = originalRequest.headers ?? {};
                    if (token) originalRequest.headers.Authorization = `Bearer ${token}`;
                    return adminApi(originalRequest);
                }
                return Promise.reject(error);
            }
            useAdminStore.getState().adminLogout();
            redirectToAdminLogin('step-up');
        }
        // Incomplete MFA enrollment (e.g. a spent recovery code) closes the whole control plane;
        // switch the layout to its security-only mode instead of failing every page.
        if (status === 403 && errorCode === 'ADMIN_MFA_ENROLLMENT_REQUIRED') {
            useAdminStore.getState().adminSyncSession({ isRecoveryRestricted: true });
        }

        // Bootstrap probes must be handled by their owning state machine. A
        // generic interceptor redirect here turns an expired `/auth/admin/me`
        // probe into a refresh/login loop and hides the actual failure.
        if (status === 401 && !stepUpCodeRejected && !isAdminBootstrapRoute(originalRequest?.url)) {
            useAdminStore.getState().adminLogout();
            redirectToAdminLogin();
        }
        return Promise.reject(error);
    }
);

// ============================================
// ADMIN AUTH
// ============================================
export const adminAuthAPI = {
    passwordLogin: async (email: string, password: string, turnstileToken?: string): Promise<AdminPasswordLoginResult> => {
        const { data } = await adminApi.post('/auth/admin/login', { email, password, turnstileToken });
        return extractAdminData<AdminSessionBootstrap>(data);
    },
    login: async (email: string, password: string, turnstileToken?: string): Promise<AdminPasswordLoginResult> => {
        return adminAuthAPI.passwordLogin(email, password, turnstileToken);
    },
    verifyTotp: async (challengeToken: string, totpCode: string, rememberDevice: boolean): Promise<AdminSessionBootstrap & { trustedDevice?: boolean }> => {
        const { data } = await adminApi.post('/auth/admin/login/totp', { challengeToken, totpCode, rememberDevice });
        return extractAdminData<AdminSessionBootstrap & { trustedDevice?: boolean }>(data);
    },
    verifyRecoveryChallenge: async (challengeToken: string, recoveryCode: string): Promise<AdminSessionBootstrap> => {
        const { data } = await adminApi.post('/auth/admin/login/recovery/verify', { challengeToken, recoveryCode });
        return extractAdminData<AdminSessionBootstrap>(data);
    },
    verifyPasskey: async (loginId: string, response: AuthenticationResponseJSON): Promise<AdminSessionBootstrap> => {
        const { data } = await adminApi.post('/auth/admin/login/passkey/verify', { loginId, response });
        return extractAdminData<AdminSessionBootstrap>(data);
    },
    loginWithRecovery: async (email: string, password: string, recoveryCode: string): Promise<AdminSessionBootstrap> => {
        const { data } = await adminApi.post('/auth/admin/login/recovery', { email, password, recoveryCode });
        return extractAdminData<AdminSessionBootstrap>(data);
    },
    refreshSession: async (): Promise<AdminSessionBootstrap> => {
        const { data } = await adminApi.post('/auth/admin/session/refresh');
        return extractAdminData<AdminSessionBootstrap>(data);
    },
    logout: async () => {
        const { data } = await adminApi.post('/auth/admin/session/logout');
        return extractAdminData<{ loggedOut: boolean }>(data);
    },
    logoutAll: async () => {
        const { data } = await adminApi.post('/auth/admin/session/logout-all');
        return extractAdminData<{ loggedOut: boolean }>(data);
    },
    me: async (): Promise<AdminMeResponse> => {
        // This authenticated identity endpoint intentionally sits outside the
        // fully-enrolled control-plane gate. Password-only and recovery
        // sessions need it to render the one safe /admin/security enrollment
        // route; all other admin data remains behind /admin/* authorization.
        const { data } = await adminApi.get('/auth/admin/me');
        const payload = extractAdminData<{
            user: AdminUser;
            authLevel: AdminAuthLevel;
            sessionId: string;
        }>(data);
        return {
            user: payload.user,
            authLevel: payload.authLevel,
            sessionId: payload.sessionId,
        };
    },
};

function normalizePasskeyInventory(payload: unknown): AdminPasskeyInventory {
    const data = extractAdminData<Record<string, unknown>>(payload as Record<string, unknown>);
    const passkeys =
        (Array.isArray(data.passkeys) ? data.passkeys : Array.isArray(data.credentials) ? data.credentials : []) as AdminPasskeyRecord[];
    const recoverySource = (data.recovery && typeof data.recovery === 'object' ? data.recovery : {}) as AdminRecoveryStatus;
    return {
        passkeys,
        recovery: {
            hasCodes: recoverySource.hasCodes,
            remainingCodes: recoverySource.remainingCodes ?? null,
            totalCodes: recoverySource.totalCodes ?? null,
            lastRegeneratedAt: recoverySource.lastRegeneratedAt ?? null,
            status: recoverySource.status ?? 'unknown',
        },
        enforcementMode:
            data.enforcementMode === 'required' || data.mode === 'required'
                ? 'required'
                : ADMIN_PASSKEY_ENFORCEMENT_MODE,
    };
}

function normalizeSessionInventory(payload: unknown): AdminSessionInventory {
    const data = extractAdminData<Record<string, unknown>>(payload as Record<string, unknown>);
    const sessions =
        (Array.isArray(data.sessions) ? data.sessions : Array.isArray(data.items) ? data.items : []) as AdminSessionRecord[];
    return { sessions };
}

export const adminSecurityAPI = {
    getEnforcementMode: (): PasskeyEnforcementMode => ADMIN_PASSKEY_ENFORCEMENT_MODE,
    listPasskeys: async (): Promise<AdminPasskeyInventory> => {
        const { data } = await adminApi.get('/auth/admin/passkeys');
        return normalizePasskeyInventory(data);
    },
    enrollPasskey: async (name: string): Promise<{ accessToken: string; recoveryRestricted?: boolean }> => {
        const optionsResponse = await adminApi.post('/auth/admin/passkeys/options');
        const { loginId, options } = extractAdminData<{ loginId: string; options: PublicKeyCredentialCreationOptionsJSON }>(optionsResponse.data);
        const response = await startRegistration({ optionsJSON: options });
        const verification = await adminApi.post('/auth/admin/passkeys/verify', { loginId, response, name });
        return extractAdminData<{ accessToken: string; recoveryRestricted?: boolean }>(verification.data);
    },
    deletePasskey: async (credentialId: string) => {
        const { data } = await adminApi.delete(`/auth/admin/passkeys/${credentialId}`);
        return extractAdminData<{ deleted: boolean }>(data);
    },
    listSessions: async (): Promise<AdminSessionInventory> => {
        const { data } = await adminApi.get('/auth/admin/sessions');
        return normalizeSessionInventory(data);
    },
    revokeSession: async (sessionId: string) => {
        const { data } = await adminApi.delete(`/auth/admin/sessions/${sessionId}`);
        return extractAdminData<{ revoked: boolean }>(data);
    },
    regenerateRecoveryCodes: async (): Promise<AdminRecoveryCodesPayload> => {
        const { data } = await adminApi.post('/auth/admin/recovery-codes/regenerate');
        return extractAdminData<AdminRecoveryCodesPayload>(data);
    },
    getSecurity: async (): Promise<AdminSecurityInventory> => {
        const { data } = await adminApi.get('/auth/admin/security');
        return extractAdminData<AdminSecurityInventory>(data);
    },
    startTotpSetup: async (): Promise<AdminTotpSetupPayload> => {
        const { data } = await adminApi.post('/auth/admin/totp/setup');
        return extractAdminData<AdminTotpSetupPayload>(data);
    },
    enableTotp: async (totpCode: string): Promise<AdminTotpEnablePayload> => {
        const { data } = await adminApi.post('/auth/admin/totp/enable', { totpCode });
        return extractAdminData<AdminTotpEnablePayload>(data);
    },
    stepUpTotp: async (totpCode: string): Promise<{ accessToken: string; stepUpAt: string }> => {
        const { data } = await adminApi.post('/auth/admin/totp/step-up', { totpCode });
        return extractAdminData<{ accessToken: string; stepUpAt: string }>(data);
    },
    regenerateTotpRecoveryCodes: async (totpCode: string): Promise<AdminRecoveryCodesPayload> => {
        const { data } = await adminApi.post('/auth/admin/recovery-codes/regenerate', { totpCode });
        return extractAdminData<AdminRecoveryCodesPayload>(data);
    },
    revokeTrustedDevice: async (deviceId: string): Promise<{ revoked: boolean }> => {
        const { data } = await adminApi.delete(`/auth/admin/trusted-devices/${deviceId}`);
        return extractAdminData<{ revoked: boolean }>(data);
    },
};

// ============================================
// ANALYTICS API - Ultra Premium Dashboard
// ============================================
export const analyticsAPI = {
    // Platform overview stats
    getOverview: async () => {
        const { data } = await adminApi.get('/admin/analytics/overview');
        return data?.data ?? data;
    },

    // User analytics with period
    getUsers: async (period: '7d' | '30d' | '90d' = '30d') => {
        const { data } = await adminApi.get('/admin/analytics/users', { params: { period } });
        return data?.data ?? data;
    },

    // Detailed user info
    getUserDetails: async (userId: string) => {
        const { data } = await adminApi.get(`/admin/analytics/users/${userId}/details`);
        return data;
    },

    // Work order analytics
    getWorks: async (period: '7d' | '30d' | '90d' = '30d') => {
        const { data } = await adminApi.get('/admin/analytics/works', { params: { period } });
        return data?.data ?? data;
    },

    // Feedback data
    getFeedback: async (page: number = 1, limit: number = 50, filters: { companyId?: string; status?: AdminFeedbackStatus } = {}): Promise<AdminFeedbackPage> => {
        const { data } = await adminApi.get('/admin/analytics/feedback', { params: { page, limit, ...filters } });
        return data?.data ?? data;
    },

    // Activity logs
    getActivityLogs: async (params?: { limit?: number; userId?: string; action?: string; startDate?: string; endDate?: string }) => {
        const { data } = await adminApi.get('/admin/analytics/activity-logs', { params });
        return data?.data ?? data;
    },


    // AI usage breakdown
    getAiUsage: async (period: '7d' | '30d' | '90d' = '30d') => {
        const { data } = await adminApi.get('/admin/analytics/ai-usage', { params: { period } });
        return data?.data ?? data;
    },

    // System health snapshot
    getSystemHealth: async () => {
        const { data } = await adminApi.get('/admin/analytics/system-health');
        return data?.data ?? data;
    },
    // Company users
    getCompanyUsers: async (companyId: string) => {
        const { data } = await adminApi.get(`/admin/analytics/companies/${companyId}/users`);
        return data;
    },
};

export interface AdminActivityEvent {
    id: string;
    eventCode: string;
    category: string;
    occurredAt: string;
    outcome: 'SUCCESS' | 'FAILURE';
    actor: { id: string | null; name: string; role: string | null };
    company: { id: string; name: string };
    facility: { id: string; name: string } | null;
    entity: { type: string; id: string | null; label: string | null };
    variables: Record<string, string | number | boolean | null>;
}

export interface AdminActivityPage {
    items: AdminActivityEvent[];
    nextCursor: string | null;
}

export const adminActivityAPI = {
    list: async (params: {
        companyId?: string;
        userId?: string;
        facilityId?: string;
        eventCode?: string;
        category?: string;
        startDate?: string;
        endDate?: string;
        cursor?: string;
        pageSize?: number;
    } = {}): Promise<AdminActivityPage> => {
        const { data } = await adminApi.get('/admin/activity', { params });
        return extractAdminData<AdminActivityPage>(data);
    },
};

export interface AdminUsageOverview {
    range: { gte: string; lte: string };
    totals: { requests: number; errors: number; blocked: number; errorRate: number; requestBytes: number; responseBytes: number; avgLatencyMs: number; p95LatencyMs: number };
    companies: Array<{ company: { id: string; name: string }; requests: number; errors: number; blocked: number; requestBytes: number; responseBytes: number; avgLatencyMs: number }>;
    users: Array<{ user: { id: string; name: string; email: string; companyId: string } | null; company: { id: string; name: string }; requests: number; errors: number; blocked: number; requestBytes: number; responseBytes: number; avgLatencyMs: number }>;
    routes: Array<{ company: { id: string; name: string }; routeTemplate: string; method: string; requests: number; errors: number; blocked: number; requestBytes: number; responseBytes: number; avgLatencyMs: number }>;
}

export interface AdminUsageThreshold {
    id: string; companyId: string; name: string; scope: string; metric: string; window: string; limit: number; userId?: string | null; facilityId?: string | null; routeTemplate?: string | null; severity: string; cooldownSeconds: number; enabled: boolean; lastTriggeredAt?: string | null;
}

export interface AdminUsageAlert {
    id: string; companyId: string; userId?: string | null; metric: string; value: number; limit: number; severity: string; status: string; message: string; createdAt: string; company: { id: string; name: string }; threshold: { name: string; metric: string; window: string };
}

export const adminUsageAPI = {
    overview: async (params: { companyId?: string; userId?: string; facilityId?: string; startDate?: string; endDate?: string } = {}) => extractAdminData<AdminUsageOverview>((await adminApi.get('/admin/usage/overview', { params })).data),
    thresholds: async (companyId?: string) => extractAdminData<AdminUsageThreshold[]>((await adminApi.get('/admin/usage/thresholds', { params: companyId ? { companyId } : undefined })).data),
    createThreshold: async (data: Record<string, unknown>) => extractAdminData<AdminUsageThreshold>((await adminApi.post('/admin/usage/thresholds', data)).data),
    alerts: async (params: { companyId?: string; status?: string } = {}) => extractAdminData<AdminUsageAlert[]>((await adminApi.get('/admin/usage/alerts', { params })).data),
    acknowledgeAlert: async (id: string) => { await adminApi.post(`/admin/usage/alerts/${id}/acknowledge`); },
    notifyAlert: async (id: string, data: { title: string; message: string; userId?: string }) => { await adminApi.post(`/admin/usage/alerts/${id}/notify`, data); },
};

export interface AdminAiUsageOverview {
    range: { gte: string; lte: string };
    totals: { calls: number; tokens: number; costUsd: number; successRate: number; avgDurationMs: number };
    companies: Array<{ company: { id: string; name: string }; calls: number; tokens: number; costUsd: number }>;
    users: Array<{ user: { id: string; name: string; email: string; companyId: string } | null; company: { id: string; name: string }; calls: number; tokens: number; costUsd: number }>;
    models: Array<{ provider: string; model: string; operation: string; calls: number; tokens: number; costUsd: number }>;
}

export interface AdminAiUsageQuota { id: string; companyId: string; userId?: string | null; monthlyTokenLimit?: number | null; monthlyCostLimitUsd?: number | null; hardStop: boolean; enabled: boolean; }

/** Workspace AI-assist pool: the plan's monthly pool, an optional pool override and an optional cap. */
export interface AdminAiAllowance { plan: string; planPool: number; poolOverride: number | null; companyCap: number | null; allowance: number; usedThisMonth: number; }

export interface AdminAiAllowanceSettings { aiAssistsMonthlyPool: number | null; aiAssistsCompanyCap: number | null }

export const adminAiUsageAPI = {
    overview: async (params: { companyId?: string; userId?: string; startDate?: string; endDate?: string } = {}) => extractAdminData<AdminAiUsageOverview>((await adminApi.get('/admin/ai-usage/overview', { params })).data),
    quotas: async (companyId?: string) => extractAdminData<AdminAiUsageQuota[]>((await adminApi.get('/admin/ai-usage/quotas', { params: companyId ? { companyId } : undefined })).data),
    saveQuota: async (data: Record<string, unknown>) => extractAdminData<AdminAiUsageQuota>((await adminApi.post('/admin/ai-usage/quotas', data)).data),
    allowance: async (companyId: string) => extractAdminData<AdminAiAllowance>((await adminApi.get('/admin/ai-usage/allowance', { params: { companyId } })).data),
    saveAllowance: async (data: AdminAiAllowanceSettings & { companyId: string }) => extractAdminData<AdminAiAllowanceSettings>((await adminApi.post('/admin/ai-usage/allowance', data)).data),
};

export const adminSupportAPI = {
    list: async (params: { companyId?: string; status?: string; page?: number } = {}) => {
        const body = (await adminApi.get('/admin/support/threads', { params })).data;
        return {
            threads: extractAdminData<Array<{ id: string; subject: string; status: string; lastMessageAt: string; company: { id: string; name: string }; createdByUser: { id: string; name: string; email: string }; messages: Array<{ body: string; createdAt: string }>; _count?: { messages: number } }>>(body),
            hasMore: body?.pagination?.hasMore === true,
        };
    },
    summary: async () => extractAdminData<AdminSupportSummary>((await adminApi.get('/admin/support/summary')).data),
    updateFeedbackStatus: async (id: string, status: AdminFeedbackStatus) => { await adminApi.patch(`/admin/support/feedback/${id}`, { status }); },
    get: async (id: string) => extractAdminData<any>((await adminApi.get(`/admin/support/threads/${id}`)).data),
    reply: async (id: string, body: string) => extractAdminData<any>((await adminApi.post(`/admin/support/threads/${id}/reply`, { body })).data),
    updateStatus: async (id: string, status: string) => { await adminApi.patch(`/admin/support/threads/${id}`, { status }); },
};

export interface AdminSupportSummary { openThreads: number; unreadThreads: number; newFeedback: number | null }
export const ADMIN_FEEDBACK_STATUSES = ['NEW', 'REVIEWED', 'IN_PROGRESS', 'RESOLVED', 'DISMISSED'] as const;
export type AdminFeedbackStatus = typeof ADMIN_FEEDBACK_STATUSES[number];
export interface AdminFeedbackItem {
    id: string;
    type: string;
    title: string;
    description: string;
    status: AdminFeedbackStatus;
    createdAt: string;
    user: { id: string; name: string } | null;
    company: { id: string; name: string } | null;
}
export interface AdminFeedbackPage { feedbacks: AdminFeedbackItem[]; totalCount: number; page: number; totalPages: number }

export type AdminErrorSource = 'server' | 'browser';
export interface AdminErrorGroup {
    id: string | null;
    type: string | null;
    severity: string | null;
    message: string | null;
    count: number;
    firstSeen: string;
    lastSeen: string;
    source: AdminErrorSource;
    release: string | null;
    releaseSource: 'server' | 'client';
    tenantCount: number;
    tenants: Array<{ id: string; name: string | null }>;
    userCount: number;
}
export interface AdminErrorDetail {
    id: string;
    type: string | null;
    severity: string;
    message: string | null;
    stackTrace: string | null;
    endpoint: string | null;
    method: string | null;
    statusCode: number | null;
    createdAt: string;
    userAgent: string | null;
    source: AdminErrorSource;
    release: string | null;
    releaseSource: 'server' | 'client';
    context: { url: string | null; componentStack: string | null; errorCode: string | null; requestId: string | null };
    company: { id: string; name: string | null } | null;
    user: { id: string; name: string } | null;
    stats: { count: number; firstSeen: string | null; lastSeen: string | null };
    occurrences: Array<{ id: string; createdAt: string; company: { id: string; name: string | null } | null; endpoint: string | null; statusCode: number | null; release: string | null }>;
}
export interface AdminErrorSummary { serverGroups24h: number; capped: boolean }

export const adminErrorsAPI = {
    summary: async () => extractAdminData<AdminErrorSummary>((await adminApi.get('/admin/errors/summary')).data),
    groups: async (params: { source?: AdminErrorSource; days?: number; limit?: number } = {}) => extractAdminData<AdminErrorGroup[]>((await adminApi.get('/admin/errors/groups', { params })).data),
    get: async (id: string) => extractAdminData<AdminErrorDetail>((await adminApi.get(`/admin/errors/${id}`)).data),
};

export type AdminSystemStatusLevel = 'OK' | 'WARN' | 'FAIL';
export interface AdminSystemStatusCheck {
    key: string;
    group: string;
    status: AdminSystemStatusLevel | 'UNCHECKED';
    stale: boolean;
    parts: Record<string, AdminSystemStatusLevel>;
    values: Record<string, number>;
    openedAt: string | null;
    lastSeenAt: string | null;
    lastOkAt: string | null;
    lastCheckedAt: string | null;
    occurrences: number;
    reopenCount: number;
    seenAt: string | null;
    resolvedAt: string | null;
}
export interface AdminSystemStatus {
    overall: AdminSystemStatusLevel;
    monitorStale: boolean;
    lastCheckedAt: string | null;
    unseen: number;
    checks: AdminSystemStatusCheck[];
}

// Shared by the page, the menu badge and the dashboard card, so one request serves all three.
export const ADMIN_SYSTEM_STATUS_KEY = ['admin', 'system-status'] as const;

export const adminSystemStatusAPI = {
    get: async () => extractAdminData<AdminSystemStatus>((await adminApi.get('/admin/system-status')).data),
    // No keys marks every unseen entry.
    markSeen: async (keys?: string[]) => { await adminApi.post('/admin/system-status/seen', keys ? { keys } : {}); },
};

export interface AdminReleaseIdentity { sha: string | null; builtAt: string | null }

export const adminReleaseAPI = {
    // /health/detailed answers 503 while degraded but still carries the release.
    backend: async (): Promise<AdminReleaseIdentity> => {
        const { data } = await adminApi.get('/health/detailed', { validateStatus: (status) => status === 200 || status === 503 });
        return { sha: data?.release?.sha ?? null, builtAt: data?.release?.builtAt ?? null };
    },
};

// ============================================
// TENANT MANAGEMENT
// ============================================
export const tenantsAPI = {
    getAll: async (params?: { page?: number; pageSize?: number; search?: string; plan?: string; status?: string }) => {
        const { data } = await adminApi.get('/admin/tenants', { params });
        return data;
    },
    getById: async (id: string) => {
        const { data } = await adminApi.get(`/admin/tenants/${id}`);
        return data;
    },
    create: async (tenantData: {
        name: string;
        subdomain?: string;
        plan?: string;
        maxUsers?: number;
        maxFacilities?: number;
        /** Omitted = plan default. */
        maxEquipment?: number;
        maxStorageMB?: number;
        taxId?: string;
        billingEmail?: string;
        trialDays?: number;
        adminEmail?: string;
        adminName?: string;
        adminPassword?: string;
    }) => {
        // Strip empty strings so backend triggers subdomain auto-generation +
        // doesn't choke on optional billing/admin fields that the form leaves blank
        const cleaned: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(tenantData)) {
            if (v === '' || v === undefined || v === null) continue;
            cleaned[k] = v;
        }
        const { data } = await adminApi.post('/admin/tenants', cleaned);
        return data;
    },
    update: async (id: string, tenantData: Record<string, unknown>) => {
        const { data } = await adminApi.patch(`/admin/tenants/${id}`, tenantData);
        return data;
    },
    suspend: async (id: string, reason: string) => {
        const { data } = await adminApi.post(`/admin/tenants/${id}/suspend`, { reason });
        return data;
    },
    activate: async (id: string) => {
        const { data } = await adminApi.post(`/admin/tenants/${id}/activate`);
        return data;
    },
    startFleetPilot: async (id: string, taxId: string) => {
        const { data } = await adminApi.post(`/admin/tenants/${id}/fleet-pilot`, { taxId });
        return data;
    },
    impersonate: async (id: string, payload: { confirmPassword: string; reason: string; targetUserId?: string }) => {
        const { data } = await adminApi.post(`/admin/tenants/${id}/impersonate`, payload);
        return data;
    },
    // Domain management
    addDomain: async (id: string, domain: string) => {
        const { data } = await adminApi.post(`/admin/tenants/${id}/domains`, { domain });
        return data;
    },
    removeDomain: async (id: string, domainId: string) => {
        const { data } = await adminApi.delete(`/admin/tenants/${id}/domains/${domainId}`);
        return data;
    },
    verifyDomain: async (id: string, domainId: string) => {
        const { data } = await adminApi.post(`/admin/tenants/${id}/domains/${domainId}/verify`);
        return data;
    }
};

// ============================================
// AUDIT LOGS
// ============================================
export const auditLogsAPI = {
    getAll: async (params?: { page?: number; adminId?: string; action?: string }) => {
        const { data } = await adminApi.get('/admin/audit-logs', { params });
        return data;
    }
};


// ============================================
// ADMIN USERS (god user CRUD — SUPER_ADMIN only)
// ============================================
export const adminUsersAPI = {
    list: async () => {
        const { data } = await adminApi.get('/admin/users');
        return data?.data ?? data;
    },
    create: async (payload: { email: string; name: string; password: string; role: 'SUPER_ADMIN' | 'PLATFORM_ADMIN' | 'PLATFORM_SUPPORT' }) => {
        const { data } = await adminApi.post('/admin/users', payload);
        return data?.data ?? data;
    },
    update: async (id: string, payload: Partial<{ role: 'SUPER_ADMIN' | 'PLATFORM_ADMIN' | 'PLATFORM_SUPPORT'; isActive: boolean; name: string }>) => {
        const { data } = await adminApi.patch(`/admin/users/${id}`, payload);
        return data?.data ?? data;
    },
    resetPassword: async (id: string, newPassword: string) => {
        const { data } = await adminApi.post(`/admin/users/${id}/reset-password`, { newPassword });
        return data;
    },
    deactivate: async (id: string) => {
        const { data } = await adminApi.delete(`/admin/users/${id}`);
        return data?.data ?? data;
    },
};

export type AdminEnrollmentStatus =
    | 'PENDING_EMAIL_VERIFICATION'
    | 'PENDING_ADMIN_APPROVAL'
    | 'APPROVED'
    | 'REJECTED'
    | 'EXPIRED'
    | 'CANCELED';
export type AdminSubscriptionStatus =
    | 'PENDING_EMAIL_VERIFICATION'
    | 'PENDING_ADMIN_APPROVAL'
    | 'TRIALING'
    | 'ACTIVE'
    | 'PAST_DUE'
    | 'SUSPENDED'
    | 'CANCELED'
    | 'EXPIRED';

export interface AdminRegistrationRecord {
    id: string;
    status: AdminEnrollmentStatus;
    expiresAt: string;
    verifiedAt: string | null;
    reviewRequestedAt?: string | null;
    reviewedAt?: string | null;
    decisionReason?: string | null;
    approvedTrialDays?: number | null;
    createdAt: string;
    owner: {
        id: string;
        name: string;
        email: string;
        role: string;
        status: string;
        isActive: boolean;
        emailVerified: boolean;
        onboardingCompleted: boolean;
        createdAt: string;
        updatedAt: string;
        lastActivityAt: string | null;
    };
    company: {
        id: string;
        name: string;
        subdomain: string;
        status: string;
        isActive: boolean;
        createdAt: string;
        suspendedAt: string | null;
    };
    subscription: {
        id: string;
        planCode: string;
        status: AdminSubscriptionStatus;
        trialEndsAt: string | null;
        updatedAt: string;
    };
}

export interface AdminRegistrationPage {
    success?: boolean;
    data: AdminRegistrationRecord[];
    total: number;
    page: number;
    pageSize: number;
    totalPages: number;
}

export interface AdminRegistrationMutationResponse {
    success: boolean;
    data: {
        registration: {
            id: string;
            status: AdminEnrollmentStatus;
            reviewedAt: string | null;
            reviewedByAdminId: string | null;
            decisionReason: string | null;
            approvedTrialDays: number | null;
        };
        subscription: {
            id: string;
            status: AdminSubscriptionStatus;
            trialStartedAt: string | null;
            trialEndsAt: string | null;
        };
        replayed: boolean;
    };
}

export const adminRegistrationsAPI = {
    list: async (params: {
        page?: number;
        pageSize?: number;
        search?: string;
        status?: AdminEnrollmentStatus;
        subscriptionStatus?: AdminSubscriptionStatus;
        emailVerified?: boolean;
    } = {}): Promise<AdminRegistrationPage> => {
        const { data } = await adminApi.get('/admin/registrations', { params });
        return data;
    },
    approve: async (id: string, payload: { trialDays: 30 }): Promise<AdminRegistrationMutationResponse> => {
        const { data } = await adminApi.post(`/admin/registrations/${id}/approve`, payload);
        return data;
    },
    reject: async (id: string, payload: { reason: string }): Promise<AdminRegistrationMutationResponse> => {
        const { data } = await adminApi.post(`/admin/registrations/${id}/reject`, payload);
        return data;
    },
    setRemainingDays: async (id: string, payload: { daysRemaining: number }): Promise<AdminRegistrationMutationResponse> => {
        const { data } = await adminApi.patch(`/admin/registrations/${id}/remaining-days`, payload);
        return data;
    },
};

export interface AdminTenantUserRecord {
    id: string;
    name: string;
    email: string;
    role: string;
    status: string;
    isActive: boolean;
    emailVerified: boolean;
    lastActivityAt: string | null;
    lastActiveAdminRequired?: boolean;
}

export interface AdminTenantUserPage {
    success?: boolean;
    data: AdminTenantUserRecord[];
    total: number;
    page: number;
    pageSize: number;
    totalPages: number;
}

export const adminTenantUsersAPI = {
    list: async (tenantId: string, params: { page?: number; pageSize?: number; search?: string } = {}): Promise<AdminTenantUserPage> => {
        const { data } = await adminApi.get(`/admin/tenants/${tenantId}/users`, { params });
        return data;
    },
    updateAccess: async (
        tenantId: string,
        userId: string,
        payload: { action: 'SUSPEND' | 'REACTIVATE'; reason: string },
    ): Promise<{ success: boolean; data?: AdminTenantUserRecord }> => {
        const { data } = await adminApi.patch(`/admin/tenants/${tenantId}/users/${userId}/access`, payload);
        return data;
    },
};

export default adminApi;
