import api from '../client';

export const demoAPI = {
    seedDemoData: async (sector?: 'MARITIME' | 'MANUFACTURING') => {
        const { data } = await api.post('/demo/seed', sector ? { sector } : {});
        return data;
    },
    /** Irreversible: the backend requires a fresh password re-authentication. */
    clearDemoData: async (currentPassword: string) => {
        const { data } = await api.delete('/demo/clear', { data: { currentPassword } });
        return data;
    },
    completeOnboarding: async () => {
        const { data } = await api.post('/demo/onboarding-complete');
        return data;
    },
};
