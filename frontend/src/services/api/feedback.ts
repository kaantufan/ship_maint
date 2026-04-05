import api from '../client';

export interface FeedbackInput {
    type: 'BUG' | 'FEATURE_REQUEST' | 'IMPROVEMENT' | 'OTHER';
    title: string;
    description: string;
}

export interface FeedbackItem {
    id: string;
    type: string;
    title: string;
    description: string;
    status: string;
    adminNote: string | null;
    userId: string;
    user: { id: string; name: string; email: string; role?: string };
    createdAt: string;
    updatedAt: string;
}

export interface FeedbackListParams {
    status?: string;
    type?: string;
    page?: number;
    limit?: number;
}

export const feedbackAPI = {
    create: async (input: FeedbackInput) => {
        const { data } = await api.post('/feedback', input);
        return data;
    },

    list: async (params?: FeedbackListParams) => {
        const { data } = await api.get('/feedback', { params });
        return data;
    },

    stats: async () => {
        const { data } = await api.get('/feedback/stats');
        return data;
    },

    update: async (id: string, updates: { status?: string; adminNote?: string }) => {
        const { data } = await api.patch(`/feedback/${id}`, updates);
        return data;
    },

    delete: async (id: string) => {
        const { data } = await api.delete(`/feedback/${id}`);
        return data;
    },
};
