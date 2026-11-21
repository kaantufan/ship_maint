import crypto from 'crypto';
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { canonicalMobileJson } from '@neryth/shared/mobile';
import { Prisma } from '@prisma/client';
import { MobileApiError } from './mobileAuthService';
import { computeCanonicalPayloadHash } from './mobileSyncProtocol';
import { insertMobileSyncOperation } from './mobileSyncPersistence';

const scope = { companyId: 'company', facilityId: 'facility', userId: 'user', deviceId: 'device', batchId: 'batch' };
const operation = {
    batchId: scope.batchId, companyId: scope.companyId, facilityId: scope.facilityId,
    principalId: scope.userId, deviceId: scope.deviceId,
    opId: 'operation', idempotencyKey: 'human-readable-idempotency-key', payloadHash: '',
    operationType: 'COMMENT_APPEND', entityType: 'WorkOrder', entityId: 'work-order',
    correctionForOperationId: null, baseVersion: null, dependencyIds: ['prior-op'],
    payload: { z: '雪🙂', actualHours: 48 / 3600, nested: [1.2345678901234567] },
    clientTimestamp: '2026-08-12T10:00:00.123Z',
};
operation.payloadHash = computeCanonicalPayloadHash(operation.payload as never);

function row(overrides: Record<string, unknown> = {}) {
    return {
        id: '00000000-0000-4000-8000-000000000001', opId: operation.opId, batchId: scope.batchId, companyId: scope.companyId,
        facilityId: scope.facilityId, userId: scope.userId, deviceId: scope.deviceId,
        idempotencyKey: operation.idempotencyKey, payloadHash: operation.payloadHash,
        operationType: operation.operationType, entityType: operation.entityType, entityId: operation.entityId,
        correctionForOperationId: null, baseVersion: null, batchOrder: 2,
        dependencyIds: JSON.stringify(operation.dependencyIds), payload: JSON.stringify(operation.payload),
        clientTimestamp: new Date(operation.clientTimestamp), status: 'ACCEPTED', attemptCount: 0,
        availableAt: new Date('2026-08-12T10:00:01Z'), lockedAt: null, lockToken: null,
        processedAt: null, retryAfterSeconds: null, serverVersion: null, errorCode: null,
        errorMessage: null, createdAt: new Date('2026-08-12T10:00:02Z'), updatedAt: new Date('2026-08-12T10:00:03Z'),
        ...overrides,
    };
}

describe('insertMobileSyncOperation', () => {
    beforeEach(() => {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(new Date('2026-08-12T10:00:03Z'));
        vi.spyOn(crypto, 'randomUUID').mockReturnValue('00000000-0000-4000-8000-000000000001');
    });
    afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });
    it('binds canonical JSON text once and validates the complete DB receipt', async () => {
        const resultRow = row();
        const query = vi.fn().mockResolvedValue([resultRow]);
        const result = await insertMobileSyncOperation({ $queryRaw: query } as never, scope, operation as never, 2);
        const sql = query.mock.calls[0][0] as { strings: string[]; values: unknown[] };
        expect(sql.strings.join(' ')).toContain('INSERT INTO "mobile_sync_operations"');
        expect(sql.values.filter((value) => value === canonicalMobileJson(operation.payload))).toHaveLength(1);
        expect(sql.values).not.toContain(operation.payload);
        expect(result).toMatchObject({ ...resultRow, payload: operation.payload, dependencyIds: operation.dependencyIds });
        expect(result.status).toBe('ACCEPTED');
        expect(result.updatedAt).toBeInstanceOf(Date);
        expect(result.createdAt).toEqual(resultRow.createdAt);
        expect(Object.keys(result).sort()).toEqual(Prisma.dmmf.datamodel.models.find((model) => model.name === 'MobileSyncOperation')!.fields
            .filter((field) => field.kind !== 'object').map((field) => field.name).sort());
        expect(sql.strings.join(' ')).not.toMatch(/UPDATE|ON CONFLICT/);
    });

    it.each([
        { id: 'different-server-id' },
        { payload: operation.payload },
        { dependencyIds: operation.dependencyIds },
        { processedAt: new Date('2026-08-12T10:00:02Z') },
        { serverVersion: 'unexpected-initial-version' },
        { payload: '{"actualHours":0.01333333333333333}' },
        { payload: '{private-value-must-not-escape' },
    ])('rejects malformed or non-initial database returns with bounded errors', async (change) => {
        const query = vi.fn().mockResolvedValue([row(change)]);
        await expect(insertMobileSyncOperation({ $queryRaw: query } as never, scope, operation as never, 2))
            .rejects.toMatchObject({ statusCode: 500, code: 'MOBILE_PERSISTENCE_INVALID', message: 'Durable mobile operation persistence returned an invalid row' });
    });

    it.each(['WORK_ORDER_START','WORK_ORDER_PAUSE','WORK_ORDER_COMPLETION_SUBMIT','CHECKLIST_ITEM_CAS','MEASUREMENT_APPEND','COMMENT_APPEND','TIME_ENTRY_APPEND','EVIDENCE_DESCRIPTOR_APPEND','INVENTORY_CONSUMPTION_APPEND'])('accepts authorized initial type %s', async (operationType) => {
        const query = vi.fn().mockResolvedValue([row({ operationType })]);
        await insertMobileSyncOperation({ $queryRaw: query } as never, scope, { ...operation, operationType } as never, 2);
        expect(query).toHaveBeenCalledTimes(1);
    });

    it('rejects scope/hash mismatch before SQL while preserving string keys and correction nullability', async () => {
        const query = vi.fn();
        await expect(insertMobileSyncOperation({ $queryRaw: query } as never, scope, { ...operation, companyId: 'other' } as never, 0)).rejects.toBeInstanceOf(MobileApiError);
        await expect(insertMobileSyncOperation({ $queryRaw: query } as never, scope, { ...operation, payloadHash: '0'.repeat(64) } as never, 0)).rejects.toBeInstanceOf(MobileApiError);
        expect(query).not.toHaveBeenCalled();
        const corrected = { ...operation, correctionForOperationId: 'original-op', baseVersion: '0' };
        await insertMobileSyncOperation({ $queryRaw: vi.fn().mockResolvedValue([row({ correctionForOperationId: 'original-op', baseVersion: '0', batchOrder: 1 })]) } as never, scope, corrected as never, 1);
    });

    it('translates only Prisma raw unique errors and propagates all other SQL failures', async () => {
        const unique = Object.assign(new Error('database error'), { code: 'P2010', meta: { code: '23505' } });
        await expect(insertMobileSyncOperation({ $queryRaw: vi.fn().mockRejectedValue(unique) } as never, scope, operation as never, 0)).rejects.toMatchObject({ statusCode: 409, code: 'IDEMPOTENCY_MISMATCH' });
        const other = Object.assign(new Error('database error'), { code: 'P2010', meta: { code: '23503' } });
        await expect(insertMobileSyncOperation({ $queryRaw: vi.fn().mockRejectedValue(other) } as never, scope, operation as never, 0)).rejects.toBe(other);
    });
});
