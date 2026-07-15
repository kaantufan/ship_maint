// A-07: SLA API client
import api from '../client';

export interface SLAConfig {
    id: string;
    name: string;
    responseTimeMin: number;
    resolutionTimeMin: number;
    escalation1Pct: number;
    escalation2Pct: number;
    escalation3Pct: number;
    isActive: boolean;
    // Legacy null-facility configurations are retained for export/audit only.
    // Operational responses always carry a concrete facility, but the server
    // includes this nullable source link on the full admin config payload.
    legacySourceConfigId?: string | null;
    // Operational SLA endpoints are facility-scoped; legacy null-facility
    // configs are export/audit-only and must never reach this client.
    facilityId: string;
    companyId: string;
    createdAt: string;
    updatedAt: string;
}

export interface CreateSLAInput {
    name: string;
    responseTimeMin: number;
    resolutionTimeMin: number;
    escalation1Pct?: number;
    escalation2Pct?: number;
    escalation3Pct?: number;
    facilityId: string;
}

export interface WorkOrderSLAStatus {
    id: string;
    workOrderId: string;
    facilityId: string;
    responseDeadline: string;
    resolutionDeadline: string;
    respondedAt: string | null;
    resolvedAt: string | null;
    escalationLevel: number;
    lastEscalatedAt: string | null;
    createdAt: string;
    // Threshold configuration is included only for the exact tenant ADMIN;
    // non-admin status projections intentionally omit it server-side.
    slaConfig?: SLAConfig;
}

export const slaAPI = {
    list: async (facilityId: string): Promise<SLAConfig[]> => {
        const { data } = await api.get('/sla', { params: { facilityId } });
        return data.data ?? data;
    },

    get: async (id: string): Promise<SLAConfig> => {
        const { data } = await api.get(`/sla/${id}`);
        return data.data ?? data;
    },

    create: async (input: CreateSLAInput): Promise<SLAConfig> => {
        const { data } = await api.post('/sla', input);
        return data.data ?? data;
    },

    update: async (id: string, input: Partial<CreateSLAInput & { isActive: boolean }>): Promise<SLAConfig> => {
        const { data } = await api.put(`/sla/${id}`, input);
        return data.data ?? data;
    },

    attach: async (workOrderId: string, slaConfigId: string) => {
        const { data } = await api.post('/sla/attach', { workOrderId, slaConfigId });
        return data.data ?? data;
    },

    getWorkOrderSLA: async (woId: string): Promise<WorkOrderSLAStatus | null> => {
        const { data } = await api.get(`/sla/work-orders/${woId}`);
        return data.data ?? data;
    },

    breaches: async (facilityId: string): Promise<WorkOrderSLAStatus[]> => {
        const { data } = await api.get('/sla/breaches', { params: { facilityId } });
        return data.data ?? data;
    },
};
