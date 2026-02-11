import axios from 'axios';
import { useAdminStore } from '../store/adminStore';

const API_BASE_URL = import.meta.env.VITE_API_URL || '/api';

const adminApi = axios.create({
    baseURL: API_BASE_URL,
    timeout: 30000,
    headers: {
        'Content-Type': 'application/json',
    }
});

// Request interceptor to add admin auth token
adminApi.interceptors.request.use(
    (config) => {
        const token = useAdminStore.getState().adminToken;
        if (token) {
            config.headers.Authorization = `Bearer ${token}`;
        }
        return config;
    },
    (error) => Promise.reject(error)
);

// Response interceptor for error handling
adminApi.interceptors.response.use(
    (response) => response,
    (error) => {
        if (error.response?.status === 401) {
            useAdminStore.getState().adminLogout();
            window.location.href = '/admin/login';
        }
        return Promise.reject(error);
    }
);

// ============================================
// ADMIN AUTH
// ============================================
export const adminAuthAPI = {
    login: async (email: string, password: string) => {
        const { data } = await adminApi.post('/auth/admin/login', { email, password });
        return data;
    }
};

// ============================================
// TENANT MANAGEMENT
// ============================================
export const tenantsAPI = {
    getDashboard: async () => {
        const { data } = await adminApi.get('/admin/dashboard');
        return data;
    },
    getAll: async (params?: { page?: number; search?: string; plan?: string; status?: string }) => {
        const { data } = await adminApi.get('/admin/tenants', { params });
        return data;
    },
    getById: async (id: string) => {
        const { data } = await adminApi.get(`/admin/tenants/${id}`);
        return data;
    },
    create: async (tenantData: {
        name: string;
        subdomain: string;
        plan?: string;
        maxUsers?: number;
        maxFacilities?: number;
        billingEmail?: string;
        trialDays?: number;
        adminEmail?: string;
        adminName?: string;
        adminPassword?: string;
    }) => {
        const { data } = await adminApi.post('/admin/tenants', tenantData);
        return data;
    },
    update: async (id: string, tenantData: Record<string, unknown>) => {
        const { data } = await adminApi.patch(`/admin/tenants/${id}`, tenantData);
        return data;
    },
    suspend: async (id: string, reason: string) => {
        const { data } = await adminApi.post(`/admin/tenants/${id}/suspend`, { reason });
        return data;
    },
    activate: async (id: string) => {
        const { data } = await adminApi.post(`/admin/tenants/${id}/activate`);
        return data;
    },
    impersonate: async (id: string) => {
        const { data } = await adminApi.post(`/admin/tenants/${id}/impersonate`);
        return data;
    },
    // Domain management
    addDomain: async (id: string, domain: string) => {
        const { data } = await adminApi.post(`/admin/tenants/${id}/domains`, { domain });
        return data;
    },
    removeDomain: async (id: string, domainId: string) => {
        const { data } = await adminApi.delete(`/admin/tenants/${id}/domains/${domainId}`);
        return data;
    },
    verifyDomain: async (id: string, domainId: string) => {
        const { data } = await adminApi.post(`/admin/tenants/${id}/domains/${domainId}/verify`);
        return data;
    }
};

// ============================================
// AUDIT LOGS
// ============================================
export const auditLogsAPI = {
    getAll: async (params?: { page?: number; adminId?: string; action?: string }) => {
        const { data } = await adminApi.get('/admin/audit-logs', { params });
        return data;
    }
};

export default adminApi;
