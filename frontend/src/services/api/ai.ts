import api from '../client';

export const aiAPI = {
  chat: async (data: {
    message: string;
    chatbotType: 'HELP' | 'MANUAL' | 'MAINTENANCE';
    facilityId?: string;
    conversationId?: string;
  }) => {
    const { data: res } = await api.post('/ai/chat', data);
    return res;
  },

  workOrderCopilot: async (data: { workOrderId: string; message: string }) => {
    const { data: res } = await api.post('/ai/work-order-copilot', data);
    return res;
  },

  getConversations: async () => {
    const { data } = await api.get('/ai/conversations');
    return data;
  },

  getConversation: async (id: string) => {
    const { data } = await api.get(`/ai/conversations/${id}`);
    return data;
  },

  deleteConversation: async (id: string) => {
    const { data } = await api.delete(`/ai/conversations/${id}`);
    return data;
  },

  getStatus: async () => {
    const { data } = await api.get('/ai/status');
    return data;
  },
};
