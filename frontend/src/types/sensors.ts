/**
 * Sensor types and interfaces for Neryth CMMS V7 Phase 2
 * Sensor monitoring, prediction, and manual readings
 */

export type SensorType = 
    | 'TEMPERATURE' 
    | 'PRESSURE' 
    | 'VIBRATION' 
    | 'VOLTAGE' 
    | 'CURRENT' 
    | 'HUMIDITY' 
    | 'FLOW_RATE' 
    | 'RPM' 
    | 'RUNNING_HOURS'
    | 'CUSTOM';

export type SensorStatus = 'ACTIVE' | 'INACTIVE' | 'WARNING' | 'CRITICAL' | 'OFFLINE';

export type ThresholdType = 'WARNING' | 'CRITICAL';

export interface Sensor {
    id: string;
    partId: string;
    name: string;
    type: SensorType;
    unit: string;
    status: SensorStatus;
    currentValue: number | null;
    lastReadingAt: string | null;
    facilityId: string;
    facilityName: string;
    partName: string;
    thresholds: SensorThreshold[];
}

export interface SensorReading {
    id: string;
    sensorId: string;
    partId: string;
    value: number;
    unit: string;
    timestamp: string;
    recordedBy: string;
    recordedByName: string;
    notes?: string;
    photoUrl?: string;
}

export interface SensorThreshold {
    id: string;
    sensorId: string;
    type: ThresholdType;
    minValue: number | null;
    maxValue: number | null;
    enabled: boolean;
}

export interface PredictionData {
    partId: string;
    mtbf: number;
    mtbfConfidence: number;
    failureProbability: number;
    estimatedFailureDate: string | null;
    healthScore: number;
    trend: 'IMPROVING' | 'STABLE' | 'DEGRADING' | 'CRITICAL';
    daysUntilMaintenance: number | null;
    recommendations: string[];
}

export interface TimeEntry {
    id: string;
    workOrderId: string;
    technicianId: string;
    technicianName: string;
    startTime: string;
    endTime: string | null;
    duration: number;
    hourlyRate: number;
    cost: number;
    notes?: string;
}

export interface CreateSensorReadingInput {
    partId: string;
    sensorType: SensorType;
    value: number;
    unit: string;
    timestamp: string;
    notes?: string;
    photo?: File | null;
}

export interface UpdateThresholdInput {
    sensorId: string;
    thresholdId?: string;
    type: ThresholdType;
    minValue: number | null;
    maxValue: number | null;
    enabled: boolean;
}

export interface SensorAlert {
    id: string;
    sensorId: string;
    sensorName: string;
    facilityId: string;
    facilityName: string;
    partId: string;
    partName: string;
    type: 'WARNING' | 'CRITICAL';
    message: string;
    value: number;
    threshold: number;
    timestamp: string;
    acknowledged: boolean;
}

export interface SensorFilterOptions {
    facilityId?: string;
    sensorType?: SensorType;
    status?: SensorStatus;
    search?: string;
}

export interface TimeRange {
    start: string;
    end: string;
}

export interface SensorSimulationConfig {
    sensorId: string;
    scenario: 'NORMAL' | 'DEGRADATION' | 'FAILURE' | 'SPIKE';
    interval: number;
    variance: number;
    active: boolean;
}

export interface SensorSimulatorStatus {
    running: boolean;
    scenario: string;
    elapsedTime: number;
    readingsGenerated: number;
}
