import api from '../client';

export interface InventoryStockMovementInput {
    type: 'IN' | 'OUT' | 'TRANSFER' | 'ADJUSTMENT';
    quantity: number;
    reason?: string;
    expectedVersion: number;
}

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
    addMovement: async (id: string, movementData: InventoryStockMovementInput) => {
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
