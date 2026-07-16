import api from '../client';
import type { DecimalString } from '../../lib/decimalString';

export interface WorkOrderMaterialLine {
    id: string;
    workOrderId: string;
    inventoryItemId: string;
    issuedQuantity: DecimalString;
    returnedQuantity: DecimalString;
    unitSnapshot: string;
    itemNameSnapshot: string;
    partNumberSnapshot?: string | null;
    version: number;
    inventoryItem?: {
        id: string;
        name: string;
        unit: string;
        currentStock: DecimalString;
        version: number;
    };
}

export interface WorkOrderMaterialResponse {
    workOrder: { id: string; title: string; status: string; facilityId: string };
    lines: WorkOrderMaterialLine[];
    bomApplied: boolean;
    bomAppliedAt: string | null;
    movements: Array<{
        id: string;
        type: 'IN' | 'OUT' | 'TRANSFER' | 'ADJUSTMENT';
        quantity: DecimalString;
        previousStock: DecimalString;
        newStock: DecimalString;
        reason?: string | null;
        createdAt: string;
        inventoryItem?: { id: string; name: string; unit: string };
        performedBy?: { id: string; name: string } | null;
    }>;
}

export interface ConsumeMaterialInput {
    items: Array<{ inventoryItemId: string; quantity: DecimalString; expectedVersion: number }>;
    idempotencyKey: string;
    reason?: string;
}

export interface ApplyBomInput {
    idempotencyKey: string;
    reason?: string;
}

export interface ReturnMaterialInput {
    inventoryItemId: string;
    quantity: DecimalString;
    lineExpectedVersion: number;
    inventoryExpectedVersion: number;
    idempotencyKey: string;
    reason: string;
}

export const workOrderMaterialsAPI = {
    get: async (workOrderId: string) => (await api.get(`/work-orders/${workOrderId}/materials`)).data as { success: true; data: WorkOrderMaterialResponse },
    applyBom: async (workOrderId: string, input: ApplyBomInput) => (await api.post(`/work-orders/${workOrderId}/materials/apply-bom`, input)).data,
    consume: async (workOrderId: string, input: ConsumeMaterialInput) => (await api.post(`/work-orders/${workOrderId}/materials/consume`, input)).data,
    return: async (workOrderId: string, input: ReturnMaterialInput) => (await api.post(`/work-orders/${workOrderId}/materials/return`, input)).data,
};

export default workOrderMaterialsAPI;
