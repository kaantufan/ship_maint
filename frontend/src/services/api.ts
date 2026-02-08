import axios from 'axios';
import {
    offlineVesselsAPI,
    offlineSystemsAPI,
    offlineMachinesAPI,
    offlinePartsAPI,
    offlineMaintenanceAPI,
    offlineDashboardAPI,
    offlinePersonnelAPI,
    isElectron
} from './offlineAPI';

const api = axios.create({
    baseURL: 'http://localhost:3001/api',
    headers: {
        'Content-Type': 'application/json'
    }
});

/**
 * Check if we should use offline mode.
 * Returns true when running in Electron AND the network is unavailable.
 */
function shouldUseOffline(): boolean {
    if (!isElectron()) return false;
    // Check network store state from localStorage or navigator
    // The sync engine handles setting this via the network store
    return !navigator.onLine;
}

// Add token to requests
api.interceptors.request.use((config) => {
    const token = localStorage.getItem('token');
    if (token) {
        config.headers.Authorization = `Bearer ${token}`;
    }
    return config;
});

// Handle auth errors
api.interceptors.response.use(
    (response) => response,
    (error) => {
        if (error.response?.status === 401) {
            localStorage.removeItem('token');
            window.location.href = '/login';
        }
        return Promise.reject(error);
    }
);

// Auth API
export const authAPI = {
    login: async (email: string, password: string) => {
        const { data } = await api.post('/auth/login', { email, password });
        return data;
    },
    me: async () => {
        const { data } = await api.get('/auth/me');
        return data;
    },
    changePassword: async (currentPassword: string, newPassword: string) => {
        const { data } = await api.post('/auth/change-password', { currentPassword, newPassword });
        return data;
    }
};

// Vessels API
export const vesselsAPI = {
    getAll: async () => {
        if (shouldUseOffline()) return offlineVesselsAPI.getAll();
        const { data } = await api.get('/vessels');
        return data;
    },
    getById: async (id: string) => {
        if (shouldUseOffline()) return offlineVesselsAPI.getById(id);
        const { data } = await api.get(`/vessels/${id}`);
        return data;
    },
    create: async (vessel: { name: string; imoNumber: string; flag?: string; vesselType?: string }) => {
        if (shouldUseOffline()) return offlineVesselsAPI.create(vessel);
        const { data } = await api.post('/vessels', vessel);
        return data;
    },
    update: async (id: string, vessel: any) => {
        if (shouldUseOffline()) return offlineVesselsAPI.update(id, vessel);
        const { data } = await api.put(`/vessels/${id}`, vessel);
        return data;
    },
    delete: async (id: string) => {
        if (shouldUseOffline()) return offlineVesselsAPI.delete(id);
        const { data } = await api.delete(`/vessels/${id}`);
        return data;
    }
};

// Systems API (Gemi alt sistemleri)
export const systemsAPI = {
    getAll: async (vesselId?: string) => {
        if (shouldUseOffline()) return offlineSystemsAPI.getAll(vesselId);
        const { data } = await api.get('/systems', { params: { vesselId } });
        return data;
    },
    getById: async (id: string) => {
        if (shouldUseOffline()) return offlineSystemsAPI.getById(id);
        const { data } = await api.get(`/systems/${id}`);
        return data;
    },
    create: async (system: { name: string; description?: string; vesselId: string }) => {
        if (shouldUseOffline()) return offlineSystemsAPI.create(system);
        const { data } = await api.post('/systems', system);
        return data;
    },
    update: async (id: string, system: { name?: string; description?: string }) => {
        if (shouldUseOffline()) return offlineSystemsAPI.update(id, system);
        const { data } = await api.put(`/systems/${id}`, system);
        return data;
    },
    delete: async (id: string) => {
        if (shouldUseOffline()) return offlineSystemsAPI.delete(id);
        const { data } = await api.delete(`/systems/${id}`);
        return data;
    }
};

// Machines API
export const machinesAPI = {
    getAll: async (systemId?: string) => {
        if (shouldUseOffline()) return offlineMachinesAPI.getAll(systemId);
        const { data } = await api.get('/machines', { params: { systemId } });
        return data;
    },
    getById: async (id: string) => {
        if (shouldUseOffline()) return offlineMachinesAPI.getById(id);
        const { data } = await api.get(`/machines/${id}`);
        return data;
    },
    create: async (machine: {
        name: string;
        manufacturer?: string;
        model?: string;
        serialNumber?: string;
        description?: string;
        systemId: string;
    }) => {
        if (shouldUseOffline()) return offlineMachinesAPI.create(machine);
        const { data } = await api.post('/machines', machine);
        return data;
    },
    update: async (id: string, machine: any) => {
        if (shouldUseOffline()) return offlineMachinesAPI.update(id, machine);
        const { data } = await api.put(`/machines/${id}`, machine);
        return data;
    },
    delete: async (id: string) => {
        if (shouldUseOffline()) return offlineMachinesAPI.delete(id);
        const { data } = await api.delete(`/machines/${id}`);
        return data;
    }
};

// Parts API
export const partsAPI = {
    getAll: async (params?: { machineId?: string; vesselId?: string }) => {
        if (shouldUseOffline()) return offlinePartsAPI.getAll(params);
        const { data } = await api.get('/parts', { params });
        return data;
    },
    getById: async (id: string) => {
        if (shouldUseOffline()) return offlinePartsAPI.getById(id);
        const { data } = await api.get(`/parts/${id}`);
        return data;
    },
    create: async (part: {
        name: string;
        partNumber?: string;
        description?: string;
        criticality?: string;
        maintenanceIntervalDays?: number;
        warningDaysBefore?: number;
        machineId: string;
    }) => {
        if (shouldUseOffline()) return offlinePartsAPI.create(part);
        const { data } = await api.post('/parts', part);
        return data;
    },
    update: async (id: string, part: any) => {
        if (shouldUseOffline()) return offlinePartsAPI.update(id, part);
        const { data } = await api.put(`/parts/${id}`, part);
        return data;
    },
    delete: async (id: string) => {
        if (shouldUseOffline()) return offlinePartsAPI.delete(id);
        const { data } = await api.delete(`/parts/${id}`);
        return data;
    }
};

// Maintenance API
export const maintenanceAPI = {
    getAll: async (params?: { partId?: string; vesselId?: string; status?: string; page?: number; limit?: number }) => {
        if (shouldUseOffline()) return offlineMaintenanceAPI.getAll(params);
        const { data } = await api.get('/maintenance', { params });
        return data;
    },
    getById: async (id: string) => {
        if (shouldUseOffline()) return offlineMaintenanceAPI.getById(id);
        const { data } = await api.get(`/maintenance/${id}`);
        return data;
    },
    create: async (record: {
        partId: string;
        performedDate: string;
        performedTime?: string;
        workDescription: string;
        notes?: string;
    }) => {
        if (shouldUseOffline()) return offlineMaintenanceAPI.create(record);
        const { data } = await api.post('/maintenance', record);
        return data;
    },
    review: async (id: string, status: 'APPROVED' | 'REJECTED', reviewComment?: string) => {
        if (shouldUseOffline()) return offlineMaintenanceAPI.review(id, status, reviewComment);
        const { data } = await api.patch(`/maintenance/${id}/review`, { status, reviewComment });
        return data;
    },
    delete: async (id: string) => {
        if (shouldUseOffline()) return offlineMaintenanceAPI.delete(id);
        const { data } = await api.delete(`/maintenance/${id}`);
        return data;
    }
};

// Dashboard API
export const dashboardAPI = {
    getStats: async () => {
        if (shouldUseOffline()) return offlineDashboardAPI.getStats();
        const { data } = await api.get('/dashboard/stats');
        return data;
    },
    getUpcoming: async (days?: number) => {
        if (shouldUseOffline()) return offlineDashboardAPI.getUpcoming(days);
        const { data } = await api.get('/dashboard/upcoming', { params: { days } });
        return data;
    },
    getOverdue: async () => {
        if (shouldUseOffline()) return offlineDashboardAPI.getOverdue();
        const { data } = await api.get('/dashboard/overdue');
        return data;
    },
    getActivity: async (limit?: number) => {
        if (shouldUseOffline()) return offlineDashboardAPI.getActivity(limit);
        const { data } = await api.get('/dashboard/activity', { params: { limit } });
        return data;
    }
};

// Documents API
export const documentsAPI = {
    upload: async (maintenanceRecordId: string, file: File) => {
        const formData = new FormData();
        formData.append('file', file);
        const { data } = await api.post(`/documents/upload/${maintenanceRecordId}`, formData, {
            headers: { 'Content-Type': 'multipart/form-data' }
        });
        return data;
    },
    delete: async (id: string) => {
        const { data } = await api.delete(`/documents/${id}`);
        return data;
    },
    getDownloadUrl: (id: string) => `http://localhost:3001/api/documents/${id}/download`
};

// Personnel API
export const personnelAPI = {
    getAll: async () => {
        if (shouldUseOffline()) return offlinePersonnelAPI.getAll();
        const { data } = await api.get('/personnel');
        return data;
    },
    getById: async (id: string) => {
        if (shouldUseOffline()) return offlinePersonnelAPI.getById(id);
        const { data } = await api.get(`/personnel/${id}`);
        return data;
    },
    create: async (personnel: {
        name: string;
        email: string;
        rank: string;
        vesselIds?: string[];
        partIds?: string[];
    }) => {
        const { data } = await api.post('/personnel', personnel);
        return data;
    },
    update: async (id: string, personnel: any) => {
        const { data } = await api.put(`/personnel/${id}`, personnel);
        return data;
    },
    delete: async (id: string) => {
        const { data } = await api.delete(`/personnel/${id}`);
        return data;
    },
    resetPassword: async (id: string) => {
        const { data } = await api.post(`/personnel/${id}/reset-password`);
        return data;
    }
};

export default api;
