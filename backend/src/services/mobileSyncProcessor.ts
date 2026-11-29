import crypto from 'crypto';
import { LogAction, Prisma, UserRole, type MobileSyncOperation } from '@prisma/client';
import { getTenantPrisma, type TenantPrismaClient } from '../config/tenantPrisma';
import { parseQuantityDecimalString, toPrismaDecimal } from '../lib/decimalString';
import {
    buildUserAuthorizationVersion,
    resolveUserAuthorizationVersion,
} from '../utils/userAuthorizationVersion';
import { applyLinkedStockDelta, InventoryServiceError } from './inventoryService';
import { getFacilityCapabilities } from './capabilityService';
import {
    MOBILE_DEFAULT_OFFLINE_LEASE_DAYS,
    configuredLeaseDays,
    mobileAllowedOperationTypes,
} from './mobileAuthorizationService';
import { mobileExecutesAnyWorkOrder, mobileWorkExecutionScope } from './mobileFieldAccessService';
import { notifyMobileRecordChanged, type MobileRecordChange } from './mobileDeliveryNotifier';
import { generatePlannedWorkOrderForPart } from '../utils/workOrderScheduler';
import logger from '../config/logger';
import {
    lockMobileAccountAuthority,
    type MobileAccountAuthority,
    type MobileAccountAuthorityPrincipal,
    type MobileAccountAuthorityTransactionDb,
} from './mobileAccountAuthorityService';
import {
    fullJitterRetryDelayMs,
    MOBILE_SCHEMA_VERSION,
    mobileExpectedEntityType,
    mobileProtocolPolicy,
    parseRetryAfterSeconds,
} from './mobileSyncProtocol';

type OperationState = 'CONFLICT' | 'REJECTED' | 'QUARANTINED';
type MobileActor = {
    id: string;
    companyId: string;
    name: string;
    role: UserRole;
    rank?: { permissions?: readonly string[] | null } | null;
};
/** Per-tenant settings an operation needs; absent in direct calls, which then use the defaults. */
type OperationContext = { offlineWindowDays?: number };
/** The device time an operation claimed and the time recorded, for the audit trail. */
type DeviceTime = { claimedAt: Date; recordedAt: Date };
type OperationResult = {
    serverVersion: string;
    payload: Prisma.InputJsonValue;
    deviceTime?: DeviceTime;
    /** False when the operation was satisfied without changing anything. */
    changed?: false;
};
type AccountRestriction = {
    code: 'MOBILE_ACCOUNT_READ_ONLY' | 'MOBILE_ACCOUNT_ACCESS_RESTRICTED' | 'MOBILE_AUTHORIZATION_STALE';
    message: string;
};
type ProcessorBatch = {
    id: string;
    companyId: string;
    userId: string;
    deviceId: string;
    deviceSessionId: string;
    facilityId: string;
    protocolVersion: number;
    schemaVersion: number;
    authzFingerprint: string;
    leaseId: string;
    status: string;
};
const STATUS_TRANSITION_OPERATION_TYPES = new Set([
    'WORK_ORDER_START',
    'WORK_ORDER_PAUSE',
    'WORK_ORDER_COMPLETION_SUBMIT',
]);
const DATABASE_CDC_OPERATION_TYPES = new Set([
    'WORK_ORDER_START',
    'WORK_ORDER_PAUSE',
    'WORK_ORDER_COMPLETION_SUBMIT',
    'CHECKLIST_ITEM_CAS',
]);

export class MobileOperationOutcomeError extends Error {
    constructor(
        readonly state: OperationState,
        readonly code: string,
        message: string,
    ) {
        super(message);
        this.name = 'MobileOperationOutcomeError';
        Object.setPrototypeOf(this, new.target.prototype);
    }
}

function fail(state: OperationState, code: string, message: string): never {
    throw new MobileOperationOutcomeError(state, code, message);
}

function objectPayload(value: unknown): Record<string, unknown> {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
        fail('REJECTED', 'MOBILE_OPERATION_PAYLOAD_INVALID', 'Operation payload must be an object');
    }
    return value as Record<string, unknown>;
}

function exactPayload(value: unknown, keys: readonly string[]): Record<string, unknown> {
    const payload = objectPayload(value);
    if (Object.keys(payload).some((key) => !keys.includes(key))) {
        fail('REJECTED', 'MOBILE_OPERATION_PAYLOAD_INVALID', 'Operation payload contains unsupported fields');
    }
    return payload;
}

function featureRecord(value: unknown): Record<string, unknown> {
    return value && typeof value === 'object' && !Array.isArray(value)
        ? value as Record<string, unknown>
        : {};
}

function accountRestriction(authority: MobileAccountAuthority): AccountRestriction | null {
    const principal = authority.principal;
    if (authority.graphStatus !== 'SCOPED'
        || !principal
        || typeof principal.id !== 'string'
        || typeof principal.companyId !== 'string'
        || principal.company?.id !== principal.companyId
        || typeof principal.name !== 'string'
        || principal.name.length === 0
        || !(Object.values(UserRole) as string[]).includes(principal.role)) {
        return {
            code: 'MOBILE_ACCOUNT_ACCESS_RESTRICTED',
            message: 'Mobile account access is restricted',
        };
    }
    try {
        buildUserAuthorizationVersion(principal);
    } catch {
        return {
            code: 'MOBILE_ACCOUNT_ACCESS_RESTRICTED',
            message: 'Mobile account access is restricted',
        };
    }
    if (authority.accountAccess.mode === 'READ_ONLY') {
        return { code: 'MOBILE_ACCOUNT_READ_ONLY', message: 'Mobile account is read only' };
    }
    if (authority.accountAccess.mode !== 'FULL') {
        return {
            code: 'MOBILE_ACCOUNT_ACCESS_RESTRICTED',
            message: 'Mobile account access is restricted',
        };
    }
    const features = featureRecord(principal.company.features);
    if (features.mobileAccessDisabled === true
        || features.mobileOfflineWritesDisabled === true
        || features.mobileFieldOperationsDisabled === true) {
        return {
            code: 'MOBILE_AUTHORIZATION_STALE',
            message: 'Mobile field operations are disabled',
        };
    }
    return null;
}

function currentProcessorAuthorizationFingerprint(
    presented: unknown,
    principal: MobileAccountAuthorityPrincipal,
): string | null {
    return resolveUserAuthorizationVersion(presented, principal, {
        // Pre-versioned server records can drain only while the durable epoch
        // proves that it has never moved from its initial value.
        allowInitialSecurityVersionLegacy: true,
    });
}

function batchScopeIsCurrent(
    operation: MobileSyncOperation & { batch: ProcessorBatch },
    principal: MobileAccountAuthorityPrincipal,
    authzFingerprint: string,
): boolean {
    const batch = operation.batch;
    return batch.id === operation.batchId
        && batch.companyId === operation.companyId
        && batch.userId === operation.userId
        && batch.deviceId === operation.deviceId
        && batch.facilityId === operation.facilityId
        && principal.id === operation.userId
        && principal.companyId === operation.companyId
        && batch.authzFingerprint === authzFingerprint
        && ['ACCEPTED', 'PROCESSING'].includes(batch.status)
        && typeof batch.deviceSessionId === 'string'
        && batch.deviceSessionId.length > 0
        && typeof batch.leaseId === 'string'
        && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(batch.leaseId)
        && batch.schemaVersion === MOBILE_SCHEMA_VERSION
        && mobileProtocolPolicy(batch.protocolVersion) !== 'UNSUPPORTED';
}

async function quarantineAccountRestrictedBatch(
    tx: TenantPrismaClient,
    batch: { id: string; companyId: string; userId: string; deviceId: string; facilityId: string },
    restriction: AccountRestriction,
    databaseNow: Date,
) {
    await tx.mobileSyncOperation.updateMany({
        where: {
            batchId: batch.id,
            companyId: batch.companyId,
            userId: batch.userId,
            deviceId: batch.deviceId,
            facilityId: batch.facilityId,
            status: { in: ['ACCEPTED', 'PROCESSING', 'RETRYABLE'] },
        },
        data: {
            status: 'QUARANTINED',
            processedAt: databaseNow,
            lockedAt: null,
            lockToken: null,
            retryAfterSeconds: null,
            errorCode: restriction.code,
            errorMessage: restriction.message,
        },
    });
    await tx.mobileSyncBatch.updateMany({
        where: {
            id: batch.id,
            companyId: batch.companyId,
            userId: batch.userId,
            deviceId: batch.deviceId,
            facilityId: batch.facilityId,
            status: { in: ['ACCEPTED', 'PROCESSING'] },
        },
        data: { status: 'COMPLETED', completedAt: databaseNow },
    });
}

function durableDependencyIds(value: Prisma.JsonValue): string[] {
    if (!Array.isArray(value) || value.some((dependencyId) => typeof dependencyId !== 'string')) {
        fail('QUARANTINED', 'MOBILE_DEPENDENCY_INVALID', 'Durable operation dependencies are invalid');
    }
    return value as string[];
}

function boundedString(value: unknown, label: string, maximum: number, required = true): string | null {
    if (value === undefined || value === null) {
        if (required) fail('REJECTED', 'MOBILE_OPERATION_PAYLOAD_INVALID', `${label} is required`);
        return null;
    }
    if (typeof value !== 'string' || value.trim().length === 0 || value.trim().length > maximum) {
        fail('REJECTED', 'MOBILE_OPERATION_PAYLOAD_INVALID', `${label} is invalid`);
    }
    return value.trim();
}

function positiveInteger(value: unknown, label: string): number {
    if (!Number.isSafeInteger(value) || (value as number) < 1 || (value as number) >= 2_147_483_647) {
        fail('REJECTED', 'MOBILE_OPERATION_PAYLOAD_INVALID', `${label} must be a positive integer`);
    }
    return value as number;
}

function expectedVersion(operation: MobileSyncOperation, payload: Record<string, unknown>): number {
    const payloadVersion = payload.expectedVersion;
    const baseVersion = operation.baseVersion === null ? null : Number(operation.baseVersion);
    const version = payloadVersion ?? baseVersion;
    const normalized = positiveInteger(version, 'expectedVersion');
    if (payloadVersion !== undefined && baseVersion !== null && normalized !== baseVersion) {
        fail('REJECTED', 'MOBILE_OPERATION_PAYLOAD_INVALID', 'baseVersion and expectedVersion disagree');
    }
    return normalized;
}

const DEVICE_CLOCK_SKEW_MS = 5 * 60_000;
const DAY_MS = 24 * 60 * 60_000;

/**
 * The signed operation clientTimestamp is when the work was done on the device (older apps
 * stamp the moment they sealed the batch). Use it only when plausible: not in the future beyond
 * a small skew (clamped to now), not before `floor`, not older than the tenant's offline grant.
 * Else null, and the caller keeps the server time; a time never rejects the work.
 */
function plausibleDeviceTime(value: unknown, floor: Date | null, context: OperationContext, now = new Date()): Date | null {
    const at = value instanceof Date ? value : typeof value === 'string' ? new Date(value) : null;
    if (!at || !Number.isFinite(at.getTime()) || floor === null) return null;
    const windowMs = (context.offlineWindowDays ?? MOBILE_DEFAULT_OFFLINE_LEASE_DAYS) * DAY_MS;
    if (at.getTime() > now.getTime() + DEVICE_CLOCK_SKEW_MS || at.getTime() < now.getTime() - windowMs) return null;
    if (at.getTime() < floor.getTime()) return null;
    return at.getTime() > now.getTime() ? now : at;
}

/**
 * The earliest moment work on this order by this user can have happened: its creation, the latest
 * assignment to the user, or the latest start recorded in the office, whichever is last.
 */
async function workOrderTimeFloor(
    tx: TenantPrismaClient,
    workOrder: { id: string; createdAt: Date },
    actor: MobileActor,
): Promise<Date> {
    const audit = await tx.workOrderAudit.findFirst({
        where: {
            workOrderId: workOrder.id,
            companyId: actor.companyId,
            OR: [
                { action: 'ASSIGNMENT', newValue: actor.id },
                { action: 'STATUS_CHANGE', newValue: 'IN_PROGRESS' },
            ],
        },
        orderBy: { createdAt: 'desc' },
        select: { createdAt: true },
    });
    return audit && audit.createdAt > workOrder.createdAt ? audit.createdAt : workOrder.createdAt;
}

function latestDate(first: Date, second: Date): Date {
    return second > first ? second : first;
}

function deviceTime(operation: MobileSyncOperation, recordedAt: Date): DeviceTime {
    return { claimedAt: new Date(operation.clientTimestamp), recordedAt };
}

function technicianEntityScope(actor: MobileActor) {
    return mobileWorkExecutionScope(actor);
}

async function loadWorkOrder(tx: TenantPrismaClient, operation: MobileSyncOperation, actor: MobileActor) {
    const workOrder = await tx.workOrder.findFirst({
        where: {
            id: operation.entityId,
            facilityId: operation.facilityId,
            deletedAt: null,
            ...technicianEntityScope(actor),
        },
        select: {
            id: true,
            status: true,
            version: true,
            facilityId: true,
            partId: true,
            title: true,
            description: true,
            createdAt: true,
        },
    });
    if (!workOrder) fail('REJECTED', 'MOBILE_ENTITY_NOT_FOUND', 'Work order was not found in the authorized facility');
    return workOrder;
}

async function applyWorkOrderTransition(
    tx: TenantPrismaClient,
    operation: MobileSyncOperation,
    actor: MobileActor,
    target: 'IN_PROGRESS' | 'OPEN',
): Promise<OperationResult> {
    const payload = exactPayload(operation.payload, ['expectedVersion']);
    const version = expectedVersion(operation, payload);
    const workOrder = await loadWorkOrder(tx, operation, actor);
    if (target === 'IN_PROGRESS' && workOrder.status === 'IN_PROGRESS' && workOrder.version === version) {
        // The app read it already started and nothing changed since: the start is satisfied as is.
        // Completion then still expects version + 1 and accepts exactly this version (noOpStartAt).
        return {
            serverVersion: String(version),
            payload: { status: target, version, actorId: actor.id },
            changed: false,
        };
    }
    const expectedStatus = target === 'IN_PROGRESS' ? 'OPEN' : 'IN_PROGRESS';
    if (workOrder.status !== expectedStatus || workOrder.version !== version) {
        fail('CONFLICT', 'WORK_ORDER_STATE_CONFLICT', 'Work order state or version changed');
    }
    const updated = await tx.workOrder.updateMany({
        where: { id: workOrder.id, facilityId: operation.facilityId, status: expectedStatus, version },
        data: { status: target, version: { increment: 1 } },
    });
    if (updated.count !== 1) fail('CONFLICT', 'WORK_ORDER_STATE_CONFLICT', 'Work order state or version changed');
    return { serverVersion: String(version + 1), payload: { status: target, version: version + 1, actorId: actor.id } };
}

/**
 * Open checklist items that this actor answered "No" from the app. Every app version sends one
 * CHECKLIST_ITEM_CAS per item and only once all items are answered, so an APPLIED CAS whose
 * newCompleted is false is a recorded "No" finding, not unfinished work. Returns null when any
 * open item lacks such an answer (it is then still unfinished, as on the web).
 */
async function checklistItemsAnsweredNo(
    tx: TenantPrismaClient,
    operation: MobileSyncOperation,
    workOrderId: string,
    actor: MobileActor,
): Promise<Array<{ id: string; description: string }> | null> {
    // Only this device's answers from its current attempt: after its latest applied start.
    const start = await tx.mobileSyncOperation.findFirst({
        where: {
            companyId: actor.companyId,
            facilityId: operation.facilityId,
            userId: actor.id,
            deviceId: operation.deviceId,
            entityType: 'WorkOrder',
            entityId: workOrderId,
            operationType: 'WORK_ORDER_START',
            status: 'APPLIED',
        },
        orderBy: [{ processedAt: 'desc' }, { id: 'desc' }],
        select: { processedAt: true },
    });
    if (!start?.processedAt) return null;
    const open = await tx.workOrderChecklist.findMany({
        where: { workOrderId, isCompleted: false },
        select: { id: true, description: true },
        orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
    });
    const answers = await tx.mobileSyncOperation.findMany({
        where: {
            companyId: actor.companyId,
            facilityId: operation.facilityId,
            userId: actor.id,
            deviceId: operation.deviceId,
            entityType: 'WorkOrderChecklist',
            entityId: { in: open.map((item) => item.id) },
            operationType: 'CHECKLIST_ITEM_CAS',
            status: 'APPLIED',
            processedAt: { gt: start.processedAt },
        },
        select: { entityId: true, payload: true },
        orderBy: [{ processedAt: 'desc' }, { id: 'desc' }],
    });
    const latest = new Map<string, Record<string, unknown>>();
    for (const answer of answers) {
        if (!latest.has(answer.entityId)) latest.set(answer.entityId, featureRecord(answer.payload));
    }
    const answeredNo = open.every((item) => {
        const answer = latest.get(item.id);
        return answer?.newCompleted === false && answer.workOrderId === workOrderId;
    });
    return answeredNo ? open : null;
}

/**
 * True when this device's start, sent with base `version`, was satisfied without a change (the app
 * read the order already IN_PROGRESS at `version`). The app still expects `version` + 1 at
 * completion, so the order must then be exactly at `version`: anything newer is an office change.
 */
async function noOpStartAt(
    tx: TenantPrismaClient,
    operation: MobileSyncOperation,
    actor: MobileActor,
    version: number,
): Promise<boolean> {
    const start = await tx.mobileSyncOperation.findFirst({
        where: {
            companyId: actor.companyId,
            facilityId: operation.facilityId,
            userId: actor.id,
            deviceId: operation.deviceId,
            entityType: 'WorkOrder',
            entityId: operation.entityId,
            operationType: 'WORK_ORDER_START',
            status: 'APPLIED',
            baseVersion: String(version),
            serverVersion: String(version),
        },
        select: { id: true },
    });
    return start !== null;
}

const FINDINGS_BUDGET = 9_000;

/** Fixed English, like the other server-written mobile texts; the first line names the finding. */
function checklistNoFindings(items: ReadonlyArray<{ description: string }>): string {
    // shortcut: English only; translate when server-written texts are localized.
    const lines = [`Checklist answered No (${items.length}):`];
    let used = lines[0]!.length;
    for (const [index, item] of items.entries()) {
        const line = `- ${item.description}`;
        if (used + line.length + 1 > FINDINGS_BUDGET) {
            lines.push(`…and ${items.length - index} more`);
            break;
        }
        lines.push(line);
        used += line.length + 1;
    }
    return lines.join('\n');
}

/**
 * The counter as of a mobile completion's (device) date: this batch's own applied reading of the
 * part; else the latest logged reading at or before that date; else the current counter. A
 * colleague's later, higher reading, or a sync days after the work, must not be credited to it.
 */
async function counterAtCompletion(
    tx: TenantPrismaClient,
    operation: MobileSyncOperation,
    actor: MobileActor,
    partId: string,
    completedAt: Date,
    currentRunningHours: number,
): Promise<number> {
    const ownReading = await tx.mobileSyncOperation.findFirst({
        where: {
            companyId: actor.companyId, batchId: operation.batchId, operationType: 'MEASUREMENT_APPEND',
            entityId: partId, status: 'APPLIED',
        },
        orderBy: { batchOrder: 'desc' },
        select: { payload: true },
    });
    const own = Number((ownReading?.payload as { reading?: unknown } | null | undefined)?.reading);
    if (ownReading && Number.isFinite(own)) return own;
    const logged = await tx.runningHoursLog.findFirst({
        where: { companyId: actor.companyId, partId, recordedAt: { lte: completedAt } },
        orderBy: { recordedAt: 'desc' },
        select: { reading: true },
    });
    return logged?.reading ?? currentRunningHours;
}

async function applyCompletion(
    tx: TenantPrismaClient,
    operation: MobileSyncOperation,
    actor: MobileActor,
    context: OperationContext,
): Promise<OperationResult> {
    const payload = exactPayload(operation.payload, ['expectedVersion', 'workDescription', 'actualHours', 'notes']);
    const expected = expectedVersion(operation, payload);
    const workOrder = await loadWorkOrder(tx, operation, actor);
    // A correction carries the version the server showed; a first submission expects its start's + 1.
    const version = !operation.correctionForOperationId && await noOpStartAt(tx, operation, actor, expected - 1)
        ? expected - 1
        : expected;
    if (workOrder.status !== 'IN_PROGRESS' || workOrder.version !== version) {
        fail('CONFLICT', 'WORK_ORDER_STATE_CONFLICT', 'Work order must still be IN_PROGRESS at the expected version');
    }
    // Same completion preconditions as workOrderService.completeWorkOrder, except that a
    // checklist item answered "No" on the phone is a finding: it stays unchecked and is written out below.
    const openChecklistItem = await tx.workOrderChecklist.findFirst({
        where: { workOrderId: workOrder.id, isCompleted: false },
        select: { id: true },
    });
    const answeredNo = openChecklistItem
        ? await checklistItemsAnsweredNo(tx, operation, workOrder.id, actor)
        : [];
    if (answeredNo === null) {
        fail('CONFLICT', 'WORK_ORDER_COMPLETION_REQUIRED', 'Complete every checklist item before completing the work order');
    }
    const findings = answeredNo.length > 0 ? checklistNoFindings(answeredNo) : null;
    // When the work was finished on the device; the server time stays in the audit row below.
    const completedAt = plausibleDeviceTime(operation.clientTimestamp, await workOrderTimeFloor(tx, workOrder, actor), context)
        ?? new Date();
    const activeTimer = await tx.timeEntry.findFirst({
        where: { workOrderId: workOrder.id, companyId: actor.companyId, endTime: null },
        select: { id: true },
    });
    if (activeTimer) {
        fail('CONFLICT', 'WORK_ORDER_COMPLETION_REQUIRED', 'Stop every active timer before completing the work order');
    }
    let maintenanceRecordId: string | null = null;
    if (workOrder.partId) {
        const workDescription = payload.workDescription === undefined
            ? workOrder.title
            : boundedString(payload.workDescription, 'workDescription', 10_000)!;
        // The app records the counter as its own reading; the record keeps the counter at
        // completion, as the web completion does, so approval moves the hours cycle.
        const meteredPart = await tx.part.findFirst({
            where: { id: workOrder.partId },
            select: { runningHoursEnabled: true, currentRunningHours: true },
        });
        const notes = payload.notes === undefined ? workOrder.description : boundedString(payload.notes, 'notes', 10_000, false);
        const record = await tx.maintenanceRecord.create({
            data: {
                partId: workOrder.partId,
                performedDate: completedAt,
                workDescription,
                runningHoursReading: meteredPart?.runningHoursEnabled
                    ? await counterAtCompletion(tx, operation, actor, workOrder.partId, completedAt, meteredPart.currentRunningHours)
                    : null,
                // The finding leads, so an approver reads it first.
                notes: findings ? [findings, notes].filter(Boolean).join('\n\n') : notes,
                performedById: actor.id,
                performedByNameSnapshot: actor.name,
                status: 'PENDING',
                companyId: actor.companyId,
            },
        });
        maintenanceRecordId = record.id;
    }
    const actualHours = payload.actualHours === undefined ? null : Number(payload.actualHours);
    if (actualHours !== null && (!Number.isFinite(actualHours) || actualHours < 0 || actualHours > 1_000_000)) {
        fail('REJECTED', 'MOBILE_OPERATION_PAYLOAD_INVALID', 'actualHours is invalid');
    }
    const updated = await tx.workOrder.updateMany({
        where: { id: workOrder.id, facilityId: operation.facilityId, status: 'IN_PROGRESS', version },
        data: {
            status: 'COMPLETED',
            completedDate: completedAt,
            completedById: actor.id,
            completedByNameSnapshot: actor.name,
            actualHours,
            maintenanceRecordId,
            version: { increment: 1 },
        },
    });
    if (updated.count !== 1) fail('CONFLICT', 'WORK_ORDER_STATE_CONFLICT', 'Work order state or version changed');
    if (findings) {
        await tx.workOrderComment.create({
            data: {
                workOrderId: workOrder.id,
                userId: actor.id,
                userNameSnapshot: actor.name,
                content: findings,
                companyId: actor.companyId,
            },
        });
    }
    // The web completion's audit row, plus when the work was done and when it reached the server.
    await tx.workOrderAudit.create({
        data: {
            workOrderId: workOrder.id,
            companyId: actor.companyId,
            action: 'STATUS_CHANGE',
            oldValue: 'IN_PROGRESS',
            newValue: 'COMPLETED',
            changedById: actor.id,
            changedByNameSnapshot: actor.name,
            metadata: {
                source: 'MOBILE',
                opId: operation.opId,
                maintenanceRecordId,
                deviceCompletedAt: new Date(operation.clientTimestamp).toISOString(),
                recordedCompletedAt: completedAt.toISOString(),
                ...(operation.createdAt instanceof Date ? { serverReceivedAt: operation.createdAt.toISOString() } : {}),
                serverAppliedAt: new Date().toISOString(),
            },
        },
    });
    return {
        serverVersion: String(version + 1),
        payload: { status: 'COMPLETED', version: version + 1 },
        deviceTime: deviceTime(operation, completedAt),
    };
}

async function applyChecklistCas(
    tx: TenantPrismaClient,
    operation: MobileSyncOperation,
    actor: MobileActor,
    context: OperationContext,
): Promise<OperationResult> {
    const payload = exactPayload(operation.payload, ['workOrderId', 'expectedCompleted', 'newCompleted']);
    const workOrderId = boundedString(payload.workOrderId, 'workOrderId', 64)!;
    if (typeof payload.expectedCompleted !== 'boolean' || typeof payload.newCompleted !== 'boolean') {
        fail('REJECTED', 'MOBILE_OPERATION_PAYLOAD_INVALID', 'Checklist compare-and-set values must be booleans');
    }
    const checklist = await tx.workOrderChecklist.findFirst({
        where: {
            id: operation.entityId,
            workOrderId,
            workOrder: {
                facilityId: operation.facilityId,
                deletedAt: null,
                ...technicianEntityScope(actor),
            },
        },
        select: { id: true, isCompleted: true, createdAt: true, workOrder: { select: { id: true, status: true, createdAt: true } } },
    });
    if (!checklist) fail('REJECTED', 'MOBILE_ENTITY_NOT_FOUND', 'Checklist item was not found in the authorized facility');
    // Same rule as workOrderService.assertChecklistMutable: terminal work orders keep their checklist.
    if (checklist.workOrder.status === 'COMPLETED' || checklist.workOrder.status === 'CANCELLED') {
        fail('CONFLICT', 'WORK_ORDER_STATE_CONFLICT', 'Checklist cannot change on a completed or cancelled work order');
    }
    if (checklist.isCompleted !== payload.expectedCompleted) {
        fail('CONFLICT', 'CHECKLIST_CAS_CONFLICT', 'Checklist item changed since it was read');
    }
    const completedAt = payload.newCompleted
        ? plausibleDeviceTime(operation.clientTimestamp, latestDate(
            checklist.createdAt,
            await workOrderTimeFloor(tx, checklist.workOrder, actor),
        ), context) ?? new Date()
        : null;
    const update = await tx.workOrderChecklist.updateMany({
        where: { id: checklist.id, workOrderId, isCompleted: payload.expectedCompleted },
        data: {
            isCompleted: payload.newCompleted,
            completedAt,
            completedById: payload.newCompleted ? actor.id : null,
            completedByNameSnapshot: payload.newCompleted ? actor.name : null,
        },
    });
    if (update.count !== 1) fail('CONFLICT', 'CHECKLIST_CAS_CONFLICT', 'Checklist item changed since it was read');
    return {
        serverVersion: payload.newCompleted ? 'completed' : 'open',
        payload: { workOrderId, isCompleted: payload.newCompleted },
        ...(completedAt ? { deviceTime: deviceTime(operation, completedAt) } : {}),
    };
}

async function applyMeasurement(
    tx: TenantPrismaClient,
    operation: MobileSyncOperation,
    actor: MobileActor,
    context: OperationContext,
): Promise<OperationResult> {
    const payload = exactPayload(operation.payload, ['reading', 'notes', 'expectedVersion']);
    const version = expectedVersion(operation, payload);
    const reading = Number(payload.reading);
    if (!Number.isFinite(reading) || reading < 0 || reading > Number.MAX_SAFE_INTEGER) {
        fail('REJECTED', 'MOBILE_OPERATION_PAYLOAD_INVALID', 'Measurement reading is invalid');
    }
    const part = await tx.part.findFirst({
        where: {
            id: operation.entityId,
            deletedAt: null,
            system: { facilityId: operation.facilityId, deletedAt: null },
            ...(!mobileExecutesAnyWorkOrder(actor) ? {
                workOrders: {
                    some: {
                        facilityId: operation.facilityId,
                        assignedToId: actor.id,
                        deletedAt: null,
                        status: { notIn: ['COMPLETED', 'CANCELLED'] },
                    },
                },
            } : {}),
        },
        select: { id: true, version: true, currentRunningHours: true, runningHoursEnabled: true },
    });
    if (!part || !part.runningHoursEnabled) fail('REJECTED', 'MOBILE_ENTITY_NOT_FOUND', 'Metered part was not found in the authorized facility');
    if (part.version !== version || reading < part.currentRunningHours) {
        fail('CONFLICT', 'MEASUREMENT_VERSION_CONFLICT', 'Meter state changed or the reading would move backwards');
    }
    const updated = await tx.part.updateMany({
        where: { id: part.id, version, currentRunningHours: { lte: reading } },
        data: { currentRunningHours: reading, version: { increment: 1 } },
    });
    if (updated.count !== 1) fail('CONFLICT', 'MEASUREMENT_VERSION_CONFLICT', 'Meter state changed before the append committed');
    // Floor: the order this reading was sent with (its batch carries that order's completion);
    // otherwise the latest floor among this user's own active orders on the meter; none: server time.
    const parents = await tx.workOrder.findMany({
        where: {
            partId: part.id,
            facilityId: operation.facilityId,
            deletedAt: null,
            status: { notIn: ['COMPLETED', 'CANCELLED'] },
            ...technicianEntityScope(actor),
        },
        select: { id: true, createdAt: true, assignedToId: true },
    });
    const sibling = await tx.mobileSyncOperation.findFirst({
        where: { companyId: actor.companyId, batchId: operation.batchId, entityType: 'WorkOrder' },
        select: { entityId: true },
    });
    const own = parents.find((parent) => parent.id === sibling?.entityId);
    let floor: Date | null = own ? await workOrderTimeFloor(tx, own, actor) : null;
    if (!own) {
        for (const parent of parents.filter((candidate) => candidate.assignedToId === actor.id)) {
            const parentFloor = await workOrderTimeFloor(tx, parent, actor);
            if (floor === null || parentFloor > floor) floor = parentFloor;
        }
    }
    const recordedAt = plausibleDeviceTime(operation.clientTimestamp, floor, context) ?? new Date();
    const log = await tx.runningHoursLog.create({
        data: {
            reading,
            notes: payload.notes === undefined ? null : boundedString(payload.notes, 'notes', 1_000, false),
            recordedAt,
            partId: part.id,
            recordedById: actor.id,
            recordedByNameSnapshot: actor.name,
            companyId: actor.companyId,
        },
    });
    return {
        serverVersion: String(version + 1),
        payload: { readingId: log.id, partId: part.id, reading, version: version + 1 },
        deviceTime: deviceTime(operation, recordedAt),
    };
}

async function applyComment(tx: TenantPrismaClient, operation: MobileSyncOperation, actor: MobileActor) {
    const payload = exactPayload(operation.payload, ['content']);
    const workOrder = await loadWorkOrder(tx, operation, actor);
    const comment = await tx.workOrderComment.create({
        data: {
            workOrderId: workOrder.id,
            userId: actor.id,
            userNameSnapshot: actor.name,
            content: boundedString(payload.content, 'content', 10_000)!,
            companyId: actor.companyId,
        },
    });
    return { serverVersion: comment.updatedAt?.toISOString?.() ?? comment.createdAt.toISOString(), payload: { commentId: comment.id, workOrderId: workOrder.id } };
}

async function applyTimeEntry(
    tx: TenantPrismaClient,
    operation: MobileSyncOperation,
    actor: MobileActor,
    context: OperationContext,
): Promise<OperationResult> {
    const payload = exactPayload(operation.payload, ['startTime', 'endTime']);
    const workOrder = await loadWorkOrder(tx, operation, actor);
    if (workOrder.status === 'COMPLETED' || workOrder.status === 'CANCELLED') {
        fail('CONFLICT', 'WORK_ORDER_STATE_CONFLICT', 'Time cannot be appended to a terminal work order');
    }
    let start = new Date(boundedString(payload.startTime, 'startTime', 64)!);
    let end = new Date(boundedString(payload.endTime, 'endTime', 64)!);
    if (!Number.isFinite(start.getTime()) || !Number.isFinite(end.getTime()) || end <= start) {
        fail('REJECTED', 'MOBILE_OPERATION_PAYLOAD_INVALID', 'Time entry interval is invalid');
    }
    // An implausible device interval keeps its duration but ends now, as it effectively did before.
    const floor = await workOrderTimeFloor(tx, workOrder, actor);
    const deviceStart = plausibleDeviceTime(start, floor, context);
    const deviceEnd = plausibleDeviceTime(end, floor, context);
    const claimedEnd = end;
    if (deviceStart && deviceEnd && deviceEnd > deviceStart) {
        start = deviceStart;
        end = deviceEnd;
    } else {
        const duration = end.getTime() - start.getTime();
        end = new Date();
        start = new Date(end.getTime() - duration);
    }
    const overlap = await tx.timeEntry.findFirst({
        where: { userId: actor.id, startTime: { lt: end }, OR: [{ endTime: null }, { endTime: { gt: start } }] },
        select: { id: true },
    });
    if (overlap) fail('CONFLICT', 'TIME_ENTRY_OVERLAP', 'Time entry overlaps an existing interval');
    const entry = await tx.timeEntry.create({
        data: {
            workOrderId: workOrder.id,
            userId: actor.id,
            userNameSnapshot: actor.name,
            startTime: start,
            endTime: end,
            duration: Math.ceil((end.getTime() - start.getTime()) / 60_000),
            companyId: actor.companyId,
        },
    });
    return {
        serverVersion: entry.id,
        payload: { timeEntryId: entry.id, workOrderId: workOrder.id },
        deviceTime: { claimedAt: claimedEnd, recordedAt: end },
    };
}

async function applyEvidence(tx: TenantPrismaClient, operation: MobileSyncOperation, actor: MobileActor) {
    const payload = exactPayload(operation.payload, ['attachmentId', 'caption', 'evidenceKind']);
    const workOrder = await loadWorkOrder(tx, operation, actor);
    const attachmentId = boundedString(payload.attachmentId, 'attachmentId', 512)!;
    const protocolVersion = (operation as MobileSyncOperation & { batch?: { protocolVersion?: number } }).batch?.protocolVersion;
    const suppliedKind = payload.evidenceKind === undefined
        ? null
        : boundedString(payload.evidenceKind, 'evidenceKind', 32)!;
    if (protocolVersion !== undefined && protocolVersion >= 2
        && !['PHOTO', 'FILE', 'SIGNATURE'].includes(suppliedKind ?? '')) {
        fail('REJECTED', 'MOBILE_OPERATION_PAYLOAD_INVALID', 'Protocol v2 evidence requires a typed evidence kind');
    }
    const attachment = await tx.mobileAttachmentUpload.findFirst({
        where: {
            id: attachmentId,
            facilityId: operation.facilityId,
            userId: actor.id,
            entityType: 'WorkOrder',
            entityId: workOrder.id,
            storageDeletedAt: null,
        },
        select: {
            id: true,
            state: true,
            evidenceKind: true,
            declaredMimeType: true,
            detectedMimeType: true,
            declaredSha256: true,
            observedSha256: true,
            scannerStatus: true,
            fileName: true,
        },
    });
    if (!attachment) fail('REJECTED', 'MOBILE_ATTACHMENT_NOT_FOUND', 'Attachment was not found in the authorized facility');
    if (attachment.state !== 'AVAILABLE') {
        fail('QUARANTINED', 'MOBILE_ATTACHMENT_NOT_CLEARED', 'Attachment is not available until verification and malware scanning complete');
    }
    if (attachment.scannerStatus !== 'CLEAN'
        || attachment.detectedMimeType !== attachment.declaredMimeType
        || attachment.observedSha256 !== attachment.declaredSha256) {
        fail('QUARANTINED', 'MOBILE_ATTACHMENT_NOT_CLEARED', 'Attachment verification evidence is incomplete');
    }
    if (suppliedKind !== null && suppliedKind !== attachment.evidenceKind) {
        fail('REJECTED', 'MOBILE_ATTACHMENT_KIND_MISMATCH', 'Evidence kind does not match the verified attachment');
    }
    const currentMimeByKind: Record<string, string> = {
        PHOTO: 'image/jpeg', FILE: 'application/pdf', SIGNATURE: 'image/png',
    };
    if (protocolVersion !== undefined && protocolVersion >= 2
        && currentMimeByKind[attachment.evidenceKind] !== attachment.declaredMimeType) {
        fail('REJECTED', 'MOBILE_ATTACHMENT_KIND_MISMATCH', 'Evidence media does not match the current typed evidence contract');
    }
    const descriptor = {
        attachmentId: attachment.id,
        ...(suppliedKind !== null ? { evidenceKind: attachment.evidenceKind } : {}),
        mimeType: attachment.declaredMimeType,
        sha256: attachment.declaredSha256,
        fileName: attachment.fileName,
    };
    const comment = await tx.workOrderComment.create({
        data: {
            workOrderId: workOrder.id,
            userId: actor.id,
            userNameSnapshot: actor.name,
            content: payload.caption === undefined ? 'Evidence attached' : boundedString(payload.caption, 'caption', 1_000)!,
            attachments: [descriptor],
            companyId: actor.companyId,
        },
    });
    return { serverVersion: comment.id, payload: { commentId: comment.id, workOrderId: workOrder.id, attachmentId } };
}

async function applyInventoryConsumption(tx: TenantPrismaClient, operation: MobileSyncOperation, actor: MobileActor) {
    const payload = exactPayload(operation.payload, ['items', 'reason']);
    const workOrder = await loadWorkOrder(tx, operation, actor);
    if (!['OPEN', 'IN_PROGRESS'].includes(workOrder.status)) {
        fail('CONFLICT', 'WORK_ORDER_STATE_CONFLICT', 'Inventory can be consumed only for an active work order');
    }
    if (!Array.isArray(payload.items) || payload.items.length < 1 || payload.items.length > 50) {
        fail('REJECTED', 'MOBILE_OPERATION_PAYLOAD_INVALID', 'Inventory items must contain 1-50 entries');
    }
    const reason = payload.reason === undefined ? 'Offline work-order consumption' : boundedString(payload.reason, 'reason', 1_000)!;
    const items = payload.items.map((raw, index) => {
        const item = exactPayload(raw, ['inventoryItemId', 'quantity', 'expectedVersion']);
        const inventoryItemId = boundedString(item.inventoryItemId, `items[${index}].inventoryItemId`, 64)!;
        let quantity;
        try {
            quantity = parseQuantityDecimalString(item.quantity);
        } catch {
            return fail('REJECTED', 'MOBILE_OPERATION_PAYLOAD_INVALID', `items[${index}].quantity is invalid`);
        }
        return { inventoryItemId, quantity, expectedVersion: positiveInteger(item.expectedVersion, `items[${index}].expectedVersion`) };
    });
    if (new Set(items.map((item) => item.inventoryItemId)).size !== items.length) {
        fail('REJECTED', 'MOBILE_OPERATION_PAYLOAD_INVALID', 'Inventory items must be unique');
    }
    const command = await tx.inventoryCommand.create({
        data: {
            idempotencyKey: `mobile:${operation.opId}`,
            kind: 'WORK_ORDER_CONSUME',
            payloadHash: operation.payloadHash,
            status: 'PENDING',
            actorId: actor.id,
            actorNameSnapshot: actor.name,
            companyId: actor.companyId,
            workOrderId: workOrder.id,
            workOrderFacilityId: operation.facilityId,
        },
    });
    const movements = [];
    for (const item of [...items].sort((left, right) => left.inventoryItemId.localeCompare(right.inventoryItemId))) {
        const inventoryItem = await tx.inventoryItem.findFirst({
            where: { id: item.inventoryItemId, facilityId: operation.facilityId, deletedAt: null },
            select: { id: true, name: true, unit: true, partNumber: true },
        });
        if (!inventoryItem) fail('REJECTED', 'INVENTORY_ITEM_NOT_FOUND', 'Inventory item was not found in the work-order facility');
        movements.push(await applyLinkedStockDelta(tx, {
            companyId: actor.companyId,
            facilityId: operation.facilityId,
            itemId: item.inventoryItemId,
            direction: 'OUT',
            quantity: item.quantity,
            expectedVersion: item.expectedVersion,
            actor: { id: actor.id, name: actor.name },
            reason,
            parent: { workOrderId: workOrder.id },
            inventoryCommandId: command.id,
        }));
        const materialLine = await tx.workOrderMaterialLine.findFirst({
            where: { workOrderId: workOrder.id, inventoryItemId: item.inventoryItemId },
            select: { id: true, version: true },
        });
        if (materialLine) {
            const lineUpdated = await tx.workOrderMaterialLine.updateMany({
                where: { id: materialLine.id, version: materialLine.version },
                data: { issuedQuantity: { increment: toPrismaDecimal(item.quantity) }, version: { increment: 1 } },
            });
            if (lineUpdated.count !== 1) fail('CONFLICT', 'MATERIAL_LINE_CONFLICT', 'Material line changed before consumption committed');
        } else {
            await tx.workOrderMaterialLine.create({
                data: {
                    companyId: actor.companyId,
                    facilityId: operation.facilityId,
                    workOrderId: workOrder.id,
                    inventoryItemId: item.inventoryItemId,
                    issuedQuantity: toPrismaDecimal(item.quantity),
                    returnedQuantity: toPrismaDecimal(parseQuantityDecimalString('0', true)),
                    unitSnapshot: inventoryItem.unit,
                    itemNameSnapshot: inventoryItem.name,
                    partNumberSnapshot: inventoryItem.partNumber,
                },
            });
        }
    }
    const result = { kind: 'WORK_ORDER_CONSUME', commandId: command.id, workOrderId: workOrder.id, movementIds: movements.map((movement) => movement.movementId) };
    const completed = await tx.inventoryCommand.updateMany({
        where: { id: command.id, status: 'PENDING' },
        data: { status: 'COMPLETED', result, completedAt: new Date() },
    });
    if (completed.count !== 1) fail('CONFLICT', 'INVENTORY_COMMAND_CONFLICT', 'Inventory command changed before completion');
    return { serverVersion: command.id, payload: result };
}

export async function applyMobileOperation(
    tx: TenantPrismaClient,
    operation: MobileSyncOperation,
    actor: MobileActor,
    context: OperationContext = {},
): Promise<OperationResult> {
    if (mobileExpectedEntityType(operation.operationType) !== operation.entityType) {
        fail('REJECTED', 'MOBILE_OPERATION_ENTITY_TYPE_MISMATCH', 'Operation type does not match its authoritative entity type');
    }
    switch (operation.operationType) {
        case 'WORK_ORDER_START': return applyWorkOrderTransition(tx, operation, actor, 'IN_PROGRESS');
        case 'WORK_ORDER_PAUSE': return applyWorkOrderTransition(tx, operation, actor, 'OPEN');
        case 'WORK_ORDER_COMPLETION_SUBMIT': return applyCompletion(tx, operation, actor, context);
        case 'CHECKLIST_ITEM_CAS': return applyChecklistCas(tx, operation, actor, context);
        case 'MEASUREMENT_APPEND': return applyMeasurement(tx, operation, actor, context);
        case 'COMMENT_APPEND': return applyComment(tx, operation, actor);
        case 'TIME_ENTRY_APPEND': return applyTimeEntry(tx, operation, actor, context);
        case 'EVIDENCE_DESCRIPTOR_APPEND': return applyEvidence(tx, operation, actor);
        case 'INVENTORY_CONSUMPTION_APPEND': return applyInventoryConsumption(tx, operation, actor);
        default: return fail('REJECTED', 'MOBILE_OPERATION_ONLINE_ONLY', 'Operation requires an online workflow');
    }
}

function expectedOutcome(error: unknown): MobileOperationOutcomeError | null {
    if (error instanceof MobileOperationOutcomeError) return error;
    if (error instanceof InventoryServiceError) {
        const state: OperationState = error.status === 409 ? 'CONFLICT' : error.status >= 400 && error.status < 500 ? 'REJECTED' : 'QUARANTINED';
        return new MobileOperationOutcomeError(state, error.code, error.message);
    }
    const databaseCode = error && typeof error === 'object'
        ? String((error as { meta?: { code?: unknown }; code?: unknown }).meta?.code
            ?? (error as { code?: unknown }).code
            ?? '')
        : '';
    if (databaseCode === '23P01') {
        return new MobileOperationOutcomeError('CONFLICT', 'TIME_ENTRY_OVERLAP', 'Time entry overlaps an existing interval');
    }
    return null;
}

function advisoryLockComponent(value: unknown): string {
    const encoded = Buffer.from(String(value), 'utf8').toString('base64url');
    return `${encoded.length}:${encoded}`;
}

export function mobileEntitySerializationKey(operation: MobileSyncOperation): string {
    const payload = operation.payload && typeof operation.payload === 'object' && !Array.isArray(operation.payload)
        ? operation.payload as Record<string, unknown>
        : {};
    const parentId = operation.operationType === 'CHECKLIST_ITEM_CAS' && typeof payload.workOrderId === 'string'
        ? payload.workOrderId
        : operation.entityId;
    const expectedEntityType = mobileExpectedEntityType(operation.operationType);
    const parentType = operation.operationType === 'CHECKLIST_ITEM_CAS'
        ? 'WorkOrder'
        : expectedEntityType ?? operation.entityType;
    return [operation.companyId, operation.facilityId, parentType, parentId]
        .map(advisoryLockComponent)
        .join('|');
}

type WorkOrderAudience = {
    id: string;
    assignedToId: string | null;
    createdById: string | null;
};

async function lockAuthoritativeParentWorkOrders(
    tx: TenantPrismaClient,
    operation: MobileSyncOperation,
    actor: MobileActor,
): Promise<WorkOrderAudience[]> {
    const expectedEntityType = mobileExpectedEntityType(operation.operationType);
    if (expectedEntityType === null || expectedEntityType !== operation.entityType) {
        fail('REJECTED', 'MOBILE_OPERATION_ENTITY_TYPE_MISMATCH', 'Operation type does not match its authoritative entity type');
    }
    const technicianId = mobileExecutesAnyWorkOrder(actor) ? null : actor.id;
    if (expectedEntityType === 'Part') {
        const parents = await tx.$queryRaw(Prisma.sql`
            SELECT "id", "assignedToId", "createdById"
            FROM "work_orders"
            WHERE "companyId" = ${operation.companyId}
              AND "facilityId" = ${operation.facilityId}
              AND "partId" = ${operation.entityId}
              AND "deletedAt" IS NULL
              AND "status" NOT IN ('COMPLETED', 'CANCELLED')
              AND (${technicianId}::text IS NULL OR "assignedToId" = ${technicianId})
            ORDER BY "id"
            FOR UPDATE
        `) as WorkOrderAudience[];
        if (technicianId !== null && parents.length === 0) {
            fail('REJECTED', 'MOBILE_ENTITY_NOT_FOUND', 'No active assigned work order authorizes this measurement');
        }
        return parents;
    }
    const payload = operation.payload && typeof operation.payload === 'object' && !Array.isArray(operation.payload)
        ? operation.payload as Record<string, unknown>
        : {};
    const workOrderId = expectedEntityType === 'WorkOrderChecklist'
        ? boundedString(payload.workOrderId, 'workOrderId', 64)!
        : operation.entityId;
    const parents = await tx.$queryRaw(Prisma.sql`
        SELECT "id", "assignedToId", "createdById"
        FROM "work_orders"
        WHERE "companyId" = ${operation.companyId}
          AND "facilityId" = ${operation.facilityId}
          AND "id" = ${workOrderId}
          AND "deletedAt" IS NULL
          AND (${technicianId}::text IS NULL OR "assignedToId" = ${technicianId})
        FOR UPDATE
    `) as WorkOrderAudience[];
    if (parents.length !== 1) {
        fail('REJECTED', 'MOBILE_ENTITY_NOT_FOUND', 'Work order was not found in the authorized facility');
    }
    return parents;
}

function withoutPersonnelFields(payload: Prisma.InputJsonValue): Prisma.InputJsonValue {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return payload;
    const sanitized = { ...(payload as Prisma.InputJsonObject) };
    for (const key of [
        'assignedToId',
        'assignedToName',
        'assignedToNameSnapshot',
        'completedById',
        'completedByNameSnapshot',
        'actorId',
        'userId',
        'recordedById',
        'recordedByName',
        'recordedByNameSnapshot',
    ]) {
        delete sanitized[key];
    }
    return sanitized;
}

export async function writeOperationChangeEvents(
    tx: TenantPrismaClient,
    operation: MobileSyncOperation,
    result: { serverVersion: string; payload: Prisma.InputJsonValue },
    parentWorkOrders: WorkOrderAudience[],
) {
    const audiences: Array<{ audienceType: string; audienceUserId: string | null; payload: Prisma.InputJsonValue }> = [
        { audienceType: 'FACILITY', audienceUserId: null, payload: result.payload },
    ];
    const assigneeIds = new Set(parentWorkOrders.map((workOrder) => workOrder.assignedToId).filter(Boolean) as string[]);
    const requesterIds = new Set(parentWorkOrders.map((workOrder) => workOrder.createdById).filter(Boolean) as string[]);
    for (const assigneeId of assigneeIds) {
        audiences.push({ audienceType: 'ASSIGNEE', audienceUserId: assigneeId, payload: result.payload });
    }
    for (const requesterId of requesterIds) {
        audiences.push({
            audienceType: 'REQUESTER',
            audienceUserId: requesterId,
            payload: withoutPersonnelFields(result.payload),
        });
    }
    const ids = audiences.map(() => crypto.randomUUID());
    for (let index = 0; index < audiences.length; index += 1) {
        await tx.mobileChangeEvent.create({
            data: {
                id: ids[index],
                companyId: operation.companyId,
                facilityId: operation.facilityId,
                operationId: operation.id,
                audienceType: audiences[index].audienceType,
                audienceUserId: audiences[index].audienceUserId,
                entityType: operation.entityType,
                entityId: operation.entityId,
                serverVersion: result.serverVersion,
                tombstone: false,
                payload: audiences[index].payload,
            },
        });
    }
    return ids[0];
}

function staleAuthorization(message = 'Authorization changed after batch acceptance'): never {
    throw new MobileOperationOutcomeError('QUARANTINED', 'MOBILE_AUTHORIZATION_STALE', message);
}

async function lockCurrentProcessorAuthorization(
    tx: TenantPrismaClient,
    operation: MobileSyncOperation & { batch: ProcessorBatch },
    principal: MobileAccountAuthorityPrincipal,
    authzFingerprint: string,
    databaseNow: Date,
) {
    if (!batchScopeIsCurrent(operation, principal, authzFingerprint)) {
        return staleAuthorization('Batch authorization or lease binding changed after acceptance');
    }

    const device = await tx.mobileDevice.findFirst({
        where: {
            id: operation.deviceId,
            companyId: operation.companyId,
            userId: operation.userId,
            sessionId: operation.batch.deviceSessionId,
            isActive: true,
            revokedAt: null,
            refreshExpiresAt: { gt: databaseNow },
            authzFingerprint,
        },
        select: { id: true },
    });
    if (!device) return staleAuthorization('Device authorization changed after batch acceptance');
    const lockedDevices = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
        SELECT "id"
        FROM "mobile_devices"
        WHERE "id" = ${operation.deviceId}
          AND "companyId" = ${operation.companyId}
          AND "userId" = ${operation.userId}
          AND "sessionId" = ${operation.batch.deviceSessionId}
          AND "isActive" = TRUE
          AND "revokedAt" IS NULL
          AND "refreshExpiresAt" > ${databaseNow}
          AND "authzFingerprint" = ${authzFingerprint}
        FOR SHARE
    `);
    if (!Array.isArray(lockedDevices) || lockedDevices.length !== 1 || lockedDevices[0]?.id !== device.id) {
        return staleAuthorization('Device authorization changed after batch acceptance');
    }

    const lockedFacilities = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
        SELECT "id"
        FROM "facilities"
        WHERE "id" = ${operation.facilityId}
          AND "companyId" = ${operation.companyId}
          AND "isActive" = TRUE
          AND "deletedAt" IS NULL
        FOR SHARE
    `);
    if (!Array.isArray(lockedFacilities)
        || lockedFacilities.length !== 1
        || lockedFacilities[0]?.id !== operation.facilityId) {
        return staleAuthorization('Facility authorization changed after batch acceptance');
    }
    const facility = await tx.facility.findFirst({
        where: { id: operation.facilityId, companyId: operation.companyId, isActive: true, deletedAt: null },
        select: { id: true, sector: true, slaEnabled: true },
    });
    if (!facility) return staleAuthorization('Facility authorization changed after batch acceptance');

    if (principal.role !== UserRole.ADMIN && principal.role !== UserRole.SUPER_ADMIN) {
        const assignments = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
            SELECT "id"
            FROM "facility_assignments"
            WHERE "companyId" = ${operation.companyId}
              AND "userId" = ${operation.userId}
              AND "facilityId" = ${operation.facilityId}
            FOR SHARE
        `);
        if (!Array.isArray(assignments) || assignments.length !== 1 || typeof assignments[0]?.id !== 'string') {
            return staleAuthorization('Role or facility authorization changed after acceptance');
        }
    }

    const features = featureRecord(principal.company.features);
    if (features.mobileAccessDisabled === true
        || features.mobileOfflineWritesDisabled === true
        || features.mobileFieldOperationsDisabled === true) {
        return staleAuthorization('Offline writes were disabled after batch acceptance');
    }
    const allowed = new Set(mobileAllowedOperationTypes(
        principal.role,
        getFacilityCapabilities({ role: principal.role, rank: principal.rank }, facility),
    ));
    if (!allowed.has(operation.operationType)) {
        return staleAuthorization('Role or facility authorization changed after acceptance');
    }
}

export function createMobileSyncProcessor(dependencies: {
    tenantDb: (companyId: string) => TenantPrismaClient;
    now?: () => Date;
    random?: () => number;
    concurrency?: number;
}) {
    const now = dependencies.now ?? (() => new Date());
    const random = dependencies.random ?? Math.random;
    const concurrency = Math.max(1, Math.min(8, dependencies.concurrency ?? 4));

    async function processOperation(companyId: string, operationId: string) {
        const db = dependencies.tenantDb(companyId);
        const claimAt = now();
        const claimToken = crypto.randomUUID();
        const claimed = await db.mobileSyncOperation.updateMany({
            where: {
                id: operationId,
                companyId,
                status: { in: ['ACCEPTED', 'RETRYABLE'] },
                availableAt: { lte: claimAt },
            },
            data: { status: 'PROCESSING', lockedAt: claimAt, lockToken: claimToken, attemptCount: { increment: 1 } },
        });
        if (claimed.count !== 1) return null;

        // Filled inside the transaction, sent only after it commits. Cleared per attempt so a
        // rolled-back or quarantined run, or a replay that never claims, notifies nobody.
        const committedNotices: MobileRecordChange[] = [];
        let measuredPartId: string | null = null;
        try {
            const outcome = await db.$transaction(async (tx) => {
                committedNotices.length = 0;
                // Prisma's interactive transaction preserves the tenant
                // extension at runtime but exposes an omitted-client type.
                const tenantTransaction = tx as unknown as TenantPrismaClient;
                const operation = await tx.mobileSyncOperation.findFirst({
                    where: { id: operationId, companyId, status: 'PROCESSING', lockToken: claimToken },
                    include: { batch: true },
                });
                if (!operation) throw new Error('Claimed mobile operation disappeared before processing');
                const durableOperation = operation as typeof operation & { batch: ProcessorBatch };
                const authority = await lockMobileAccountAuthority(
                    tenantTransaction as unknown as MobileAccountAuthorityTransactionDb,
                    { companyId: durableOperation.batch.companyId, principalId: durableOperation.batch.userId },
                );
                const restriction = accountRestriction(authority);
                if (restriction) {
                    await quarantineAccountRestrictedBatch(
                        tenantTransaction,
                        durableOperation.batch,
                        restriction,
                        authority.databaseNow,
                    );
                    return { state: 'QUARANTINED' as const, operationId };
                }
                const principal = authority.principal!;
                const authzFingerprint = currentProcessorAuthorizationFingerprint(
                    durableOperation.batch.authzFingerprint,
                    principal,
                );
                if (!authzFingerprint) {
                    await quarantineAccountRestrictedBatch(
                        tenantTransaction,
                        durableOperation.batch,
                        {
                            code: 'MOBILE_AUTHORIZATION_STALE',
                            message: 'Authorization changed after batch acceptance',
                        },
                        authority.databaseNow,
                    );
                    return { state: 'QUARANTINED' as const, operationId };
                }
                try {
                    await lockCurrentProcessorAuthorization(
                        tenantTransaction,
                        durableOperation,
                        principal,
                        authzFingerprint,
                        authority.databaseNow,
                    );
                } catch (error) {
                    if (!(error instanceof MobileOperationOutcomeError)
                        || error.state !== 'QUARANTINED'
                        || error.code !== 'MOBILE_AUTHORIZATION_STALE') {
                        throw error;
                    }
                    await quarantineAccountRestrictedBatch(
                        tenantTransaction,
                        durableOperation.batch,
                        { code: error.code, message: error.message },
                        authority.databaseNow,
                    );
                    return { state: 'QUARANTINED' as const, operationId };
                }
                if (mobileExpectedEntityType(operation.operationType) !== operation.entityType) {
                    throw new MobileOperationOutcomeError(
                        'REJECTED',
                        'MOBILE_OPERATION_ENTITY_TYPE_MISMATCH',
                        'Operation type does not match its authoritative entity type',
                    );
                }
                await tx.$executeRaw(Prisma.sql`
                    SELECT pg_advisory_xact_lock(
                        hashtextextended(${mobileEntitySerializationKey(operation)}, 0)
                    )
                    WHERE ${companyId} = ${operation.companyId}
                `);
                const dependencyIds = durableDependencyIds(operation.dependencyIds);
                if (dependencyIds.length > 0) {
                    const dependenciesFound = await tx.mobileSyncOperation.findMany({
                        where: { batchId: operation.batchId, companyId, opId: { in: dependencyIds } },
                        select: { opId: true, status: true },
                    });
                    if (dependenciesFound.length !== dependencyIds.length || dependenciesFound.some((dependency) => dependency.status !== 'APPLIED')) {
                        throw new MobileOperationOutcomeError('REJECTED', 'MOBILE_DEPENDENCY_FAILED', 'An operation dependency did not apply');
                    }
                }
                const actor: MobileActor = {
                    id: principal.id,
                    companyId,
                    name: principal.name,
                    role: principal.role,
                    rank: principal.rank,
                };
                const parentWorkOrders = await lockAuthoritativeParentWorkOrders(tenantTransaction, operation, actor);
                const usesDatabaseChangeFeed = DATABASE_CDC_OPERATION_TYPES.has(operation.operationType);
                if (usesDatabaseChangeFeed) {
                    await tx.$queryRaw(Prisma.sql`
                        SELECT set_config('neryth.mobile_operation_id', ${operation.id}, true)
                    `);
                }
                const result = await applyMobileOperation(tenantTransaction, operation, actor, {
                    offlineWindowDays: configuredLeaseDays(featureRecord(principal.company.features)),
                });
                const changeId = usesDatabaseChangeFeed || result.changed === false
                    ? null
                    : await writeOperationChangeEvents(tenantTransaction, operation, result, parentWorkOrders);
                await tx.activityLog.create({
                    data: {
                        userId: principal.id,
                        userNameSnapshot: actor.name,
                        action: LogAction.UPDATE,
                        entityType: operation.entityType,
                        entityId: operation.entityId,
                        description: 'MOBILE_SYNC_OPERATION_APPLIED',
                        eventCode: 'MOBILE_SYNC_OPERATION_APPLIED',
                        category: 'MOBILE_SYNC',
                        companyId,
                        facilityId: operation.facilityId,
                        outcome: 'APPLIED',
                        metadata: {
                            opId: operation.opId,
                            operationType: operation.operationType,
                            changeId,
                            ...(result.changed === false ? { unchanged: true } : {}),
                            // Claimed device time next to the time recorded; this row's createdAt is the server time.
                            ...(result.deviceTime ? {
                                deviceTime: result.deviceTime.claimedAt.toISOString(),
                                recordedTime: result.deviceTime.recordedAt.toISOString(),
                                serverReceivedAt: operation.createdAt.toISOString(),
                            } : {}),
                        },
                    },
                });
                const finalized = await tx.mobileSyncOperation.updateMany({
                    where: { id: operation.id, status: 'PROCESSING', lockToken: claimToken },
                    data: { status: 'APPLIED', serverVersion: result.serverVersion, processedAt: authority.databaseNow, lockedAt: null, lockToken: null, errorCode: null, errorMessage: null },
                });
                if (finalized.count !== 1) throw new Error('Mobile operation processing lease was lost');
                if (STATUS_TRANSITION_OPERATION_TYPES.has(operation.operationType) && result.changed !== false) {
                    committedNotices.push({
                        companyId,
                        facilityId: operation.facilityId,
                        workOrderId: operation.entityId,
                        userIds: parentWorkOrders.flatMap((workOrder) => [workOrder.assignedToId, workOrder.createdById]),
                        actorId: actor.id,
                    });
                }
                measuredPartId = operation.operationType === 'MEASUREMENT_APPEND' ? operation.entityId : null;
                return { state: 'APPLIED', opId: operation.opId };
            });
            for (const notice of committedNotices) notifyMobileRecordChanged(notice);
            // Same as a web reading: a counter that made the part due opens its planned order now.
            if (measuredPartId) {
                void generatePlannedWorkOrderForPart(companyId, measuredPartId).catch((error) => {
                    logger.error('Failed to open planned work order after mobile reading', { error, partId: measuredPartId });
                });
            }
            return outcome;
        } catch (error) {
            const terminal = expectedOutcome(error);
            if (terminal) {
                const dbForOutcome = dependencies.tenantDb(companyId);
                const operation = await dbForOutcome.mobileSyncOperation.findFirst({
                    where: { id: operationId },
                    select: { id: true, opId: true, userId: true, facilityId: true, entityType: true, entityId: true, operationType: true },
                });
                if (operation) {
                    await dbForOutcome.$transaction(async (tx) => {
                        const finalized = await tx.mobileSyncOperation.updateMany({
                            where: { id: operationId, companyId, status: 'PROCESSING', lockToken: claimToken },
                            data: { status: terminal.state, processedAt: now(), lockedAt: null, lockToken: null, errorCode: terminal.code, errorMessage: terminal.message.slice(0, 1_000) },
                        });
                        if (finalized.count !== 1) return;
                        await tx.activityLog.create({
                            data: {
                                userId: operation.userId,
                                action: LogAction.REJECT,
                                entityType: operation.entityType,
                                entityId: operation.entityId,
                                description: 'MOBILE_SYNC_OPERATION_NOT_APPLIED',
                                eventCode: 'MOBILE_SYNC_OPERATION_NOT_APPLIED',
                                category: 'MOBILE_SYNC',
                                companyId,
                                facilityId: operation.facilityId,
                                outcome: terminal.state,
                                metadata: { opId: operation.opId, operationType: operation.operationType, errorCode: terminal.code },
                            },
                        });
                    });
                }
                return { state: terminal.state, operationId };
            }
            const retryAfterSeconds = parseRetryAfterSeconds((error as { retryAfter?: string })?.retryAfter, now());
            const dbForRetry = dependencies.tenantDb(companyId);
            const current = await dbForRetry.mobileSyncOperation.findFirst({
                where: { id: operationId, companyId, status: 'PROCESSING', lockToken: claimToken },
                select: { attemptCount: true },
            });
            if (!current) return null;
            const delayMs = retryAfterSeconds === null
                ? fullJitterRetryDelayMs(Math.max(0, current.attemptCount - 1), random)
                : retryAfterSeconds * 1_000;
            await dbForRetry.mobileSyncOperation.updateMany({
                where: { id: operationId, companyId, status: 'PROCESSING', lockToken: claimToken },
                data: {
                    status: 'RETRYABLE',
                    availableAt: new Date(now().getTime() + delayMs),
                    retryAfterSeconds: Math.ceil(delayMs / 1_000),
                    lockedAt: null,
                    lockToken: null,
                    errorCode: 'MOBILE_OPERATION_RETRYABLE',
                    errorMessage: 'Mobile operation will be retried',
                },
            });
            return { state: 'RETRYABLE', operationId };
        }
    }

    async function processBatch(companyId: string, batchId: string) {
        const db = dependencies.tenantDb(companyId);
        const accountGate = await db.$transaction(async (transaction) => {
            const tx = transaction as unknown as TenantPrismaClient;
            const batch = await tx.mobileSyncBatch.findFirst({
                where: { id: batchId, companyId },
                select: {
                    id: true,
                    companyId: true,
                    userId: true,
                    deviceId: true,
                    facilityId: true,
                    authzFingerprint: true,
                    status: true,
                },
            });
            if (!batch) return { batch: null, restricted: false };
            const authority = await lockMobileAccountAuthority(
                tx as unknown as MobileAccountAuthorityTransactionDb,
                { companyId: batch.companyId, principalId: batch.userId },
            );
            const restriction = accountRestriction(authority);
            if (restriction) {
                await quarantineAccountRestrictedBatch(tx, batch, restriction, authority.databaseNow);
                return { batch, restricted: true };
            }
            const authzFingerprint = currentProcessorAuthorizationFingerprint(
                batch.authzFingerprint,
                authority.principal!,
            );
            if (!authzFingerprint) {
                await quarantineAccountRestrictedBatch(tx, batch, {
                    code: 'MOBILE_AUTHORIZATION_STALE',
                    message: 'Authorization changed after batch acceptance',
                }, authority.databaseNow);
                return { batch, restricted: true };
            }
            return { batch, restricted: false };
        });
        const batch = accountGate.batch;
        if (!batch) return { processed: 0, missing: true };
        if (accountGate.restricted) return { processed: 0, outstanding: 0, restricted: true };
        await db.mobileSyncBatch.updateMany({ where: { id: batchId, status: 'ACCEPTED' }, data: { status: 'PROCESSING' } });
        const operations = await db.mobileSyncOperation.findMany({ where: { batchId }, orderBy: { batchOrder: 'asc' } });
        const pending = new Map(operations.filter((operation) => ['ACCEPTED', 'RETRYABLE'].includes(operation.status)).map((operation) => [operation.opId, operation]));
        const states = new Map(operations.map((operation) => [operation.opId, operation.status]));
        let processed = 0;
        while (pending.size > 0) {
            const selected = [];
            const entityKeys = new Set<string>();
            for (const operation of pending.values()) {
                const dependencyIds = durableDependencyIds(operation.dependencyIds);
                if (dependencyIds.some((id: string) => !['APPLIED', 'CONFLICT', 'REJECTED', 'QUARANTINED'].includes(String(states.get(id))))) continue;
                // Completion stores the counter on the record: earlier operations land first, and an
                // earlier meter reading waiting for a retry holds it until applied or failed for good,
                // for at most 5 attempts: a completion matters more than counter precision.
                if (operation.operationType === 'WORK_ORDER_COMPLETION_SUBMIT' && operations.some((other) => other.batchOrder < operation.batchOrder
                    && (pending.has(other.opId) || (other.operationType === 'MEASUREMENT_APPEND' && states.get(other.opId) === 'RETRYABLE' && other.attemptCount < 5)))) continue;
                const entityKey = `${operation.entityType}\u0000${operation.entityId}`;
                if (entityKeys.has(entityKey)) continue;
                selected.push(operation);
                entityKeys.add(entityKey);
                if (selected.length >= concurrency) break;
            }
            if (selected.length === 0) break;
            const results = await Promise.all(selected.map((operation) => processOperation(companyId, operation.id)));
            for (let index = 0; index < selected.length; index += 1) {
                pending.delete(selected[index].opId);
                const nextState = results[index]?.state ?? 'RETRYABLE';
                if (!['ACCEPTED', 'APPLIED', 'RETRYABLE', 'CONFLICT', 'REJECTED', 'QUARANTINED'].includes(nextState)) {
                    throw new Error('Durable mobile operation returned an unknown state');
                }
                states.set(selected[index].opId, nextState as MobileSyncOperation['status']);
                processed += 1;
            }
        }
        const outstanding = await db.mobileSyncOperation.count({ where: { batchId, status: { in: ['ACCEPTED', 'PROCESSING', 'RETRYABLE'] } } });
        if (outstanding === 0) {
            await db.mobileSyncBatch.updateMany({
                where: { id: batchId, status: 'PROCESSING' },
                data: { status: 'COMPLETED', completedAt: now() },
            });
        }
        return { processed, outstanding };
    }

    return { processBatch, processOperation };
}

export const mobileSyncProcessor = createMobileSyncProcessor({ tenantDb: getTenantPrisma });
