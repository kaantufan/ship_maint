import api from '../client';
import { parseMoneyDecimalString, parseQuantityDecimalString, type DecimalString } from '../../lib/decimalString';
import { createProcurementIdempotencyKey } from './materialRequests';

export interface PurchaseOrderReceiptItem {
  purchaseOrderItemId: string;
  quantity: DecimalString;
  expectedReceivedQuantity: DecimalString;
  inventoryItemId?: string;
  expectedInventoryVersion?: number;
}

export interface PurchaseOrderMutationOptions {
  expectedVersion?: number;
  idempotencyKey?: string;
}

export interface PurchaseOrderInventoryMappingInput {
  inventoryItemId: string;
  expectedItemVersion: number;
  idempotencyKey: string;
}

export type PurchaseOrderAllowedAction = 'SUBMIT' | 'APPROVE' | 'REJECT' | 'REOPEN' | 'ORDER' | 'RECEIVE' | 'CANCEL';

export interface PurchaseOrder {
  id: string;
  facilityId: string;
  status: string;
  version: number;
  allowedActions?: PurchaseOrderAllowedAction[];
  [key: string]: unknown;
}

type CommercialDecimalInput = DecimalString | string | number;

function canonicalQuantity(value: CommercialDecimalInput): DecimalString {
  return parseQuantityDecimalString(typeof value === 'number' ? String(value) : value);
}

function canonicalMoney(value: CommercialDecimalInput): DecimalString {
  return parseMoneyDecimalString(typeof value === 'number' ? String(value) : value);
}

function mutationConfig(prefix: string, options?: PurchaseOrderMutationOptions) {
  return {
    headers: { 'Idempotency-Key': options?.idempotencyKey ?? createProcurementIdempotencyKey(prefix) },
  };
}

export const purchaseOrdersAPI = {
  getAll: async (params?: { 
    page?: number; 
    limit?: number; 
    status?: string; 
    vendorName?: string;
    search?: string;
    facilityId?: string;
    startDate?: string;
    endDate?: string;
  }) => {
    const { data } = await api.get('/purchase-orders', { params });
    return data;
  },

  getById: async (id: string) => {
    const { data } = await api.get(`/purchase-orders/${id}`);
    return data;
  },

  create: async (poData: {
    facilityId: string;
    vendorName: string;
    vendorEmail?: string;
    vendorPhone?: string;
    notes?: string;
    items: Array<{
      partId?: string;
      description: string;
      /** Number remains accepted for old callers; the HTTP payload is string-only. */
      quantity: CommercialDecimalInput;
      unitPrice: CommercialDecimalInput;
    }>;
  }, options: PurchaseOrderMutationOptions = {}) => {
    const { data } = await api.post('/purchase-orders', {
      ...poData,
      items: poData.items.map((item) => ({
        ...item,
        quantity: canonicalQuantity(item.quantity),
        unitPrice: canonicalMoney(item.unitPrice),
      })),
    }, mutationConfig('purchase-order-create', options));
    return data;
  },

  update: async (id: string, poData: {
    expectedVersion?: number;
    notes?: string;
    vendorName?: string;
    vendorEmail?: string | null;
    vendorPhone?: string | null;
    expectedDate?: string | null;
    items?: Array<{
      partId?: string;
      description: string;
      quantity: CommercialDecimalInput;
      unitPrice: CommercialDecimalInput;
    }>;
  }, options: PurchaseOrderMutationOptions = {}) => {
    const payload: Record<string, unknown> = { ...poData };
    delete payload.expectedVersion;
    const expectedVersion = options.expectedVersion ?? poData.expectedVersion;
    if (expectedVersion !== undefined) payload.expectedVersion = expectedVersion;
    if (poData.items) {
      payload.items = poData.items.map((item) => ({
        ...item,
        quantity: canonicalQuantity(item.quantity),
        unitPrice: canonicalMoney(item.unitPrice),
      }));
    }
    const { data } = await api.put(`/purchase-orders/${id}`, payload, mutationConfig('purchase-order-update', options));
    return data;
  },

  delete: async (id: string) => {
    const { data } = await api.delete(`/purchase-orders/${id}`);
    return data;
  },

  // Status transitions
  submit: async (id: string, options: PurchaseOrderMutationOptions = {}) => {
    const { data } = await api.post(`/purchase-orders/${id}/submit`, {
      expectedVersion: options.expectedVersion,
    }, mutationConfig('purchase-order-submit', options));
    return data;
  },

  approve: async (id: string, options: PurchaseOrderMutationOptions = {}) => {
    const { data } = await api.post(`/purchase-orders/${id}/approve`, {
      expectedVersion: options.expectedVersion,
    }, mutationConfig('purchase-order-approve', options));
    return data;
  },

  reject: async (id: string, reason: string, options: PurchaseOrderMutationOptions = {}) => {
    const { data } = await api.post(`/purchase-orders/${id}/reject`, {
      expectedVersion: options.expectedVersion,
      reason,
    }, mutationConfig('purchase-order-reject', options));
    return data;
  },

  reopen: async (id: string, options: PurchaseOrderMutationOptions = {}) => {
    const { data } = await api.post(`/purchase-orders/${id}/reopen`, {
      expectedVersion: options.expectedVersion,
    }, mutationConfig('purchase-order-reopen', options));
    return data;
  },

  order: async (id: string, options: PurchaseOrderMutationOptions = {}) => {
    const { data } = await api.post(`/purchase-orders/${id}/order`, {
      expectedVersion: options.expectedVersion,
    }, mutationConfig('purchase-order-send', options));
    return data;
  },

  mapInventoryItem: async (purchaseOrderId: string, itemId: string, input: PurchaseOrderInventoryMappingInput) => {
    const { data } = await api.post(`/purchase-orders/${purchaseOrderId}/items/${itemId}/inventory-mapping`, input);
    return data;
  },

  receiveDurable: async (id: string, items: PurchaseOrderReceiptItem[], options: PurchaseOrderMutationOptions = {}) => {
    const { data } = await api.post(`/purchase-orders/${id}/receive`, {
      expectedPurchaseOrderVersion: options.expectedVersion,
      items,
    }, mutationConfig('purchase-receipt', options));
    return data;
  },

  /** Backwards-compatible name for callers that submit a durable receipt. */
  receive: async (id: string, items: PurchaseOrderReceiptItem[], options: PurchaseOrderMutationOptions = {}) => {
    return purchaseOrdersAPI.receiveDurable(id, items, options);
  },

  cancel: async (id: string, options: PurchaseOrderMutationOptions = {}) => {
    const { data } = await api.post(`/purchase-orders/${id}/cancel`, {
      expectedVersion: options.expectedVersion,
    }, mutationConfig('purchase-order-cancel', options));
    return data;
  },

  // PDF
  getPdf: async (id: string) => {
    const response = await api.get(`/purchase-orders/${id}/pdf`, { responseType: 'blob' });
    const blob = new Blob([response.data], { type: 'application/pdf' });
    return blob;
  },

  // Stats
  getStats: async (facilityId?: string) => {
    const { data } = await api.get('/purchase-orders/stats', {
      params: facilityId ? { facilityId } : undefined,
    });
    return data;
  },
};
