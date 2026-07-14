import type {
    InventoryAdjustmentCommand,
    InventoryCapabilities,
    InventoryFacilityAssignmentInput,
    InventoryItem,
} from '@shared/types';
import api from '../client';

type InventoryListParams = {
    facilityId?: string;
    search?: string;
    lowStock?: boolean | 'true' | 'false';
    shortageOnly?: boolean | 'true' | 'false';
    limit?: number;
};

type InventoryCreateInput = Pick<InventoryItem, 'name'> & { facilityId: string } & Partial<Pick<
    InventoryItem,
    'partNumber' | 'description' | 'unit' | 'minimumStock' | 'location' | 'supplierId'
>>;
type InventoryUpdateInput = {
    name?: string;
    partNumber?: string | null;
    description?: string | null;
    unit?: string;
    minimumStock?: number;
    location?: string | null;
    supplierId?: string | null;
    expectedVersion: number;
};

export const inventoryAPI = {
    getCapabilities: async (): Promise<{ success: true; data: InventoryCapabilities }> =>
        (await api.get('/inventory/capabilities')).data,
    getAll: async (params?: InventoryListParams) => (await api.get('/inventory', { params })).data,
    getLegacyUnassigned: async () => (await api.get('/inventory/legacy-unassigned')).data,
    getById: async (id: string) => (await api.get(`/inventory/${id}`)).data,
    create: async (itemData: InventoryCreateInput) => (await api.post('/inventory', itemData)).data,
    /** @deprecated Task 12 removes the pre-facility Inventory page form. */
    createLegacy: async (itemData: unknown) => (await api.post('/inventory', itemData)).data,
    update: async (id: string, itemData: InventoryUpdateInput) => (await api.put(`/inventory/${id}`, itemData)).data,
    delete: async (id: string, expectedVersion: number) =>
        (await api.delete(`/inventory/${id}`, { data: { expectedVersion } })).data,
    adjust: async (id: string, command: InventoryAdjustmentCommand) =>
        (await api.post(`/inventory/${id}/movements`, command)).data,
    /** @deprecated Task 12 migrates the current Inventory page to `adjust`. */
    addMovement: async (id: string, command: unknown) =>
        (await api.post(`/inventory/${id}/movements`, command)).data,
    assignFacility: async (id: string, input: InventoryFacilityAssignmentInput) =>
        (await api.post(`/inventory/${id}/assign-facility`, input)).data,
    getMovements: async (id: string) => (await api.get(`/inventory/${id}/movements`)).data,
    getLowStock: async (facilityId?: string) =>
        (await api.get('/inventory', { params: { lowStock: 'true', facilityId } })).data,
};

export const suppliersAPI = {
    getAll: async () => (await api.get('/suppliers')).data,
    getById: async (id: string) => (await api.get(`/suppliers/${id}`)).data,
    create: async (supplierData: unknown) => (await api.post('/suppliers', supplierData)).data,
    update: async (id: string, supplierData: unknown) => (await api.put(`/suppliers/${id}`, supplierData)).data,
    delete: async (id: string) => (await api.delete(`/suppliers/${id}`)).data,
};
