import api from '../client';
import type { CapabilityMap } from '../../config/capabilityRegistry';

export interface FacilityFeaturesPayload {
    facilityId: string;
    sector: string;
    sectorName?: string;
    sectorIcon?: string;
    slaEnabled?: boolean;
    features: string[];
    capabilities: CapabilityMap;
    authzEpoch: string;
    terminology?: Record<string, string>;
}

export const facilitiesAPI = {
    getAll: async () => {
        const { data } = await api.get('/facilities');
        return data;
    },
    getById: async (id: string) => {
        const { data } = await api.get(`/facilities/${id}`);
        return data;
    },
    getFeatures: async (id: string) => {
        const { data } = await api.get<{ data: FacilityFeaturesPayload }>(`/facilities/${id}/features`);
        return data as { data: FacilityFeaturesPayload };
    },
    getSectors: async () => {
        const { data } = await api.get('/facilities/meta/sectors');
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
    setSlaModule: async (id: string, enabled: boolean) => {
        const { data } = await api.patch(`/facilities/${id}/modules/sla`, { enabled });
        return data;
    },
    delete: async (id: string) => {
        const { data } = await api.delete(`/facilities/${id}`);
        return data;
    }
};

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
