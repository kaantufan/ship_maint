import api from '../client';

export type CheckStatus = 'not_assessed' | 'compliant' | 'non_compliant' | 'partially_compliant' | 'not_applicable';

export const complianceAPI = {
    // Frameworks
    getFrameworks: async (facilityId?: string) => {
        const params = facilityId ? { facilityId } : {};
        const { data } = await api.get('/compliance/frameworks', { params });
        return data;
    },

    getFramework: async (id: string) => {
        const { data } = await api.get(`/compliance/frameworks/${id}`);
        return data;
    },

    getFrameworkSections: async (id: string, facilityId?: string) => {
        const params = facilityId ? { facilityId } : {};
        const { data } = await api.get(`/compliance/frameworks/${id}/sections`, { params });
        return data;
    },

    getFrameworkStats: async (id: string, facilityId: string) => {
        const { data } = await api.get(`/compliance/frameworks/${id}/stats`, {
            params: { facilityId }
        });
        return data;
    },

    // Sections
    getSectionChecks: async (sectionId: string, facilityId: string) => {
        const { data } = await api.get(`/compliance/sections/${sectionId}/checks`, {
            params: { facilityId }
        });
        return data;
    },

    // Checks
    getCheck: async (id: string) => {
        const { data } = await api.get(`/compliance/checks/${id}`);
        return data;
    },

    updateCheck: async (id: string, updateData: {
        status: CheckStatus;
        notes?: string;
        evidence?: string;
        evidenceDocumentId?: string;
        documentUrl?: string;
        nextReviewDate?: string;
    }) => {
        const { data } = await api.put(`/compliance/checks/${id}`, updateData);
        return data;
    },

    // Facility Overview
    getFacilityOverview: async (facilityId: string) => {
        const { data } = await api.get(`/compliance/facility/${facilityId}/overview`);
        return data;
    }
};
