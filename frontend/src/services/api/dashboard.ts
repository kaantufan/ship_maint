import type { SystemKind } from '@shared/types';
import api from '../client';

export type RoomSystemState = 'overdue' | 'soon' | 'ok';

export interface RoomSystem {
    id: string;
    name: string;
    kind: SystemKind | null;
    state: RoomSystemState;
    overdue: number;
    soon: number;
    next: { id: string; workOrderNumber: string; title: string; dueDate: string } | null;
}

export interface SystemsStatusResponse {
    success: boolean;
    data: { truncated: boolean; systems: RoomSystem[] };
}

export const dashboardAPI = {
    getStats: async (facilityId?: string) => {
        const { data } = await api.get('/dashboard/stats', { params: facilityId ? { facilityId } : undefined });
        return data;
    },
    getUpcoming: async (days?: number, facilityId?: string) => {
        const params: Record<string, any> = {};
        if (days) params.days = days;
        if (facilityId) params.facilityId = facilityId;
        const { data } = await api.get('/dashboard/upcoming', { params: Object.keys(params).length ? params : undefined });
        return data;
    },
    getOverdue: async (facilityId?: string) => {
        const { data } = await api.get('/dashboard/overdue', { params: facilityId ? { facilityId } : undefined });
        return data;
    },
    getOverdueWorkOrders: async (limit?: number, facilityId?: string) => {
        const params: Record<string, any> = {};
        if (limit) params.limit = limit;
        if (facilityId) params.facilityId = facilityId;
        const { data } = await api.get('/dashboard/overdue-work-orders', { params: Object.keys(params).length ? params : undefined });
        return data;
    },
    getActivity: async (limit?: number, facilityId?: string) => {
        const params: Record<string, any> = {};
        if (limit) params.limit = limit;
        if (facilityId) params.facilityId = facilityId;
        const { data } = await api.get('/dashboard/activity', { params: Object.keys(params).length ? params : undefined });
        return data;
    },
    getRecentActions: async (facilityId?: string) => {
        const { data } = await api.get('/dashboard/recent-actions', { params: facilityId ? { facilityId } : undefined });
        return data;
    },
    getSystemsStatus: async (facilityId: string): Promise<SystemsStatusResponse> => {
        const { data } = await api.get<SystemsStatusResponse>('/dashboard/systems-status', { params: { facilityId } });
        return data;
    },
};

export const fleetAPI = {
    getOverview: async () => {
        const { data } = await api.get('/fleet/overview');
        return data;
    },
    getHealthScores: async () => {
        const { data } = await api.get('/fleet/health-scores');
        return data;
    },
    getAlerts: async (limit?: number) => {
        const { data } = await api.get('/fleet/alerts', { params: limit ? { limit } : undefined });
        return data;
    },
    getComparison: async () => {
        const { data } = await api.get('/fleet/comparison');
        return data;
    },
};
