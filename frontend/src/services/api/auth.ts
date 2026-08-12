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
    refreshToken: string;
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

export interface RegistrationRequest {
    companyName: string;
    subdomain: string;
    name: string;
    email: string;
    password: string;
}

export interface VerifyEmailResponse {
    success: boolean;
    message?: string;
    setupToken?: string;
    expiresIn?: number;
    active?: boolean;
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
    register: async (payload: RegistrationRequest) => {
        const { data } = await api.post('/register', payload, { skipOnlineGuard: true } as any);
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
    refresh: async (refreshToken?: string) => {
        const { data } = await api.post('/auth/refresh', { refreshToken });
        return data;
    },
    logout: async () => {
        try {
            await api.post('/auth/logout');
        } catch {
            // Ignore errors on logout
        }
    },
    logoutAll: async () => {
        const { data } = await api.post('/auth/logout-all');
        return data;
    },
    me: async () => {
        const { data } = await api.get('/auth/me');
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
