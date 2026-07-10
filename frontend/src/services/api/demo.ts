import api from '../client';

export const demoAPI = {
    seedDemoData: async (sector?: 'MARITIME' | 'MANUFACTURING') => {
        const { data } = await api.post('/demo/seed', sector ? { sector } : {});
        return data;
    },
    clearDemoData: async () => {
        const { data } = await api.delete('/demo/clear');
        return data;
    },
    completeOnboarding: async () => {
        const { data } = await api.post('/demo/onboarding-complete');
        return data;
    },
};
