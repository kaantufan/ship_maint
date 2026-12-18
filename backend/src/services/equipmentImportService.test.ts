import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMockPrisma, type MockPrismaClient } from '../__tests__/helpers/mockPrisma';
import { createMockReq, createMockRes, createMockUser } from '../__tests__/helpers';

const { mockGetTenantPrisma, mockLock, mockQuota } = vi.hoisted(() => ({
    mockGetTenantPrisma: vi.fn(),
    mockLock: vi.fn(async () => undefined),
    mockQuota: vi.fn(async () => ({ allowed: true, current: 0, max: 100 })),
}));

vi.mock('../config/tenantPrisma', () => ({ getTenantPrisma: mockGetTenantPrisma }));
vi.mock('./tenantQuotaService', () => ({ lockTenantQuotaBoundary: mockLock, lockAndCheckTenantQuota: mockQuota }));
vi.mock('../config/logger', () => ({ default: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() } }));
// routes/parts.ts (source of buildNewPartSchedule) only needs these from the middleware barrel here.
vi.mock('../middleware', () => ({
    authenticate: (_req: unknown, _res: unknown, next: () => void) => next(),
    requireRole: () => (_req: unknown, _res: unknown, next: () => void) => next(),
    validatePartCreate: [],
    validatePartUpdate: [],
}));

import partsRouter from '../routes/parts';
import type { TenantPrismaClient } from '../config/tenantPrisma';
import { parseEquipmentCsv } from './equipmentCsv';
import {
    copyFacilityEquipment,
    foldName,
    importEquipmentRows,
    isPartDueNow,
    issueFromValidatorMessage,
    loadCopyCandidates,
    planEquipmentRows,
    summarizePlan,
    validateEquipmentRows,
    type CandidateRow,
} from './equipmentImportService';

const NOW = new Date('2026-11-29T10:00:00.000Z');
const HEADER = 'System;Part name;Part number;Description;Interval days;Last maintenance date;Running hours tracked;Current counter;Interval hours;Counter at last maintenance;Warning window hours';

async function candidatesFor(...rows: string[]): Promise<CandidateRow[]> {
    const parsed = parseEquipmentCsv(new TextEncoder().encode([HEADER, ...rows].join('\n')), { slashMayBeMonthFirst: false });
    return validateEquipmentRows(parsed.rows);
}

const codes = (candidate: CandidateRow) => candidate.issues.map(({ column, code }) => `${column}:${code}`);

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: NOW });
});

afterEach(() => {
    vi.useRealTimers();
});

describe('row validation (same rules as the single-part form)', () => {
    it('turns a valid row into the values the create endpoint stores', async () => {
        const [row] = await candidatesFor('Main engine;Fuel injector;FI-1;Check;180;15.06.2026;evet;12500,5;1000;12000;40');
        expect(row.issues).toEqual([]);
        expect(row.part).toEqual({
            name: 'Fuel injector',
            partNumber: 'FI-1',
            description: 'Check',
            criticality: 'MEDIUM',
            warningDaysBefore: 7,
            substitutePartNumber: null,
            substitutePartNote: null,
            maintenanceIntervalDays: 180,
            lastMaintenanceDate: new Date('2026-06-15T00:00:00.000Z'),
            nextMaintenanceDate: new Date('2026-12-12T00:00:00.000Z'),
            runningHoursEnabled: true,
            currentRunningHours: 12500.5,
            maintenanceIntervalHours: 1000,
            lastMaintenanceHours: 12000,
            warningHoursBefore: 40,
            nextMaintenanceHours: 13000,
        });
    });

    it('stores exactly what POST /parts stores for the same input', async () => {
        const [row] = await candidatesFor('Main engine;Fuel injector;FI-1;Check;180;15.06.2026;yes;12500;1000;12000;');
        const db = createMockPrisma();
        db.system.findFirst.mockResolvedValue({ id: 'system-1' });
        db.part.create.mockResolvedValue({ id: 'part-1' });
        mockGetTenantPrisma.mockReturnValue(db);
        const layer = (partsRouter as unknown as { stack: Array<{ route?: { path: string; methods: Record<string, boolean>; stack: Array<{ handle: (req: unknown, res: unknown) => Promise<void> }> } }> }).stack
            .find((entry) => entry.route?.path === '/' && entry.route.methods.post)!;
        const handler = layer.route!.stack[layer.route!.stack.length - 1].handle;
        // The body as the form sends it after validatePartCreate's sanitizers.
        await handler(createMockReq({
            user: createMockUser(),
            body: {
                name: 'Fuel injector', partNumber: 'FI-1', description: 'Check', maintenanceIntervalDays: 180,
                lastMaintenanceDate: '2026-06-15', runningHoursEnabled: true, currentRunningHours: 12500,
                maintenanceIntervalHours: 1000, lastMaintenanceHours: 12000, systemId: 'system-1',
            },
        }), createMockRes());
        const { systemId: _systemId, companyId: _companyId, ...stored } = db.part.create.mock.calls[0][0].data;
        expect(stored).toEqual(row.part);
    });

    it.each([
        ['an empty part name', 'A;;;;30;;;;;;', ['name:REQUIRED']],
        ['an empty system name', ';B;;;30;;;;;;', ['systemName:REQUIRED']],
        ['a too long part name', `A;${'x'.repeat(256)};;;30;;;;;;`, ['name:TOO_LONG']],
        ['a too long system name', `${'s'.repeat(256)};B;;;30;;;;;;`, ['systemName:TOO_LONG']],
        ['a too long part number', `A;B;${'1'.repeat(101)};;30;;;;;;`, ['partNumber:TOO_LONG']],
        ['a too long description', `A;B;;${'d'.repeat(1001)};30;;;;;;`, ['description:TOO_LONG']],
        ['a missing interval', 'A;B;;;;;;;;;', ['maintenanceIntervalDays:REQUIRED']],
        ['a zero interval', 'A;B;;;0;;;;;;', ['maintenanceIntervalDays:NOT_POSITIVE_INTEGER']],
        ['a negative interval', 'A;B;;;-5;;;;;;', ['maintenanceIntervalDays:NOT_POSITIVE_INTEGER']],
        ['a fractional interval', 'A;B;;;7,5;;;;;;', ['maintenanceIntervalDays:NOT_POSITIVE_INTEGER']],
        ['a last maintenance in the future', 'A;B;;;30;01.01.2027;;;;;', ['lastMaintenanceDate:FUTURE_DATE']],
        ['a counter at last maintenance above the counter', 'A;B;;;30;;yes;100;50;150;', ['lastMaintenanceHours:LAST_MAINTENANCE_HOURS_INVALID']],
        ['a negative counter', 'A;B;;;30;;yes;-1;;;', ['currentRunningHours:NEGATIVE']],
        ['a zero hours interval', 'A;B;;;30;;yes;10;0;;', ['maintenanceIntervalHours:NOT_POSITIVE']],
        ['an hours interval below 1', 'A;B;;;30;;yes;10;0,5;;', ['maintenanceIntervalHours:NOT_POSITIVE']],
        ['a calendar interval above 100 years', 'A;B;;;36501;;;;;;', ['maintenanceIntervalDays:TOO_LARGE']],
        ['a calendar interval no date can hold', 'A;B;;;99980000;;;;;;', ['maintenanceIntervalDays:TOO_LARGE']],
        ['an hours interval above 100 years', 'A;B;;;30;;yes;10;876001;;', ['maintenanceIntervalHours:TOO_LARGE']],
        ['hour values while tracking is off', 'A;B;;;30;;no;100;500;;', ['currentRunningHours:HOURS_WITHOUT_TRACKING', 'maintenanceIntervalHours:HOURS_WITHOUT_TRACKING']],
    ])('reports %s', async (_label, line, expected) => {
        const [row] = await candidatesFor(line);
        expect(codes(row)).toEqual(expected);
        expect(row.part).toBeUndefined();
    });

    it('reports a cell it could not read once, not again as a validator error', async () => {
        const [row] = await candidatesFor('A;B;;;1.000;;yes;abc;;;');
        expect(codes(row)).toEqual(['maintenanceIntervalDays:AMBIGUOUS_NUMBER', 'currentRunningHours:NOT_A_NUMBER']);
    });

    it('yields to the event loop while validating a large file', async () => {
        const lines = Array.from({ length: 250 }, (_, index) => `A;Part ${index};;;30;;;;;;`);
        let ticked = false;
        setImmediate(() => { ticked = true; });
        const rows = await candidatesFor(...lines);
        expect(rows).toHaveLength(250);
        // Without a yield every chain settles as a microtask and the immediate above cannot run first.
        expect(ticked).toBe(true);
    });

    it('reads 0 in the hours columns of an untracked row as empty', async () => {
        const [row] = await candidatesFor('A;B;;;30;;no;0;0;0;0');
        expect(row.issues).toEqual([]);
        expect(row.part).toMatchObject({ runningHoursEnabled: false, currentRunningHours: 0, maintenanceIntervalHours: null, lastMaintenanceHours: null, warningHoursBefore: 50 });
    });

    it('requires the current counter on a tracked row, and accepts 0', async () => {
        const [missing, zero] = await candidatesFor('A;B;;;30;;yes;;100;;', 'A;C;;;30;;yes;0;100;;');
        expect(codes(missing)).toEqual(['currentRunningHours:COUNTER_REQUIRED']);
        expect(zero.part).toMatchObject({ runningHoursEnabled: true, currentRunningHours: 0, nextMaintenanceHours: 100 });
    });

    it('treats an empty or 0 warning window as the form does: 50 hours', async () => {
        const [empty, zero, given] = await candidatesFor('A;B;;;30;;yes;10;100;;', 'A;C;;;30;;yes;10;100;;0', 'A;D;;;30;;yes;10;100;;20');
        expect([empty, zero, given].map((row) => row.part?.warningHoursBefore)).toEqual([50, 50, 20]);
    });

    it('counts a part without last maintenance from today, as a hand-entered part', async () => {
        const [row] = await candidatesFor('A;B;;;30;;yes;200;100;;');
        expect(row.part).toMatchObject({
            lastMaintenanceDate: null,
            nextMaintenanceDate: new Date('2026-12-29T10:00:00.000Z'),
            nextMaintenanceHours: 300,
            warningHoursBefore: 50,
        });
    });

    it.each([
        ['name is required', 'REQUIRED', undefined],
        ['name must be at most 255 characters', 'TOO_LONG', 255],
        ['lastMaintenanceDate cannot be in the future', 'FUTURE_DATE', undefined],
        ['lastMaintenanceDate must be a valid date', 'INVALID_DATE', undefined],
        ['x must be a positive integer', 'NOT_POSITIVE_INTEGER', undefined],
        ['x must be a non-negative number', 'NEGATIVE', undefined],
        ['x must be a positive number', 'NOT_POSITIVE', undefined],
        ['maintenanceIntervalDays must be 36500 or less', 'TOO_LARGE', 36500],
        ['Invalid value', 'INVALID', undefined],
    ])('maps the validator message %j to a stable code', (message, code, max) => {
        expect(issueFromValidatorMessage('name', message)).toEqual({ column: 'name', code, message, ...(max ? { max } : {}) });
    });
});

describe('systems and duplicates', () => {
    it('matches names trimmed, with inner spaces collapsed and case-insensitively, Turkish I included', () => {
        expect(foldName('  Ana   MAKİNE ')).toBe(foldName('ana makine'));
        expect(foldName('INJECTOR')).toBe(foldName('ınjector'));
        expect(foldName(null)).toBe('');
    });

    it('reuses existing systems, creates new ones once, and flags duplicates in the facility and in the file', async () => {
        const candidates = await candidatesFor(
            'main engine ;Injector;FI-1;;30;;;;;;',
            'Main Engine;Pump;;;30;;;;;;',
            'Generator;Filter;;;30;;;;;;',
            'GENERATOR;filter;;;30;;;;;;',
            'Generator;Filter;OF-2;;30;;;;;;',
            'Generator;;;;30;;;;;;',
        );
        const planned = planEquipmentRows(candidates, [
            { id: 'sys-old', name: 'Main engine', parts: [{ name: 'injector', partNumber: 'fi-1' }] },
            { id: 'sys-newer', name: 'MAIN ENGINE', parts: [{ name: 'Pump', partNumber: null }] },
        ]);
        expect(planned.map((row) => [row.rowNumber, row.status, row.existingSystemId, row.duplicateOf])).toEqual([
            [2, 'duplicate', 'sys-old', { kind: 'existing' }],
            [3, 'duplicate', 'sys-old', { kind: 'existing' }],
            [4, 'ok', null, null],
            [5, 'duplicate', null, { kind: 'file', rowNumber: 4 }],
            [6, 'ok', null, null],
            [7, 'error', null, null],
        ]);
        expect(summarizePlan(planned)).toEqual({
            rows: 6,
            ok: 2,
            duplicates: 3,
            errors: 1,
            newSystems: 1,
            ifSkip: { parts: 2, systems: 1, trackingOff: 0 },
            ifImport: { parts: 5, systems: 2, trackingOff: 0 },
        });
    });

    it('counts a part as due now the way the scheduler does: within its warning window, by date or hours', async () => {
        const [overdue, inDateWindow, inHoursWindow, untrackedHours, fine] = await candidatesFor(
            'A;B;;;30;01.01.2026;;;;;',
            'A;C;;;10;22.11.2026;;;;;',
            'A;D;;;365;;yes;1000;100;940;',
            'A;E;;;365;;no;;;;',
            'A;F;;;30;20.11.2026;yes;1000;100;990;',
        );
        expect([overdue, inDateWindow, inHoursWindow, untrackedHours, fine].map((row) => isPartDueNow(row.part!))).toEqual([true, true, true, false, false]);
    });
});

type TxMock = MockPrismaClient;

function tenantDb(tx: TxMock): TenantPrismaClient {
    return { $transaction: vi.fn((callback: (client: TxMock) => Promise<unknown>) => callback(tx)) } as unknown as TenantPrismaClient;
}

const WRITE = {
    companyId: 'company-1',
    facilityId: 'facility-1',
    actor: { id: 'admin-1', name: 'Ada Admin' },
    operationId: '6d3b2f5e-1c1a-4d7e-9b7a-0f1e2d3c4b5a',
};

describe('import transaction', () => {
    let tx: TxMock;

    beforeEach(() => {
        tx = createMockPrisma();
        tx.$queryRaw.mockResolvedValue([{ isActive: true }]);
        tx.system.findMany.mockResolvedValue([{ id: 'sys-1', name: 'Main engine', parts: [{ name: 'Injector', partNumber: null }] }]);
    });

    it('writes new systems, parts and one audit entry, and skips duplicates by default', async () => {
        const candidates = await candidatesFor('Main engine;Injector;;;30;;;;;;', 'Main engine;Pump;;;30;;;;;;', 'Generator;Filter;;;90;;;;;;', 'Bad;;;;30;;;;;;');
        const outcome = await importEquipmentRows(tenantDb(tx), { ...WRITE, duplicates: 'skip', candidates, fileSha256: 'abc', encoding: 'utf-8' });

        expect(outcome).toEqual({
            outcome: 'written',
            replayed: false,
            result: { partsCreated: 2, systemsCreated: 1, systemsUsed: 2, duplicatesSkipped: 1, duplicatesImported: 0, errorRows: 1, trackingOff: 0 },
        });
        expect(tx.$queryRaw).toHaveBeenCalledTimes(1);
        const [newSystem] = tx.system.createMany.mock.calls[0][0].data;
        expect(newSystem).toEqual({ id: expect.any(String), name: 'Generator', description: null, facilityId: 'facility-1', companyId: 'company-1' });
        const parts = tx.part.createMany.mock.calls[0][0].data;
        expect(parts.map((part: { name: string; systemId: string; companyId: string }) => [part.name, part.systemId, part.companyId])).toEqual([
            ['Pump', 'sys-1', 'company-1'],
            ['Filter', newSystem.id, 'company-1'],
        ]);
        expect(tx.activityLog.create).toHaveBeenCalledWith({
            data: expect.objectContaining({
                action: 'CREATE',
                entityType: 'EquipmentImport',
                entityId: WRITE.operationId,
                eventCode: 'PART_CREATED',
                category: 'PART',
                facilityId: 'facility-1',
                userId: 'admin-1',
                userNameSnapshot: 'Ada Admin',
                companyId: 'company-1',
                metadata: expect.objectContaining({ fileSha256: 'abc', rows: 4, duplicates: 'skip', result: expect.objectContaining({ partsCreated: 2 }) }),
            }),
        });
    });

    it('imports duplicates when asked to', async () => {
        const candidates = await candidatesFor('Main engine;Injector;;;30;;;;;;');
        const outcome = await importEquipmentRows(tenantDb(tx), { ...WRITE, duplicates: 'import', candidates, fileSha256: 'abc', encoding: 'utf-8' });
        expect(outcome).toMatchObject({ result: { partsCreated: 1, systemsCreated: 0, duplicatesImported: 1, duplicatesSkipped: 0 } });
        expect(tx.system.createMany).not.toHaveBeenCalled();
        expect(tx.part.createMany.mock.calls[0][0].data[0]).toMatchObject({ name: 'Injector', systemId: 'sys-1' });
    });

    it('returns the first result for a repeated operation id without writing again', async () => {
        const first = { partsCreated: 5, systemsCreated: 1, systemsUsed: 2, duplicatesSkipped: 0, duplicatesImported: 0, errorRows: 0 };
        tx.activityLog.findFirst.mockResolvedValue({ metadata: { fileSha256: 'abc', encoding: 'utf-8', rows: 1, duplicates: 'skip', result: first } });
        const candidates = await candidatesFor('Main engine;Pump;;;30;;;;;;');
        const outcome = await importEquipmentRows(tenantDb(tx), { ...WRITE, duplicates: 'skip', candidates, fileSha256: 'abc', encoding: 'utf-8' });

        expect(outcome).toEqual({ outcome: 'written', replayed: true, result: first });
        expect(tx.activityLog.findFirst).toHaveBeenCalledWith({
            where: { entityType: 'EquipmentImport', entityId: WRITE.operationId, facilityId: 'facility-1' },
            select: { metadata: true },
        });
        expect(tx.part.createMany).not.toHaveBeenCalled();
        expect(tx.activityLog.create).not.toHaveBeenCalled();
    });

    it.each([
        ['another file', { fileSha256: 'other' }, 'skip'],
        ['another duplicate choice', {}, 'import'],
    ] as const)('refuses an operation id that was used with %s', async (_label, stored, duplicates) => {
        tx.activityLog.findFirst.mockResolvedValue({
            metadata: { fileSha256: 'abc', encoding: 'utf-8', rows: 1, duplicates: 'skip', ...stored, result: { partsCreated: 1 } },
        });
        const candidates = await candidatesFor('Main engine;Pump;;;30;;;;;;');
        expect(await importEquipmentRows(tenantDb(tx), { ...WRITE, duplicates, candidates, fileSha256: 'abc', encoding: 'utf-8' }))
            .toEqual({ outcome: 'operation_reused' });
        expect(tx.part.createMany).not.toHaveBeenCalled();
    });

    it('writes nothing when the facility is no longer active once locked', async () => {
        tx.$queryRaw.mockResolvedValue([{ isActive: false }]);
        const candidates = await candidatesFor('Main engine;Pump;;;30;;;;;;');
        expect(await importEquipmentRows(tenantDb(tx), { ...WRITE, duplicates: 'skip', candidates, fileSha256: 'abc', encoding: 'utf-8' }))
            .toEqual({ outcome: 'facility_not_found' });
        expect(tx.system.findMany).not.toHaveBeenCalled();
        expect(tx.part.createMany).not.toHaveBeenCalled();
    });

    it('locks the facility without blocking foreign-key checks and with a short lock wait', async () => {
        const candidates = await candidatesFor('Main engine;Pump;;;30;;;;;;');
        await importEquipmentRows(tenantDb(tx), { ...WRITE, duplicates: 'skip', candidates, fileSha256: 'abc', encoding: 'utf-8' });
        expect(tx.$executeRaw.mock.calls[0][0].join('')).toBe("SET LOCAL lock_timeout = '5s'");
        const lock = tx.$queryRaw.mock.calls[0][0] as { sql: string; values: unknown[] };
        expect(lock.sql).toMatch(/FOR NO KEY UPDATE\s*$/);
        expect(lock.values).toEqual(['facility-1', 'company-1']);
        expect(tx.$executeRaw.mock.invocationCallOrder[0]).toBeLessThan(tx.$queryRaw.mock.invocationCallOrder[0]);
    });

    it('takes the company lock before the facility lock (the order routes/facilities.ts uses)', async () => {
        const candidates = await candidatesFor('Main engine;Pump;;;30;;;;;;');
        await importEquipmentRows(tenantDb(tx), { ...WRITE, duplicates: 'skip', candidates, fileSha256: 'abc', encoding: 'utf-8' });
        expect(mockLock).toHaveBeenCalledWith(tx, 'company-1');
        const companyLock = mockLock.mock.invocationCallOrder.at(-1)!;
        expect(tx.$executeRaw.mock.invocationCallOrder[0]).toBeLessThan(companyLock);
        expect(companyLock).toBeLessThan(tx.$queryRaw.mock.invocationCallOrder[0]);
    });

    it('refuses the whole import when current equipment plus the selected rows exceed the limit', async () => {
        mockQuota.mockResolvedValueOnce({ allowed: false, current: 99, max: 100 });
        const candidates = await candidatesFor('Main engine;Pump;;;30;;;;;;', 'Generator;Filter;;;90;;;;;;');
        expect(await importEquipmentRows(tenantDb(tx), { ...WRITE, duplicates: 'skip', candidates, fileSha256: 'abc', encoding: 'utf-8' }))
            .toEqual({ outcome: 'equipment_limit', current: 99, max: 100, requested: 2 });
        expect(mockQuota).toHaveBeenLastCalledWith(tx, 'company-1', 'equipment', 2);
        expect(tx.system.createMany).not.toHaveBeenCalled();
        expect(tx.part.createMany).not.toHaveBeenCalled();
        expect(tx.activityLog.create).not.toHaveBeenCalled();
    });

    it('reports a facility already locked by another import as busy', async () => {
        tx.$queryRaw.mockRejectedValue(Object.assign(new Error('Raw query failed. Code: `55P03`. Message: `canceling statement due to lock timeout`'), { code: 'P2010', meta: { code: '55P03' } }));
        const candidates = await candidatesFor('Main engine;Pump;;;30;;;;;;');
        expect(await importEquipmentRows(tenantDb(tx), { ...WRITE, duplicates: 'skip', candidates, fileSha256: 'abc', encoding: 'utf-8' }))
            .toEqual({ outcome: 'busy' });
        expect(tx.part.createMany).not.toHaveBeenCalled();
    });

    it('lets a failed part insert abort the transaction before the audit entry', async () => {
        tx.part.createMany.mockRejectedValue(new Error('insert failed'));
        const candidates = await candidatesFor('Generator;Filter;;;90;;;;;;');
        await expect(importEquipmentRows(tenantDb(tx), { ...WRITE, duplicates: 'skip', candidates, fileSha256: 'abc', encoding: 'utf-8' }))
            .rejects.toThrow('insert failed');
        expect(tx.activityLog.create).not.toHaveBeenCalled();
    });
});

describe('copy from another facility', () => {
    let tx: TxMock;
    const sourcePart = {
        name: 'Injector', partNumber: 'FI-1', description: 'Check', criticality: 'HIGH',
        maintenanceIntervalDays: 180, warningDaysBefore: 14, runningHoursEnabled: true,
        maintenanceIntervalHours: 1000, warningHoursBefore: 60, substitutePartNumber: 'FI-1B', substitutePartNote: 'Alt',
    };

    beforeEach(() => {
        tx = createMockPrisma();
        tx.$queryRaw.mockResolvedValue([{ isActive: true }]);
        tx.facility.findFirst.mockResolvedValue({ id: 'facility-2' });
    });

    it('copies structure and settings without history: counters at 0, next due from today, tracking off', async () => {
        tx.system.findMany.mockResolvedValue([{ name: 'Main engine', description: 'ME', kind: 'dizel', parts: [sourcePart] }]);
        const candidates = await loadCopyCandidates(tx as unknown as TenantPrismaClient, 'facility-2');

        expect(tx.facility.findFirst).toHaveBeenCalledWith({ where: { id: 'facility-2', deletedAt: null, isActive: true }, select: { id: true } });
        expect(tx.system.findMany.mock.calls[0][0].select.kind).toBe(true);
        expect(candidates).toEqual([{
            rowNumber: 1,
            systemName: 'Main engine',
            systemDescription: 'ME',
            systemKind: 'dizel',
            name: 'Injector',
            partNumber: 'FI-1',
            issues: [],
            trackingOff: true,
            part: {
                ...sourcePart,
                runningHoursEnabled: false,
                lastMaintenanceDate: null,
                nextMaintenanceDate: new Date('2027-05-28T10:00:00.000Z'),
                lastMaintenanceHours: null,
                currentRunningHours: 0,
                nextMaintenanceHours: null,
            },
        }]);
    });

    it('refuses a source outside the tenant or inactive, and a source above the limit', async () => {
        tx.facility.findFirst.mockResolvedValueOnce(null);
        expect(await loadCopyCandidates(tx as unknown as TenantPrismaClient, 'facility-x')).toBe('source_not_found');
        tx.system.findMany.mockResolvedValue([{ name: 'S', description: null, parts: Array.from({ length: 2001 }, () => sourcePart) }]);
        expect(await loadCopyCandidates(tx as unknown as TenantPrismaClient, 'facility-2')).toBe('too_large');
    });

    it('writes the copy in one transaction with its audit entry', async () => {
        tx.system.findMany
            .mockResolvedValueOnce([{ name: 'Main engine', description: 'ME', kind: 'dizel', parts: [sourcePart] }])
            .mockResolvedValueOnce([]);
        const outcome = await copyFacilityEquipment(tenantDb(tx), { ...WRITE, duplicates: 'skip', sourceFacilityId: 'facility-2' });

        expect(outcome).toMatchObject({ outcome: 'written', result: { partsCreated: 1, systemsCreated: 1, trackingOff: 1 } });
        expect(tx.system.createMany.mock.calls[0][0].data[0]).toMatchObject({ name: 'Main engine', description: 'ME', kind: 'dizel', facilityId: 'facility-1' });
        expect(tx.activityLog.create.mock.calls[0][0].data).toMatchObject({
            entityType: 'EquipmentCopy',
            metadata: expect.objectContaining({ sourceFacilityId: 'facility-2' }),
        });
    });

    it('refuses an operation id that was used to copy from another source', async () => {
        tx.activityLog.findFirst.mockResolvedValue({ metadata: { sourceFacilityId: 'facility-3', duplicates: 'skip', result: { partsCreated: 1 } } });
        expect(await copyFacilityEquipment(tenantDb(tx), { ...WRITE, duplicates: 'skip', sourceFacilityId: 'facility-2' }))
            .toEqual({ outcome: 'operation_reused' });
    });

    it('reports a source that disappeared before the lock was taken', async () => {
        tx.facility.findFirst.mockResolvedValue(null);
        expect(await copyFacilityEquipment(tenantDb(tx), { ...WRITE, duplicates: 'skip', sourceFacilityId: 'facility-2' }))
            .toEqual({ outcome: 'source_not_found' });
        expect(tx.part.createMany).not.toHaveBeenCalled();
    });
});
