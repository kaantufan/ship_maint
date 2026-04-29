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
    facilityId: string | null;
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
    facilityId?: string | null;
}

export interface WorkOrderSLAStatus {
    id: string;
    workOrderId: string;
    responseDueAt: string;
    resolutionDueAt: string;
    respondedAt: string | null;
    resolvedAt: string | null;
    currentLevel: number;
    isBreached: boolean;
}

export const slaAPI = {
    list: async (): Promise<SLAConfig[]> => {
        const { data } = await api.get('/sla');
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

    breaches: async (): Promise<WorkOrderSLAStatus[]> => {
        const { data } = await api.get('/sla/breaches');
        return data.data ?? data;
    },
};
