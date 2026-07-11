// A-08: Checklist Template API client
import api from '../client';

export type ChecklistFieldType = 'TEXT' | 'NUMBER' | 'PHOTO' | 'SIGNATURE' | 'YES_NO' | 'DROPDOWN';

export interface ChecklistFieldDef {
    id: string;
    label: string;
    type: ChecklistFieldType;
    required: boolean;
    options?: string[]; // for DROPDOWN
    placeholder?: string;
}

export interface ChecklistTemplate {
    id: string;
    name: string;
    description: string | null;
    fields: ChecklistFieldDef[];
    isActive: boolean;
    facilityId: string | null;
    companyId: string;
    createdAt: string;
    updatedAt: string;
}

export interface CreateTemplateInput {
    name: string;
    description?: string;
    fields: ChecklistFieldDef[];
    facilityId?: string | null;
}

export const checklistsAPI = {
    list: async (facilityId?: string): Promise<ChecklistTemplate[]> => {
        const { data } = await api.get('/checklists', {
            params: facilityId ? { facilityId } : {},
        });
        return data.data ?? data;
    },

    get: async (id: string): Promise<ChecklistTemplate> => {
        const { data } = await api.get(`/checklists/${id}`);
        return data.data ?? data;
    },

    create: async (input: CreateTemplateInput): Promise<ChecklistTemplate> => {
        const { data } = await api.post('/checklists', input);
        return data.data ?? data;
    },

    update: async (id: string, input: Partial<CreateTemplateInput & { isActive: boolean }>): Promise<ChecklistTemplate> => {
        const { data } = await api.put(`/checklists/${id}`, input);
        return data.data ?? data;
    },

    clone: async (id: string, newName: string): Promise<ChecklistTemplate> => {
        const { data } = await api.post(`/checklists/${id}/clone`, { name: newName });
        return data.data ?? data;
    },

    submitResponse: async (templateId: string, workOrderId: string, values: Record<string, any>) => {
        const { data } = await api.post(`/checklists/${templateId}/responses`, { workOrderId, values });
        return data.data ?? data;
    },
};
