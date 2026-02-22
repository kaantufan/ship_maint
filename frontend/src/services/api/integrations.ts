import api from '../client';

export const apiKeysAPI = {
    list: async () => {
        const { data } = await api.get('/api-keys');
        return data.data;
    },
    create: async (payload: { name: string; permissions?: string[]; expiresAt?: string; rateLimit?: number }) => {
        const { data } = await api.post('/api-keys', payload);
        return data;
    },
    update: async (id: string, payload: { name?: string; permissions?: string[]; rateLimit?: number; expiresAt?: string | null }) => {
        const { data } = await api.put(`/api-keys/${id}`, payload);
        return data.data;
    },
    revoke: async (id: string) => {
        const { data } = await api.delete(`/api-keys/${id}`);
        return data;
    },
    getUsage: async (id: string) => {
        const { data } = await api.get(`/api-keys/${id}/usage`);
        return data.data;
    },
};

export const webhooksAPI = {
    list: async () => {
        const { data } = await api.get('/webhooks');
        return data;
    },
    create: async (payload: { url: string; events: string[]; skipVerification?: boolean }) => {
        const { data } = await api.post('/webhooks', payload);
        return data;
    },
    update: async (id: string, payload: { url?: string; events?: string[]; isActive?: boolean }) => {
        const { data } = await api.put(`/webhooks/${id}`, payload);
        return data.data;
    },
    delete: async (id: string) => {
        const { data } = await api.delete(`/webhooks/${id}`);
        return data;
    },
    test: async (id: string) => {
        const { data } = await api.post(`/webhooks/${id}/test`);
        return data;
    },
};
