import path from 'node:path';

export function resolveNativeAttachmentObjectPath(storageRoot: string, objectKey: string): string {
    const root = path.resolve(storageRoot);
    const objectPath = path.resolve(root, 'objects', objectKey);
    if (!objectPath.startsWith(`${root}${path.sep}`)) {
        throw new Error('Native attachment object escaped run storage');
    }
    return objectPath;
}

export function assertNativeChangeEventOperationIds(
    durableOperationIds: readonly string[],
    changeEventOperationIds: readonly (string | null)[],
): number {
    const durableIds = new Set(durableOperationIds);
    if (changeEventOperationIds.length < 6
        || changeEventOperationIds.some((operationId) => operationId === null || !durableIds.has(operationId))) {
        throw new Error('Native operation change feed is incomplete or uses a non-durable operation identity');
    }
    return changeEventOperationIds.length;
}
