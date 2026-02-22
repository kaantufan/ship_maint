import api from '../client';

export const surveysAPI = {
    getAll: async (params?: Record<string, any>) => {
        const { data } = await api.get('/surveys', { params });
        return data;
    },
    getById: async (id: string) => {
        const { data } = await api.get(`/surveys/${id}`);
        return data;
    },
    getUpcoming: async (days?: number) => {
        const { data } = await api.get('/surveys/upcoming', { params: days ? { days } : undefined });
        return data;
    },
    getSummary: async (facilityId?: string) => {
        const { data } = await api.get('/surveys/summary', { params: facilityId ? { facilityId } : undefined });
        return data;
    },
    create: async (surveyData: any) => {
        const { data } = await api.post('/surveys', surveyData);
        return data;
    },
    update: async (id: string, surveyData: any) => {
        const { data } = await api.put(`/surveys/${id}`, surveyData);
        return data;
    },
    postpone: async (id: string, postponeData: { newDueDate: string; reason?: string }) => {
        const { data } = await api.post(`/surveys/${id}/postpone`, postponeData);
        return data;
    },
    delete: async (id: string) => {
        const { data } = await api.delete(`/surveys/${id}`);
        return data;
    }
};
