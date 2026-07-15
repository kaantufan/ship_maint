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

export const tenantAccessAPI = {
    getAll: async (): Promise<TenantAccessListResponse> => {
        const { data } = await api.get('/tenant-access');
        return data;
    },

    create: async (input: CreateTenantAccessInput) => {
        const { data } = await api.post('/tenant-access', input);
        return data;
    },

    changeRole: async (id: string, input: ChangeTenantAccessRoleInput) => {
        const { data } = await api.patch(`/tenant-access/${id}/role`, input);
        return data;
    },

    changeState: async (id: string, input: ChangeTenantAccessStateInput) => {
        const { data } = await api.patch(`/tenant-access/${id}/state`, input);
        return data;
    },

    resetPassword: async (id: string, expectedVersion: string) => {
        const { data } = await api.post(`/tenant-access/${id}/reset-password`, {
            expectedVersion,
        });
        return data;
    },

    resendConfirmation: async (id: string, expectedVersion: string) => {
        const { data } = await api.post(`/tenant-access/${id}/resend-confirmation`, {
            expectedVersion,
        });
        return data;
    },
};
