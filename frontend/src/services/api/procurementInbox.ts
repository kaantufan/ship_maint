import api from '../client';

export type ProcurementInboxView = 'pending-approvals' | 'my-requests' | 'purchase-orders';

export interface ProcurementInboxItem {
    kind: 'material-request' | 'purchase-order';
    id: string;
    status: string;
    actionUrl: string;
    facility?: { id: string; name: string };
    requestedBy?: { id: string; name: string };
    reason?: string;
    itemCount?: number;
    poNumber?: string;
    materialRequestId?: string | null;
    vendorName?: string;
    totalAmount?: string | number;
    currency?: string;
    createdAt: string;
    updatedAt: string;
}

export const procurementInboxAPI = {
    list: async (params: { view?: ProcurementInboxView; facilityId?: string } = {}) => {
        const { data } = await api.get<{ data: { view: ProcurementInboxView; items: ProcurementInboxItem[] } }>('/procurement-inbox', { params });
        return data;
    },
    count: async (facilityId?: string) => {
        const { data } = await api.get<{ data: { count: number } }>('/procurement-inbox/count', {
            params: facilityId ? { facilityId } : undefined,
        });
        return data;
    },
};

export default procurementInboxAPI;
