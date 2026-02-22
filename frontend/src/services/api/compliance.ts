import api from '../client';

export const complianceAPI = {
    // Frameworks
    getFrameworks: async () => {
        const { data } = await api.get('/compliance/frameworks');
        return data;
    },
    getFramework: async (id: string, facilityId?: string) => {
        const { data } = await api.get(`/compliance/frameworks/${id}`, {
            params: facilityId ? { facilityId } : undefined
        });
        return data;
    },
    seedISM: async (facilityId: string) => {
        const { data } = await api.post('/compliance/frameworks/seed-ism', { facilityId });
        return data;
    },

    // Checks
    getChecks: async (params: Record<string, any> = {}) => {
        const { data } = await api.get('/compliance/checks', { params });
        return data;
    },
    updateCheck: async (id: string, checkData: Record<string, any>) => {
        const { data } = await api.put(`/compliance/checks/${id}`, checkData);
        return data;
    },
    bulkAssess: async (checkIds: string[], status: string, notes?: string) => {
        const { data } = await api.post('/compliance/checks/bulk-assess', { checkIds, status, notes });
        return data;
    },

    // Score & Gaps
    getScore: async (facilityId: string, frameworkId?: string) => {
        const { data } = await api.get(`/compliance/score/${facilityId}`, {
            params: frameworkId ? { frameworkId } : undefined
        });
        return data;
    },
    getGaps: async (facilityId: string, frameworkId?: string) => {
        const { data } = await api.get(`/compliance/gaps/${facilityId}`, {
            params: frameworkId ? { frameworkId } : undefined
        });
        return data;
    },

    // PSC Readiness
    getPSCReadiness: async (facilityId: string) => {
        const { data } = await api.get(`/compliance/psc-readiness/${facilityId}`);
        return data;
    },
};
