import api from '../client';

export interface LoginRequest {
    identifier: string;
    password: string;
    turnstileToken?: string;
    organization?: string;
}

export interface ForgotPasswordRequest {
    email: string;
    organization?: string;
}

export interface VerifyEmailResponse {
    success: boolean;
    message?: string;
    setupToken?: string;
    expiresIn?: number;
}

export interface SetPasswordResponse {
    success: boolean;
    message?: string;
}

export const authAPI = {
    login: async (
        identifier: string,
        password: string,
        turnstileToken?: string,
        organization?: string,
    ) => {
        const payload: LoginRequest = {
            identifier,
            password,
            ...(turnstileToken ? { turnstileToken } : {}),
            ...(organization ? { organization } : {}),
        };
        const { data } = await api.post('/auth/login', payload);
        return data;
    },
    refresh: async (refreshToken?: string) => {
        const { data } = await api.post('/auth/refresh', { refreshToken });
        return data;
    },
    logout: async ({ signal }: { signal?: AbortSignal } = {}) => {
        try {
            await api.post('/auth/logout', undefined, {
                signal,
                // A rejected logout must never trigger a token refresh. The
                // caller owns the fail-closed local session boundary.
                skipAuthRefresh: true,
            } as Parameters<typeof api.post>[2] & { skipAuthRefresh: true });
        } catch {
            // Ignore errors on logout
        }
    },
    logoutAll: async () => {
        const { data } = await api.post('/auth/logout-all');
        return data;
    },
    me: async ({ signal }: { signal?: AbortSignal } = {}) => {
        const { data } = await api.get('/auth/me', { signal });
        return data;
    },
    getMyMaintenance: async (params?: Record<string, any>) => {
        const stringParams = params ? Object.fromEntries(
            Object.entries(params).map(([k, v]) => [k, String(v)])
        ) : undefined;
        const { data } = await api.get('/auth/my-maintenance', { params: stringParams });
        return data;
    },
    changePassword: async (currentPassword: string, newPassword: string) => {
        const { data } = await api.post('/auth/change-password', { currentPassword, newPassword });
        return data;
    },
    branding: async () => {
        const { data } = await api.get('/auth/branding');
        return data;
    },
    updateTerminology: async (terminology: Record<string, string>) => {
        const { data } = await api.put('/auth/terminology', terminology);
        return data;
    },
    verifyEmail: async (token: string): Promise<VerifyEmailResponse> => {
        const { data } = await api.post<VerifyEmailResponse>('/auth/verify-email', { token });
        return data;
    },
    setPassword: async (setupToken: string, password: string): Promise<SetPasswordResponse> => {
        const { data } = await api.post<SetPasswordResponse>('/auth/set-password', { setupToken, password });
        return data;
    },
    forgotPassword: async (email: string, organization?: string) => {
        const payload: ForgotPasswordRequest = {
            email,
            ...(organization ? { organization } : {}),
        };
        const { data } = await api.post('/auth/forgot-password', payload);
        return data;
    },
    resetPassword: async (token: string, newPassword: string) => {
        const { data } = await api.post('/auth/reset-password', { token, newPassword });
        return data;
    }
};
