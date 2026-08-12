import api from '../client';

export interface NotificationRecord {
    id: string;
    type: string;
    title: string;
    message: string;
    isRead: boolean;
    createdAt: string;
    metadata?: { actionUrl?: unknown; facilityId?: unknown; [key: string]: unknown } | null;
}

export const notificationsAPI = {
    getAll: async (params?: Record<string, any>): Promise<{ data: NotificationRecord[]; unreadCount: number; pagination?: { page: number; limit: number; total: number; pages: number } }> => {
        const { data } = await api.get('/notifications', { params });
        return data;
    },
    markAsRead: async (id: string) => {
        const { data } = await api.patch(`/notifications/${id}/read`);
        return data;
    },
    authorizeAction: async (id: string): Promise<{ success: true; data: { notificationId: string; actionUrl: string } }> => {
        const { data } = await api.post(`/notifications/${id}/authorize-action`);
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
