import api from '../client';

export interface SupportMessage { id: string; body: string; senderUserId?: string | null; senderAdminId?: string | null; createdAt: string; senderUser?: { id: string; name: string } | null; }
export interface SupportThread { id: string; companyId: string; subject: string; status: 'OPEN' | 'WAITING_FOR_USER' | 'CLOSED'; createdAt: string; lastMessageAt: string; createdByUser?: { id: string; name: string; email?: string } | null; company?: { id: string; name: string }; messages: SupportMessage[]; }

export const supportAPI = {
    list: async () => (await api.get<{ data: SupportThread[] }>('/support/threads')).data.data,
    get: async (id: string) => (await api.get<{ data: SupportThread }>(`/support/threads/${id}`)).data.data,
    create: async (data: { subject: string; body: string }) => (await api.post<{ data: SupportThread }>('/support/threads', data)).data.data,
    reply: async (id: string, body: string) => (await api.post<{ data: SupportMessage }>(`/support/threads/${id}/messages`, { body })).data.data,
};
