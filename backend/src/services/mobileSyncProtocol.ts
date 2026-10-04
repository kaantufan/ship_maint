import crypto from 'crypto';
import {
    MOBILE_CURRENT_PROTOCOL_VERSION,
    MOBILE_MINIMUM_PROTOCOL_VERSION,
    MOBILE_SCHEMA_VERSION,
    canonicalMobileJson,
    mobileExpectedEntityType,
    mobileOperationSigningBytes as sharedMobileOperationSigningBytes,
    type CanonicalJsonValue,
} from '@neryth/shared/mobile';
import { MobileApiError } from './mobileAuthService';

export const MOBILE_RETRY_BASE_MS = 2_000;
export const MOBILE_RETRY_MAX_MS = 5 * 60 * 1_000;

export type MobileProtocolPolicy = 'CURRENT' | 'DRAIN_ONLY' | 'UNSUPPORTED';

export {
    MOBILE_CURRENT_PROTOCOL_VERSION,
    MOBILE_MINIMUM_PROTOCOL_VERSION,
    MOBILE_SCHEMA_VERSION,
    mobileExpectedEntityType,
};

type JsonValue = CanonicalJsonValue;

export function mobileProtocolPolicy(version: number): MobileProtocolPolicy {
    if (!Number.isInteger(version)) return 'UNSUPPORTED';
    if (version === MOBILE_CURRENT_PROTOCOL_VERSION) return 'CURRENT';
    if (version === MOBILE_MINIMUM_PROTOCOL_VERSION) return 'DRAIN_ONLY';
    return 'UNSUPPORTED';
}

export function assertSupportedMobileProtocol(version: number): void {
    if (mobileProtocolPolicy(version) === 'UNSUPPORTED') {
        throw new MobileApiError(
            426,
            'MOBILE_PROTOCOL_UNSUPPORTED',
            `Mobile protocol is unsupported; use version ${MOBILE_MINIMUM_PROTOCOL_VERSION} or ${MOBILE_CURRENT_PROTOCOL_VERSION}`,
        );
    }
}

export function assertCurrentMobileProtocol(
    version: number,
    code = 'MOBILE_PROTOCOL_UPGRADE_REQUIRED',
    message = `Mobile mutation requires protocol version ${MOBILE_CURRENT_PROTOCOL_VERSION}`,
): void {
    assertSupportedMobileProtocol(version);
    if (mobileProtocolPolicy(version) !== 'CURRENT') {
        throw new MobileApiError(426, code, message);
    }
}

export function assertMatchingMobileProtocol(expectedVersion: number, actualVersion: number): void {
    assertSupportedMobileProtocol(expectedVersion);
    assertSupportedMobileProtocol(actualVersion);
    if (expectedVersion !== actualVersion) {
        throw new MobileApiError(
            426,
            'MOBILE_PROTOCOL_UNSUPPORTED',
            `Mobile protocol is unsupported; use version ${MOBILE_MINIMUM_PROTOCOL_VERSION} or ${MOBILE_CURRENT_PROTOCOL_VERSION}`,
        );
    }
}

export function computeCanonicalPayloadHash(payload: JsonValue): string {
    return crypto.createHash('sha256').update(canonicalMobileJson(payload), 'utf8').digest('hex');
}

export function computeMobileBatchDigest(batch: JsonValue): Buffer {
    return crypto.createHash('sha256').update(canonicalMobileJson(batch), 'utf8').digest();
}

type OrderableOperation = {
    opId: string;
    entityType: string;
    entityId: string;
    dependencyIds: string[];
};

export function sortMobileOperations<T extends OrderableOperation>(operations: readonly T[]): T[] {
    const byId = new Map(operations.map((operation) => [operation.opId, operation]));
    if (byId.size !== operations.length) throw new MobileApiError(400, 'MOBILE_BATCH_INVALID', 'Operation IDs must be unique');
    const dependencies = new Map<string, Set<string>>();
    const dependents = new Map<string, string[]>();

    for (const operation of operations) {
        const required = new Set(operation.dependencyIds);
        for (const dependency of required) {
            if (!byId.has(dependency)) throw new MobileApiError(400, 'MOBILE_BATCH_INVALID', 'Operation dependency is outside the batch');
        }
        dependencies.set(operation.opId, required);
        for (const dependency of required) {
            const list = dependents.get(dependency) ?? [];
            list.push(operation.opId);
            dependents.set(dependency, list);
        }
    }

    const inputOrder = new Map(operations.map((operation, index) => [operation.opId, index]));
    const ready = operations.filter((operation) => dependencies.get(operation.opId)?.size === 0);
    const result: T[] = [];
    while (ready.length > 0) {
        ready.sort((left, right) => (inputOrder.get(left.opId) ?? 0) - (inputOrder.get(right.opId) ?? 0));
        const operation = ready.shift()!;
        result.push(operation);
        for (const dependentId of dependents.get(operation.opId) ?? []) {
            const remaining = dependencies.get(dependentId)!;
            remaining.delete(operation.opId);
            if (remaining.size === 0) ready.push(byId.get(dependentId)!);
        }
    }
    if (result.length !== operations.length) {
        throw new MobileApiError(400, 'MOBILE_DEPENDENCY_CYCLE', 'Operation dependency graph contains a cycle');
    }
    return result;
}

export function orderMobileOperationsForExecution<T extends OrderableOperation & { clientTimestamp: string }>(
    operations: readonly T[],
): T[] {
    // Resolve the caller's explicit DAG first. Same-entity serialization must
    // extend that order; deriving it independently from UUIDs can add a reverse
    // edge and manufacture a cycle in an otherwise valid signed batch.
    const explicitlyOrdered = sortMobileOperations(operations);
    const materialized = explicitlyOrdered.map((operation) => ({
        ...operation,
        dependencyIds: [...operation.dependencyIds],
    }));
    const groups = new Map<string, typeof materialized>();
    for (const operation of materialized) {
        const entityKey = `${operation.entityType}\u0000${operation.entityId}`;
        const group = groups.get(entityKey) ?? [];
        group.push(operation);
        groups.set(entityKey, group);
    }
    for (const group of groups.values()) {
        for (let index = 1; index < group.length; index += 1) {
            group[index].dependencyIds = [...new Set([...group[index].dependencyIds, group[index - 1].opId])];
        }
    }
    return sortMobileOperations(materialized);
}

/**
 * Frozen mobile signing contract (`neryth-mobile-operation-ed25519-v1`).
 *
 * The device signs UTF-8 RFC-8259 JSON for every strict envelope field except
 * `deviceSignature`. Object keys at every depth are sorted by JavaScript code
 * unit order; array order and JSON scalar spellings are preserved. The active
 * device key is an Ed25519 SubjectPublicKeyInfo DER blob encoded as canonical
 * padded base64 or canonical unpadded base64url. The signature is the raw
 * 64-byte Ed25519 output encoded by the same canonical policy. No client key
 * identifier is accepted: the authenticated MobileDevice row is the binding.
 */
export function mobileOperationSigningBytes(operation: Record<string, unknown>): Buffer {
    return Buffer.from(sharedMobileOperationSigningBytes(operation));
}

function decodeCanonicalBase64(value: string, label: string): Buffer {
    if (typeof value !== 'string' || value.length === 0 || /\s/.test(value)) {
        throw new MobileApiError(400, 'MOBILE_DEVICE_SIGNATURE_INVALID', `${label} is invalid`);
    }
    const standard = /[+/=]/.test(value);
    const encoding = standard ? 'base64' : 'base64url';
    const decoded = Buffer.from(value, encoding);
    const canonical = decoded.toString(encoding);
    if (canonical !== value) {
        throw new MobileApiError(400, 'MOBILE_DEVICE_SIGNATURE_INVALID', `${label} is not canonically encoded`);
    }
    return decoded;
}

export function verifyMobileOperationDeviceSignature(
    operation: Record<string, unknown>,
    publicKey: string | null | undefined,
): void {
    if (!publicKey) {
        throw new MobileApiError(403, 'MOBILE_DEVICE_KEY_REQUIRED', 'The active mobile device has no signing key');
    }
    const signature = decodeCanonicalBase64(String(operation.deviceSignature ?? ''), 'deviceSignature');
    if (signature.length !== 64) {
        throw new MobileApiError(400, 'MOBILE_DEVICE_SIGNATURE_INVALID', 'Ed25519 signature must contain 64 bytes');
    }
    try {
        const key = crypto.createPublicKey({
            key: decodeCanonicalBase64(publicKey, 'publicKey'),
            format: 'der',
            type: 'spki',
        });
        if (key.asymmetricKeyType !== 'ed25519'
            || !crypto.verify(null, mobileOperationSigningBytes(operation), key, signature)) {
            throw new MobileApiError(403, 'MOBILE_DEVICE_SIGNATURE_INVALID', 'Mobile operation signature is invalid');
        }
    } catch (error) {
        if (error instanceof MobileApiError) throw error;
        throw new MobileApiError(403, 'MOBILE_DEVICE_SIGNATURE_INVALID', 'Mobile device signing key is invalid');
    }
}

type CursorScope = { companyId: string; principalId: string; facilityId: string };
type CursorPayload = CursorScope & {
    sequence: string;
    version: 1;
    mode: 'changes' | 'snapshot';
    snapshotId?: string;
    lastKey?: string;
};

export function createMobileCursorCodec(secret: string) {
    if (secret.length < 32) throw new Error('Mobile cursor secret must contain at least 32 characters');
    const key = crypto.createHash('sha256').update(`neryth-mobile-cursor:${secret}`).digest();

    function issue(input: CursorScope & { sequence: bigint; snapshotId?: string; lastKey?: string }): string {
        if (input.sequence < 0n) throw new MobileApiError(400, 'MOBILE_CURSOR_INVALID', 'Mobile cursor is invalid');
        const snapshotMode = input.snapshotId !== undefined || input.lastKey !== undefined;
        if (snapshotMode && (
            typeof input.snapshotId !== 'string'
            || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(input.snapshotId)
            || typeof input.lastKey !== 'string'
            || input.lastKey.length > 512
        )) {
            throw new MobileApiError(400, 'MOBILE_CURSOR_INVALID', 'Mobile cursor is invalid');
        }
        const encoded = Buffer.from(JSON.stringify({
            version: 1,
            companyId: input.companyId,
            principalId: input.principalId,
            facilityId: input.facilityId,
            sequence: input.sequence.toString(),
            mode: snapshotMode ? 'snapshot' : 'changes',
            ...(snapshotMode ? { snapshotId: input.snapshotId, lastKey: input.lastKey } : {}),
        } satisfies CursorPayload), 'utf8').toString('base64url');
        const signature = crypto.createHmac('sha256', key).update(encoded).digest('base64url');
        return `v1.${encoded}.${signature}`;
    }

    function verify(cursor: string, scope: CursorScope): { sequence: bigint; snapshotId?: string; lastKey?: string } {
        try {
            if (typeof cursor !== 'string' || cursor.length > 4_096) throw new Error('invalid');
            const parts = cursor.split('.');
            if (parts.length !== 3 || parts[0] !== 'v1') throw new Error('invalid');
            const expected = crypto.createHmac('sha256', key).update(parts[1]).digest();
            const supplied = Buffer.from(parts[2], 'base64url');
            if (supplied.length !== expected.length || !crypto.timingSafeEqual(supplied, expected)) throw new Error('invalid');
            const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) as CursorPayload;
            if (payload.version !== 1
                || payload.companyId !== scope.companyId
                || payload.principalId !== scope.principalId
                || payload.facilityId !== scope.facilityId
                || (payload.mode !== 'changes' && payload.mode !== 'snapshot')
                || (payload.mode === 'snapshot' && (
                    typeof payload.snapshotId !== 'string'
                    || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(payload.snapshotId)
                    || typeof payload.lastKey !== 'string'
                    || payload.lastKey.length > 512
                ))
                || (payload.mode === 'changes' && (payload.snapshotId !== undefined || payload.lastKey !== undefined))
                || !/^(0|[1-9][0-9]*)$/.test(payload.sequence)) throw new Error('invalid');
            return {
                sequence: BigInt(payload.sequence),
                ...(payload.mode === 'snapshot' ? { snapshotId: payload.snapshotId, lastKey: payload.lastKey } : {}),
            };
        } catch {
            throw new MobileApiError(400, 'MOBILE_CURSOR_INVALID', 'Mobile cursor is invalid for this authorization scope');
        }
    }

    return { issue, verify };
}

export function fullJitterRetryDelayMs(attempt: number, random: () => number = Math.random): number {
    const normalizedAttempt = Math.max(0, Math.min(30, Math.floor(attempt)));
    const ceiling = Math.min(MOBILE_RETRY_MAX_MS, MOBILE_RETRY_BASE_MS * (2 ** normalizedAttempt));
    return Math.floor(Math.max(0, Math.min(1, random())) * ceiling);
}

export function parseRetryAfterSeconds(value: string | null | undefined, now = new Date()): number | null {
    if (!value) return null;
    if (/^[0-9]+$/.test(value.trim())) return Math.min(300, Number(value.trim()));
    const parsed = Date.parse(value);
    if (!Number.isFinite(parsed)) return null;
    return Math.min(300, Math.max(0, Math.ceil((parsed - now.getTime()) / 1_000)));
}
