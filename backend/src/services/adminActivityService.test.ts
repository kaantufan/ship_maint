import { beforeEach, describe, expect, it, vi } from 'vitest';

const { mockPrisma } = vi.hoisted(() => ({
    mockPrisma: {
        activityLog: { findMany: vi.fn() },
        facility: { findMany: vi.fn() },
    },
}));

vi.mock('../config/database', () => ({ prisma: mockPrisma }));

import { encodeActivityCursor, listAdminActivity } from './adminActivityService';

describe('adminActivityService', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mockPrisma.facility.findMany.mockResolvedValue([]);
    });

    it('returns a stable descending page and an opaque cursor', async () => {
        const first = new Date('2026-07-15T12:00:00.000Z');
        const second = new Date('2026-07-15T11:00:00.000Z');
        mockPrisma.activityLog.findMany.mockResolvedValue([
            {
                id: 'event-2', eventCode: 'WORK_ORDER_COMPLETED', category: 'WORK_ORDER', createdAt: first,
                outcome: 'SUCCESS', userId: 'user-1', userNameSnapshot: 'Ada', entityType: 'WorkOrder', entityId: 'wo-2', entityLabel: 'WO-2',
                metadata: { status: 'completed', password: 'must-not-leak' }, user: { name: 'Ada', role: 'TECHNICIAN' }, company: { id: 'company-1', name: 'Acme' }, facilityId: null,
            },
            {
                id: 'event-1', eventCode: 'USER_UPDATED', category: 'USER', createdAt: second,
                outcome: 'FAILURE', userId: 'user-2', userNameSnapshot: null, entityType: 'User', entityId: 'user-2', entityLabel: 'User 2',
                metadata: null, user: { name: 'Grace', role: 'ADMIN' }, company: { id: 'company-1', name: 'Acme' }, facilityId: null,
            },
            {
                id: 'event-0', eventCode: 'USER_LOGIN', category: 'AUTH', createdAt: new Date('2026-07-15T10:00:00.000Z'),
                outcome: 'SUCCESS', userId: 'user-3', userNameSnapshot: 'Lin', entityType: 'User', entityId: 'user-3', entityLabel: 'Lin',
                metadata: {}, user: { name: 'Lin', role: 'VIEWER' }, company: { id: 'company-1', name: 'Acme' }, facilityId: null,
            },
        ]);

        const page = await listAdminActivity({ companyId: 'company-1', pageSize: 2 });

        expect(mockPrisma.activityLog.findMany).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({ companyId: 'company-1' }),
            orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
            take: 3,
        }));
        expect(page.items.map((item) => item.id)).toEqual(['event-2', 'event-1']);
        expect(page.items[0].variables).toEqual({ status: 'completed' });
        expect(page.nextCursor).toBe(encodeActivityCursor({ createdAt: second.toISOString(), id: 'event-1' }));
    });

    it('uses a generic event and hides variables for support admins', async () => {
        mockPrisma.activityLog.findMany.mockResolvedValue([{
            id: 'event-1', eventCode: 'USER_UPDATED', category: 'USER', createdAt: new Date('2026-07-15T12:00:00.000Z'),
            outcome: 'DENIED', userId: 'user-1', userNameSnapshot: 'Ada', entityType: 'User', entityId: 'user-1', entityLabel: 'Ada',
            metadata: { status: 'blocked' }, user: { name: 'Ada', role: 'ADMIN' }, company: { id: 'company-1', name: 'Acme' }, facilityId: null,
        }]);

        const page = await listAdminActivity({}, { privileged: false });

        expect(page.items[0]).toMatchObject({ eventCode: 'GENERIC_MUTATION', outcome: 'SUCCESS', variables: {} });
    });

    it('names a facility only from the row\'s own tenant (D-7)', async () => {
        const row = (id: string, companyId: string) => ({
            id, eventCode: 'WORK_ORDER_COMPLETED', category: 'WORK_ORDER', createdAt: new Date('2026-07-15T12:00:00.000Z'),
            outcome: 'SUCCESS', userId: 'user-1', userNameSnapshot: 'Ada', entityType: 'WorkOrder', entityId: 'wo-1', entityLabel: 'WO-1',
            metadata: null, user: { name: 'Ada', role: 'ADMIN' }, company: { id: companyId, name: companyId }, facilityId: 'facility-a',
        });
        mockPrisma.activityLog.findMany.mockResolvedValue([row('own', 'company-1'), row('foreign', 'company-2')]);
        mockPrisma.facility.findMany.mockResolvedValue([{ id: 'facility-a', name: 'Vessel A', companyId: 'company-1' }]);

        const page = await listAdminActivity({});

        expect(page.items.find((item) => item.id === 'own')?.facility).toEqual({ id: 'facility-a', name: 'Vessel A' });
        expect(page.items.find((item) => item.id === 'foreign')?.facility).toBeNull();
    });

    it('rejects malformed cursors before querying the database', async () => {
        await expect(listAdminActivity({ cursor: 'not-a-cursor' })).rejects.toThrow('INVALID_CURSOR');
        expect(mockPrisma.activityLog.findMany).not.toHaveBeenCalled();
    });
});
