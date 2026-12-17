import express, { NextFunction, Request, Response } from 'express';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { createHash } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMockPrisma, type MockPrismaClient } from '../__tests__/helpers/mockPrisma';

const { mockGetTenantPrisma, mockQuota } = vi.hoisted(() => ({
    mockGetTenantPrisma: vi.fn(),
    mockQuota: vi.fn(async () => ({ allowed: true, current: 0, max: 100 })),
}));

// The company-row lock and plan limits are unit-tested in tenantQuotaService.test.ts.
vi.mock('../services/tenantQuotaService', () => ({ lockTenantQuotaBoundary: vi.fn(), lockAndCheckTenantQuota: mockQuota }));
vi.mock('../services/planService', async (importOriginal) => ({
    ACTIVE_EQUIPMENT_WHERE: (await importOriginal<typeof import('../services/planService')>()).ACTIVE_EQUIPMENT_WHERE,
    planService: { getEffectiveLimits: vi.fn(async () => ({ maxEquipment: 100 })) },
}));

vi.mock('../config/tenantPrisma', () => ({ getTenantPrisma: mockGetTenantPrisma }));
vi.mock('../config/logger', () => ({ default: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() } }));
// No Redis in tests: express-rate-limit falls back to its in-memory store.
vi.mock('../middleware/redisRateLimitStore', () => ({ createRateLimitStore: () => undefined }));
vi.mock('../middleware', async () => {
    const { requireRole } = await vi.importActual<typeof import('../middleware/requireRole')>('../middleware/requireRole');
    return {
        // The test picks the caller with headers; the real requireRole decides.
        authenticate: (req: Request, _res: Response, next: NextFunction) => {
            req.user = {
                id: String(req.headers['x-test-user'] ?? 'admin-1'),
                email: 'admin@example.test',
                name: 'Ada Admin',
                role: String(req.headers['x-test-role'] ?? 'ADMIN'),
                companyId: String(req.headers['x-test-company'] ?? 'company-1'),
            } as Request['user'];
            next();
        },
        requireRole,
        validatePartCreate: [],
        validatePartUpdate: [],
    };
});

import router from './equipmentImport';

const FACILITY = 'facility-1';
const OTHER = 'facility-2';
const OPERATION_ID = '6d3b2f5e-1c1a-4d7e-9b7a-0f1e2d3c4b5a';
const CSV = 'Sistem;Parça adı;Bakım aralığı (gün)\nAna makine;Enjektör;180\nJeneratör;Yağ filtresi;90\n';

let server: Server;
let baseUrl: string;
let db: MockPrismaClient;
let userCounter = 0;

beforeAll(async () => {
    const app = express();
    app.use(express.json());
    app.use('/facilities', router);
    server = app.listen(0);
    await new Promise<void>((resolve) => server.once('listening', () => resolve()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
});

beforeEach(() => {
    db = createMockPrisma();
    // Active facilities of company-1 only; an inactive or foreign one is not found by the scoped query.
    db.facility.findFirst.mockImplementation(async ({ where }: { where: { id: string; isActive?: boolean } }) => (
        [FACILITY, OTHER].includes(where.id) && where.isActive === true ? { id: where.id } : null
    ));
    db.$queryRaw.mockResolvedValue([{ isActive: true }]);
    mockGetTenantPrisma.mockReturnValue(db);
});

// A fresh caller per test keeps the per-user rate limit out of unrelated tests.
function headers(extra: Record<string, string> = {}): Record<string, string> {
    userCounter += 1;
    return { 'x-test-user': `admin-${userCounter}`, ...extra };
}

function upload(path: string, fields: Record<string, string>, files: Array<[string, string, string]> = [['file', CSV, 'equipment.csv']], extraHeaders: Record<string, string> = {}) {
    const form = new FormData();
    for (const [key, value] of Object.entries(fields)) form.append(key, value);
    for (const [field, content, name] of files) form.append(field, new Blob([content]), name);
    return fetch(`${baseUrl}${path}`, { method: 'POST', body: form, headers: headers(extraHeaders) });
}

type ApiBody = {
    error: { code: string };
    details?: unknown;
    data: { [key: string]: unknown; summary: unknown; rows: Array<Record<string, unknown>> };
};
const read = async (response: Awaited<ReturnType<typeof fetch>>) => (await response.json()) as ApiBody;

const sha256 = (text: string) => createHash('sha256').update(Buffer.from(text, 'utf8')).digest('hex');

describe('authorization and scope', () => {
    it.each(['MANAGER', 'TECHNICIAN', 'VIEWER'])('refuses a %s before reading the file', async (role) => {
        const response = await upload(`/facilities/${FACILITY}/equipment-import/preview`, {}, undefined, { 'x-test-role': role });
        expect(response.status).toBe(403);
        expect((await read(response)).error.code).toBe('INSUFFICIENT_ROLE');
        expect(db.facility.findFirst).not.toHaveBeenCalled();
    });

    it.each([
        ['a facility of another tenant', 'facility-foreign'],
        ['an inactive or deleted facility', 'facility-inactive'],
    ])('refuses %s with the scoped facility check', async (_label, facilityId) => {
        const response = await upload(`/facilities/${facilityId}/equipment-import/preview`, {});
        expect(response.status).toBe(403);
        expect((await read(response)).error.code).toBe('FACILITY_ACCESS_DENIED');
        expect(mockGetTenantPrisma).toHaveBeenCalledWith('company-1');
        expect(db.facility.findFirst).toHaveBeenCalledWith({ where: { id: facilityId, deletedAt: null, isActive: true }, select: { id: true } });
        expect(db.system.findMany).not.toHaveBeenCalled();
    });

    it('scopes every query to the caller\'s tenant', async () => {
        mockGetTenantPrisma.mockClear();
        await upload(`/facilities/${FACILITY}/equipment-import/preview`, {}, undefined, { 'x-test-company': 'company-9' });
        expect(mockGetTenantPrisma.mock.calls.every(([companyId]) => companyId === 'company-9')).toBe(true);
    });

    it('rate-limits a caller like other upload endpoints', async () => {
        const caller = { 'x-test-user': 'admin-rate-limit' };
        const send = () => fetch(`${baseUrl}/facilities/${FACILITY}/equipment-copy/preview?sourceFacilityId=${OTHER}`, { headers: caller });
        for (let index = 0; index < 30; index += 1) expect((await send()).status).toBe(200);
        const limited = await send();
        expect(limited.status).toBe(429);
        expect((await read(limited)).error.code).toBe('RATE_LIMIT_EXCEEDED');
    });
});

describe('upload limits', () => {
    it('refuses a file above 1 MB without parsing it', async () => {
        const response = await upload(`/facilities/${FACILITY}/equipment-import/preview`, {}, [['file', 'x'.repeat(1024 * 1024 + 1), 'big.csv']]);
        expect(response.status).toBe(413);
        expect(await read(response)).toMatchObject({ error: { code: 'FILE_TOO_LARGE' }, details: { maxBytes: 1024 * 1024 } });
        expect(db.system.findMany).not.toHaveBeenCalled();
    });

    it.each([
        ['a non-CSV file name', [['file', CSV, 'equipment.xlsx']], 'FILE_NOT_CSV'],
        ['two files', [['file', CSV, 'a.csv'], ['file', CSV, 'b.csv']], 'INVALID_UPLOAD'],
        ['a file in another field', [['upload', CSV, 'a.csv']], 'INVALID_UPLOAD'],
        ['no file', [], 'FILE_NOT_CSV'],
    ] as Array<[string, Array<[string, string, string]>, string]>)('refuses %s', async (_label, files, code) => {
        const response = await upload(`/facilities/${FACILITY}/equipment-import/preview`, {}, files);
        expect(response.status).toBe(400);
        expect((await read(response)).error.code).toBe(code);
    });

    it('returns file-level problems with their code and details', async () => {
        const response = await upload(`/facilities/${FACILITY}/equipment-import/preview`, {}, [['file', 'Part name\nPump', 'a.csv']]);
        expect(response.status).toBe(400);
        expect(await read(response)).toMatchObject({
            error: { code: 'FILE_MISSING_COLUMNS' },
            details: { columns: ['systemName', 'maintenanceIntervalDays'] },
        });
    });
});

describe('preview', () => {
    it('validates and plans without writing anything', async () => {
        db.system.findMany.mockResolvedValue([{ id: 'sys-1', name: 'ANA MAKİNE', parts: [{ name: 'enjektör', partNumber: null }] }]);
        const response = await upload(`/facilities/${FACILITY}/equipment-import/preview`, { locale: 'tr' });
        const body = await read(response);

        expect(response.status).toBe(200);
        expect(body.data).toMatchObject({
            fileSha256: sha256(CSV),
            encoding: 'utf-8',
            separator: ';',
            ignoredColumns: [],
            summary: { rows: 2, ok: 1, duplicates: 1, errors: 0, newSystems: 1, ifSkip: { parts: 1, systems: 1 }, ifImport: { parts: 2, systems: 2 } },
        });
        expect(body.data.equipmentLimit).toEqual({ current: 0, max: 100 });
        expect(db.part.count).toHaveBeenCalledWith({ where: { deletedAt: null, system: { deletedAt: null, facility: { deletedAt: null } } } });
        expect(body.data.rows[0]).toMatchObject({ rowNumber: 2, status: 'duplicate', duplicateOf: { kind: 'existing' }, newSystem: false });
        expect(body.data.rows[1]).toMatchObject({ rowNumber: 3, status: 'ok', newSystem: true, dueNow: false, nextMaintenanceHours: null });
        expect(db.system.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { facilityId: FACILITY, deletedAt: null } }));
        expect(db.$transaction).not.toHaveBeenCalled();
        expect(db.part.createMany).not.toHaveBeenCalled();
        expect(db.activityLog.create).not.toHaveBeenCalled();
    });

    it('refuses a swappable slash date for an English-language upload and reads it day-first otherwise', async () => {
        const file: Array<[string, string, string]> = [['file', 'System,Part name,Interval days,Last maintenance date\nA,B,30,03/04/2026', 'a.csv']];
        const english = await read(await upload(`/facilities/${FACILITY}/equipment-import/preview`, { locale: 'en-GB' }, file));
        const turkish = await read(await upload(`/facilities/${FACILITY}/equipment-import/preview`, { locale: 'tr' }, file));
        expect(english.data.rows[0].issues).toEqual([expect.objectContaining({ column: 'lastMaintenanceDate', code: 'AMBIGUOUS_DATE' })]);
        expect(turkish.data.rows[0].status).toBe('ok');
    });
});

describe('import', () => {
    const fields = (extra: Record<string, string> = {}) => ({ fileSha256: sha256(CSV), duplicates: 'skip', operationId: OPERATION_ID, ...extra });

    it.each([
        ['a missing operation id', { operationId: '' }],
        ['an operation id that is not a UUID', { operationId: 'retry-1' }],
        ['an unknown duplicate mode', { duplicates: 'merge' }],
    ])('refuses %s', async (_label, extra) => {
        const response = await upload(`/facilities/${FACILITY}/equipment-import`, fields(extra));
        expect(response.status).toBe(400);
        expect((await read(response)).error.code).toBe('VALIDATION_ERROR');
        expect(db.$transaction).not.toHaveBeenCalled();
    });

    it('refuses a file that changed since the preview', async () => {
        const response = await upload(`/facilities/${FACILITY}/equipment-import`, fields({ fileSha256: sha256('other') }));
        expect(response.status).toBe(409);
        expect((await read(response)).error.code).toBe('FILE_CHANGED');
        expect(db.$transaction).not.toHaveBeenCalled();
    });

    it('writes all valid rows in one transaction and reports the counts', async () => {
        const response = await upload(`/facilities/${FACILITY}/equipment-import`, fields({ locale: 'tr' }));
        expect(response.status).toBe(201);
        expect((await read(response)).data).toEqual({
            partsCreated: 2, systemsCreated: 2, systemsUsed: 2, duplicatesSkipped: 0, duplicatesImported: 0, errorRows: 0, trackingOff: 0, replayed: false,
        });
        expect(db.$transaction).toHaveBeenCalledTimes(1);
        expect(db.part.createMany).toHaveBeenCalledTimes(1);
        expect(db.activityLog.create.mock.calls[0][0].data).toMatchObject({ entityId: OPERATION_ID, userId: expect.stringMatching(/^admin-/), facilityId: FACILITY });
    });

    it('answers a retry of a committed import with the first result and writes nothing', async () => {
        db.activityLog.findFirst.mockResolvedValue({
            metadata: {
                fileSha256: sha256(CSV), encoding: 'utf-8', rows: 2, duplicates: 'skip',
                result: { partsCreated: 2, systemsCreated: 2, systemsUsed: 2, duplicatesSkipped: 0, duplicatesImported: 0, errorRows: 0 },
            },
        });
        const response = await upload(`/facilities/${FACILITY}/equipment-import`, fields());
        expect(response.status).toBe(200);
        expect((await read(response)).data).toMatchObject({ partsCreated: 2, replayed: true });
        expect(db.part.createMany).not.toHaveBeenCalled();
    });

    it('writes nothing when the facility was deactivated before the lock', async () => {
        db.$queryRaw.mockResolvedValue([{ isActive: false }]);
        const response = await upload(`/facilities/${FACILITY}/equipment-import`, fields());
        expect(response.status).toBe(404);
        expect((await read(response)).error.code).toBe('FACILITY_NOT_FOUND');
        expect(db.part.createMany).not.toHaveBeenCalled();
    });

    it('answers 409 when the operation id was used with another duplicate choice', async () => {
        db.activityLog.findFirst.mockResolvedValue({ metadata: { fileSha256: sha256(CSV), encoding: 'utf-8', rows: 2, duplicates: 'skip', result: { partsCreated: 2 } } });
        const response = await upload(`/facilities/${FACILITY}/equipment-import`, fields({ duplicates: 'import' }));
        expect(response.status).toBe(409);
        expect((await read(response)).error.code).toBe('OPERATION_REUSED');
        expect(db.part.createMany).not.toHaveBeenCalled();
    });

    it('answers 409 when another import holds the facility lock', async () => {
        db.$queryRaw.mockRejectedValue(Object.assign(new Error('Raw query failed. Code: `55P03`'), { meta: { code: '55P03' } }));
        const response = await upload(`/facilities/${FACILITY}/equipment-import`, fields());
        expect(response.status).toBe(409);
        expect((await read(response)).error.code).toBe('IMPORT_IN_PROGRESS');
    });

    it('refuses the whole file with EQUIPMENT_LIMIT_REACHED when the rows do not fit, and writes nothing', async () => {
        mockQuota.mockResolvedValueOnce({ allowed: false, current: 99, max: 100 });
        const response = await upload(`/facilities/${FACILITY}/equipment-import`, fields({ locale: 'tr' }));
        const body = await read(response);
        expect(response.status).toBe(403);
        expect(body.error.code).toBe('EQUIPMENT_LIMIT_REACHED');
        expect(body.details).toEqual({ current: 99, max: 100, requested: 2 });
        expect(mockQuota).toHaveBeenLastCalledWith(db, 'company-1', 'equipment', 2);
        expect(db.system.createMany).not.toHaveBeenCalled();
        expect(db.part.createMany).not.toHaveBeenCalled();
        expect(db.activityLog.create).not.toHaveBeenCalled();
    });

    it('reports a failed transaction as an error, not as a partial success', async () => {
        db.part.createMany.mockRejectedValue(new Error('connection lost'));
        const response = await upload(`/facilities/${FACILITY}/equipment-import`, fields());
        expect(response.status).toBe(500);
        expect((await read(response)).error.code).toBe('EQUIPMENT_IMPORT_FAILED');
    });
});

describe('copy', () => {
    const sourcePart = {
        name: 'Injector', partNumber: 'FI-1', description: null, criticality: 'HIGH', maintenanceIntervalDays: 180, warningDaysBefore: 7,
        runningHoursEnabled: false, maintenanceIntervalHours: null, warningHoursBefore: 50, substitutePartNumber: null, substitutePartNote: null,
    };
    const post = (body: Record<string, unknown>, extra: Record<string, string> = {}) => fetch(`${baseUrl}/facilities/${FACILITY}/equipment-copy`, {
        method: 'POST',
        headers: { ...headers(extra), 'content-type': 'application/json' },
        body: JSON.stringify(body),
    });

    it('previews the copy from another facility of the tenant', async () => {
        db.system.findMany
            .mockResolvedValueOnce([{ name: 'Main engine', description: null, parts: [sourcePart] }])
            .mockResolvedValueOnce([]);
        const response = await fetch(`${baseUrl}/facilities/${FACILITY}/equipment-copy/preview?sourceFacilityId=${OTHER}`, { headers: headers() });
        expect(response.status).toBe(200);
        expect((await read(response)).data.summary).toMatchObject({ ok: 1, newSystems: 1, ifSkip: { parts: 1, systems: 1 } });
        expect(db.$transaction).not.toHaveBeenCalled();
    });

    it.each([
        ['the same facility', { sourceFacilityId: FACILITY }, 400, 'SAME_FACILITY'],
        ['no source', {}, 400, 'VALIDATION_ERROR'],
        ['a source of another tenant', { sourceFacilityId: 'facility-foreign' }, 403, 'FACILITY_ACCESS_DENIED'],
    ])('refuses %s', async (_label, body, status, code) => {
        const response = await post({ duplicates: 'skip', operationId: OPERATION_ID, ...body });
        expect(response.status).toBe(status);
        expect((await read(response)).error.code).toBe(code);
        expect(db.$transaction).not.toHaveBeenCalled();
    });

    it('refuses a non-admin', async () => {
        const response = await post({ sourceFacilityId: OTHER, duplicates: 'skip', operationId: OPERATION_ID }, { 'x-test-role': 'MANAGER' });
        expect(response.status).toBe(403);
    });

    it('copies in one transaction', async () => {
        db.system.findMany
            .mockResolvedValueOnce([{ name: 'Main engine', description: null, parts: [sourcePart] }])
            .mockResolvedValueOnce([]);
        const response = await post({ sourceFacilityId: OTHER, duplicates: 'skip', operationId: OPERATION_ID });
        expect(response.status).toBe(201);
        expect((await read(response)).data).toMatchObject({ partsCreated: 1, systemsCreated: 1, replayed: false });
        expect(db.part.createMany.mock.calls[0][0].data[0]).toMatchObject({ currentRunningHours: 0, lastMaintenanceDate: null, criticality: 'HIGH' });
    });

    it('refuses a source above the part limit', async () => {
        db.system.findMany.mockResolvedValueOnce([{ name: 'S', description: null, parts: Array.from({ length: 2001 }, () => sourcePart) }]);
        const response = await fetch(`${baseUrl}/facilities/${FACILITY}/equipment-copy/preview?sourceFacilityId=${OTHER}`, { headers: headers() });
        expect(response.status).toBe(400);
        expect((await read(response)).error.code).toBe('COPY_TOO_LARGE');
    });
});
