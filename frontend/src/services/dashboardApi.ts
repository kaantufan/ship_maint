import api from './client';

export const dashboardLayoutAPI = {
  getAll: async (facilityId?: string) => {
    const response = await api.get(`/dashboard-layouts${facilityId ? `?facilityId=${facilityId}` : ''}`);
    return response.data;
  },

  getById: async (id: string) => {
    const response = await api.get(`/dashboard-layouts/${id}`);
    return response.data;
  },

  save: async (layout: any) => {
    if (layout.id && layout.id !== 'default') {
      const response = await api.put(`/dashboard-layouts/${layout.id}`, layout);
      return response.data;
    } else {
      const response = await api.post('/dashboard-layouts', layout);
      return response.data;
    }
  },

  delete: async (id: string) => {
    const response = await api.delete(`/dashboard-layouts/${id}`);
    return response.data;
  },

  setDefault: async (id: string) => {
    const response = await api.patch(`/dashboard-layouts/${id}/default`);
    return response.data;
  }
};

export const slaAPI = {
  getPerformance: async (facilityId?: string, timeRange: string = '7d') => {
    const params = new URLSearchParams();
    if (facilityId) params.append('facilityId', facilityId);
    params.append('timeRange', timeRange);
    const response = await api.get(`/sla/performance?${params.toString()}`);
    return response.data;
  }
};

export const sensorAPI = {
  getLatest: async (facilityId?: string) => {
    const response = await api.get(`/sensor-readings/latest${facilityId ? `?facilityId=${facilityId}` : ''}`);
    return response.data;
  },

  getHistory: async (facilityId?: string, sensorType?: string, timeWindow: string = '1h') => {
    const params = new URLSearchParams();
    if (facilityId) params.append('facilityId', facilityId);
    if (sensorType) params.append('sensorType', sensorType);
    params.append('timeWindow', timeWindow);
    const response = await api.get(`/sensor-readings/history?${params.toString()}`);
    return response.data;
  }
};

export const predictionAPI = {
  getAll: async (facilityId?: string) => {
    const response = await api.get(`/predictions${facilityId ? `?facilityId=${facilityId}` : ''}`);
    return response.data;
  },

  getByPart: async (partId: string) => {
    const response = await api.get(`/predictions?partId=${partId}`);
    return response.data;
  }
};
