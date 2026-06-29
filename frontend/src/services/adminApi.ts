import axios from 'axios';
import { useAdminStore } from '../store/adminStore';

const API_BASE_URL = import.meta.env.VITE_API_URL || '/api';

// Helper to get cookie value
function getCookie(name: string): string | null {
    const value = `; ${document.cookie}`;
    const parts = value.split(`; ${name}=`);
    if (parts.length === 2) return parts.pop()?.split(';').shift() || null;
    return null;
}

const adminApi = axios.create({
    baseURL: API_BASE_URL,
    timeout: 30000,
    headers: {
        'Content-Type': 'application/json',
    },
    withCredentials: true,
});

// Request interceptor to add admin auth token + CSRF token
adminApi.interceptors.request.use(
    (config) => {
        const token = useAdminStore.getState().adminToken;
        if (token) {
            config.headers.Authorization = `Bearer ${token}`;
        }

        // Add CSRF token for state-changing requests
        const method = (config.method || 'GET').toUpperCase();
        if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) {
            const csrfToken = getCookie('csrf-token');
            if (csrfToken) {
                config.headers['X-CSRF-Token'] = csrfToken;
            }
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
    login: async (email: string, password: string, turnstileToken?: string) => {
        const { data } = await adminApi.post('/auth/admin/login', { email, password, turnstileToken });
        return data;
    },
    me: async () => {
        const { data } = await adminApi.get('/admin/me');
        return data?.data ?? data;
    },
};

// ============================================
// ANALYTICS API - Ultra Premium Dashboard
// ============================================
export const analyticsAPI = {
    // Platform overview stats
    getOverview: async () => {
        const { data } = await adminApi.get('/admin/analytics/overview');
        return data?.data ?? data;
    },

    // User analytics with period
    getUsers: async (period: '7d' | '30d' | '90d' = '30d') => {
        const { data } = await adminApi.get('/admin/analytics/users', { params: { period } });
        return data?.data ?? data;
    },

    // Detailed user info
    getUserDetails: async (userId: string) => {
        const { data } = await adminApi.get(`/admin/analytics/users/${userId}/details`);
        return data;
    },

    // Work order analytics
    getWorks: async (period: '7d' | '30d' | '90d' = '30d') => {
        const { data } = await adminApi.get('/admin/analytics/works', { params: { period } });
        return data?.data ?? data;
    },

    // Feedback data
    getFeedback: async (page: number = 1, limit: number = 50) => {
        const { data } = await adminApi.get('/admin/analytics/feedback', { params: { page, limit } });
        return data?.data ?? data;
    },

    // Activity logs
    getActivityLogs: async (params?: { limit?: number; userId?: string; action?: string; startDate?: string; endDate?: string }) => {
        const { data } = await adminApi.get('/admin/analytics/activity-logs', { params });
        return data?.data ?? data;
    },


    // AI usage breakdown
    getAiUsage: async (period: '7d' | '30d' | '90d' = '30d') => {
        const { data } = await adminApi.get('/admin/analytics/ai-usage', { params: { period } });
        return data?.data ?? data;
    },

    // System health snapshot
    getSystemHealth: async () => {
        const { data } = await adminApi.get('/admin/analytics/system-health');
        return data?.data ?? data;
    },
    // Company users
    getCompanyUsers: async (companyId: string) => {
        const { data } = await adminApi.get(`/admin/analytics/companies/${companyId}/users`);
        return data;
    },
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
        subdomain?: string;
        plan?: string;
        maxUsers?: number;
        maxFacilities?: number;
        billingEmail?: string;
        trialDays?: number;
        adminEmail?: string;
        adminName?: string;
        adminPassword?: string;
    }) => {
        // Strip empty strings so backend triggers subdomain auto-generation +
        // doesn't choke on optional billing/admin fields that the form leaves blank
        const cleaned: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(tenantData)) {
            if (v === '' || v === undefined || v === null) continue;
            cleaned[k] = v;
        }
        const { data } = await adminApi.post('/admin/tenants', cleaned);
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


// ============================================
// ADMIN USERS (god user CRUD — SUPER_ADMIN only)
// ============================================
export const adminUsersAPI = {
    list: async () => {
        const { data } = await adminApi.get('/admin/users');
        return data?.data ?? data;
    },
    create: async (payload: { email: string; name: string; password: string; role: 'SUPER_ADMIN' | 'PLATFORM_ADMIN' | 'PLATFORM_SUPPORT' }) => {
        const { data } = await adminApi.post('/admin/users', payload);
        return data?.data ?? data;
    },
    update: async (id: string, payload: Partial<{ role: 'SUPER_ADMIN' | 'PLATFORM_ADMIN' | 'PLATFORM_SUPPORT'; isActive: boolean; name: string }>) => {
        const { data } = await adminApi.patch(`/admin/users/${id}`, payload);
        return data?.data ?? data;
    },
    resetPassword: async (id: string, newPassword: string) => {
        const { data } = await adminApi.post(`/admin/users/${id}/reset-password`, { newPassword });
        return data;
    },
    deactivate: async (id: string) => {
        const { data } = await adminApi.delete(`/admin/users/${id}`);
        return data?.data ?? data;
    },
};

export default adminApi;
