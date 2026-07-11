import api from '../client';

export const purchaseOrdersAPI = {
  getAll: async (params?: { 
    page?: number; 
    limit?: number; 
    status?: string; 
    vendorName?: string;
    search?: string;
    facilityId?: string;
    startDate?: string;
    endDate?: string;
  }) => {
    const { data } = await api.get('/purchase-orders', { params });
    return data;
  },

  getById: async (id: string) => {
    const { data } = await api.get(`/purchase-orders/${id}`);
    return data;
  },

  create: async (poData: {
    facilityId: string;
    vendorName: string;
    vendorEmail?: string;
    vendorPhone?: string;
    notes?: string;
    items: Array<{
      partId?: string;
      description: string;
      quantity: number;
      unitPrice: number;
    }>;
  }) => {
    const { data } = await api.post('/purchase-orders', poData);
    return data;
  },

  update: async (id: string, poData: {
    notes?: string;
    items?: Array<{
      partId?: string;
      description: string;
      quantity: number;
      unitPrice: number;
    }>;
  }) => {
    const { data } = await api.put(`/purchase-orders/${id}`, poData);
    return data;
  },

  delete: async (id: string) => {
    const { data } = await api.delete(`/purchase-orders/${id}`);
    return data;
  },

  // Status transitions
  submit: async (id: string) => {
    const { data } = await api.post(`/purchase-orders/${id}/submit`);
    return data;
  },

  approve: async (id: string) => {
    const { data } = await api.post(`/purchase-orders/${id}/approve`);
    return data;
  },

  order: async (id: string) => {
    const { data } = await api.post(`/purchase-orders/${id}/order`);
    return data;
  },

  receive: async (id: string, items: Array<{ itemId: string; receivedQty: number }>) => {
    const { data } = await api.post(`/purchase-orders/${id}/receive`, { items });
    return data;
  },

  cancel: async (id: string) => {
    const { data } = await api.post(`/purchase-orders/${id}/cancel`);
    return data;
  },

  // PDF
  getPdf: async (id: string) => {
    const response = await api.get(`/purchase-orders/${id}/pdf`, { responseType: 'blob' });
    const blob = new Blob([response.data], { type: 'application/pdf' });
    return blob;
  },

  // Stats
  getStats: async (facilityId?: string) => {
    const { data } = await api.get('/purchase-orders/stats', {
      params: facilityId ? { facilityId } : undefined,
    });
    return data;
  },
};
