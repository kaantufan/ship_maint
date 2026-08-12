import { UserRole } from '@prisma/client';
import { describe, expect, it, vi } from 'vitest';
import {
    applyMobileOperation,
    createMobileSyncProcessor,
    mobileEntitySerializationKey,
} from './mobileSyncProcessor';

const COMPANY_ID = '00000000-0000-4000-8000-000000000001';
const USER_ID = '00000000-0000-4000-8000-000000000002';
const FACILITY_ID = '00000000-0000-4000-8000-000000000003';
const ENTITY_ID = '00000000-0000-4000-8000-000000000004';
const actor = { id: USER_ID, companyId: COMPANY_ID, name: 'Crew', role: UserRole.TECHNICIAN };

function operation(operationType: string, payload: Record<string, unknown>, overrides: Record<string, unknown> = {}) {
    return {
        id: 'receipt-id',
        opId: '00000000-0000-4000-8000-000000000010',
        operationType,
        entityType: 'WorkOrder',
        entityId: ENTITY_ID,
        facilityId: FACILITY_ID,
        companyId: COMPANY_ID,
        userId: USER_ID,
        batchId: 'batch-id',
        baseVersion: null,
        payloadHash: 'a'.repeat(64),
        clientTimestamp: new Date('2026-08-12T10:00:00.000Z'),
        dependencyIds: [],
        payload,
        ...overrides,
    };
}

describe('mobile durable-sync processor', () => {
    it('builds unambiguous advisory-lock keys across tenant, facility and entity boundaries', () => {
        const first = mobileEntitySerializationKey(operation('COMMENT_APPEND', { content: 'x' }, {
            companyId: 'tenant|a', facilityId: 'facility', entityId: 'entity|one\u0000tail',
        }) as never);
        const collidedDelimiter = mobileEntitySerializationKey(operation('COMMENT_APPEND', { content: 'x' }, {
            companyId: 'tenant', facilityId: 'a|facility', entityId: 'entity|one\u0000tail',
        }) as never);
        const foreignFacility = mobileEntitySerializationKey(operation('COMMENT_APPEND', { content: 'x' }, {
            companyId: 'tenant|a', facilityId: 'facility-other', entityId: 'entity|one\u0000tail',
        }) as never);
        expect(first).not.toBe(collidedDelimiter);
        expect(first).not.toBe(foreignFacility);
        expect(first).not.toContain('\u0000');
    });

    it('rejects entity-type confusion and enforces work-order state CAS inside the facility scope', async () => {
        await expect(applyMobileOperation({} as never, operation('COMMENT_APPEND', {}, { entityType: 'Part' }) as never, actor))
            .rejects.toMatchObject({ state: 'REJECTED', code: 'MOBILE_OPERATION_ENTITY_TYPE_MISMATCH' });

        const tx = {
            workOrder: {
                findFirst: vi.fn().mockResolvedValue({ id: ENTITY_ID, status: 'OPEN', version: 4, facilityId: FACILITY_ID, partId: null }),
                updateMany: vi.fn().mockResolvedValue({ count: 1 }),
            },
        };
        await expect(applyMobileOperation(tx as never, operation('WORK_ORDER_START', { expectedVersion: 4 }) as never, actor))
            .resolves.toMatchObject({ serverVersion: '5', payload: { status: 'IN_PROGRESS' } });
        expect(tx.workOrder.findFirst).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({ facilityId: FACILITY_ID, assignedToId: USER_ID }),
        }));
        expect(tx.workOrder.updateMany).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({ facilityId: FACILITY_ID, status: 'OPEN', version: 4 }),
        }));
    });

    it('quarantines a claimed operation when the facility is no longer active before any domain mutation', async () => {
        const stale = operation('COMMENT_APPEND', { content: 'x' }, {
            batch: { deviceSessionId: 'session-id', authzFingerprint: 'a'.repeat(64) },
            deviceId: 'device-id',
        });
        const updateMany = vi.fn().mockResolvedValue({ count: 1 });
        const findFirst = vi.fn()
            .mockResolvedValueOnce(stale)
            .mockResolvedValueOnce({
                id: stale.id,
                opId: stale.opId,
                userId: stale.userId,
                facilityId: stale.facilityId,
                entityType: stale.entityType,
                entityId: stale.entityId,
                operationType: stale.operationType,
            });
        const db = {
            mobileSyncOperation: { updateMany, findFirst, findMany: vi.fn() },
            user: { findFirst: vi.fn().mockResolvedValue({ id: USER_ID }) },
            company: { findFirst: vi.fn().mockResolvedValue({ id: COMPANY_ID }) },
            facility: { findFirst: vi.fn().mockResolvedValue(null) },
            mobileDevice: { findFirst: vi.fn().mockResolvedValue({ id: 'device-id' }) },
            facilityAssignment: { findFirst: vi.fn() },
            activityLog: { create: vi.fn().mockResolvedValue({}) },
            workOrder: { findFirst: vi.fn() },
            $executeRaw: vi.fn().mockResolvedValue(undefined),
            $transaction: async (work: unknown) => {
                if (typeof work !== 'function') throw new TypeError('transaction callback required');
                return (work as (transaction: typeof db) => Promise<unknown>)(db);
            },
        };
        const processor = createMobileSyncProcessor({ tenantDb: () => db as never, now: () => new Date('2026-08-12T10:00:00.000Z') });

        await expect(processor.processOperation(COMPANY_ID, String(stale.id))).resolves.toEqual({
            state: 'QUARANTINED',
            operationId: stale.id,
        });
        expect(db.facility.findFirst).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({ id: FACILITY_ID, companyId: COMPANY_ID, isActive: true, deletedAt: null }),
        }));
        expect(db.workOrder.findFirst).not.toHaveBeenCalled();
        expect(updateMany).toHaveBeenLastCalledWith(expect.objectContaining({
            data: expect.objectContaining({ status: 'QUARANTINED', errorCode: 'MOBILE_AUTHORIZATION_STALE' }),
        }));
    });

    it('does not process a queue race that loses the durable claim compare-and-swap', async () => {
        const updateMany = vi.fn().mockResolvedValue({ count: 0 });
        const db = { mobileSyncOperation: { updateMany } };
        const processor = createMobileSyncProcessor({ tenantDb: () => db as never });
        await expect(processor.processOperation(COMPANY_ID, 'receipt-id')).resolves.toBeNull();
        expect(updateMany).toHaveBeenCalledOnce();
    });
});
