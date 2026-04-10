import api from '../client';

export const workOrderCommentsAPI = {
  getComments: async (workOrderId: string, params?: { limit?: number; offset?: number }) => {
    const { data } = await api.get(`/work-orders/${workOrderId}/comments`, { params });
    return data;
  },

  addComment: async (
    workOrderId: string,
    content: string,
    attachments?: Array<{ url: string; type: string; name: string }>
  ) => {
    const { data } = await api.post(`/work-orders/${workOrderId}/comments`, {
      content,
      attachments
    });
    return data;
  },

  updateComment: async (
    workOrderId: string,
    commentId: string,
    content: string,
    attachments?: Array<{ url: string; type: string; name: string }>
  ) => {
    const { data } = await api.put(`/work-orders/${workOrderId}/comments/${commentId}`, {
      content,
      attachments
    });
    return data;
  },

  deleteComment: async (workOrderId: string, commentId: string) => {
    const { data } = await api.delete(`/work-orders/${workOrderId}/comments/${commentId}`);
    return data;
  }
};

export default workOrderCommentsAPI;
