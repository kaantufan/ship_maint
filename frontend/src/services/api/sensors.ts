import api from '../client';
import type {
    TimeEntry,
    CreateSensorReadingInput,
    UpdateThresholdInput,
    SensorFilterOptions,
    SensorSimulationConfig,
} from '../../types/sensors';

export const sensorsAPI = {
    // Sensor management
    getAll: async (filters?: SensorFilterOptions) => {
        const { data } = await api.get('/sensors', { params: filters });
        return data;
    },

    getByPart: async (partId: string) => {
        const { data } = await api.get(`/parts/${partId}/sensors`);
        return data;
    },

    getById: async (sensorId: string) => {
        const { data } = await api.get(`/sensors/${sensorId}`);
        return data;
    },

    // Sensor readings
    getReadings: async (sensorId: string, timeRange: { hours?: number; days?: number }) => {
        const params = timeRange.hours ? { hours: timeRange.hours } : { days: timeRange.days || 7 };
        const { data } = await api.get(`/sensors/${sensorId}/readings`, { params });
        return data;
    },

    getReadingsByPart: async (partId: string, sensorType: string, timeRange: { hours?: number; days?: number }) => {
        const params = {
            ...(timeRange.hours ? { hours: timeRange.hours } : { days: timeRange.days || 7 }),
            sensorType,
        };
        const { data } = await api.get(`/parts/${partId}/sensor-readings`, { params });
        return data;
    },

    createReading: async (input: CreateSensorReadingInput) => {
        const formData = new FormData();
        formData.append('partId', input.partId);
        formData.append('sensorType', input.sensorType);
        formData.append('value', input.value.toString());
        formData.append('unit', input.unit);
        formData.append('timestamp', input.timestamp);
        if (input.notes) formData.append('notes', input.notes);
        if (input.photo) formData.append('photo', input.photo);

        const { data } = await api.post('/sensor-readings', formData, {
            headers: { 'Content-Type': 'multipart/form-data' },
        });
        return data;
    },

    // Thresholds
    getThresholds: async (sensorId: string) => {
        const { data } = await api.get(`/sensors/${sensorId}/thresholds`);
        return data;
    },

    updateThreshold: async (sensorId: string, input: UpdateThresholdInput) => {
        const { data } = await api.put(`/sensors/${sensorId}/thresholds`, input);
        return data;
    },

    saveThresholdProfile: async (sensorId: string, profileName: string, thresholds: UpdateThresholdInput[]) => {
        const { data } = await api.post(`/sensors/${sensorId}/threshold-profiles`, {
            name: profileName,
            thresholds,
        });
        return data;
    },

    loadThresholdProfile: async (sensorId: string, profileId: string) => {
        const { data } = await api.get(`/sensors/${sensorId}/threshold-profiles/${profileId}`);
        return data;
    },

    // Predictions
    getPredictions: async (partId: string) => {
        const { data } = await api.get(`/parts/${partId}/predictions`);
        return data;
    },

    // Latest readings (facility-level)
    getLatest: async (facilityId?: string) => {
        const { data } = await api.get('/sensors/latest', { params: facilityId ? { facilityId } : undefined });
        return data;
    },

    // History (facility-level, by sensor type)
    getHistory: async (facilityId?: string, sensorType?: string, timeWindow?: string) => {
        const { data } = await api.get('/sensors/history', {
            params: { facilityId, sensorType, timeWindow: timeWindow || '1h' },
        });
        return data;
    },

    // Alerts
    getAlerts: async (acknowledged?: boolean) => {
        const { data } = await api.get('/sensor-alerts', { params: { acknowledged } });
        return data;
    },

    acknowledgeAlert: async (alertId: string) => {
        const { data } = await api.post(`/sensor-alerts/${alertId}/acknowledge`);
        return data;
    },

    // Simulator
    getSimulatorStatus: async (sensorId: string) => {
        const { data } = await api.get(`/sensors/${sensorId}/simulator`);
        return data;
    },

    startSimulator: async (sensorId: string, config: SensorSimulationConfig) => {
        const { data } = await api.post(`/sensors/${sensorId}/simulator/start`, config);
        return data;
    },

    stopSimulator: async (sensorId: string) => {
        const { data } = await api.post(`/sensors/${sensorId}/simulator/stop`);
        return data;
    },

    updateSimulatorConfig: async (sensorId: string, config: Partial<SensorSimulationConfig>) => {
        const { data } = await api.put(`/sensors/${sensorId}/simulator`, config);
        return data;
    },
};

export const timeEntriesAPI = {
    getByWorkOrder: async (workOrderId: string) => {
        const { data } = await api.get(`/work-orders/${workOrderId}/time-entries`);
        return data;
    },

    startTimer: async (workOrderId: string, technicianId: string, hourlyRate: number) => {
        const { data } = await api.post(`/work-orders/${workOrderId}/time-entries/start`, {
            technicianId,
            hourlyRate,
        });
        return data;
    },

    stopTimer: async (workOrderId: string, entryId: string, notes?: string) => {
        const { data } = await api.post(`/work-orders/${workOrderId}/time-entries/${entryId}/stop`, {
            notes,
        });
        return data;
    },

    updateEntry: async (workOrderId: string, entryId: string, updates: Partial<TimeEntry>) => {
        const { data } = await api.put(`/work-orders/${workOrderId}/time-entries/${entryId}`, updates);
        return data;
    },

    deleteEntry: async (workOrderId: string, entryId: string) => {
        const { data } = await api.delete(`/work-orders/${workOrderId}/time-entries/${entryId}`);
        return data;
    },
};
