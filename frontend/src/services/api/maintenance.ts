import api from '../client';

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
    },
    // Photo endpoints
    getPhotos: async (recordId: string) => {
        const { data } = await api.get(`/maintenance/${recordId}/photos`);
        return data;
    },
    uploadPhotos: async (recordId: string, files: File[]) => {
        const formData = new FormData();
        files.forEach(file => formData.append('photos', file));
        const { data } = await api.post(`/maintenance/${recordId}/photos`, formData, {
            headers: { 'Content-Type': 'multipart/form-data' },
        });
        return data;
    },
    deletePhoto: async (recordId: string, photoId: string) => {
        const { data } = await api.delete(`/maintenance/${recordId}/photos/${photoId}`);
        return data;
    },
    getPlan: async (params: Record<string, string>): Promise<MaintenancePlanResponse> => {
        const { data } = await api.get('/maintenance-plan', { params });
        return data;
    },
};

export type MaintenancePlanStatus = 'OVERDUE' | 'DUE_SOON' | 'PLANNED';

export interface MaintenancePlanRow {
    id: string;
    name: string;
    partNumber: string | null;
    facility: { id: string; name: string };
    system: { id: string; name: string };
    hoursTracked: boolean;
    intervalDays: number;
    intervalHours: number | null;
    lastMaintenanceDate: string | null;
    lastMaintenanceHours: number | null;
    nextMaintenanceDate: string | null;
    nextMaintenanceHours: number | null;
    currentRunningHours: number | null;
    status: MaintenancePlanStatus;
    daysRemaining: number | null;
    daysOverdue: number | null;
    hoursRemaining: number | null;
    openWorkOrder: { id: string; workOrderNumber: string; status: string } | null;
}

export interface MaintenancePlanResponse {
    data: MaintenancePlanRow[];
    pagination: { page: number; limit: number; total: number; pages: number };
    counts: Record<MaintenancePlanStatus, number>;
    scope: { equipment: number; scheduled: number };
}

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
