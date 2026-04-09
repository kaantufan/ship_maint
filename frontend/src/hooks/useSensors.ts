import { useQuery, useMutation, useQueryClient, type UseQueryOptions } from '@tanstack/react-query';
import { sensorsAPI, timeEntriesAPI } from '../services/api/sensors';
import { queryKeys } from '../services/queryKeys';
import type {
    Sensor,
    SensorReading,
    SensorThreshold,
    PredictionData,
    TimeEntry,
    UpdateThresholdInput,
    SensorAlert,
    SensorSimulationConfig,
    SensorFilterOptions,
} from '../types/sensors';

// ============================================
// SENSOR QUERIES
// ============================================

export function useSensors(filters?: SensorFilterOptions, options?: UseQueryOptions) {
    return useQuery({
        queryKey: queryKeys.sensors.all(filters),
        queryFn: async () => {
            const response = await sensorsAPI.getAll(filters);
            return response.data as Sensor[];
        },
        ...options,
    });
}

export function useSensorsByPart(partId: string, options?: UseQueryOptions) {
    return useQuery({
        queryKey: queryKeys.sensors.byPart(partId),
        queryFn: async () => {
            const response = await sensorsAPI.getByPart(partId);
            return response.data as Sensor[];
        },
        enabled: !!partId,
        ...options,
    });
}

export function useSensorReadings(
    sensorId: string,
    timeRange: { hours?: number; days?: number } = { days: 7 },
    options?: UseQueryOptions
) {
    return useQuery({
        queryKey: queryKeys.sensors.readings(sensorId, timeRange),
        queryFn: async () => {
            const response = await sensorsAPI.getReadings(sensorId, timeRange);
            return response.data as SensorReading[];
        },
        enabled: !!sensorId,
        ...options,
    });
}

export function useSensorReadingsByPart(
    partId: string,
    sensorType: string,
    timeRange: { hours?: number; days?: number } = { days: 7 },
    options?: UseQueryOptions
) {
    return useQuery({
        queryKey: queryKeys.sensors.readingsByPart(partId, sensorType, timeRange),
        queryFn: async () => {
            const response = await sensorsAPI.getReadingsByPart(partId, sensorType, timeRange);
            return response.data as SensorReading[];
        },
        enabled: !!partId && !!sensorType,
        ...options,
    });
}

export function useSensorThresholds(sensorId: string, options?: UseQueryOptions) {
    return useQuery({
        queryKey: queryKeys.sensors.thresholds(sensorId),
        queryFn: async () => {
            const response = await sensorsAPI.getThresholds(sensorId);
            return response.data as SensorThreshold[];
        },
        enabled: !!sensorId,
        ...options,
    });
}

export function usePredictions(partId: string, options?: UseQueryOptions) {
    return useQuery({
        queryKey: queryKeys.sensors.predictions(partId),
        queryFn: async () => {
            const response = await sensorsAPI.getPredictions(partId);
            return response.data as PredictionData;
        },
        enabled: !!partId,
        ...options,
    });
}

export function useSensorAlerts(acknowledged?: boolean, options?: UseQueryOptions) {
    return useQuery({
        queryKey: queryKeys.sensors.alerts(acknowledged),
        queryFn: async () => {
            const response = await sensorsAPI.getAlerts(acknowledged);
            return response.data as SensorAlert[];
        },
        ...options,
    });
}

export function useSimulatorStatus(sensorId: string, options?: UseQueryOptions) {
    return useQuery({
        queryKey: queryKeys.sensors.simulator(sensorId),
        queryFn: async () => {
            const response = await sensorsAPI.getSimulatorStatus(sensorId);
            return response.data;
        },
        enabled: !!sensorId,
        refetchInterval: 5000,
        ...options,
    });
}

// ============================================
// TIME ENTRY QUERIES
// ============================================

export function useTimeEntries(workOrderId: string, options?: UseQueryOptions) {
    return useQuery({
        queryKey: queryKeys.timeEntries.byWorkOrder(workOrderId),
        queryFn: async () => {
            const response = await timeEntriesAPI.getByWorkOrder(workOrderId);
            return response.data as TimeEntry[];
        },
        enabled: !!workOrderId,
        ...options,
    });
}

// ============================================
// MUTATIONS
// ============================================

export function useCreateSensorReading() {
    const queryClient = useQueryClient();

    return useMutation({
        mutationFn: sensorsAPI.createReading,
        onSuccess: (_, variables) => {
            queryClient.invalidateQueries({ queryKey: ['sensor-readings'] });
            queryClient.invalidateQueries({ queryKey: ['sensors'] });
            if (variables.partId) {
                queryClient.invalidateQueries({ queryKey: queryKeys.sensors.byPart(variables.partId) });
            }
        },
    });
}

export function useUpdateThreshold() {
    const queryClient = useQueryClient();

    return useMutation({
        mutationFn: async ({ sensorId, input }: { sensorId: string; input: UpdateThresholdInput }) => {
            return sensorsAPI.updateThreshold(sensorId, input);
        },
        onSuccess: (_, { sensorId }) => {
            queryClient.invalidateQueries({ queryKey: queryKeys.sensors.thresholds(sensorId) });
            queryClient.invalidateQueries({ queryKey: ['sensors'] });
        },
    });
}

export function useAcknowledgeAlert() {
    const queryClient = useQueryClient();

    return useMutation({
        mutationFn: sensorsAPI.acknowledgeAlert,
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: ['sensor-alerts'] });
        },
    });
}

export function useStartTimer() {
    const queryClient = useQueryClient();

    return useMutation({
        mutationFn: async ({
            workOrderId,
            technicianId,
            hourlyRate,
        }: {
            workOrderId: string;
            technicianId: string;
            hourlyRate: number;
        }) => {
            return timeEntriesAPI.startTimer(workOrderId, technicianId, hourlyRate);
        },
        onSuccess: (_, { workOrderId }) => {
            queryClient.invalidateQueries({ queryKey: queryKeys.timeEntries.byWorkOrder(workOrderId) });
            queryClient.invalidateQueries({ queryKey: queryKeys.workOrders.detail(workOrderId) });
        },
    });
}

export function useStopTimer() {
    const queryClient = useQueryClient();

    return useMutation({
        mutationFn: async ({
            workOrderId,
            entryId,
            notes,
        }: {
            workOrderId: string;
            entryId: string;
            notes?: string;
        }) => {
            return timeEntriesAPI.stopTimer(workOrderId, entryId, notes);
        },
        onSuccess: (_, { workOrderId }) => {
            queryClient.invalidateQueries({ queryKey: queryKeys.timeEntries.byWorkOrder(workOrderId) });
            queryClient.invalidateQueries({ queryKey: queryKeys.workOrders.detail(workOrderId) });
        },
    });
}

export function useSimulatorControl() {
    const queryClient = useQueryClient();

    const start = useMutation({
        mutationFn: async ({ sensorId, config }: { sensorId: string; config: SensorSimulationConfig }) => {
            return sensorsAPI.startSimulator(sensorId, config);
        },
        onSuccess: (_, { sensorId }) => {
            queryClient.invalidateQueries({ queryKey: queryKeys.sensors.simulator(sensorId) });
        },
    });

    const stop = useMutation({
        mutationFn: async (sensorId: string) => {
            return sensorsAPI.stopSimulator(sensorId);
        },
        onSuccess: (_, sensorId) => {
            queryClient.invalidateQueries({ queryKey: queryKeys.sensors.simulator(sensorId) });
        },
    });

    return { start, stop };
}
