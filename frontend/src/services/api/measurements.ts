import api from '../client';

// Kept in sync with backend/src/routes/measurements.ts POST '/' validator.
// No RUNNING_HOURS — that value is owned by the RunningHours module (parts.ts runningHoursAPI).
export type MeasurementSensorType =
    | 'TEMPERATURE'
    | 'VIBRATION'
    | 'PRESSURE'
    | 'HUMIDITY'
    | 'CURRENT'
    | 'RPM'
    | 'CUSTOM';

export interface CreateMeasurementInput {
    partId: string;
    sensorType: MeasurementSensorType;
    value: number;
    unit: string;
    recordedAt?: string;
    metadata?: Record<string, unknown>;
}

export const measurementsAPI = {
    create: async (input: CreateMeasurementInput) => {
        const { data } = await api.post('/measurements', input);
        return data;
    },
    getHistory: async (partId: string, params?: { sensorType?: string; limit?: number; startDate?: string; endDate?: string }) => {
        const { data } = await api.get(`/measurements/${partId}/history`, { params });
        return data;
    }
};
