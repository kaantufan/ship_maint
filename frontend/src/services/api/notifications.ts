import api from '../client';

export const notificationsAPI = {
    getAll: async (params?: Record<string, any>) => {
        const { data } = await api.get('/notifications', { params });
        return data;
    },
    markAsRead: async (id: string) => {
        const { data } = await api.patch(`/notifications/${id}/read`);
        return data;
    },
    markAllRead: async () => {
        const { data } = await api.patch('/notifications/read-all');
        return data;
    },
    delete: async (id: string) => {
        const { data } = await api.delete(`/notifications/${id}`);
        return data;
    },
    getUnreadCount: async () => {
        const { data } = await api.get('/notifications/unread-count');
        return data;
    }
};
