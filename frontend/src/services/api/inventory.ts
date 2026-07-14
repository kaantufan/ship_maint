import type {
    InventoryAdjustmentCommand,
    InventoryApiResponse,
    InventoryCapabilities,
    InventoryCommandResult,
    InventoryCreateInput,
    InventoryDeleteResult,
    InventoryFacilityAssignmentInput,
    InventoryItem,
    InventoryListParams,
    InventoryUpdateInput,
    StockMovement,
} from '@shared/types';
import api from '../client';

export type {
    InventoryAdjustmentCommand,
    InventoryCreateInput,
    InventoryFacilityAssignmentInput,
    InventoryListParams,
    InventoryUpdateInput,
} from '@shared/types';

export const inventoryAPI = {
    getCapabilities: async (): Promise<InventoryApiResponse<InventoryCapabilities>> =>
        (await api.get('/inventory/capabilities')).data,
    getAll: async (params?: InventoryListParams): Promise<InventoryApiResponse<InventoryItem[]>> =>
        (await api.get('/inventory', { params })).data,
    getLegacyUnassigned: async (): Promise<InventoryApiResponse<InventoryItem[]>> =>
        (await api.get('/inventory/legacy-unassigned')).data,
    getById: async (id: string): Promise<InventoryApiResponse<InventoryItem>> =>
        (await api.get(`/inventory/${id}`)).data,
    create: async (itemData: InventoryCreateInput): Promise<InventoryApiResponse<InventoryItem>> =>
        (await api.post('/inventory', itemData)).data,
    update: async (id: string, itemData: InventoryUpdateInput): Promise<InventoryApiResponse<InventoryItem>> =>
        (await api.put(`/inventory/${id}`, itemData)).data,
    delete: async (id: string, expectedVersion: number): Promise<InventoryApiResponse<InventoryDeleteResult>> =>
        (await api.delete(`/inventory/${id}`, { data: { expectedVersion } })).data,
    adjust: async (id: string, command: InventoryAdjustmentCommand): Promise<InventoryApiResponse<InventoryCommandResult>> =>
        (await api.post(`/inventory/${id}/movements`, command)).data,
    assignFacility: async (id: string, input: InventoryFacilityAssignmentInput): Promise<InventoryApiResponse<InventoryCommandResult>> =>
        (await api.post(`/inventory/${id}/assign-facility`, input)).data,
    getMovements: async (id: string): Promise<InventoryApiResponse<StockMovement[]>> =>
        (await api.get(`/inventory/${id}/movements`)).data,
    getLowStock: async (facilityId?: string): Promise<InventoryApiResponse<InventoryItem[]>> =>
        (await api.get('/inventory', { params: { lowStock: 'true', facilityId } })).data,
};

export const suppliersAPI = {
    getAll: async () => (await api.get('/suppliers')).data,
    getById: async (id: string) => (await api.get(`/suppliers/${id}`)).data,
    create: async (supplierData: unknown) => (await api.post('/suppliers', supplierData)).data,
    update: async (id: string, supplierData: unknown) => (await api.put(`/suppliers/${id}`, supplierData)).data,
    delete: async (id: string) => (await api.delete(`/suppliers/${id}`)).data,
};
