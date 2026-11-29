import api from '../client';

export type TenantAssignableRole = 'ADMIN' | 'MANAGER' | 'TECHNICIAN' | 'VIEWER' | 'REQUESTER';

export type TenantAccessAction =
    | 'CHANGE_ROLE'
    | 'ACTIVATE'
    | 'DEACTIVATE'
    | 'APPROVE'
    | 'RESTORE'
    | 'RESET_PASSWORD'
    | 'RESEND_CONFIRMATION'
    | 'RECONCILE_INVITATION';

export interface TenantOperationalRank {
    id: string;
    name: string;
}

export type TenantInvitationDeliveryStatus =
    | 'QUEUED'
    | 'SUBMITTING'
    | 'SUBMISSION_UNKNOWN'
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
    | 'QUARANTINED'
    | 'SENT'
    | 'FAILED'
    | 'DEAD_LETTER';

export interface TenantInvitationSummary {
    outboxId: string;
    version: string;
    status: TenantInvitationDeliveryStatus;
    executionStatus: TenantInvitationExecutionStatus;
    lastAttemptAt: string | null;
    submittedAt: string | null;
    nextRetryAt: string | null;
    resendAvailableAt: string | null;
    resendAllowed: boolean;
    quarantinedAt: string | null;
    reconciliationDecision: TenantInvitationReconciliationDecision | null;
}

export type TenantInvitationReconciliationDecision = 'RETRY_APPROVED' | 'CANCELLED';
export type TenantInvitationReconciliationReasonCode =
    | 'PROVIDER_CONFIRMED_NOT_ACCEPTED'
    | 'EVIDENCE_UNAVAILABLE'
    | 'SECURITY_RESPONSE'
    | 'RECIPIENT_REQUEST';

export interface ReconcileTenantInvitationInput {
    outboxId: string;
    expectedVersion: string;
    expectedOutboxVersion: string;
    decision: TenantInvitationReconciliationDecision;
    reasonCode: TenantInvitationReconciliationReasonCode;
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
    operationalRankId?: string;
}

export interface ChangeTenantAccessRoleInput {
    accessRole: TenantAssignableRole;
    expectedVersion: string;
}

export interface ChangeTenantAccessStateInput {
    action: 'ACTIVATE' | 'DEACTIVATE' | 'APPROVE' | 'RESTORE';
    expectedVersion: string;
}

export interface TenantAccessMutationResponse {
    success: boolean;
    message?: string;
    data: TenantAccessUser;
}

type BackendTenantInvitationDeliveryStatus = Exclude<TenantInvitationDeliveryStatus, 'UNAVAILABLE'>;

const invitationDeliveryStatuses = new Set<BackendTenantInvitationDeliveryStatus>([
    'QUEUED', 'SUBMITTING', 'SUBMISSION_UNKNOWN', 'SMTP_ACCEPTED', 'PROVIDER_DELIVERED', 'DEFERRED', 'BOUNCED',
    'DROPPED', 'COMPLAINED', 'CONFIRMED', 'EXPIRED',
]);
const invitationExecutionStatuses = new Set<TenantInvitationExecutionStatus>([
    'PENDING', 'PROCESSING', 'QUARANTINED', 'SENT', 'FAILED', 'DEAD_LETTER',
]);
const invitationReconciliationDecisions = new Set<TenantInvitationReconciliationDecision>([
    'RETRY_APPROVED', 'CANCELLED',
]);

function isCanonicalIsoTimestamp(value: unknown): value is string {
    if (typeof value !== 'string') return false;
    const parsed = new Date(value);
    return Number.isFinite(parsed.getTime()) && parsed.toISOString() === value;
}

function isCanonicalIsoTimestampOrNull(value: unknown): value is string | null {
    return value === null || isCanonicalIsoTimestamp(value);
}

function unavailableInvitationSummary(): TenantInvitationSummary {
    return {
        outboxId: '',
        version: '',
        status: 'UNAVAILABLE',
        executionStatus: 'FAILED',
        lastAttemptAt: null,
        submittedAt: null,
        nextRetryAt: null,
        resendAvailableAt: null,
        resendAllowed: false,
        quarantinedAt: null,
        reconciliationDecision: null,
    };
}

function sanitizeInvitationSummary(value: unknown): TenantInvitationSummary | null {
    if (value === null) return null;
    if (typeof value !== 'object' || Array.isArray(value)) return unavailableInvitationSummary();
    const invitation = value as Record<string, unknown>;
    const reconciliationDecision = invitation.reconciliationDecision;
    const timestampsValid = [
        invitation.lastAttemptAt,
        invitation.submittedAt,
        invitation.nextRetryAt,
        invitation.resendAvailableAt,
        invitation.quarantinedAt,
    ].every(isCanonicalIsoTimestampOrNull);
    if (!invitationDeliveryStatuses.has(invitation.status as BackendTenantInvitationDeliveryStatus)
        || !invitationExecutionStatuses.has(invitation.executionStatus as TenantInvitationExecutionStatus)
        || typeof invitation.resendAllowed !== 'boolean'
        || typeof invitation.outboxId !== 'string'
        || !/^[A-Za-z0-9_-]{1,128}$/.test(invitation.outboxId)
        || !isCanonicalIsoTimestamp(invitation.version)
        || !timestampsValid
        || !(reconciliationDecision === null
            || invitationReconciliationDecisions.has(reconciliationDecision as TenantInvitationReconciliationDecision))) {
        return unavailableInvitationSummary();
    }
    const status = invitation.status as BackendTenantInvitationDeliveryStatus;
    const executionStatus = invitation.executionStatus as TenantInvitationExecutionStatus;
    const isSubmitting = status === 'SUBMITTING';
    const isUnknown = status === 'SUBMISSION_UNKNOWN';
    const isQuarantined = executionStatus === 'QUARANTINED';
    const isCancelled = reconciliationDecision === 'CANCELLED';
    if ((isSubmitting && executionStatus !== 'PROCESSING')
        || (!isSubmitting && executionStatus === 'PROCESSING' && status === 'SUBMISSION_UNKNOWN')
        || (isQuarantined && (!isUnknown || invitation.quarantinedAt === null))
        || (isUnknown && !((isQuarantined && !isCancelled)
            || (executionStatus === 'DEAD_LETTER' && isCancelled)))
        || ((isSubmitting || isUnknown || isQuarantined) && invitation.resendAllowed)) {
        return unavailableInvitationSummary();
    }
    return {
        outboxId: invitation.outboxId,
        version: invitation.version,
        status,
        executionStatus,
        lastAttemptAt: invitation.lastAttemptAt as string | null,
        submittedAt: invitation.submittedAt as string | null,
        nextRetryAt: invitation.nextRetryAt as string | null,
        resendAvailableAt: invitation.resendAvailableAt as string | null,
        resendAllowed: invitation.resendAllowed,
        quarantinedAt: invitation.quarantinedAt as string | null,
        reconciliationDecision: reconciliationDecision as TenantInvitationReconciliationDecision | null,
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

    reconcileInvitation: async (
        id: string,
        input: ReconcileTenantInvitationInput,
    ): Promise<TenantAccessMutationResponse> => {
        const { data } = await api.post(`/tenant-access/${id}/invitation-reconciliation`, input);
        return sanitizeResponse(data) as TenantAccessMutationResponse;
    },
};
