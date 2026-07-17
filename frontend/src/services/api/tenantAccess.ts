import api from '../client';

export type TenantAssignableRole = 'ADMIN' | 'MANAGER' | 'TECHNICIAN' | 'VIEWER' | 'REQUESTER';

export type TenantAccessAction =
    | 'CHANGE_ROLE'
    | 'ACTIVATE'
    | 'DEACTIVATE'
    | 'APPROVE'
    | 'RESTORE'
    | 'RESET_PASSWORD'
    | 'RESEND_CONFIRMATION';

export interface TenantOperationalRank {
    id: string;
    name: string;
}

export type TenantInvitationDeliveryStatus =
    | 'QUEUED'
    | 'SMTP_ACCEPTED'
    | 'PROVIDER_DELIVERED'
    | 'DEFERRED'
    | 'BOUNCED'
    | 'DROPPED'
    | 'COMPLAINED'
    | 'CONFIRMED'
    | 'EXPIRED'
    | 'UNAVAILABLE';

export type TenantInvitationExecutionStatus =
    | 'PENDING'
    | 'PROCESSING'
    | 'SENT'
    | 'FAILED'
    | 'DEAD_LETTER';

export interface TenantInvitationSummary {
    status: TenantInvitationDeliveryStatus;
    executionStatus: TenantInvitationExecutionStatus;
    lastAttemptAt: string | null;
    submittedAt: string | null;
    nextRetryAt: string | null;
    resendAvailableAt: string | null;
    resendAllowed: boolean;
}

export interface TenantAccessUser {
    id: string;
    name: string;
    email: string;
    accessRole: TenantAssignableRole;
    operationalRank: TenantOperationalRank | null;
    status: 'PENDING' | 'APPROVED' | 'REJECTED';
    isActive: boolean;
    emailVerified: boolean;
    twoFactorEnabled: boolean;
    lastActiveAt: string | null;
    version: string;
    allowedActions: TenantAccessAction[];
    assignableRoles: TenantAssignableRole[];
    denialReasons: Partial<Record<TenantAccessAction, string>>;
    invitation: TenantInvitationSummary | null;
}

export interface TenantAccessListResponse {
    data: TenantAccessUser[];
}

export interface CreateTenantAccessInput {
    name: string;
    email: string;
    accessRole: TenantAssignableRole;
}

export interface ChangeTenantAccessRoleInput {
    accessRole: TenantAssignableRole;
    expectedVersion: string;
}

export interface ChangeTenantAccessStateInput {
    action?: 'ACTIVATE' | 'DEACTIVATE' | 'APPROVE' | 'RESTORE';
    isActive?: boolean;
    status?: 'PENDING' | 'APPROVED' | 'REJECTED';
    expectedVersion: string;
}

export interface TenantAccessMutationResponse {
    success: boolean;
    message?: string;
    data: TenantAccessUser;
}

type BackendTenantInvitationDeliveryStatus = Exclude<TenantInvitationDeliveryStatus, 'UNAVAILABLE'>;

const invitationDeliveryStatuses = new Set<BackendTenantInvitationDeliveryStatus>([
    'QUEUED', 'SMTP_ACCEPTED', 'PROVIDER_DELIVERED', 'DEFERRED', 'BOUNCED',
    'DROPPED', 'COMPLAINED', 'CONFIRMED', 'EXPIRED',
]);
const invitationExecutionStatuses = new Set<TenantInvitationExecutionStatus>([
    'PENDING', 'PROCESSING', 'SENT', 'FAILED', 'DEAD_LETTER',
]);

function sanitizeInvitationSummary(value: unknown): TenantInvitationSummary | null {
    if (value === null) return null;
    const unavailableSummary = (): TenantInvitationSummary => ({
        status: 'UNAVAILABLE',
        executionStatus: 'FAILED',
        lastAttemptAt: null,
        submittedAt: null,
        nextRetryAt: null,
        resendAvailableAt: null,
        resendAllowed: false,
    });
    if (typeof value !== 'object' || Array.isArray(value)) return unavailableSummary();
    const invitation = value as Record<string, unknown>;
    if (!invitationDeliveryStatuses.has(invitation.status as BackendTenantInvitationDeliveryStatus)
        || !invitationExecutionStatuses.has(invitation.executionStatus as TenantInvitationExecutionStatus)
        || typeof invitation.resendAllowed !== 'boolean') return unavailableSummary();
    return {
        status: invitation.status as TenantInvitationDeliveryStatus,
        executionStatus: invitation.executionStatus as TenantInvitationExecutionStatus,
        lastAttemptAt: typeof invitation.lastAttemptAt === 'string' ? invitation.lastAttemptAt : null,
        submittedAt: typeof invitation.submittedAt === 'string' ? invitation.submittedAt : null,
        nextRetryAt: typeof invitation.nextRetryAt === 'string' ? invitation.nextRetryAt : null,
        resendAvailableAt: typeof invitation.resendAvailableAt === 'string' ? invitation.resendAvailableAt : null,
        resendAllowed: invitation.resendAllowed,
    };
}

function sanitizeTenantAccessUser<T>(value: T): T {
    if (value === null || typeof value !== 'object' || !('invitation' in value)) return value;
    return {
        ...value,
        invitation: sanitizeInvitationSummary((value as { invitation?: unknown }).invitation),
    };
}

function sanitizeResponse<T extends { data: unknown }>(response: T): T {
    if (Array.isArray(response.data)) {
        return { ...response, data: response.data.map(sanitizeTenantAccessUser) };
    }
    return { ...response, data: sanitizeTenantAccessUser(response.data) };
}

export const tenantAccessAPI = {
    getAll: async (): Promise<TenantAccessListResponse> => {
        const { data } = await api.get('/tenant-access');
        return sanitizeResponse(data) as TenantAccessListResponse;
    },

    create: async (input: CreateTenantAccessInput): Promise<TenantAccessMutationResponse> => {
        const { data } = await api.post('/tenant-access', input);
        return sanitizeResponse(data) as TenantAccessMutationResponse;
    },

    changeRole: async (id: string, input: ChangeTenantAccessRoleInput): Promise<TenantAccessMutationResponse> => {
        const { data } = await api.patch(`/tenant-access/${id}/role`, input);
        return sanitizeResponse(data) as TenantAccessMutationResponse;
    },

    changeState: async (id: string, input: ChangeTenantAccessStateInput): Promise<TenantAccessMutationResponse> => {
        const { data } = await api.patch(`/tenant-access/${id}/state`, input);
        return sanitizeResponse(data) as TenantAccessMutationResponse;
    },

    resetPassword: async (id: string, expectedVersion: string): Promise<TenantAccessMutationResponse> => {
        const { data } = await api.post(`/tenant-access/${id}/reset-password`, {
            expectedVersion,
        });
        return sanitizeResponse(data) as TenantAccessMutationResponse;
    },

    resendConfirmation: async (id: string, expectedVersion: string): Promise<TenantAccessMutationResponse> => {
        const { data } = await api.post(`/tenant-access/${id}/resend-confirmation`, {
            expectedVersion,
        });
        return sanitizeResponse(data) as TenantAccessMutationResponse;
    },
};
