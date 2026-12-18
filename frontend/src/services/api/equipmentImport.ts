import api from '../client';

export type EquipmentDuplicateMode = 'skip' | 'import';

export interface EquipmentImportIssue {
    column: string;
    code: string;
    message: string;
    max?: number;
}

export interface EquipmentImportRow {
    rowNumber: number;
    systemName: string;
    name: string;
    partNumber: string | null;
    status: 'ok' | 'duplicate' | 'error';
    issues: EquipmentImportIssue[];
    duplicateOf: { kind: 'file'; rowNumber: number } | { kind: 'existing' } | null;
    newSystem: boolean;
    nextMaintenanceDate: string | null;
    nextMaintenanceHours: number | null;
    /** Due within its warning window (date or hours) as soon as it is imported. */
    dueNow: boolean;
}

export interface EquipmentPlanSummary {
    rows: number;
    ok: number;
    duplicates: number;
    errors: number;
    newSystems: number;
    ifSkip: { parts: number; systems: number; trackingOff: number };
    ifImport: { parts: number; systems: number; trackingOff: number };
}

export interface EquipmentImportPreview {
    fileSha256: string;
    encoding: 'utf-8' | 'windows-1254';
    separator: string;
    ignoredColumns: string[];
    summary: EquipmentPlanSummary;
    rows: EquipmentImportRow[];
}

export interface EquipmentWriteResult {
    partsCreated: number;
    systemsCreated: number;
    systemsUsed: number;
    duplicatesSkipped: number;
    duplicatesImported: number;
    errorRows: number;
    /** Copy only: parts copied with running-hours tracking off (absent in older replayed results). */
    trackingOff?: number;
    replayed: boolean;
}

function csvForm(file: File, fields: Record<string, string>): FormData {
    const form = new FormData();
    // Text fields first: the server reads them before the file stream.
    for (const [key, value] of Object.entries(fields)) form.append(key, value);
    form.append('file', file);
    return form;
}

const multipart = { headers: { 'Content-Type': 'multipart/form-data' } };

export const equipmentImportAPI = {
    preview: async (facilityId: string, file: File, locale: string): Promise<EquipmentImportPreview> => {
        const { data } = await api.post(`/facilities/${facilityId}/equipment-import/preview`, csvForm(file, { locale }), multipart);
        return data.data;
    },
    import: async (
        facilityId: string,
        file: File,
        input: { locale: string; fileSha256: string; duplicates: EquipmentDuplicateMode; operationId: string },
    ): Promise<EquipmentWriteResult> => {
        const { data } = await api.post(`/facilities/${facilityId}/equipment-import`, csvForm(file, input), multipart);
        return data.data;
    },
    copyPreview: async (facilityId: string, sourceFacilityId: string): Promise<{ summary: EquipmentPlanSummary }> => {
        const { data } = await api.get(`/facilities/${facilityId}/equipment-copy/preview`, { params: { sourceFacilityId } });
        return data.data;
    },
    copy: async (
        facilityId: string,
        input: { sourceFacilityId: string; duplicates: EquipmentDuplicateMode; operationId: string },
    ): Promise<EquipmentWriteResult> => {
        const { data } = await api.post(`/facilities/${facilityId}/equipment-copy`, input);
        return data.data;
    },
};
