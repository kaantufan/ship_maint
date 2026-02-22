import api from '../client';

export const qrAPI = {
    getQRInfo: async (entityType: string, entityId: string) => {
        const { data } = await api.get(`/qr/${entityType}/${entityId}/info`);
        return data;
    },
    getQRPngUrl: (entityType: string, entityId: string, width?: number) => {
        const base = api.defaults.baseURL || '';
        const w = width ? `?width=${width}` : '';
        return `${base}/qr/${entityType}/${entityId}${w}`;
    },
    getQRSvgUrl: (entityType: string, entityId: string) => {
        const base = api.defaults.baseURL || '';
        return `${base}/qr/${entityType}/${entityId}/svg`;
    },
    batchGenerate: async (items: { entityType: string; entityId: string }[]) => {
        const response = await api.post('/qr/batch', { items }, { responseType: 'blob' });
        return response.data;
    },
    getLabels: async (facilityId: string) => {
        const { data } = await api.get(`/qr/labels/${facilityId}`);
        return data;
    },
};
