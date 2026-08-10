import fs from 'node:fs';
import path from 'node:path';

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

export function assertNativeChangeEventOperationIds(
    durableOperations: readonly { id: string; operationType: string }[],
    changeEvents: readonly { operationId: string | null; audienceType: string; audienceUserId: string | null }[],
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
    const audiences = new Map<string, Set<string>>();
    for (const event of changeEvents) {
        if (event.operationId === null || !durableIds.has(event.operationId)) {
            throw new Error('Native operation change feed uses a non-durable operation identity');
        }
        const operationType = operationTypes.get(event.operationId)!;
        const allowed = NATIVE_CHANGE_EVENT_AUDIENCES[operationType] as readonly string[];
        const validAudience = allowed.includes(event.audienceType)
            && (event.audienceType === 'FACILITY' ? event.audienceUserId === null : Boolean(event.audienceUserId));
        const audienceKey = `${event.audienceType}:${event.audienceUserId ?? ''}`;
        const observed = audiences.get(event.operationId) ?? new Set<string>();
        if (!validAudience || observed.has(audienceKey)) {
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
        || expectedOperationIds.some((operationId) => !audiences.get(operationId)?.has('FACILITY:'))) {
        throw new Error('Native operation change feed is missing durable operation coverage');
    }
    const multiplicities = Object.fromEntries(expectedOperationIds.map((operationId) => [
        operationId, audiences.get(operationId)!.size,
    ]));
    return { totalEvents: changeEvents.length, expectedOperationIds, observedOperationIds, multiplicities };
}
