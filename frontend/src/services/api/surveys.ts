import api from '../client';

// Enums (mirrored from Prisma schema)
export enum SurveyType {
    ANNUAL = 'ANNUAL',
    INTERMEDIATE = 'INTERMEDIATE',
    SPECIAL = 'SPECIAL',
    TAIL_SHAFT = 'TAIL_SHAFT',
    BOILER = 'BOILER',
    SAFETY_EQUIPMENT = 'SAFETY_EQUIPMENT',
    SAFETY_RADIO = 'SAFETY_RADIO',
    SAFETY_CONSTRUCTION = 'SAFETY_CONSTRUCTION',
    LOAD_LINE = 'LOAD_LINE',
    IOPP = 'IOPP',
    ISPP = 'ISPP',
    IAPP = 'IAPP',
    CAS = 'CAS',
    CONTINUOUS = 'CONTINUOUS',
    BOTTOM = 'BOTTOM',
    OTHER = 'OTHER',
}

export enum SurveyStatus {
    SCHEDULED = 'SCHEDULED',
    DUE_SOON = 'DUE_SOON',
    OVERDUE = 'OVERDUE',
    IN_PROGRESS = 'IN_PROGRESS',
    COMPLETED = 'COMPLETED',
    POSTPONED = 'POSTPONED',
}

export enum ClassSociety {
    DNV = 'DNV',
    LLOYDS_REGISTER = 'LLOYDS_REGISTER',
    BUREAU_VERITAS = 'BUREAU_VERITAS',
    ABS = 'ABS',
    NIPPON_KAIJI = 'NIPPON_KAIJI',
    CCS = 'CCS',
    RINA = 'RINA',
    KOREAN_REGISTER = 'KOREAN_REGISTER',
    INDIAN_REGISTER = 'INDIAN_REGISTER',
    TURKISH_LLOYD = 'TURKISH_LLOYD',
    OTHER = 'OTHER',
}

export interface SurveyFinding {
    id: string;
    description: string;
    severity: 'minor' | 'major' | 'critical';
    status: 'open' | 'in_progress' | 'resolved';
    resolvedDate?: string;
    notes?: string;
}

export interface SurveyEvidenceFinding {
    id: string;
    description: string;
    severity: 'MINOR' | 'MAJOR' | 'CRITICAL';
    status: 'OPEN' | 'IN_PROGRESS' | 'CLOSED';
    dueDate: string;
    closedAt: string | null;
    owner: { id: string; name: string };
    correctiveWorkOrder: {
        id: string;
        workOrderNumber: string;
        title: string;
        status: string;
    };
    closureEvidenceDocument: {
        id: string;
        title: string | null;
        fileName: string;
        malwareScanStatus: string;
    } | null;
}

export interface Survey {
    id: string;
    surveyType: SurveyType;
    description: string | null;
    classSociety: ClassSociety;
    surveyorName: string | null;
    surveyorEmail: string | null;
    dueDate: string;
    windowStart: string | null;
    windowEnd: string | null;
    completedDate: string | null;
    status: SurveyStatus;
    findings: SurveyFinding[] | null;
    findingRecords?: SurveyEvidenceFinding[];
    conditions: string | null;
    estimatedCost: number | null;
    actualCost: number | null;
    notes: string | null;
    documentUrl: string | null;
    facilityId: string;
    facility: {
        id: string;
        name: string;
        identifier: string | null;
    };
    createdAt: string;
    updatedAt: string;
}

export interface CreateSurveyData {
    surveyType: SurveyType;
    description?: string;
    classSociety: ClassSociety;
    surveyorName?: string;
    surveyorEmail?: string;
    dueDate: string;
    windowStart?: string;
    windowEnd?: string;
    estimatedCost?: number;
    notes?: string;
    facilityId: string;
    findings?: SurveyFinding[];
}

export interface UpdateSurveyData {
    surveyType?: SurveyType;
    description?: string;
    classSociety?: ClassSociety;
    surveyorName?: string;
    surveyorEmail?: string;
    dueDate?: string;
    windowStart?: string;
    windowEnd?: string;
    completedDate?: string;
    estimatedCost?: number;
    actualCost?: number;
    notes?: string;
    conditions?: string;
    findings?: SurveyFinding[];
}

export interface SurveyFilters {
    facilityId?: string;
    status?: SurveyStatus | string;
    surveyType?: SurveyType | string;
    classSociety?: ClassSociety | string;
    search?: string;
    dueDateFrom?: string;
    dueDateTo?: string;
}

export interface SurveyStats {
    total: number;
    byStatus: Record<string, number>;
    byType: Record<string, number>;
    overdue: number;
    dueSoon: number;
}

export const surveysAPI = {
    getAll: async (filters: SurveyFilters = {}) => {
        const params = new URLSearchParams();
        Object.entries(filters).forEach(([key, value]) => {
            if (value !== undefined && value !== null && value !== '') {
                params.append(key, String(value));
            }
        });
        const query = params.toString() ? `?${params.toString()}` : '';
        const { data } = await api.get(`/surveys${query}`);
        return data;
    },

    getById: async (id: string) => {
        const { data } = await api.get(`/surveys/${id}`);
        return data;
    },

    getStats: async (facilityId?: string) => {
        const params = facilityId ? `?facilityId=${facilityId}` : '';
        const { data } = await api.get(`/surveys/stats${params}`);
        return data;
    },

    getUpcoming: async (facilityId?: string, days?: number) => {
        const params = new URLSearchParams();
        if (facilityId) params.append('facilityId', facilityId);
        if (days) params.append('days', String(days));
        const query = params.toString() ? `?${params.toString()}` : '';
        const { data } = await api.get(`/surveys/upcoming${query}`);
        return data;
    },

    create: async (surveyData: CreateSurveyData) => {
        const { data } = await api.post('/surveys', surveyData);
        return data;
    },

    update: async (id: string, surveyData: UpdateSurveyData) => {
        const { data } = await api.put(`/surveys/${id}`, surveyData);
        return data;
    },

    updateStatus: async (id: string, status: SurveyStatus) => {
        const { data } = await api.patch(`/surveys/${id}/status`, { status });
        return data;
    },

    /** Hand an in-progress or postponed survey back to its due date (the server picks the status). */
    followDueDate: async (id: string) => {
        const { data } = await api.patch(`/surveys/${id}/status`, { followDueDate: true });
        return data;
    },

    createFinding: async (surveyId: string, finding: {
        description: string;
        severity: SurveyEvidenceFinding['severity'];
        dueDate: string;
        ownerId: string;
        correctiveWorkOrderId: string;
    }) => {
        const { data } = await api.post(`/surveys/${encodeURIComponent(surveyId)}/findings`, finding);
        return data;
    },

    closeFinding: async (surveyId: string, findingId: string, closureEvidenceDocumentId: string) => {
        const { data } = await api.post(
            `/surveys/${encodeURIComponent(surveyId)}/findings/${encodeURIComponent(findingId)}/close`,
            { closureEvidenceDocumentId },
        );
        return data;
    },

    delete: async (id: string) => {
        const { data } = await api.delete(`/surveys/${id}`);
        return data;
    },
};
