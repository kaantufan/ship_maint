import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    getTenantPrisma: vi.fn(),
    cacheGet: vi.fn(),
    cacheSet: vi.fn(),
    cacheInvalidate: vi.fn(),
    cacheKey: vi.fn((...parts: string[]) => parts.join(':')),
}));

vi.mock('../config/tenantPrisma', () => ({
    getTenantPrisma: mocks.getTenantPrisma,
}));
vi.mock('../config/cache', () => ({
    cache: {
        get: mocks.cacheGet,
        set: mocks.cacheSet,
        invalidate: mocks.cacheInvalidate,
    },
    cacheKey: mocks.cacheKey,
}));

import { createSensorReading, getSensorHistory } from './measurementService';

function database() {
    return {
        sensorReading: {
            create: vi.fn().mockResolvedValue({ id: 'reading-1' }),
            findMany: vi.fn().mockResolvedValue([]),
        },
    };
}

describe('measurement service', () => {
    beforeEach(() => {
        vi.resetAllMocks();
        mocks.cacheKey.mockImplementation((...parts: string[]) => parts.join(':'));
        mocks.cacheGet.mockReturnValue(undefined);
    });

    it.each([null, undefined, Number.NaN])(
        'rejects an invalid manual reading value: %s',
        async (value) => {
            mocks.getTenantPrisma.mockReturnValue(database());
            await expect(createSensorReading(
                'company-1',
                'facility-1',
                'user-1',
                {
                    partId: 'part-1',
                    sensorType: 'TEMPERATURE',
                    value: value as number,
                    unit: 'C',
                },
            )).rejects.toThrow('value must be a valid number');
        },
    );

    it('creates a tenant and facility scoped manual reading with explicit metadata', async () => {
        const db = database();
        mocks.getTenantPrisma.mockReturnValue(db);
        const recordedAt = new Date('2026-07-30T10:00:00.000Z');

        await expect(createSensorReading(
            'company-1',
            'facility-1',
            'user-1',
            {
                partId: 'part-1',
                sensorType: 'VIBRATION',
                value: 12.5,
                unit: 'mm/s',
                recordedAt,
                metadata: { sourceNote: 'manual inspection' },
            },
        )).resolves.toEqual({ reading: { id: 'reading-1' } });

        expect(db.sensorReading.create).toHaveBeenCalledWith({
            data: {
                partId: 'part-1',
                sensorType: 'VIBRATION',
                value: 12.5,
                unit: 'mm/s',
                recordedAt,
                recordedById: 'user-1',
                source: 'MANUAL',
                metadata: { sourceNote: 'manual inspection' },
                facilityId: 'facility-1',
                companyId: 'company-1',
            },
        });
        expect(mocks.cacheInvalidate).toHaveBeenCalledWith(
            'company-1:sensor-readings:part-1',
        );
    });

    it('uses safe defaults for timestamp and metadata', async () => {
        const db = database();
        mocks.getTenantPrisma.mockReturnValue(db);

        await createSensorReading('company-1', 'facility-1', 'user-1', {
            partId: 'part-1',
            sensorType: 'RPM',
            value: 0,
            unit: 'rpm',
        });

        expect(db.sensorReading.create).toHaveBeenCalledWith({
            data: expect.objectContaining({
                recordedAt: expect.any(Date),
                metadata: {},
            }),
        });
    });

    it('returns a cached history without querying the database', async () => {
        const cached = [{
            timestamp: new Date('2026-07-30T10:00:00.000Z'),
            value: 2,
            sensorId: 'part-1_RPM',
        }];
        mocks.cacheGet.mockReturnValue(cached);

        await expect(getSensorHistory('company-1', 'part-1')).resolves.toBe(cached);
        expect(mocks.getTenantPrisma).not.toHaveBeenCalled();
        expect(mocks.cacheKey).toHaveBeenCalledWith(
            'company-1',
            'sensor-readings',
            'part-1',
            'all',
            '100',
            'no-start',
            'no-end',
        );
    });

    it('queries, maps, and caches a fully filtered history', async () => {
        const db = database();
        const startDate = new Date('2026-07-01T00:00:00.000Z');
        const endDate = new Date('2026-07-30T00:00:00.000Z');
        const recordedAt = new Date('2026-07-20T00:00:00.000Z');
        db.sensorReading.findMany.mockResolvedValue([{
            partId: 'part-1',
            sensorType: 'PRESSURE',
            value: 7.4,
            recordedAt,
        }]);
        mocks.getTenantPrisma.mockReturnValue(db);

        await expect(getSensorHistory(
            'company-1',
            'part-1',
            'PRESSURE',
            25,
            startDate,
            endDate,
        )).resolves.toEqual([{
            timestamp: recordedAt,
            value: 7.4,
            sensorId: 'part-1_PRESSURE',
            sensorType: 'PRESSURE',
        }]);
        expect(db.sensorReading.findMany).toHaveBeenCalledWith({
            where: {
                partId: 'part-1',
                companyId: 'company-1',
                sensorType: 'PRESSURE',
                recordedAt: { gte: startDate, lte: endDate },
            },
            orderBy: { recordedAt: 'desc' },
            take: 25,
        });
        expect(mocks.cacheSet).toHaveBeenCalledWith(
            'company-1:sensor-readings:part-1:PRESSURE:25:2026-07-01T00:00:00.000Z:2026-07-30T00:00:00.000Z',
            expect.any(Array),
            300,
        );
    });

    it.each([
        [new Date('2026-07-01T00:00:00.000Z'), undefined, { gte: new Date('2026-07-01T00:00:00.000Z') }],
        [undefined, new Date('2026-07-30T00:00:00.000Z'), { lte: new Date('2026-07-30T00:00:00.000Z') }],
    ])('supports one-sided date ranges', async (startDate, endDate, recordedAt) => {
        const db = database();
        mocks.getTenantPrisma.mockReturnValue(db);

        await getSensorHistory(
            'company-1',
            'part-1',
            undefined,
            10,
            startDate,
            endDate,
        );

        expect(db.sensorReading.findMany).toHaveBeenCalledWith({
            where: {
                partId: 'part-1',
                companyId: 'company-1',
                recordedAt,
            },
            orderBy: { recordedAt: 'desc' },
            take: 10,
        });
    });
});
