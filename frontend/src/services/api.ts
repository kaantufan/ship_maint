import axios from 'axios';
import { useAuthStore } from '../store/authStore';

const API_BASE_URL = import.meta.env.VITE_API_URL || '/api';

const api = axios.create({
    baseURL: API_BASE_URL,
    timeout: 30000,
    headers: {
        'Content-Type': 'application/json',
    }
});

// Request interceptor to add auth token
api.interceptors.request.use(
    (config) => {
        const token = useAuthStore.getState().token;
        if (token) {
            config.headers.Authorization = `Bearer ${token}`;
        }
        return config;
    },
    (error) => Promise.reject(error)
);

// Response interceptor for error handling
api.interceptors.response.use(
    (response) => response,
    (error) => {
        if (error.response?.status === 401) {
            useAuthStore.getState().logout();
            window.location.href = '/login';
        }
        return Promise.reject(error);
    }
);

// ============================================
// AUTH
// ============================================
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
    },
    branding: async () => {
        const { data } = await api.get('/auth/branding');
        return data;
    }
};

// ============================================
// FACILITIES
// ============================================
export const facilitiesAPI = {
    getAll: async () => {
        const { data } = await api.get('/facilities');
        return data;
    },
    getById: async (id: string) => {
        const { data } = await api.get(`/facilities/${id}`);
        return data;
    },
    create: async (facilityData: any) => {
        const { data } = await api.post('/facilities', facilityData);
        return data;
    },
    update: async (id: string, facilityData: any) => {
        const { data } = await api.put(`/facilities/${id}`, facilityData);
        return data;
    },
    delete: async (id: string) => {
        const { data } = await api.delete(`/facilities/${id}`);
        return data;
    }
};

// ============================================
// FACILITY TYPES
// ============================================
export const facilityTypesAPI = {
    getAll: async () => {
        const { data } = await api.get('/facility-types');
        return data;
    },
    create: async (typeData: any) => {
        const { data } = await api.post('/facility-types', typeData);
        return data;
    },
    update: async (id: string, typeData: any) => {
        const { data } = await api.put(`/facility-types/${id}`, typeData);
        return data;
    },
    delete: async (id: string) => {
        const { data } = await api.delete(`/facility-types/${id}`);
        return data;
    }
};

// ============================================
// SYSTEMS
// ============================================
export const systemsAPI = {
    getByFacility: async (facilityId: string) => {
        const { data } = await api.get('/systems', { params: { facilityId } });
        return data;
    },
    getAll: async (facilityId?: string) => {
        const { data } = await api.get('/systems', { params: facilityId ? { facilityId } : undefined });
        return data;
    },
    create: async (systemData: any) => {
        const { data } = await api.post('/systems', systemData);
        return data;
    },
    update: async (id: string, systemData: any) => {
        const { data } = await api.put(`/systems/${id}`, systemData);
        return data;
    },
    delete: async (id: string) => {
        const { data } = await api.delete(`/systems/${id}`);
        return data;
    }
};

// ============================================
// PARTS
// ============================================
export const partsAPI = {
    getBySystem: async (systemId: string) => {
        const { data } = await api.get('/parts', { params: { systemId } });
        return data;
    },
    getAll: async (params?: Record<string, string>) => {
        const { data } = await api.get('/parts', { params });
        return data;
    },
    getById: async (id: string) => {
        const { data } = await api.get(`/parts/${id}`);
        return data;
    },
    create: async (partData: any) => {
        const { data } = await api.post('/parts', partData);
        return data;
    },
    update: async (id: string, partData: any) => {
        const { data } = await api.put(`/parts/${id}`, partData);
        return data;
    },
    delete: async (id: string) => {
        const { data } = await api.delete(`/parts/${id}`);
        return data;
    }
};

// ============================================
// MAINTENANCE
// ============================================
export const maintenanceAPI = {
    getAll: async (params?: Record<string, any>) => {
        const stringParams = params ? Object.fromEntries(
            Object.entries(params).map(([k, v]) => [k, String(v)])
        ) : undefined;
        const { data } = await api.get('/maintenance', { params: stringParams });
        return data;
    },
    getById: async (id: string) => {
        const { data } = await api.get(`/maintenance/${id}`);
        return data;
    },
    create: async (maintenanceData: Record<string, any>) => {
        const { data } = await api.post('/maintenance', maintenanceData);
        return data;
    },
    update: async (id: string, maintenanceData: any) => {
        const { data } = await api.put(`/maintenance/${id}`, maintenanceData);
        return data;
    },
    delete: async (id: string) => {
        const { data } = await api.delete(`/maintenance/${id}`);
        return data;
    },
    review: async (id: string, status: string, comment?: string) => {
        const { data } = await api.patch(`/maintenance/${id}/review`, { status, reviewComment: comment });
        return data;
    }
};

// ============================================
// MAINTENANCE TYPES
// ============================================
export const maintenanceTypesAPI = {
    getAll: async () => {
        const { data } = await api.get('/maintenance-types');
        return data;
    },
    create: async (typeData: any) => {
        const { data } = await api.post('/maintenance-types', typeData);
        return data;
    },
    update: async (id: string, typeData: any) => {
        const { data } = await api.put(`/maintenance-types/${id}`, typeData);
        return data;
    },
    delete: async (id: string) => {
        const { data } = await api.delete(`/maintenance-types/${id}`);
        return data;
    }
};

// ============================================
// DASHBOARD
// ============================================
export const dashboardAPI = {
    getStats: async () => {
        const { data } = await api.get('/dashboard/stats');
        return data;
    },
    getUpcoming: async (days?: number) => {
        const { data } = await api.get('/dashboard/upcoming', { params: days ? { days } : undefined });
        return data;
    },
    getOverdue: async () => {
        const { data } = await api.get('/dashboard/overdue');
        return data;
    },
    getActivity: async (limit?: number) => {
        const { data } = await api.get('/dashboard/activity', { params: limit ? { limit } : undefined });
        return data;
    }
};

// ============================================
// PERSONNEL
// ============================================
export const personnelAPI = {
    getAll: async () => {
        const { data } = await api.get('/personnel');
        return data;
    },
    getById: async (id: string) => {
        const { data } = await api.get(`/personnel/${id}`);
        return data;
    },
    create: async (personnelData: any) => {
        const { data } = await api.post('/personnel', personnelData);
        return data;
    },
    update: async (id: string, personnelData: any) => {
        const { data } = await api.put(`/personnel/${id}`, personnelData);
        return data;
    },
    delete: async (id: string) => {
        const { data } = await api.delete(`/personnel/${id}`);
        return data;
    },
    assignFacility: async (userId: string, facilityId: string) => {
        const { data } = await api.post('/personnel/assign-facility', { userId, facilityId });
        return data;
    },
    unassignFacility: async (userId: string, facilityId: string) => {
        const { data } = await api.post('/personnel/unassign-facility', { userId, facilityId });
        return data;
    },
    assignPart: async (userId: string, partId: string) => {
        const { data } = await api.post('/personnel/assign-part', { userId, partId });
        return data;
    },
    unassignPart: async (userId: string, partId: string) => {
        const { data } = await api.post('/personnel/unassign-part', { userId, partId });
        return data;
    },
    resetPassword: async (id: string) => {
        const { data } = await api.post(`/personnel/${id}/reset-password`);
        return data;
    }
};

// ============================================
// RANKS
// ============================================
export const ranksAPI = {
    getAll: async () => {
        const { data } = await api.get('/ranks');
        return data;
    },
    create: async (rankData: any) => {
        const { data } = await api.post('/ranks', rankData);
        return data;
    },
    update: async (id: string, rankData: any) => {
        const { data } = await api.put(`/ranks/${id}`, rankData);
        return data;
    },
    delete: async (id: string) => {
        const { data } = await api.delete(`/ranks/${id}`);
        return data;
    }
};

// ============================================
// DOCUMENTS
// ============================================
export const documentsAPI = {
    getAll: async (params?: Record<string, string>) => {
        const { data } = await api.get('/documents', { params });
        return data;
    },
    upload: async (entityIdOrFormData: string | FormData, file?: File) => {
        let formData: FormData;
        let maintenanceRecordId: string;
        if (entityIdOrFormData instanceof FormData) {
            formData = entityIdOrFormData;
            maintenanceRecordId = formData.get('maintenanceRecordId') as string;
        } else {
            maintenanceRecordId = entityIdOrFormData;
            formData = new FormData();
            if (file) formData.append('file', file);
        }
        const { data } = await api.post(`/documents/upload/${maintenanceRecordId}`, formData, {
            headers: { 'Content-Type': 'multipart/form-data' }
        });
        return data;
    },
    delete: async (id: string) => {
        const { data } = await api.delete(`/documents/${id}`);
        return data;
    },
    getDownloadUrl: (id: string) => `${API_BASE_URL}/documents/${id}/download`
};

// ============================================
// MANUALS
// ============================================
export const manualsAPI = {
    getAll: async (params?: Record<string, string>) => {
        const { data } = await api.get('/manuals', { params });
        return data;
    },
    upload: async (formData: FormData) => {
        const { data } = await api.post('/manuals', formData, {
            headers: { 'Content-Type': 'multipart/form-data' }
        });
        return data;
    },
    update: async (id: string, manualData: any) => {
        const { data } = await api.put(`/manuals/${id}`, manualData);
        return data;
    },
    delete: async (id: string) => {
        const { data } = await api.delete(`/manuals/${id}`);
        return data;
    },
    getDownloadUrl: (id: string) => `${API_BASE_URL}/manuals/${id}/download`
};

// ============================================
// INVENTORY
// ============================================
export const inventoryAPI = {
    getAll: async (params?: Record<string, any>) => {
        const { data } = await api.get('/inventory', { params });
        return data;
    },
    getById: async (id: string) => {
        const { data } = await api.get(`/inventory/${id}`);
        return data;
    },
    create: async (itemData: any) => {
        const { data } = await api.post('/inventory', itemData);
        return data;
    },
    update: async (id: string, itemData: any) => {
        const { data } = await api.put(`/inventory/${id}`, itemData);
        return data;
    },
    delete: async (id: string) => {
        const { data } = await api.delete(`/inventory/${id}`);
        return data;
    },
    addMovement: async (id: string, movementData: any) => {
        const { data } = await api.post(`/inventory/${id}/movements`, movementData);
        return data;
    },
    getMovements: async (id: string) => {
        const { data } = await api.get(`/inventory/${id}/movements`);
        return data;
    },
    getLowStock: async () => {
        const { data } = await api.get('/inventory', { params: { lowStock: 'true' } });
        return data;
    }
};

// ============================================
// SUPPLIERS
// ============================================
export const suppliersAPI = {
    getAll: async () => {
        const { data } = await api.get('/suppliers');
        return data;
    },
    getById: async (id: string) => {
        const { data } = await api.get(`/suppliers/${id}`);
        return data;
    },
    create: async (supplierData: any) => {
        const { data } = await api.post('/suppliers', supplierData);
        return data;
    },
    update: async (id: string, supplierData: any) => {
        const { data } = await api.put(`/suppliers/${id}`, supplierData);
        return data;
    },
    delete: async (id: string) => {
        const { data } = await api.delete(`/suppliers/${id}`);
        return data;
    }
};

// ============================================
// NOTIFICATIONS
// ============================================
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

// ============================================
// WORK ORDERS (İŞ EMİRLERİ)
// ============================================
export const workOrdersAPI = {
    getAll: async (params?: Record<string, any>) => {
        const stringParams = params ? Object.fromEntries(
            Object.entries(params).filter(([, v]) => v !== undefined && v !== '').map(([k, v]) => [k, String(v)])
        ) : undefined;
        const { data } = await api.get('/work-orders', { params: stringParams });
        return data;
    },
    getById: async (id: string) => {
        const { data } = await api.get(`/work-orders/${id}`);
        return data;
    },
    create: async (workOrderData: Record<string, any>) => {
        const { data } = await api.post('/work-orders', workOrderData);
        return data;
    },
    update: async (id: string, workOrderData: Record<string, any>) => {
        const { data } = await api.put(`/work-orders/${id}`, workOrderData);
        return data;
    },
    delete: async (id: string) => {
        const { data } = await api.delete(`/work-orders/${id}`);
        return data;
    },
    changeStatus: async (id: string, status: string) => {
        const { data } = await api.patch(`/work-orders/${id}/status`, { status });
        return data;
    },
    complete: async (id: string, completionData: Record<string, any>) => {
        const { data } = await api.post(`/work-orders/${id}/complete`, completionData);
        return data;
    },
    assign: async (id: string, assignedToId: string | null) => {
        const { data } = await api.patch(`/work-orders/${id}/assign`, { assignedToId });
        return data;
    },
    addChecklistItem: async (id: string, description: string) => {
        const { data } = await api.post(`/work-orders/${id}/checklist`, { description });
        return data;
    },
    toggleChecklistItem: async (workOrderId: string, checklistId: string) => {
        const { data } = await api.patch(`/work-orders/${workOrderId}/checklist/${checklistId}`);
        return data;
    },
    deleteChecklistItem: async (workOrderId: string, checklistId: string) => {
        const { data } = await api.delete(`/work-orders/${workOrderId}/checklist/${checklistId}`);
        return data;
    },
    getStats: async () => {
        const { data } = await api.get('/work-orders/stats/summary');
        return data;
    }
};

export default api;
