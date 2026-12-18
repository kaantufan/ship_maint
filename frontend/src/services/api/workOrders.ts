import api from '../client';

export const workOrdersAPI = {
    getAll: async (params?: Record<string, any>) => {
        const stringParams = params ? Object.fromEntries(
            Object.entries(params).filter(([, v]) => v !== undefined && v !== '').map(([k, v]) => [k, String(v)])
        ) : undefined;
        const { data } = await api.get('/work-orders', { params: stringParams });
        return data;
    },
    getById: async (id: string) => {
        const { data } = await api.get(`/work-orders/${id}`);
        return data;
    },
    create: async (workOrderData: Record<string, any>) => {
        const { data } = await api.post('/work-orders', workOrderData);
        return data;
    },
    update: async (id: string, workOrderData: Record<string, any>) => {
        const { data } = await api.put(`/work-orders/${id}`, workOrderData);
        return data;
    },
    delete: async (id: string) => {
        const { data } = await api.delete(`/work-orders/${id}`);
        return data;
    },
    changeStatus: async (id: string, status: string, version?: number) => {
        const { data } = await api.patch(`/work-orders/${id}/status`, { status, version });
        return data;
    },
    complete: async (id: string, completionData: Record<string, any>) => {
        const { data } = await api.post(`/work-orders/${id}/complete`, completionData);
        return data;
    },
    assign: async (id: string, assignedToId: string | null, version?: number) => {
        const { data } = await api.patch(`/work-orders/${id}/assign`, { assignedToId, version });
        return data;
    },
    addChecklistItem: async (id: string, description: string) => {
        const { data } = await api.post(`/work-orders/${id}/checklist`, { description });
        return data;
    },
    toggleChecklistItem: async (workOrderId: string, checklistId: string) => {
        const { data } = await api.patch(`/work-orders/${workOrderId}/checklist/${checklistId}`);
        return data;
    },
    deleteChecklistItem: async (workOrderId: string, checklistId: string) => {
        const { data } = await api.delete(`/work-orders/${workOrderId}/checklist/${checklistId}`);
        return data;
    },
    /** Time entries of one work order; an entry without `endTime` is a running timer. */
    getTimeEntries: async (id: string) => {
        const { data } = await api.get(`/time-entries/work-orders/${id}/time-entries`);
        return data;
    },
    getStats: async (facilityId?: string) => {
        const { data } = await api.get('/work-orders/stats/summary', {
            params: facilityId ? { facilityId } : undefined,
        });
        return data;
    },
    setWaitingReason: async (id: string, reasonData: { waitReasonCode?: string | null; waitReasonNote?: string | null }) => {
        const { data } = await api.patch(`/work-orders/${id}/waiting-reason`, reasonData);
        return data;
    },
    checkRepeatIssue: async (partId: string, title: string, days?: number) => {
        const { data } = await api.get('/work-orders/repeat-check', {
            params: { partId, title, ...(days ? { days } : {}) }
        });
        return data;
    },
    getTechnicianSuggestions: async (params: { facilityId?: string; systemId?: string; partId?: string; limit?: number }) => {
        const { data } = await api.get('/work-orders/technician-suggestions', { params });
        return data;
    },
    getAssignablePersonnel: async (facilityId: string) => {
        const { data } = await api.get('/work-orders/assignable-personnel', {
            params: { facilityId }
        });
        return data;
    },

    // Comments
    getComments: async (workOrderId: string, params?: { limit?: number; offset?: number }) => {
        const { data } = await api.get(`/work-orders/${workOrderId}/comments`, { params });
        return data;
    },
    addComment: async (workOrderId: string, content: string, attachments?: Array<{ documentId: string }>) => {
        const { data } = await api.post(`/work-orders/${workOrderId}/comments`, { content, attachments });
        return data;
    },
    updateComment: async (workOrderId: string, commentId: string, content: string, attachments?: Array<{ documentId: string }>) => {
        const { data } = await api.put(`/work-orders/${workOrderId}/comments/${commentId}`, { content, attachments });
        return data;
    },
    deleteComment: async (workOrderId: string, commentId: string) => {
        const { data } = await api.delete(`/work-orders/${workOrderId}/comments/${commentId}`);
        return data;
    }
};
