import { getTenantPrisma } from '../config/tenantPrisma';
import { cache, cacheKey } from '../config/cache';

export interface MeasurementPoint {
    timestamp: Date;
    value: number;
    sensorId: string;
    sensorType?: string;
}

// ============================================
// Measurement CRUD (manual entry only)
// ============================================

export interface CreateSensorReadingInput {
    partId: string;
    sensorType: 'TEMPERATURE' | 'VIBRATION' | 'PRESSURE' | 'HUMIDITY' | 'CURRENT' | 'RPM' | 'CUSTOM';
    value: number;
    unit: string;
    recordedAt?: Date;
    metadata?: Record<string, unknown>;
}

/**
 * Create a new manual measurement with validation
 */
export async function createSensorReading(
    companyId: string,
    facilityId: string,
    userId: string,
    input: CreateSensorReadingInput
): Promise<{ reading: any }> {
    const db = getTenantPrisma(companyId);

    // Validate value
    if (input.value === null || input.value === undefined || isNaN(input.value)) {
        throw new Error('Invalid measurement: value must be a valid number');
    }

    // Create the reading
    const reading = await db.sensorReading.create({
        data: {
            partId: input.partId,
            sensorType: input.sensorType,
            value: input.value,
            unit: input.unit,
            recordedAt: input.recordedAt || new Date(),
            recordedById: userId,
            source: 'MANUAL',
            metadata: input.metadata || {},
            facilityId,
            companyId,
        },
    });

    // Invalidate related caches
    cache.invalidate(cacheKey(companyId, 'sensor-readings', input.partId));

    return { reading };
}

/**
 * Get measurement history for a part
 */
export async function getSensorHistory(
    companyId: string,
    partId: string,
    sensorType?: string,
    limit: number = 100,
    startDate?: Date,
    endDate?: Date
): Promise<MeasurementPoint[]> {
    const cacheK = cacheKey(
        companyId,
        'sensor-readings',
        partId,
        sensorType || 'all',
        limit.toString(),
        startDate?.toISOString() || 'no-start',
        endDate?.toISOString() || 'no-end'
    );
    const cached = cache.get<MeasurementPoint[]>(cacheK);
    if (cached) return cached;

    const db = getTenantPrisma(companyId);

    const where: any = {
        partId,
        companyId,
    };

    if (sensorType) {
        where.sensorType = sensorType;
    }

    if (startDate || endDate) {
        where.recordedAt = {};
        if (startDate) where.recordedAt.gte = startDate;
        if (endDate) where.recordedAt.lte = endDate;
    }

    const readings = await db.sensorReading.findMany({
        where,
        orderBy: { recordedAt: 'desc' },
        take: limit,
    });

    const result: MeasurementPoint[] = readings.map((r: any) => ({
        timestamp: r.recordedAt,
        value: r.value,
        sensorId: `${r.partId}_${r.sensorType}`,
        sensorType: r.sensorType as string,
    }));

    cache.set(cacheK, result, 300); // 5 minute cache
    return result;
}
