import api from '../client';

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
    }
};

export const dashboardLayoutAPI = {
    getAll: async (facilityId?: string) => {
        const { data } = await api.get('/dashboard/layouts', { params: facilityId ? { facilityId } : undefined });
        return data;
    },
    save: async (layout: any) => {
        const { data } = await api.post('/dashboard/layouts', layout);
        return data;
    },
    delete: async (layoutId: string) => {
        const { data } = await api.delete(`/dashboard/layouts/${layoutId}`);
        return data;
    }
};

export const slaAPI = {
    getPerformance: async (facilityId?: string, timeRange?: string) => {
        const { data } = await api.get('/dashboard/sla-performance', { params: { facilityId, timeRange } });
        return data;
    }
};

export const predictionAPI = {
    getAll: async (facilityId?: string) => {
        const { data } = await api.get('/dashboard/predictions', { params: facilityId ? { facilityId } : undefined });
        return data;
    }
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
