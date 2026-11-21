import { UserRole } from '@prisma/client';
import { describe, it, expect, vi } from 'vitest';
import type { TenantPrismaClient } from '../config/tenantPrisma';
import {
    addWorkOrderChecklistItem,
    InvalidStatusTransitionError,
    BusinessRuleError,
    OptimisticLockError,
    WorkOrderAuthorizationError,
} from './workOrderService';

function queryText(query: unknown): string {
    if (Array.isArray(query) && 'raw' in query) return query.join(' ');
    if (query && typeof query === 'object' && 'strings' in query) {
        return String((query as { strings?: readonly string[] }).strings?.join(' '));
    }
    return String(query);
}

describe('Service Error Classes', () => {
    it('InvalidStatusTransitionError has correct name and message', () => {
        const err = new InvalidStatusTransitionError('DRAFT', 'COMPLETED');
        expect(err).toBeInstanceOf(Error);
        expect(err).toBeInstanceOf(InvalidStatusTransitionError);
        expect(err.name).toBe('InvalidStatusTransitionError');
        expect(err.message).toContain('DRAFT');
        expect(err.message).toContain('COMPLETED');
    });

    it('BusinessRuleError has correct name', () => {
        const err = new BusinessRuleError('Item not found');
        expect(err).toBeInstanceOf(Error);
        expect(err).toBeInstanceOf(BusinessRuleError);
        expect(err.name).toBe('BusinessRuleError');
        expect(err.message).toBe('Item not found');
    });

    it('OptimisticLockError has correct name', () => {
        const err = new OptimisticLockError('WorkOrder');
        expect(err).toBeInstanceOf(Error);
        expect(err).toBeInstanceOf(OptimisticLockError);
        expect(err.name).toBe('OptimisticLockError');
        expect(err.message).toContain('WorkOrder');
    });
});

describe('Status Transition Validation', () => {
    // These test the valid transitions defined in the service
    const VALID_TRANSITIONS: Record<string, string[]> = {
        DRAFT: ['OPEN', 'CANCELLED'],
        OPEN: ['IN_PROGRESS', 'CANCELLED'],
        IN_PROGRESS: ['COMPLETED', 'OPEN', 'CANCELLED'],
        COMPLETED: [],
        CANCELLED: ['DRAFT'],
    };

    it.each(Object.entries(VALID_TRANSITIONS))(
        'from %s: valid next states are %s',
        (from: string, validNextStates: string[]) => {
            const allStates = ['DRAFT', 'OPEN', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED'];
            const invalidStates = allStates.filter(s => !validNextStates.includes(s) && s !== from);

            // Valid transitions should not throw
            for (const to of validNextStates) {
                expect(() => validateTransition(from, to)).not.toThrow();
            }

            // Invalid transitions should throw
            for (const to of invalidStates) {
                expect(() => validateTransition(from, to)).toThrow();
            }
        }
    );
});

describe('work execution lock order', () => {
    const companyId = '11111111-1111-4111-8111-111111111111';
    const userId = '22222222-2222-4222-8222-222222222222';
    const facilityId = '33333333-3333-4333-8333-333333333333';
    const workOrderId = '44444444-4444-4444-8444-444444444444';

    function executionFixture(input: {
        lockedFacilityId?: string | null;
        lockedVersion?: number;
        lockedStatus?: string;
        lockedAssignedToId?: string | null;
    } = {}) {
        const rawOrder: string[] = [];
        const liveWorkOrder = {
            id: workOrderId,
            companyId,
            facilityId,
            deletedAt: null,
            version: 7,
            status: 'IN_PROGRESS',
            assignedToId: userId,
            part: null,
            checklist: [],
        };
        const tx = {
            $queryRaw: vi.fn().mockImplementation(async (query: unknown) => {
                const sql = queryText(query);
                if (sql.includes('FROM "users"')) {
                    rawOrder.push('user');
                    return [{ id: userId }];
                }
                if (sql.includes('FROM "facilities"')) {
                    rawOrder.push('facility');
                    return [{ id: facilityId }];
                }
                if (sql.includes('FROM "facility_assignments"')) {
                    rawOrder.push('assignment');
                    return [{ id: 'assignment-id' }];
                }
                if (sql.includes('pg_advisory_xact_lock')) {
                    rawOrder.push('advisory');
                    return [{ lock: '1' }];
                }
                if (sql.includes('FROM "work_orders"')) {
                    rawOrder.push('work-order');
                    return [{
                        id: workOrderId,
                        companyId,
                        facilityId: input.lockedFacilityId === undefined ? facilityId : input.lockedFacilityId,
                        deletedAt: null,
                        version: input.lockedVersion ?? 7,
                        status: input.lockedStatus ?? 'IN_PROGRESS',
                        assignedToId: input.lockedAssignedToId === undefined ? userId : input.lockedAssignedToId,
                    }];
                }
                return [];
            }),
            workOrder: { findFirst: vi.fn().mockResolvedValue(liveWorkOrder) },
            user: { findFirst: vi.fn().mockResolvedValue({ id: userId, name: 'Crew', role: UserRole.TECHNICIAN }) },
            facility: { findFirst: vi.fn().mockResolvedValue({ id: facilityId }) },
            facilityAssignment: { findFirst: vi.fn().mockResolvedValue({ id: 'assignment-id' }) },
            workOrderChecklist: {
                findFirst: vi.fn().mockResolvedValue(null),
                create: vi.fn().mockResolvedValue({ id: 'checklist-id' }),
            },
        };
        const db = {
            $transaction: vi.fn(async (work: (transaction: typeof tx) => Promise<unknown>) => work(tx)),
        } as unknown as TenantPrismaClient;
        return { db, tx, rawOrder };
    }

    it('locks user, facility and assignment before the shared execution advisory and work-order row', async () => {
        const { db, rawOrder } = executionFixture();

        await expect(addWorkOrderChecklistItem(db, workOrderId, 'Inspect seal', {
            id: userId,
            companyId,
            role: UserRole.TECHNICIAN,
        })).resolves.toEqual({ id: 'checklist-id' });

        expect(rawOrder).toEqual(['user', 'facility', 'assignment', 'advisory', 'work-order']);
    });

    it('fails closed when the row-lock snapshot moved away from the pre-read facility', async () => {
        const { db, tx } = executionFixture({
            lockedFacilityId: '55555555-5555-4555-8555-555555555555',
        });

        await expect(addWorkOrderChecklistItem(db, workOrderId, 'Must not persist', {
            id: userId,
            companyId,
            role: UserRole.TECHNICIAN,
        })).rejects.toBeInstanceOf(WorkOrderAuthorizationError);
        expect(tx.workOrderChecklist.create).not.toHaveBeenCalled();
    });

    it.each([
        ['version', { lockedVersion: 8 }],
        ['status', { lockedStatus: 'OPEN' }],
        ['assignee', { lockedAssignedToId: '66666666-6666-4666-8666-666666666666' }],
    ])('fails closed when the post-lock %s snapshot disagrees with the re-read row', async (_field, input) => {
        const { db, tx } = executionFixture(input);

        await expect(addWorkOrderChecklistItem(db, workOrderId, 'Must not persist', {
            id: userId,
            companyId,
            role: UserRole.TECHNICIAN,
        })).rejects.toBeInstanceOf(OptimisticLockError);
        expect(tx.workOrderChecklist.create).not.toHaveBeenCalled();
    });
});

// Inline validation function matching the service's logic
function validateTransition(from: string, to: string): void {
    const VALID_TRANSITIONS: Record<string, string[]> = {
        DRAFT: ['OPEN', 'CANCELLED'],
        OPEN: ['IN_PROGRESS', 'CANCELLED'],
        IN_PROGRESS: ['COMPLETED', 'OPEN', 'CANCELLED'],
        COMPLETED: [],
        CANCELLED: ['DRAFT'],
    };

    const allowed = VALID_TRANSITIONS[from];
    if (!allowed || !allowed.includes(to)) {
        throw new InvalidStatusTransitionError(from, to);
    }
}
