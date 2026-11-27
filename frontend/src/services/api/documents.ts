import api, { API_BASE_URL } from '../client';

export type DocumentRagStatus = 'NOT_INDEXED' | 'QUEUED' | 'PROCESSING' | 'READY' | 'FAILED';
export type DocumentMalwareScanStatus = 'NOT_SCANNED' | 'PENDING' | 'CLEAN' | 'INFECTED' | 'FAILED';

export type ManualCategory =
    | 'MAINTENANCE_RECORD'
    | 'TECHNICAL_MANUAL'
    | 'USER_GUIDE'
    | 'GENERAL';

export interface ManualDocument {
    id: string;
    title: string | null;
    description: string | null;
    fileName: string;
    fileType: string;
    fileSize: number;
    category: ManualCategory;
    facilityId: string | null;
    facility?: { id: string; name: string } | null;
    system?: { id: string; name: string } | null;
    part?: { id: string; name: string } | null;
    createdAt: string;
    revision: number;
    supersedesDocumentId: string | null;
    malwareScanStatus: DocumentMalwareScanStatus;
    malwareScanErrorCode: string | null;
    malwareScannedAt: string | null;
    ragStatus: DocumentRagStatus;
    ragLastAttemptErrorCode: string | null;
    ragChunkCount: number;
    ragPageCount: number | null;
    ragQueuedAt: string | null;
    ragStartedAt: string | null;
    ragIndexedAt: string | null;
    ragLastAttemptAt: string | null;
    ragAttemptCount: number;
    ragIsStale: boolean;
}

export interface ManualRagStatusProjection {
    documentId: string;
    status: DocumentRagStatus;
    lastAttemptErrorCode: string | null;
    chunkCount: number;
    pageCount: number | null;
    queuedAt: string | null;
    startedAt: string | null;
    indexedAt: string | null;
    lastAttemptAt: string | null;
    attemptCount: number;
    isStale: boolean;
}

interface ApiSuccess<T> {
    success: true;
    data: T;
}

export interface ManualUpdateInput {
    title?: string;
    description?: string | null;
    category?: ManualCategory;
    facilityId?: string | null;
    systemId?: string | null;
    partId?: string | null;
}

export class DownloadWindowBlockedError extends Error {
    constructor() {
        super('Download window was blocked');
        this.name = 'DownloadWindowBlockedError';
    }
}

/**
 * Open the popup while the click still has user activation, then preflight the
 * session through the shared axios client. The final navigation remains a
 * normal browser request so both signed storage redirects and local
 * Content-Disposition downloads work without requiring storage CORS.
 */
export function openAuthenticatedDownload(downloadUrl: string): Promise<void> {
    const popup = window.open('about:blank', '_blank');
    if (!popup) return Promise.reject(new DownloadWindowBlockedError());

    popup.opener = null;
    return api.get('/auth/me', { headers: { 'Cache-Control': 'no-cache' } })
        .then(() => {
            popup.location.replace(downloadUrl);
        })
        .catch((error) => {
            popup.close();
            throw error;
        });
}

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
    uploadForCertificate: async (certificateId: string, file: File) => {
        const formData = new FormData();
        formData.append('file', file);
        const { data } = await api.post(`/documents/upload/certificate/${encodeURIComponent(certificateId)}`, formData, {
            headers: { 'Content-Type': 'multipart/form-data' }
        });
        return data;
    },
    getDownloadUrl: (id: string) => `${API_BASE_URL}/documents/${encodeURIComponent(id)}/download`,
    openDownload: (id: string) => openAuthenticatedDownload(documentsAPI.getDownloadUrl(id))
};

export const manualsAPI = {
    getAll: async (params?: Record<string, string>): Promise<ApiSuccess<ManualDocument[]>> => {
        const { data } = await api.get('/manuals', { params });
        return data;
    },
    upload: async (formData: FormData): Promise<ApiSuccess<ManualDocument>> => {
        const { data } = await api.post('/manuals', formData, {
            headers: { 'Content-Type': 'multipart/form-data' }
        });
        return data;
    },
    createRevision: async (id: string, file: File): Promise<ApiSuccess<ManualDocument>> => {
        const formData = new FormData();
        formData.append('file', file);
        const { data } = await api.post(`/manuals/${encodeURIComponent(id)}/revisions`, formData, {
            headers: { 'Content-Type': 'multipart/form-data' }
        });
        return data;
    },
    update: async (id: string, manualData: ManualUpdateInput): Promise<ApiSuccess<ManualDocument>> => {
        const { data } = await api.put(`/manuals/${id}`, manualData);
        return data;
    },
    delete: async (id: string) => {
        const { data } = await api.delete(`/manuals/${id}`);
        return data;
    },
    getRagStatus: async (id: string): Promise<ApiSuccess<ManualRagStatusProjection>> => {
        const { data } = await api.get(`/manuals/${encodeURIComponent(id)}/rag-status`);
        return data;
    },
    retryRagIndex: async (id: string): Promise<ApiSuccess<ManualRagStatusProjection>> => {
        const { data } = await api.post(`/manuals/${encodeURIComponent(id)}/rag-retry`);
        return data;
    },
    getDownloadUrl: (id: string) => `${API_BASE_URL}/manuals/${encodeURIComponent(id)}/download`,
    openDownload: (id: string) => openAuthenticatedDownload(manualsAPI.getDownloadUrl(id))
};
