import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const ZERO_SHA256 = '0'.repeat(64);
const ANDROID_CAMERA_HASH_DISCOVERY = 'NERYTH_DISPOSABLE_ANDROID_CAMERA_HASH_DISCOVERY';

export type NativeDeviceIdentityDiagnostic = 'DEVICE_SET_EMPTY' | 'DEVICE_SET_MULTIPLE' | 'PLATFORM_UNSUPPORTED'
    | 'DEVICE_NOT_FOUND' | 'PLATFORM_MISMATCH' | 'DEVICE_LOGGED_OUT' | 'DEVICE_INACTIVE'
    | 'DEVICE_REVOKED' | 'DEVICE_STATE_INCONSISTENT';

export function classifyNativeDeviceIdentity(input: {
    observedDeviceCount: number;
    expectedPlatform: unknown;
    runDevice: { platform: unknown; isActive: unknown; revokedAt: unknown; revokeReason?: unknown } | null;
}): NativeDeviceIdentityDiagnostic | null {
    if (!Number.isSafeInteger(input.observedDeviceCount) || input.observedDeviceCount < 0) return 'DEVICE_STATE_INCONSISTENT';
    if (input.observedDeviceCount === 0) return 'DEVICE_SET_EMPTY';
    if (input.observedDeviceCount !== 1) return 'DEVICE_SET_MULTIPLE';
    if (input.expectedPlatform !== 'IOS' && input.expectedPlatform !== 'ANDROID') return 'PLATFORM_UNSUPPORTED';
    if (!input.runDevice) return 'DEVICE_NOT_FOUND';
    if (input.runDevice.platform !== input.expectedPlatform) return 'PLATFORM_MISMATCH';
    if (input.runDevice.revokedAt !== null
        && (!(input.runDevice.revokedAt instanceof Date) || !Number.isFinite(input.runDevice.revokedAt.getTime()))) {
        return 'DEVICE_STATE_INCONSISTENT';
    }
    if (input.runDevice.isActive === false && input.runDevice.revokedAt != null && input.runDevice.revokeReason === 'LOGOUT') {
        return 'DEVICE_LOGGED_OUT';
    }
    if (input.runDevice.isActive !== true && input.runDevice.isActive !== false) return 'DEVICE_STATE_INCONSISTENT';
    if (input.runDevice.isActive === false && input.runDevice.revokedAt == null) return 'DEVICE_INACTIVE';
    if (input.runDevice.isActive === true && input.runDevice.revokedAt != null) return 'DEVICE_STATE_INCONSISTENT';
    if (input.runDevice.isActive === false) return 'DEVICE_REVOKED';
    if (input.runDevice.revokedAt != null) return 'DEVICE_REVOKED';
    return null;
}

export type NativeLogoutAuditTimestamp = { createdAt: Date };

export function assertNativePostScenarioLogout(input: {
    nativePlatform: unknown;
    scenarioName: string;
    startedAt: Date;
    now: Date;
    device: { platform: unknown; createdAt: Date; isActive: unknown; revokedAt: Date | null; revokeReason: unknown };
    evidenceTimes: readonly unknown[];
    activePushTokenCount: number;
    residualRefreshStateCount: number;
    auditRows: readonly NativeLogoutAuditTimestamp[];
}): void {
    const fail = (code: 'POLICY' | 'DEVICE_STATE' | 'REFRESH_STATE' | 'PUSH_STATE'
        | 'EVIDENCE_TIME' | 'AUDIT_COUNT' | 'AUDIT_TIME' | 'REVOCATION_TIME') => {
        throw new Error(`Native post-scenario logout proof is not exact: ${code}`);
    };
    if (input.nativePlatform !== 'IOS_SIMULATOR'
        || !['multipartConflict', 'approval'].includes(input.scenarioName)) fail('POLICY');
    const started = input.startedAt instanceof Date ? input.startedAt.getTime() : NaN;
    const now = input.now instanceof Date ? input.now.getTime() : NaN;
    const created = input.device?.createdAt instanceof Date ? input.device.createdAt.getTime() : NaN;
    const revoked = input.device?.revokedAt instanceof Date ? input.device.revokedAt.getTime() : NaN;
    const evidence = input.evidenceTimes.map((value) => value instanceof Date ? value.getTime() : NaN);
    if (input.device.platform !== 'IOS' || input.device.isActive !== false || input.device.revokeReason !== 'LOGOUT') {
        fail('DEVICE_STATE');
    }
    if (!Number.isSafeInteger(input.residualRefreshStateCount) || input.residualRefreshStateCount !== 0) fail('REFRESH_STATE');
    if (!Number.isSafeInteger(input.activePushTokenCount) || input.activePushTokenCount !== 0) fail('PUSH_STATE');
    if (!Number.isFinite(started) || !Number.isFinite(now) || now < started || !Number.isFinite(created)
        || created < started || created > now || evidence.length === 0
        || evidence.some((time) => !Number.isFinite(time) || time < started || time < created || time > now)) {
        fail('EVIDENCE_TIME');
    }
    if (input.auditRows.length !== 1) fail('AUDIT_COUNT');
    const latestEvidence = Math.max(...evidence);
    const auditAt = input.auditRows[0]?.createdAt instanceof Date ? input.auditRows[0].createdAt.getTime() : NaN;
    if (!Number.isFinite(revoked) || revoked < created || revoked < latestEvidence || revoked > now) fail('REVOCATION_TIME');
    if (!Number.isFinite(auditAt) || auditAt < created || auditAt < latestEvidence || auditAt > now) fail('AUDIT_TIME');
}

export async function readNativeLogoutAuditForRun(reader: {
    activityLog: { findMany(input: unknown): Promise<NativeLogoutAuditTimestamp[]> };
}, scope: { companyId: string; principalId: string; deviceId: string; startedAt: Date }): Promise<NativeLogoutAuditTimestamp[]> {
    if (!scope.companyId || !scope.principalId || !scope.deviceId
        || !(scope.startedAt instanceof Date) || !Number.isFinite(scope.startedAt.getTime())) {
        throw new Error('Native logout audit scope is invalid');
    }
    return reader.activityLog.findMany({
        where: {
            companyId: scope.companyId, userId: scope.principalId, entityId: scope.deviceId,
            action: 'LOGOUT', entityType: 'MobileDevice', eventCode: 'MOBILE_LOGOUT',
            category: 'USER_SESSION', outcome: 'SUCCESS', createdAt: { gte: scope.startedAt },
        },
        select: { createdAt: true },
        take: 2,
    });
}

export async function readNativeLogoutProofForRun(reader: {
    mobileDevice: { count(input: unknown): Promise<number> };
    mobilePushToken: { count(input: unknown): Promise<number> };
    activityLog: { findMany(input: unknown): Promise<NativeLogoutAuditTimestamp[]> };
}, scope: { companyId: string; principalId: string; deviceId: string; startedAt: Date }): Promise<{
    residualRefreshStateCount: number;
    activePushTokenCount: number;
    auditRows: NativeLogoutAuditTimestamp[];
}> {
    if (!scope.companyId || !scope.principalId || !scope.deviceId
        || !(scope.startedAt instanceof Date) || !Number.isFinite(scope.startedAt.getTime())) {
        throw new Error('Native logout audit scope is invalid');
    }
    const [residualRefreshStateCount, activePushTokenCount, auditRows] = await Promise.all([
        reader.mobileDevice.count({ where: {
            id: scope.deviceId, companyId: scope.companyId, userId: scope.principalId,
            OR: [
                { refreshTokenHash: { not: null } },
                { previousRefreshTokenHash: { not: null } },
                { refreshExpiresAt: { not: null } },
            ],
        } }),
        reader.mobilePushToken.count({ where: {
            companyId: scope.companyId, userId: scope.principalId, deviceId: scope.deviceId, revokedAt: null,
        } }),
        readNativeLogoutAuditForRun(reader, scope),
    ]);
    return { residualRefreshStateCount, activePushTokenCount, auditRows };
}

export function validateNativeAttachmentHash(input: {
    expectedSha256: string;
    observedSha256: string;
    nativePlatform: string;
    discoverySentinel?: string;
}): 'PASS' | 'EXPECTED_HASH_UNPINNED' {
    if (!/^[0-9a-f]{64}$/.test(input.expectedSha256)
        || !/^[0-9a-f]{64}$/.test(input.observedSha256)
        || input.observedSha256 === ZERO_SHA256) {
        throw new Error('Native attachment hash identity is invalid');
    }
    if (input.expectedSha256 === ZERO_SHA256) {
        if (input.nativePlatform !== 'ANDROID_EMULATOR'
            || input.discoverySentinel !== ANDROID_CAMERA_HASH_DISCOVERY) {
            throw new Error('Native attachment expected hash is not pinned');
        }
        return 'EXPECTED_HASH_UNPINNED';
    }
    if (!crypto.timingSafeEqual(Buffer.from(input.expectedSha256), Buffer.from(input.observedSha256))) {
        throw new Error('Native attachment hash does not match the pinned fixture');
    }
    return 'PASS';
}

export function resolveNativeAttachmentObjectPath(storageRoot: string, objectKey: string): string {
    if (!objectKey || objectKey.includes('\\') || path.posix.isAbsolute(objectKey) || path.win32.isAbsolute(objectKey)) {
        throw new Error('Native attachment object key is unsafe');
    }
    const segments = objectKey.split('/');
    if (segments.some((segment) => {
        if (!segment || segment === '.' || segment === '..') return true;
        try {
            const decoded = decodeURIComponent(segment);
            return decoded === '.' || decoded === '..' || decoded.includes('/') || decoded.includes('\\');
        } catch {
            return true;
        }
    })) {
        throw new Error('Native attachment object key is unsafe');
    }
    const root = fs.realpathSync(storageRoot);
    const objectsEntry = path.join(root, 'objects');
    const objectsStat = fs.lstatSync(objectsEntry);
    if (!objectsStat.isDirectory() || objectsStat.isSymbolicLink()) {
        throw new Error('Native attachment objects root is unsafe');
    }
    const objectsRoot = fs.realpathSync(objectsEntry);
    const objectPath = path.resolve(objectsRoot, ...segments);
    if (!objectPath.startsWith(`${objectsRoot}${path.sep}`)) {
        throw new Error('Native attachment object escaped objects root');
    }
    let current = objectsRoot;
    for (const segment of segments) {
        current = path.join(current, segment);
        const stat = fs.lstatSync(current);
        if (stat.isSymbolicLink()) throw new Error('Native attachment object path contains a symlink');
    }
    const resolved = fs.realpathSync(objectPath);
    if (!resolved.startsWith(`${objectsRoot}${path.sep}`)) {
        throw new Error('Native attachment object escaped objects root');
    }
    return resolved;
}

const NATIVE_CHANGE_EVENT_AUDIENCES = Object.freeze({
    WORK_ORDER_START: ['FACILITY', 'ASSIGNEE', 'REQUESTER'],
    CHECKLIST_ITEM_CAS: ['FACILITY', 'ASSIGNEE', 'REQUESTER'],
    MEASUREMENT_APPEND: ['FACILITY', 'ASSIGNEE', 'REQUESTER'],
    EVIDENCE_DESCRIPTOR_APPEND: ['FACILITY', 'ASSIGNEE', 'REQUESTER'],
    WORK_ORDER_COMPLETION_SUBMIT: ['FACILITY', 'ASSIGNEE', 'REQUESTER'],
} as const);

type NativeChangeOperationType = keyof typeof NATIVE_CHANGE_EVENT_AUDIENCES;

export type NativeChangeEventRecord = {
    operationId: string | null;
    audienceType: string;
    audienceUserId: string | null;
};

export function nativeChangeEventRunScope(input: {
    companyId: string;
    facilityId: string;
    startedAt: Date;
    workOrderId: string;
    checklistItemIds: readonly string[];
    assetId: string;
}) {
    if (!input.companyId || !input.facilityId || !Number.isFinite(input.startedAt.getTime())
        || !input.workOrderId || input.checklistItemIds.length !== 3 || !input.assetId) {
        throw new Error('Native change-event run scope is invalid');
    }
    return {
        companyId: input.companyId,
        facilityId: input.facilityId,
        changedAt: { gte: input.startedAt },
        OR: [
            { entityType: 'WorkOrder', entityId: input.workOrderId },
            { entityType: 'WorkOrderChecklist', entityId: { in: [...input.checklistItemIds] } },
            { entityType: 'Part', entityId: input.assetId },
        ],
    };
}

export async function readNativeChangeEventsForRun(
    reader: { mobileChangeEvent: { findMany(input: unknown): Promise<NativeChangeEventRecord[]> } },
    scope: Parameters<typeof nativeChangeEventRunScope>[0],
): Promise<NativeChangeEventRecord[]> {
    return reader.mobileChangeEvent.findMany({
        where: nativeChangeEventRunScope(scope),
        select: { operationId: true, audienceType: true, audienceUserId: true },
    });
}

export function assertNativeChangeEventOperationIds(
    durableOperations: readonly { id: string; operationType: string }[],
    changeEvents: readonly NativeChangeEventRecord[],
    expectedAudienceUsers: { assigneeUserId: string; requesterUserId: string },
): {
    totalEvents: number;
    expectedOperationIds: string[];
    observedOperationIds: string[];
    multiplicities: Record<string, number>;
} {
    const durableIds = new Set<string>();
    const operationTypes = new Map<string, NativeChangeOperationType>();
    for (const operation of durableOperations) {
        if (!operation.id || durableIds.has(operation.id)
            || !(operation.operationType in NATIVE_CHANGE_EVENT_AUDIENCES)) {
            throw new Error('Native durable operation identity or change-event mapping is invalid');
        }
        durableIds.add(operation.id);
        operationTypes.set(operation.id, operation.operationType as NativeChangeOperationType);
    }
    if (!expectedAudienceUsers.assigneeUserId || !expectedAudienceUsers.requesterUserId) {
        throw new Error('Native change feed expected audience identity is invalid');
    }
    const audiences = new Map<string, Set<string>>();
    for (const event of changeEvents) {
        if (event.operationId === null || !durableIds.has(event.operationId)) {
            throw new Error('Native operation change feed uses a non-durable operation identity');
        }
        const operationType = operationTypes.get(event.operationId)!;
        const allowed = NATIVE_CHANGE_EVENT_AUDIENCES[operationType] as readonly string[];
        const expectedAudienceKeys = new Set([
            'FACILITY:',
            `ASSIGNEE:${expectedAudienceUsers.assigneeUserId}`,
            `REQUESTER:${expectedAudienceUsers.requesterUserId}`,
        ]);
        const audienceKey = `${event.audienceType}:${event.audienceUserId ?? ''}`;
        const observed = audiences.get(event.operationId) ?? new Set<string>();
        if (!allowed.includes(event.audienceType) || !expectedAudienceKeys.has(audienceKey) || observed.has(audienceKey)) {
            throw new Error('Native operation change feed has an invalid or duplicate audience event');
        }
        observed.add(audienceKey);
        audiences.set(event.operationId, observed);
    }
    const expectedOperationIds = [...durableIds].sort();
    const observedOperationIds = [...audiences.keys()].sort();
    if (expectedOperationIds.length === 0
        || expectedOperationIds.length !== observedOperationIds.length
        || expectedOperationIds.some((operationId, index) => operationId !== observedOperationIds[index])
        || expectedOperationIds.some((operationId) => {
            const observed = audiences.get(operationId);
            return observed?.size !== 3
                || !observed.has('FACILITY:')
                || !observed.has(`ASSIGNEE:${expectedAudienceUsers.assigneeUserId}`)
                || !observed.has(`REQUESTER:${expectedAudienceUsers.requesterUserId}`);
        })) {
        throw new Error('Native operation change feed is missing durable operation coverage');
    }
    const multiplicities = Object.fromEntries(expectedOperationIds.map((operationId) => [
        operationId, audiences.get(operationId)!.size,
    ]));
    return { totalEvents: changeEvents.length, expectedOperationIds, observedOperationIds, multiplicities };
}
