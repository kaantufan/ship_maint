import api from '../client';

export const dashboardAPI = {
    getStats: async () => {
        const { data } = await api.get('/dashboard/stats');
        return data;
    },
    getUpcoming: async (days?: number) => {
        const { data } = await api.get('/dashboard/upcoming', { params: days ? { days } : undefined });
        return data;
    },
    getOverdue: async () => {
        const { data } = await api.get('/dashboard/overdue');
        return data;
    },
    getActivity: async (limit?: number) => {
        const { data } = await api.get('/dashboard/activity', { params: limit ? { limit } : undefined });
        return data;
    },
    getRecentActions: async () => {
        const { data } = await api.get('/dashboard/recent-actions');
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
