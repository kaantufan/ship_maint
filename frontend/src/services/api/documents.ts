import api from '../client';
import { API_BASE_URL } from '../client';

export const documentsAPI = {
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
    uploadForWorkOrder: async (workOrderId: string, file: File) => {
        const formData = new FormData();
        formData.append('file', file);
        const { data } = await api.post(`/documents/upload/wo/${workOrderId}`, formData, {
            headers: { 'Content-Type': 'multipart/form-data' }
        });
        return data;
    },
    getDownloadUrl: (id: string) => `${API_BASE_URL}/documents/${id}/download`
};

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
