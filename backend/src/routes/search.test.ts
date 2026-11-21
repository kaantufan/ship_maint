import { beforeEach, describe, expect, it, vi } from 'vitest';
import { UserRole } from '@prisma/client';

vi.mock('../config/tenantPrisma', () => ({ getTenantPrisma: vi.fn() }));
vi.mock('../config/logger', () => ({ default: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }));
vi.mock('../middleware', () => ({
    authenticate: (_req: unknown, _res: unknown, next: () => void) => next(),
}));
vi.mock('../services/facilityScopeService', () => ({ getAccessibleFacilityIds: vi.fn() }));
vi.mock('../services/personnelAuthorizationService', () => ({
    buildPersonnelVisibilityWhere: vi.fn().mockResolvedValue(null),
    isEmptyPersonnelVisibilityWhere: vi.fn().mockReturnValue(true),
}));

import { getTenantPrisma } from '../config/tenantPrisma';
import { getAccessibleFacilityIds } from '../services/facilityScopeService';
import { createMockReq, createMockRes, createMockUser } from '../__tests__/helpers';
import router from './search';

function handler() {
    const layer = (router as unknown as { stack: Array<{ route?: { path: string; stack: Array<{ handle: (...a: unknown[]) => Promise<void> }> } }> })
        .stack.find((l) => l.route?.path === '/');
    return layer!.route!.stack[layer!.route!.stack.length - 1].handle;
}

const db = {
    workOrder: { findMany: vi.fn() },
    facility: { findMany: vi.fn() },
    part: { findMany: vi.fn() },
    user: { findMany: vi.fn() },
};

async function searchAs(role: UserRole, accessibleFacilityIds: string[] | null) {
    vi.mocked(getAccessibleFacilityIds).mockResolvedValue(accessibleFacilityIds);
    const res = createMockRes();
    await handler()(createMockReq({ user: createMockUser({ id: 'user-1', role }), query: { q: 'pump' } }), res);
    expect(res.statusCode).toBe(200);
    return db.workOrder.findMany.mock.calls[0][0].where;
}

beforeEach(() => {
    vi.clearAllMocks();
    db.workOrder.findMany.mockResolvedValue([]);
    db.facility.findMany.mockResolvedValue([]);
    db.part.findMany.mockResolvedValue([]);
    db.user.findMany.mockResolvedValue([]);
    vi.mocked(getTenantPrisma).mockReturnValue(db as never);
});

describe('GET / (global search) work-order visibility', () => {
    // REV-S-05: same predicate as the work-order list and detail routes.
    it.each([UserRole.TECHNICIAN, UserRole.VIEWER, UserRole.REQUESTER])(
        '%s sees live-facility work orders and their own assigned work orders without a facility',
        async (role) => {
            const where = await searchAs(role, ['facility-1']);

            expect(where.AND).toEqual([{
                OR: [
                    { facilityId: { in: ['facility-1'] } },
                    { facilityId: null, assignedToId: 'user-1' },
                ],
            }]);
            expect(where.facilityId).toBeUndefined();
        },
    );

    it('keeps a technician with no live facility limited to their own facility-less work orders', async () => {
        const where = await searchAs(UserRole.TECHNICIAN, []);

        expect(where.AND[0].OR).toEqual([
            { facilityId: { in: [] } },
            { facilityId: null, assignedToId: 'user-1' },
        ]);
    });

    it('does not widen a manager to facility-less work orders (list parity)', async () => {
        const where = await searchAs(UserRole.MANAGER, ['facility-1']);

        expect(where.facilityId).toEqual({ in: ['facility-1'] });
        expect(where.AND).toBeUndefined();
    });

    it('applies no facility scope to a tenant admin', async () => {
        const where = await searchAs(UserRole.ADMIN, null);

        expect(where.AND).toBeUndefined();
        expect(where.facilityId).toBeUndefined();
    });
});
