import { randomUUID } from 'crypto';
import { CriticalLevel, LogAction, Prisma } from '@prisma/client';
import { validationResult, type ValidationChain } from 'express-validator';
import type { TenantPrismaClient } from '../config/tenantPrisma';
import { validatePartCreate, validateSystemCreate } from '../middleware/validators';
import { buildNewPartSchedule, type NewPartSchedule } from '../routes/parts';
import {
    EQUIPMENT_CSV_MAX_ROWS,
    type EquipmentField,
    type EquipmentRowValues,
    type ParsedEquipmentRow,
    type RowIssue,
} from './equipmentCsv';
import { lockAndCheckTenantQuota, lockTenantQuotaBoundary } from './tenantQuotaService';

type TenantTx = Parameters<TenantPrismaClient['$transaction']>[0] extends (client: infer Client) => Promise<unknown> ? Client : never;

export type DuplicateMode = 'skip' | 'import';

/** Fields of a part to create, without its system; the same values the create endpoint stores. */
export type PartCreateValues = NewPartSchedule & {
    name: string;
    partNumber: string | null;
    description: string | null;
    criticality: CriticalLevel;
    warningDaysBefore: number;
    substitutePartNumber: string | null;
    substitutePartNote: string | null;
};

export type CandidateRow = {
    rowNumber: number;
    systemName: string;
    systemDescription: string | null;
    /** Set only when copying a facility; CSV rows leave it unset. */
    systemKind?: string | null;
    name: string;
    partNumber: string | null;
    issues: RowIssue[];
    part?: PartCreateValues;
    /** Copied from a source part that tracks running hours; tracking stays off until set with the real counter. */
    trackingOff?: boolean;
};

// The part validators require a systemId and the system validator a facilityId; rows have neither yet.
const PLACEHOLDER_UUID = '00000000-0000-4000-8000-000000000000';

const VALIDATOR_COLUMNS: Record<string, EquipmentField> = {
    name: 'name',
    partNumber: 'partNumber',
    description: 'description',
    maintenanceIntervalDays: 'maintenanceIntervalDays',
    runningHoursEnabled: 'runningHoursEnabled',
    currentRunningHours: 'currentRunningHours',
    maintenanceIntervalHours: 'maintenanceIntervalHours',
    warningHoursBefore: 'warningHoursBefore',
    lastMaintenanceDate: 'lastMaintenanceDate',
    lastMaintenanceHours: 'lastMaintenanceHours',
};

/** Turns an express-validator message from middleware/validators.ts into a stable code the UI translates. */
export function issueFromValidatorMessage(column: EquipmentField, message: string): RowIssue {
    const max = /at most (\d+)/.exec(message) ?? /(\d+) or less$/.exec(message);
    const code = /is required$/.test(message) ? 'REQUIRED'
        : /or less$/.test(message) ? 'TOO_LARGE'
            : max ? 'TOO_LONG'
            : /in the future$/.test(message) ? 'FUTURE_DATE'
                : /valid date$/.test(message) ? 'INVALID_DATE'
                    : /positive integer$/.test(message) ? 'NOT_POSITIVE_INTEGER'
                        : /non-negative number$/.test(message) ? 'NEGATIVE'
                            : /positive number$/.test(message) ? 'NOT_POSITIVE'
                                : 'INVALID';
    return { column, code, message, ...(max ? { max: Number(max[1]) } : {}) };
}

async function runChains(chains: ValidationChain[], body: Record<string, unknown>) {
    const req = { body };
    for (const chain of chains) await chain.run(req);
    const errors = validationResult(req).array().flatMap((error) => (error.type === 'field' ? [{ path: error.path, msg: String(error.msg) }] : []));
    return { body: req.body, errors };
}

const HOUR_FIELDS = ['currentRunningHours', 'maintenanceIntervalHours', 'lastMaintenanceHours', 'warningHoursBefore'] as const;

/**
 * Applies the single-part rules (validators of POST /systems and POST /parts, then the create
 * endpoint's schedule rule) to each parsed row, plus the import's own: the calendar interval is
 * required, zero intervals are refused, and hour values need running-hours tracking switched on.
 */
export async function validateEquipmentRows(rows: ParsedEquipmentRow[]): Promise<CandidateRow[]> {
    const candidates: CandidateRow[] = [];
    for (const [index, row] of rows.entries()) {
        // The validator chains settle as microtasks; without this a 2,000-row file holds the event loop for every tenant.
        if (index > 0 && index % 100 === 0) await new Promise((resolve) => setImmediate(resolve));
        const v: EquipmentRowValues = row.values;
        const issues = [...row.issues];
        const failed = (column: EquipmentField) => issues.some((entry) => entry.column === column);
        // On an untracked row a 0 in an hours column is what Excel leaves in an unused cell: read it as empty.
        const hours = (field: typeof HOUR_FIELDS[number]) => (!v.runningHoursEnabled && v[field] === 0 ? undefined : v[field]);
        const system = await runChains(validateSystemCreate, { name: v.systemName, facilityId: PLACEHOLDER_UUID });
        for (const error of system.errors) {
            if (error.path === 'name') issues.push(issueFromValidatorMessage('systemName', error.msg));
        }
        const part = await runChains(validatePartCreate, {
            name: v.name,
            partNumber: v.partNumber || undefined,
            description: v.description || undefined,
            maintenanceIntervalDays: v.maintenanceIntervalDays,
            lastMaintenanceDate: v.lastMaintenanceDate,
            runningHoursEnabled: v.runningHoursEnabled,
            currentRunningHours: hours('currentRunningHours'),
            maintenanceIntervalHours: hours('maintenanceIntervalHours'),
            lastMaintenanceHours: hours('lastMaintenanceHours'),
            // As the form sends it: an empty or 0 warning window is "not given", so the server default (50 h) applies.
            warningHoursBefore: v.warningHoursBefore || undefined,
            systemId: PLACEHOLDER_UUID,
        });
        for (const error of part.errors) {
            const column = VALIDATOR_COLUMNS[error.path];
            if (column && !failed(column)) issues.push(issueFromValidatorMessage(column, error.msg));
        }
        // The starting counter is the base of every hours due date; a tracked row cannot leave it to a default of 0.
        if (v.runningHoursEnabled && v.currentRunningHours === undefined && !failed('currentRunningHours')) {
            issues.push({ column: 'currentRunningHours', code: 'COUNTER_REQUIRED', message: 'currentRunningHours is required when running hours are tracked' });
        }
        if (v.maintenanceIntervalDays === undefined && !failed('maintenanceIntervalDays')) {
            issues.push({ column: 'maintenanceIntervalDays', code: 'REQUIRED', message: 'maintenanceIntervalDays is required' });
        }
        // The validators skip 0 as "not given"; in a file a 0 interval is a mistake, not a default.
        if (v.maintenanceIntervalDays === 0) {
            issues.push({ column: 'maintenanceIntervalDays', code: 'NOT_POSITIVE_INTEGER', message: 'maintenanceIntervalDays must be a positive integer' });
        }
        if (hours('maintenanceIntervalHours') === 0) {
            issues.push({ column: 'maintenanceIntervalHours', code: 'NOT_POSITIVE', message: 'maintenanceIntervalHours must be a positive number' });
        }
        if (!v.runningHoursEnabled) {
            for (const field of HOUR_FIELDS) {
                if (hours(field) !== undefined && !failed(field)) {
                    issues.push({ column: field, code: 'HOURS_WITHOUT_TRACKING', message: 'Running hours tracking is off for this row' });
                }
            }
        }
        const candidate: CandidateRow = {
            rowNumber: row.rowNumber,
            systemName: String(system.body.name ?? ''),
            systemDescription: null,
            name: v.name,
            partNumber: v.partNumber || null,
            issues,
        };
        if (issues.length === 0) {
            const schedule = buildNewPartSchedule(part.body);
            if ('error' in schedule) {
                issues.push({ column: 'lastMaintenanceHours', code: schedule.error.code, message: schedule.error.message });
            } else {
                candidate.part = {
                    ...schedule.data,
                    name: String(part.body.name),
                    partNumber: v.partNumber || null,
                    description: v.description || null,
                    criticality: CriticalLevel.MEDIUM,
                    warningDaysBefore: 7,
                    substitutePartNumber: null,
                    substitutePartNote: null,
                };
            }
        }
        candidates.push(candidate);
    }
    return candidates;
}

/** Name comparison for systems and duplicates: trimmed, inner spaces collapsed, case-insensitive (Turkish i/ı/İ/I all equal). */
export function foldName(value: string | null | undefined): string {
    return (value ?? '').trim().replace(/\s+/g, ' ').toLowerCase().replace(/̇/g, '').replace(/ı/g, 'i');
}

const partKey = (name: string, partNumber: string | null) => `${foldName(name)}\u0000${foldName(partNumber)}`;

type ExistingSystem = { id: string; name: string; parts: Array<{ name: string; partNumber: string | null }> };

export async function loadFacilityEquipment(db: Pick<TenantTx, 'system'>, facilityId: string): Promise<ExistingSystem[]> {
    return db.system.findMany({
        where: { facilityId, deletedAt: null },
        orderBy: { createdAt: 'asc' },
        select: { id: true, name: true, parts: { where: { deletedAt: null }, select: { name: true, partNumber: true } } },
    });
}

export type RowStatus = 'ok' | 'duplicate' | 'error';

export type PlannedRow = CandidateRow & {
    status: RowStatus;
    systemKey: string;
    existingSystemId: string | null;
    duplicateOf: { kind: 'file'; rowNumber: number } | { kind: 'existing' } | null;
};

/**
 * Duplicate rule: same system (foldName) and same part name and part number (foldName; two empty
 * part numbers are equal). Checked against active parts of every same-named system of the facility
 * and against earlier valid rows of the same file. A system name reuses the oldest active system of
 * that name in the facility; otherwise one new system is created per distinct name.
 */
export function planEquipmentRows(candidates: CandidateRow[], existing: ExistingSystem[]): PlannedRow[] {
    const systems = new Map<string, { id: string; keys: Set<string> }>();
    for (const system of existing) {
        const key = foldName(system.name);
        const entry = systems.get(key) ?? { id: system.id, keys: new Set<string>() };
        for (const part of system.parts) entry.keys.add(partKey(part.name, part.partNumber));
        systems.set(key, entry);
    }
    const firstInFile = new Map<string, number>();
    return candidates.map((candidate) => {
        const systemKey = foldName(candidate.systemName);
        const existingSystemId = systems.get(systemKey)?.id ?? null;
        if (!candidate.part) return { ...candidate, status: 'error', systemKey, existingSystemId, duplicateOf: null };
        const key = partKey(candidate.part.name, candidate.part.partNumber);
        if (systems.get(systemKey)?.keys.has(key)) {
            return { ...candidate, status: 'duplicate', systemKey, existingSystemId, duplicateOf: { kind: 'existing' } };
        }
        const fileKey = `${systemKey}\u0001${key}`;
        const earlier = firstInFile.get(fileKey);
        if (earlier !== undefined) {
            return { ...candidate, status: 'duplicate', systemKey, existingSystemId, duplicateOf: { kind: 'file', rowNumber: earlier } };
        }
        firstInFile.set(fileKey, candidate.rowNumber);
        return { ...candidate, status: 'ok', systemKey, existingSystemId, duplicateOf: null };
    });
}

const selectRows = (rows: PlannedRow[], duplicates: DuplicateMode) =>
    rows.filter((row) => row.status === 'ok' || (row.status === 'duplicate' && duplicates === 'import'));

export function summarizePlan(rows: PlannedRow[]) {
    const count = (status: RowStatus) => rows.filter((row) => row.status === status).length;
    const target = (duplicates: DuplicateMode) => {
        const selected = selectRows(rows, duplicates);
        return {
            parts: selected.length,
            systems: new Set(selected.map((row) => row.systemKey)).size,
            trackingOff: selected.filter((row) => row.trackingOff).length,
        };
    };
    return {
        rows: rows.length,
        ok: count('ok'),
        duplicates: count('duplicate'),
        errors: count('error'),
        newSystems: new Set(selectRows(rows, 'import').filter((row) => !row.existingSystemId).map((row) => row.systemKey)).size,
        ifSkip: target('skip'),
        ifImport: target('import'),
    };
}

/**
 * Due now as the work-order scheduler sees it (utils/workOrderScheduler.ts): next due within the
 * calendar warning window; or, for a tracked part, within its hours warning window.
 */
export function isPartDueNow(part: PartCreateValues, now = new Date()): boolean {
    const daysUntilDue = Math.ceil((part.nextMaintenanceDate.getTime() - now.getTime()) / (1000 * 60 * 60 * 24));
    return daysUntilDue <= part.warningDaysBefore
        || (part.runningHoursEnabled && part.nextMaintenanceHours !== null
            && part.nextMaintenanceHours - part.currentRunningHours <= part.warningHoursBefore);
}

export type EquipmentWriteResult = {
    partsCreated: number;
    systemsCreated: number;
    systemsUsed: number;
    duplicatesSkipped: number;
    duplicatesImported: number;
    errorRows: number;
    trackingOff: number;
};

export type EquipmentWriteOutcome =
    | { outcome: 'facility_not_found' }
    | { outcome: 'source_not_found' }
    | { outcome: 'too_large' }
    | { outcome: 'busy' }
    | { outcome: 'operation_reused' }
    | { outcome: 'equipment_limit'; current: number; max: number; requested: number }
    | { outcome: 'written'; replayed: boolean; result: EquipmentWriteResult };

type WriteInput = {
    companyId: string;
    facilityId: string;
    actor: { id: string; name: string };
    operationId: string;
    duplicates: DuplicateMode;
};

/**
 * Locks the target facility row, so imports and copies into one facility run one at a time and a
 * deactivation that commits first is seen (the query does not filter on isActive, see systems.ts).
 * NO KEY UPDATE still conflicts with those writers but not with the KEY SHARE locks that foreign-key
 * checks take, so inserts elsewhere that reference the facility do not wait for the import.
 */
async function lockActiveFacility(tx: TenantTx, companyId: string, facilityId: string): Promise<boolean> {
    // A second import into the same facility fails fast (LOCK_TIMEOUT_CODE) instead of holding a pool connection.
    await tx.$executeRaw`SET LOCAL lock_timeout = '5s'`;
    // Company row first, the same order as routes/facilities.ts (company, then facility); the
    // equipment quota check later in this transaction re-locks the row it already holds.
    await lockTenantQuotaBoundary(tx, companyId);
    const rows = await tx.$queryRaw<Array<{ isActive: boolean }>>(Prisma.sql`
        SELECT "isActive" FROM "facilities"
        WHERE "id" = ${facilityId} AND "companyId" = ${companyId} AND "deletedAt" IS NULL
        FOR NO KEY UPDATE
    `);
    return rows[0]?.isActive === true;
}

/** PostgreSQL lock_not_available, as Prisma reports it for a raw query. */
const LOCK_TIMEOUT_CODE = '55P03';

function isLockTimeout(error: unknown): boolean {
    const failure = error as { meta?: { code?: unknown }; message?: unknown } | null;
    return failure?.meta?.code === LOCK_TIMEOUT_CODE || String(failure?.message ?? '').includes(LOCK_TIMEOUT_CODE);
}

/**
 * All or nothing: every selected row and its new systems are written in one transaction with the
 * audit entry. The entry carries the client's operation id, so a retry of a request that did commit
 * (lost response, double click) returns the first result instead of writing again.
 */
async function writePlannedEquipment(
    db: TenantPrismaClient,
    input: WriteInput & { entityType: 'EquipmentImport' | 'EquipmentCopy'; description: string; metadata: Record<string, unknown> },
    buildCandidates: (tx: TenantTx) => Promise<CandidateRow[] | 'source_not_found' | 'too_large'>,
): Promise<EquipmentWriteOutcome> {
    try {
        return await runPlannedWrite(db, input, buildCandidates);
    } catch (error) {
        if (isLockTimeout(error)) return { outcome: 'busy' };
        throw error;
    }
}

function runPlannedWrite(
    db: TenantPrismaClient,
    input: WriteInput & { entityType: 'EquipmentImport' | 'EquipmentCopy'; description: string; metadata: Record<string, unknown> },
    buildCandidates: (tx: TenantTx) => Promise<CandidateRow[] | 'source_not_found' | 'too_large'>,
): Promise<EquipmentWriteOutcome> {
    return db.$transaction(async (tx) => {
        if (!(await lockActiveFacility(tx, input.companyId, input.facilityId))) return { outcome: 'facility_not_found' } as const;
        const previous = await tx.activityLog.findFirst({
            where: { entityType: input.entityType, entityId: input.operationId, facilityId: input.facilityId },
            select: { metadata: true },
        });
        if (previous) {
            const metadata = previous.metadata as unknown as (Record<string, unknown> & { result?: EquipmentWriteResult }) | null;
            // A retry must be the same request: same file (hash) or source, same duplicate choice.
            const sameRequest = metadata?.duplicates === input.duplicates
                && Object.entries(input.metadata).every(([key, value]) => metadata?.[key] === value);
            if (!sameRequest) return { outcome: 'operation_reused' } as const;
            if (metadata?.result) return { outcome: 'written', replayed: true, result: metadata.result } as const;
        }
        const candidates = await buildCandidates(tx);
        if (typeof candidates === 'string') return { outcome: candidates } as const;
        const planned = planEquipmentRows(candidates, await loadFacilityEquipment(tx, input.facilityId));
        const selected = selectRows(planned, input.duplicates);
        if (selected.length > 0) {
            const quota = await lockAndCheckTenantQuota(tx as any, input.companyId, 'equipment', selected.length);
            if (!quota.allowed) {
                return { outcome: 'equipment_limit', current: quota.current, max: quota.max, requested: selected.length } as const;
            }
        }

        const systemIds = new Map<string, string>();
        const newSystems: Array<{ id: string; name: string; description: string | null; kind?: string | null; facilityId: string; companyId: string }> = [];
        for (const row of selected) {
            if (systemIds.has(row.systemKey)) continue;
            if (row.existingSystemId) {
                systemIds.set(row.systemKey, row.existingSystemId);
            } else {
                const id = randomUUID();
                systemIds.set(row.systemKey, id);
                newSystems.push({ id, name: row.systemName, description: row.systemDescription, kind: row.systemKind, facilityId: input.facilityId, companyId: input.companyId });
            }
        }
        if (newSystems.length > 0) await tx.system.createMany({ data: newSystems });
        if (selected.length > 0) {
            await tx.part.createMany({
                data: selected.map((row) => ({ ...row.part!, systemId: systemIds.get(row.systemKey)!, companyId: input.companyId })),
            });
        }
        const duplicates = planned.filter((row) => row.status === 'duplicate').length;
        const result: EquipmentWriteResult = {
            partsCreated: selected.length,
            systemsCreated: newSystems.length,
            systemsUsed: systemIds.size,
            duplicatesSkipped: input.duplicates === 'skip' ? duplicates : 0,
            duplicatesImported: input.duplicates === 'import' ? duplicates : 0,
            errorRows: planned.filter((row) => row.status === 'error').length,
            trackingOff: selected.filter((row) => row.trackingOff).length,
        };
        await tx.activityLog.create({
            data: {
                action: LogAction.CREATE,
                entityType: input.entityType,
                entityId: input.operationId,
                description: input.description,
                eventCode: 'PART_CREATED',
                category: 'PART',
                facilityId: input.facilityId,
                outcome: 'SUCCESS',
                metadata: { ...input.metadata, facilityId: input.facilityId, duplicates: input.duplicates, result } as Prisma.InputJsonValue,
                userId: input.actor.id,
                userNameSnapshot: input.actor.name,
                companyId: input.companyId,
            },
        });
        return { outcome: 'written', replayed: false, result } as const;
    }, { timeout: 30_000 });
}

export function importEquipmentRows(
    db: TenantPrismaClient,
    input: WriteInput & { candidates: CandidateRow[]; fileSha256: string; encoding: string },
): Promise<EquipmentWriteOutcome> {
    return writePlannedEquipment(db, {
        ...input,
        entityType: 'EquipmentImport',
        description: 'Equipment imported from CSV',
        metadata: { fileSha256: input.fileSha256, encoding: input.encoding, rows: input.candidates.length },
    }, async () => input.candidates);
}

/**
 * Copy rows of a source facility: structure and settings only. Counters start at 0 and the last
 * maintenance is empty, so next-due counts from today as for a newly entered part. Running-hours
 * tracking is copied switched off (interval and warning window kept): a sister machine's counter is
 * not 0, and its first reading would make every copied part due. Switching tracking on with the real
 * counter (PUT /parts/:id) logs it as a reading and counts the hours due from there.
 */
export async function loadCopyCandidates(
    db: Pick<TenantTx, 'facility' | 'system'>,
    sourceFacilityId: string,
): Promise<CandidateRow[] | 'source_not_found' | 'too_large'> {
    const source = await db.facility.findFirst({ where: { id: sourceFacilityId, deletedAt: null, isActive: true }, select: { id: true } });
    if (!source) return 'source_not_found';
    const systems = await db.system.findMany({
        where: { facilityId: sourceFacilityId, deletedAt: null },
        orderBy: { createdAt: 'asc' },
        select: {
            name: true,
            description: true,
            kind: true,
            parts: {
                where: { deletedAt: null },
                orderBy: { createdAt: 'asc' },
                select: {
                    name: true, partNumber: true, description: true, criticality: true,
                    maintenanceIntervalDays: true, warningDaysBefore: true, runningHoursEnabled: true,
                    maintenanceIntervalHours: true, warningHoursBefore: true,
                    substitutePartNumber: true, substitutePartNote: true,
                },
            },
        },
    });
    const candidates: CandidateRow[] = [];
    for (const system of systems) {
        for (const part of system.parts) {
            const schedule = buildNewPartSchedule({
                maintenanceIntervalDays: part.maintenanceIntervalDays,
                runningHoursEnabled: false,
                currentRunningHours: 0,
                maintenanceIntervalHours: part.maintenanceIntervalHours,
                warningHoursBefore: part.warningHoursBefore,
            });
            if ('error' in schedule) continue; // unreachable: no last-maintenance counter is copied
            candidates.push({
                rowNumber: candidates.length + 1,
                systemName: system.name,
                systemDescription: system.description,
                systemKind: system.kind,
                name: part.name,
                partNumber: part.partNumber,
                issues: [],
                trackingOff: part.runningHoursEnabled,
                part: {
                    ...schedule.data,
                    name: part.name,
                    partNumber: part.partNumber,
                    description: part.description,
                    criticality: part.criticality,
                    warningDaysBefore: part.warningDaysBefore,
                    substitutePartNumber: part.substitutePartNumber,
                    substitutePartNote: part.substitutePartNote,
                },
            });
        }
    }
    return candidates.length > EQUIPMENT_CSV_MAX_ROWS ? 'too_large' : candidates;
}

export function copyFacilityEquipment(
    db: TenantPrismaClient,
    input: WriteInput & { sourceFacilityId: string },
): Promise<EquipmentWriteOutcome> {
    return writePlannedEquipment(db, {
        ...input,
        entityType: 'EquipmentCopy',
        description: 'Equipment copied from another facility',
        metadata: { sourceFacilityId: input.sourceFacilityId },
    }, (tx) => loadCopyCandidates(tx, input.sourceFacilityId));
}
