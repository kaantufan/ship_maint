import api from '../client';
import type { User } from '../../store/authStore';

export interface LoginRequest {
    identifier: string;
    password: string;
    turnstileToken?: string;
    organization?: string;
}

export interface WorkspaceOption {
    opaqueId: string;
    displayName: string;
    logoUrl: string | null;
}

export interface AuthenticatedLoginData {
    status: 'authenticated';
    accessToken: string;
    user: User;
}

export interface WorkspaceSelectionRequiredData {
    status: 'workspace_selection_required';
    workspaceSelectionToken: string;
    workspaces: WorkspaceOption[];
    expiresInSeconds: 300;
}

export type LoginResponse = {
    success: boolean;
    data?: AuthenticatedLoginData | WorkspaceSelectionRequiredData;
};

export interface ForgotPasswordRequest {
    email: string;
    organization?: string;
}

export const SELF_REGISTRATION_LEGAL_VERSION = '2026-12-17' as const;

export interface RegistrationRequest {
    companyName: string;
    subdomain: string;
    name: string;
    email: string;
    turnstileToken: string;
    acceptedTerms: true;
    termsVersion: typeof SELF_REGISTRATION_LEGAL_VERSION;
    acceptedPrivacy: true;
    privacyVersion: typeof SELF_REGISTRATION_LEGAL_VERSION;
    marketingConsent: boolean;
}

export interface RegistrationResponse {
    success: true;
    data: {
        status: 'PENDING_EMAIL_VERIFICATION';
        delivery: {
            status: 'QUEUED';
            accepted: false;
            delivered: false;
            inboxPlacement: 'UNKNOWN';
        };
    };
    message?: string;
}

export type RegistrationMode = 'disabled' | 'evaluation' | 'open';

/** `GET /register/config`: which sign-up copy the page shows; the server picks the plan. */
export interface RegistrationConfig {
    mode: RegistrationMode;
    plan: 'free' | 'evaluation' | null;
}

export interface ResendVerificationRequest {
    email: string;
    subdomain: string;
    turnstileToken: string;
}

/**
 * The public resend envelope is deliberately target-independent: it never
 * reveals whether the workspace or e-mail actually has a pending registration.
 */
export interface ResendVerificationResponse {
    success: true;
    data: { status: 'QUEUED_IF_ELIGIBLE' };
    message?: string;
}

export interface VerifyEmailResponse {
    success: boolean;
    message?: string;
    setupToken?: string;
    expiresIn?: number;
    active?: boolean;
    status?: 'PENDING_ADMIN_APPROVAL';
    /** `PENDING_ADMIN_APPROVAL` for a self-registered evaluation owner; that answer still carries `setupToken`. */
    registrationOutcome?: string;
}

export interface SetPasswordResponse {
    success: boolean;
    message?: string;
}

let meInFlight: Promise<any> | null = null;

export const authAPI = {
    login: async (
        identifier: string,
        password: string,
        turnstileToken?: string,
        organization?: string,
    ): Promise<LoginResponse> => {
        const payload: LoginRequest = {
            identifier,
            password,
            ...(turnstileToken ? { turnstileToken } : {}),
            ...(organization ? { organization } : {}),
        };
        const { data } = await api.post('/auth/login', payload);
        return data;
    },
    register: async (payload: RegistrationRequest): Promise<RegistrationResponse> => {
        const { data } = await api.post<RegistrationResponse>('/register', payload, { skipOnlineGuard: true });
        return data;
    },
    registerConfig: async (): Promise<RegistrationConfig> => {
        const { data } = await api.get<{ success: true; data: RegistrationConfig }>('/register/config');
        return data.data;
    },
    resendVerification: async (payload: ResendVerificationRequest): Promise<ResendVerificationResponse> => {
        const { data } = await api.post<ResendVerificationResponse>('/register/resend-verification', payload, { skipOnlineGuard: true });
        return data;
    },
    selectWorkspace: async (
        workspaceSelectionToken: string,
        workspaceOpaqueId: string,
    ): Promise<LoginResponse> => {
        const { data } = await api.post('/auth/select-workspace', {
            workspaceSelectionToken,
            workspaceOpaqueId,
        });
        return data;
    },
    refresh: async () => {
        const { data } = await api.post('/auth/refresh', {});
        return data;
    },
    /** Trade a one-time admin impersonation handoff code for the impersonation session. */
    exchangeImpersonation: async (code: string): Promise<{ token: string; user: User; companyName: string }> => {
        const { data } = await api.post('/auth/impersonation/exchange', { code });
        return data.data;
    },
    logout: async () => {
        await api.post('/auth/logout');
    },
    logoutAll: async () => {
        const { data } = await api.post('/auth/logout-all');
        return data;
    },
    // The shell and the capability hook ask for the profile on the same page load: share one request.
    me: () => {
        meInFlight ??= api.get('/auth/me')
            .then(({ data }) => data)
            .finally(() => { meInFlight = null; });
        return meInFlight;
    },
    getMyMaintenance: async (params?: Record<string, unknown>) => {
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
    changeEmail: async (currentPassword: string, newEmail: string) => {
        const { data } = await api.post('/auth/change-email', { currentPassword, newEmail });
        return data;
    },
    confirmEmailChange: async (token: string) => {
        const { data } = await api.post('/auth/change-email/confirm', { token });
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
