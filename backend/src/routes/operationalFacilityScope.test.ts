import { UserRole } from '@prisma/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { mockGetTenantPrisma, mockValidationResult } = vi.hoisted(() => ({
    mockGetTenantPrisma: vi.fn(),
    mockValidationResult: vi.fn(),
}));

vi.mock('../config/tenantPrisma', () => ({
    getTenantPrisma: mockGetTenantPrisma,
}));

vi.mock('../config/logger', () => ({
    default: {
        debug: vi.fn(),
        error: vi.fn(),
        info: vi.fn(),
        warn: vi.fn(),
    },
}));

function passThrough(_req: any, _res: any, next: any) {
    next?.();
}

function enforceRole(minimumRole: string) {
    return (req: any, res: any, next: any) => {
        if (
            minimumRole === 'ADMIN'
            && !['ADMIN', 'SUPER_ADMIN'].includes(req.user?.role)
        ) {
            res.status(403).json({
                error: {
                    code: 'INSUFFICIENT_ROLE',
                    message: 'This action requires at least ADMIN role',
                },
            });
            return;
        }
        next?.();
    };
}

vi.mock('../middleware', () => ({
    authenticate: passThrough,
    requireRole: enforceRole,
    validateBomCreate: passThrough,
    validateBomUpdate: passThrough,
    validateMaintenanceCreate: passThrough,
    validateMaintenanceReview: passThrough,
    validateMaintenanceUpdate: passThrough,
    validatePartCreate: passThrough,
    validatePartUpdate: passThrough,
    validateSystemCreate: passThrough,
    validateSystemUpdate: passThrough,
}));

vi.mock('express-validator', () => ({
    validationResult: mockValidationResult,
    body: () => {
        const chain: any = (_req: any, _res: any, next: any) => next?.();
        chain.isString = () => chain;
        chain.trim = () => chain;
        chain.isLength = () => chain;
        return chain;
    },
}));

import bomRouter from './bom';
import cache from '../config/cache';
import dashboardRouter from './dashboard';
import maintenanceRouter from './maintenance';
import partsRouter from './parts';
import searchRouter from './search';
import systemsRouter from './systems';

function getRouteHandler(router: any, method: string, path: string) {
    for (const layer of router.stack) {
        if (layer.route?.path === path && layer.route.methods[method]) {
            return layer.route.stack[layer.route.stack.length - 1].handle;
        }
    }
    throw new Error(`Route ${method} ${path} not found`);
}

function getRouteStack(router: any, method: string, path: string) {
    for (const layer of router.stack) {
        if (layer.route?.path === path && layer.route.methods[method]) {
            return layer.route.stack;
        }
    }
    throw new Error(`Route ${method} ${path} not found`);
}

function makeResponse() {
    const res: any = { statusCode: 200, body: undefined };
    res.status = vi.fn((status: number) => {
        res.statusCode = status;
        return res;
    });
    res.json = vi.fn((body: unknown) => {
        res.body = body;
        return res;
    });
    return res;
}

const manager = {
    id: 'manager-1',
    companyId: 'company-1',
    role: UserRole.MANAGER,
    name: 'Manager',
    email: 'manager@example.com',
    rank: {
        id: 'rank-manager',
        name: 'Manager',
        level: 2,
        canApprove: false,
        department: 'Operations',
        permissions: [],
        canManagePersonnel: true,
        maxManageableLevel: 8,
        canAssignPermissions: false,
        canCreateRanks: false,
    },
};

const nonAdminRoles = [
    UserRole.MANAGER,
    UserRole.TECHNICIAN,
    UserRole.VIEWER,
    UserRole.REQUESTER,
];

function userWithRole(role: UserRole) {
    return { ...manager, id: `${role.toLowerCase()}-1`, role };
}

function activeSystemScope(facilityIds?: string[]) {
    return {
        deletedAt: null,
        ...(facilityIds ? { facilityId: { in: facilityIds } } : {}),
        facility: { deletedAt: null, isActive: true },
    };
}

function activePartScope(facilityIds?: string[]) {
    return { deletedAt: null, system: activeSystemScope(facilityIds) };
}

function makeDb() {
    return {
        facilityAssignment: {
            findMany: vi.fn().mockResolvedValue([{ facilityId: 'facility-1' }]),
        },
        workOrder: {
            findMany: vi.fn().mockResolvedValue([]),
            count: vi.fn().mockResolvedValue(0),
        },
        facility: {
            findMany: vi.fn().mockResolvedValue([]),
            count: vi.fn().mockResolvedValue(0),
            findUnique: vi.fn().mockResolvedValue(null),
        },
        part: {
            findMany: vi.fn().mockResolvedValue([]),
            findFirst: vi.fn().mockResolvedValue({ id: 'part-1' }),
            count: vi.fn().mockResolvedValue(0),
        },
        system: {
            findMany: vi.fn().mockResolvedValue([]),
            findFirst: vi.fn().mockResolvedValue(null),
        },
        user: {
            findMany: vi.fn().mockResolvedValue([]),
            count: vi.fn().mockResolvedValue(0),
        },
        maintenanceRecord: {
            findMany: vi.fn().mockResolvedValue([]),
            findFirst: vi.fn().mockResolvedValue(null),
            count: vi.fn().mockResolvedValue(0),
        },
        billOfMaterial: {
            findMany: vi.fn().mockResolvedValue([]),
        },
        inventoryItem: {
            count: vi.fn().mockResolvedValue(0),
        },
        certificate: { count: vi.fn().mockResolvedValue(0) },
        sLAConfig: { count: vi.fn().mockResolvedValue(0) },
        workOrderSLA: { count: vi.fn().mockResolvedValue(0) },
        $queryRaw: vi.fn().mockResolvedValue([{ count: 0n }]),
    } as any;
}

let db: ReturnType<typeof makeDb>;

beforeEach(() => {
    vi.clearAllMocks();
    db = makeDb();
    mockGetTenantPrisma.mockReturnValue(db);
    mockValidationResult.mockReturnValue({ isEmpty: () => true, array: () => [] });
    cache.clear();
});

describe('operational facility scope', () => {
    it('scopes every global-search collection for a non-admin manager', async () => {
        const handler = getRouteHandler(searchRouter, 'get', '/');
        const res = makeResponse();

        await handler({ user: manager, query: { q: 'pump' } } as any, res);

        expect(db.workOrder.findMany).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({ facilityId: { in: ['facility-1'] } }),
        }));
        expect(db.facility.findMany).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({ id: { in: ['facility-1'] } }),
        }));
        expect(db.part.findMany).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({
                system: activeSystemScope(['facility-1']),
            }),
        }));
        expect(db.user.findMany).toHaveBeenCalledWith(expect.objectContaining({
            where: {
                AND: expect.arrayContaining([
                    expect.objectContaining({
                        role: { in: ['MANAGER', 'TECHNICIAN', 'VIEWER', 'REQUESTER'] },
                        rank: { level: { gt: 2, lte: 8 } },
                        facilityAssignments: {
                            some: { facilityId: { in: ['facility-1'] } },
                            none: { facilityId: { notIn: ['facility-1'] } },
                        },
                    }),
                ]),
            },
        }));
    });

    it.each([
        UserRole.MANAGER,
        UserRole.TECHNICIAN,
        UserRole.VIEWER,
        UserRole.REQUESTER,
    ])('does not expose personnel in global search without canonical capability for %s', async (role) => {
        const handler = getRouteHandler(searchRouter, 'get', '/');
        const user = {
            ...manager,
            role,
            rank: role === UserRole.MANAGER || role === UserRole.TECHNICIAN
                ? { ...manager.rank, canManagePersonnel: false }
                : manager.rank,
        };

        await handler({ user, query: { q: 'pump' } } as any, makeResponse());

        expect(db.user.findMany).not.toHaveBeenCalled();
    });

    it.each(nonAdminRoles)(
        'scopes parts, systems, and maintenance lists for %s with the same facility IDs',
        async (role) => {
        const user = userWithRole(role);
        await getRouteHandler(partsRouter, 'get', '/')(
            { user, query: {} } as any,
            makeResponse()
        );
        await getRouteHandler(systemsRouter, 'get', '/')(
            { user, query: {} } as any,
            makeResponse()
        );
        await getRouteHandler(maintenanceRouter, 'get', '/')(
            { user, query: {} } as any,
            makeResponse()
        );

        expect(db.part.findMany).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({
                system: activeSystemScope(['facility-1']),
            }),
        }));
        expect(db.system.findMany).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({ facilityId: { in: ['facility-1'] } }),
        }));
        expect(db.maintenanceRecord.findMany).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({
                part: expect.objectContaining({
                    system: activeSystemScope(['facility-1']),
                }),
            }),
        }));
        expect(db.part.findMany.mock.calls[0][0].where.assignments).toBeUndefined();
        expect(db.maintenanceRecord.findMany.mock.calls[0][0].where.part.assignments)
            .toBeUndefined();
        }
    );

    it.each(nonAdminRoles)(
        'rejects explicit unassigned facilities across operational lists for %s',
        async (role) => {
            const user = userWithRole(role);
            const routes = [
                { router: partsRouter, model: db.part },
                { router: systemsRouter, model: db.system },
                { router: maintenanceRouter, model: db.maintenanceRecord },
            ];

            for (const route of routes) {
                const res = makeResponse();
                await getRouteHandler(route.router, 'get', '/')(
                    { user, query: { facilityId: 'facility-2' } } as any,
                    res
                );
                expect(res.statusCode).toBe(403);
                expect(res.body.error.code).toBe('FACILITY_ACCESS_DENIED');
                expect(route.model.findMany).not.toHaveBeenCalled();
            }
        }
    );

    it('rejects an explicit unassigned facility before querying parts', async () => {
        const res = makeResponse();

        await getRouteHandler(partsRouter, 'get', '/')(
            { user: manager, query: { facilityId: 'facility-2' } } as any,
            res
        );

        expect(res.statusCode).toBe(403);
        expect(res.body).toEqual({
            error: {
                code: 'FACILITY_ACCESS_DENIED',
                message: 'You do not have access to this facility',
            },
        });
        expect(db.part.findMany).not.toHaveBeenCalled();
    });

    it('includes facility scope in component, system, and maintenance detail predicates', async () => {
        db.part.findFirst.mockResolvedValueOnce(null);
        await getRouteHandler(partsRouter, 'get', '/:id')(
            { user: manager, params: { id: 'part-2' } } as any,
            makeResponse()
        );
        expect(db.part.findFirst).toHaveBeenCalledWith(expect.objectContaining({
            where: {
                id: 'part-2',
                deletedAt: null,
                system: activeSystemScope(['facility-1']),
            },
        }));

        await getRouteHandler(systemsRouter, 'get', '/:id')(
            { user: manager, params: { id: 'system-2' } } as any,
            makeResponse()
        );
        expect(db.system.findFirst).toHaveBeenCalledWith(expect.objectContaining({
            where: {
                id: 'system-2',
                deletedAt: null,
                facility: { deletedAt: null, isActive: true },
                facilityId: { in: ['facility-1'] },
            },
        }));

        await getRouteHandler(maintenanceRouter, 'get', '/:id')(
            { user: manager, params: { id: 'maintenance-2' } } as any,
            makeResponse()
        );
        expect(db.maintenanceRecord.findFirst).toHaveBeenCalledWith(expect.objectContaining({
            where: {
                id: 'maintenance-2',
                part: activePartScope(['facility-1']),
            },
        }));
    });

    it.each(nonAdminRoles)(
        'scopes BOM reads to the maintained component facility for %s',
        async (role) => {
        db.part.findFirst.mockResolvedValue({
            id: 'part-1',
            system: { facilityId: 'facility-1' },
        });
        const res = makeResponse();

        await getRouteHandler(bomRouter, 'get', '/:partId/bom')(
            { user: userWithRole(role), params: { partId: 'part-1' } } as any,
            res
        );

        expect(db.part.findFirst).toHaveBeenCalledWith({
            where: {
                id: 'part-1',
                companyId: 'company-1',
                deletedAt: null,
                system: {
                    companyId: 'company-1',
                    deletedAt: null,
                    facilityId: { in: ['facility-1'] },
                    facility: {
                        companyId: 'company-1',
                        deletedAt: null,
                        isActive: true,
                    },
                },
            },
            select: {
                id: true,
                system: { select: { facilityId: true } },
            },
        });
        expect(res.statusCode).toBe(200);
        expect(db.billOfMaterial.findMany).toHaveBeenCalledWith({
            where: {
                companyId: 'company-1',
                partId: 'part-1',
                part: {
                    companyId: 'company-1',
                    deletedAt: null,
                    system: {
                        companyId: 'company-1',
                        deletedAt: null,
                        facilityId: 'facility-1',
                        facility: {
                            companyId: 'company-1',
                            deletedAt: null,
                            isActive: true,
                        },
                    },
                },
                inventoryItem: {
                    companyId: 'company-1',
                    deletedAt: null,
                    facilityId: 'facility-1',
                    facility: {
                        companyId: 'company-1',
                        deletedAt: null,
                        isActive: true,
                    },
                },
            },
            include: expect.any(Object),
            orderBy: { createdAt: 'asc' },
        });
        }
    );

    it.each([
        ['post', '/:partId/bom'],
        ['put', '/:partId/bom/:bomId'],
        ['delete', '/:partId/bom/:bomId'],
    ] as const)(
        'denies non-admin BOM %s before validation or database access',
        async (method, path) => {
            const stack = getRouteStack(bomRouter, method, path);
            const res = makeResponse();
            const next = vi.fn();

            await stack[1].handle(
                { user: manager, params: { partId: 'part-1', bomId: 'bom-1' } },
                res,
                next
            );

            expect(res.statusCode).toBe(403);
            expect(res.body.error.code).toBe('INSUFFICIENT_ROLE');
            expect(next).not.toHaveBeenCalled();
            expect(db.part.findFirst).not.toHaveBeenCalled();
            expect(db.billOfMaterial.findMany).not.toHaveBeenCalled();
        }
    );

    it('keeps tenant-admin operational reads tenant-wide', async () => {
        const admin = userWithRole(UserRole.ADMIN);

        await getRouteHandler(partsRouter, 'get', '/')(
            { user: admin, query: {} } as any,
            makeResponse()
        );
        await getRouteHandler(systemsRouter, 'get', '/')(
            { user: admin, query: {} } as any,
            makeResponse()
        );
        await getRouteHandler(maintenanceRouter, 'get', '/')(
            { user: admin, query: {} } as any,
            makeResponse()
        );

        expect(db.facilityAssignment.findMany).not.toHaveBeenCalled();
        expect(db.part.findMany.mock.calls[0][0].where.system)
            .toEqual(activeSystemScope());
        expect(db.part.findMany.mock.calls[0][0].where.system.facilityId)
            .toBeUndefined();
        expect(db.system.findMany.mock.calls[0][0].where.facilityId).toBeUndefined();
        expect(db.maintenanceRecord.findMany.mock.calls[0][0].where.part)
            .toEqual(activePartScope());
        expect(db.maintenanceRecord.findMany.mock.calls[0][0].where.part.system.facilityId)
            .toBeUndefined();
    });

    it('hides performer names from REQUESTER dashboard activity feeds', async () => {
        const requester = { ...manager, id: 'requester-activity-1', role: UserRole.REQUESTER };
        const record = {
            id: 'record-1', workDescription: 'Changed filter', createdAt: new Date(), status: 'APPROVED',
            performedBy: { name: 'Ada Tech' }, performedByNameSnapshot: 'Ada Tech',
            part: { name: 'Pump', system: { facility: { name: 'Dock' } } },
        };
        db.maintenanceRecord.findMany.mockResolvedValueOnce([record]).mockResolvedValueOnce([record]);
        db.workOrder.findMany.mockResolvedValueOnce([
            { id: 'wo-1', title: 'Fix pump', type: 'CORRECTIVE', status: 'OPEN', createdAt: new Date(), facility: { name: 'Dock' }, createdBy: { name: 'Ada Tech' } },
        ]);

        const activityRes = makeResponse();
        await getRouteHandler(dashboardRouter, 'get', '/activity')({ user: requester, query: {} }, activityRes);
        const actionsRes = makeResponse();
        await getRouteHandler(dashboardRouter, 'get', '/recent-actions')({ user: requester, query: {} }, actionsRes);

        expect(activityRes.body.data[0].description).toBe('Pump maintenance');
        expect(actionsRes.body.data.map((action: { performedBy: unknown }) => action.performedBy)).toEqual([null, null]);
        expect(JSON.stringify([activityRes.body, actionsRes.body])).not.toContain('Ada Tech');
    });

    it('counts overdue work orders into the stats and critical alerts, scoped to the user facilities', async () => {
        // Only the overdue-WO count (OPEN/IN_PROGRESS + dueDate) returns 4; overdue parts stay 0.
        db.workOrder.count.mockImplementation(async ({ where }: any) => (where.dueDate ? 4 : 0));
        const res = makeResponse();

        await getRouteHandler(dashboardRouter, 'get', '/stats')({ user: manager, query: {} } as any, res);

        expect(db.workOrder.count).toHaveBeenCalledWith({
            where: {
                status: { in: ['OPEN', 'IN_PROGRESS'] },
                deletedAt: null,
                dueDate: { lt: expect.any(Date) },
                facilityId: { in: ['facility-1'] },
            },
        });
        expect(res.body.data).toEqual(expect.objectContaining({
            overdueWorkOrders: 4,
            overdueMaintenance: 0,
            criticalAlerts: 4,
        }));
    });

    it('lists overdue work orders for Critical Attention inside the facility scope', async () => {
        // Freeze the clock: the route rounds days up, so any millisecond between here and its `new Date()` made it 4.
        vi.useFakeTimers({ now: new Date('2026-11-21T12:00:00.000Z'), toFake: ['Date'] });
        const dueDate = new Date(Date.now() - 3 * 24 * 60 * 60 * 1000);
        db.workOrder.findMany.mockResolvedValueOnce([
            { id: 'wo-1', workOrderNumber: 'WO-1', title: 'Fix pump', priority: 'HIGH', dueDate, facility: { name: 'Dock' } },
        ]);
        const res = makeResponse();

        try {
            await getRouteHandler(dashboardRouter, 'get', '/overdue-work-orders')({ user: manager, query: {} } as any, res);
        } finally {
            vi.useRealTimers();
        }

        expect(db.workOrder.findMany).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({
                status: { in: ['OPEN', 'IN_PROGRESS'] },
                facilityId: { in: ['facility-1'] },
            }),
            orderBy: { dueDate: 'asc' },
        }));
        expect(res.body.data).toEqual([expect.objectContaining({
            id: 'wo-1', workOrderNumber: 'WO-1', facility: 'Dock', daysOverdue: 3,
        })]);
    });

    it('counts whole days overdue for a work order due part of a day ago', async () => {
        vi.useFakeTimers({ now: new Date('2026-12-17T12:00:00.000Z'), toFake: ['Date'] });
        // Due 21 Nov 00:00 is 26.5 days before the frozen clock: 26 days late, not 27.
        db.workOrder.findMany.mockResolvedValueOnce([
            { id: 'wo-2', workOrderNumber: 'WO-2', title: 'Late', priority: 'HIGH', dueDate: new Date('2026-11-21T00:00:00.000Z'), facility: { name: 'Dock' } },
        ]);
        const res = makeResponse();

        try {
            await getRouteHandler(dashboardRouter, 'get', '/overdue-work-orders')({ user: manager, query: {} } as any, res);
        } finally {
            vi.useRealTimers();
        }

        expect(res.body.data).toEqual([expect.objectContaining({ id: 'wo-2', daysOverdue: 26 })]);
    });

    it('rejects overdue work orders for an unassigned facility before querying', async () => {
        const res = makeResponse();

        await getRouteHandler(dashboardRouter, 'get', '/overdue-work-orders')(
            { user: manager, query: { facilityId: 'facility-2' } } as any,
            res
        );

        expect(res.statusCode).toBe(403);
        expect(db.workOrder.findMany).not.toHaveBeenCalled();
    });

    it('returns activity fields so the client can compose the sentence, hiding the performer for REQUESTER', async () => {
        const record = {
            id: 'record-2', createdAt: new Date(), status: 'PENDING',
            performedBy: { name: 'Ada Tech' }, performedByNameSnapshot: 'Ada Tech',
            part: { name: 'Pump', system: { facility: { name: 'Dock' } } },
        };
        db.maintenanceRecord.findMany.mockResolvedValue([record]);

        const managerRes = makeResponse();
        await getRouteHandler(dashboardRouter, 'get', '/activity')({ user: manager, query: {} }, managerRes);
        const requesterRes = makeResponse();
        await getRouteHandler(dashboardRouter, 'get', '/activity')(
            { user: { ...manager, role: UserRole.REQUESTER }, query: {} },
            requesterRes
        );

        expect(managerRes.body.data[0]).toEqual(expect.objectContaining({ partName: 'Pump', performedByName: 'Ada Tech' }));
        expect(requesterRes.body.data[0]).toEqual(expect.objectContaining({ partName: 'Pump', performedByName: null }));
    });

    it('does not request assignment projections for REQUESTER component detail', async () => {
        db.part.findFirst.mockResolvedValueOnce({ id: 'part-1', system: { facilityId: 'facility-1' } });

        await getRouteHandler(partsRouter, 'get', '/:id')(
            {
                user: { ...manager, role: UserRole.REQUESTER },
                params: { id: 'part-1' },
            } as any,
            makeResponse()
        );

        const query = db.part.findFirst.mock.calls[0][0];
        expect(query.include).toBeUndefined();
        expect(query.select).toBeDefined();
        const projection = JSON.stringify(query.select);
        expect(projection).not.toMatch(
            /assignments|performedBy|approvedBy|uploadedBy/
        );
    });

    it('scopes dashboard maintenance queries without global Prisma middleware', async () => {
        await getRouteHandler(dashboardRouter, 'get', '/upcoming')(
            { user: manager, query: { days: '30' } } as any,
            makeResponse()
        );

        expect(db.part.findMany).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({
                system: activeSystemScope(['facility-1']),
            }),
        }));
    });

    it('uses the shared scope for every dashboard feed and summary', async () => {
        await getRouteHandler(dashboardRouter, 'get', '/overdue')(
            { user: manager, query: {} } as any,
            makeResponse()
        );
        expect(db.part.findMany).toHaveBeenLastCalledWith(expect.objectContaining({
            where: expect.objectContaining({
                system: activeSystemScope(['facility-1']),
            }),
        }));

        await getRouteHandler(dashboardRouter, 'get', '/activity')(
            { user: manager, query: {} } as any,
            makeResponse()
        );
        expect(db.maintenanceRecord.findMany).toHaveBeenLastCalledWith(expect.objectContaining({
            where: {
                part: activePartScope(['facility-1']),
            },
        }));

        await getRouteHandler(dashboardRouter, 'get', '/recent-actions')(
            { user: manager, query: {} } as any,
            makeResponse()
        );
        expect(db.maintenanceRecord.findMany).toHaveBeenLastCalledWith(expect.objectContaining({
            where: {
                part: activePartScope(['facility-1']),
            },
        }));
        expect(db.workOrder.findMany).toHaveBeenLastCalledWith(expect.objectContaining({
            where: { deletedAt: null, facilityId: { in: ['facility-1'] } },
        }));

        const statsRes = makeResponse();
        await getRouteHandler(dashboardRouter, 'get', '/stats')(
            { user: manager, query: {} } as any,
            statsRes
        );
        expect(db.facility.count).toHaveBeenCalledWith({
            where: { deletedAt: null, id: { in: ['facility-1'] } },
        });
        expect(db.workOrder.count).toHaveBeenCalledWith({
            where: {
                status: { in: ['OPEN', 'IN_PROGRESS', 'ON_HOLD'] },
                deletedAt: null,
                facilityId: { in: ['facility-1'] },
            },
        });
        expect(db.certificate.count).toHaveBeenCalledWith({
            where: expect.objectContaining({
                facilityId: { in: ['facility-1'] },
                status: { in: ['ACTIVE', 'EXPIRING_SOON', 'EXPIRED'] },
                expiryDate: { lte: expect.any(Date) },
            }),
        });
        expect(db.certificate.count).toHaveBeenCalledWith({
            where: expect.objectContaining({
                facilityId: { in: ['facility-1'] },
                expiryDate: { gt: expect.any(Date), lte: expect.any(Date) },
            }),
        });
        expect(db.$queryRaw).toHaveBeenCalledTimes(1);
        const inventorySql = db.$queryRaw.mock.calls[0];
        const inventorySqlText = inventorySql[0].join(' ');
        const inventorySqlTemplate = inventorySql[0]
            .join('__BIND__')
            .replace(/\s+/g, ' ')
            .trim();
        expect(inventorySqlText).toContain('INNER JOIN facilities');
        expect(inventorySqlTemplate).toContain(
            'WHERE item."currentStock" <= item."minimumStock"'
        );
        expect(inventorySqlTemplate).toContain('AND item."deletedAt" IS NULL');
        expect(inventorySqlText).toContain('item."facilityId" IS NOT NULL');
        expect(inventorySqlText).toContain('item."companyId"');
        expect(inventorySqlText).toContain('item."facilityId" = facility.id');
        expect(inventorySqlText).toContain('facility."deletedAt" IS NULL');
        expect(inventorySqlText).toContain('facility."isActive" = true');
        expect(inventorySql).toContain('company-1');
        expect(inventorySql).toContainEqual(['facility-1']);
        expect(statsRes.body.data).toEqual(expect.objectContaining({
            lowStockItems: 0,
            quarantinedInventoryItems: 0,
        }));
    });

    it.each([
        UserRole.SUPER_ADMIN,
        UserRole.ADMIN,
        UserRole.MANAGER,
        UserRole.TECHNICIAN,
        UserRole.VIEWER,
        UserRole.REQUESTER,
    ])('keeps dashboard inventory rollups inside the active role scope for %s', async (role) => {
        const user = userWithRole(role);
        if (!['ADMIN', 'SUPER_ADMIN'].includes(role)) {
            db.facilityAssignment.findMany.mockResolvedValue([{ facilityId: 'facility-1' }]);
        }
        db.$queryRaw.mockResolvedValue([{ count: 2n }]);
        db.inventoryItem.count.mockResolvedValue(3);
        const res = makeResponse();

        await getRouteHandler(dashboardRouter, 'get', '/stats')(
            { user, query: {} } as any,
            res
        );

        expect(res.body.data.lowStockItems).toBe(2);
        if (['ADMIN', 'SUPER_ADMIN'].includes(role)) {
            expect(db.inventoryItem.count).toHaveBeenCalledWith({
                where: { deletedAt: null, facilityId: null },
            });
            expect(res.body.data.quarantinedInventoryItems).toBe(3);
        } else {
            expect(db.inventoryItem.count).not.toHaveBeenCalled();
            expect(res.body.data.quarantinedInventoryItems).toBe(0);
            expect(db.$queryRaw.mock.calls[0]).toContainEqual(['facility-1']);
        }
    });

    it('returns zero inventory metrics without running an inventory query when assignments are empty', async () => {
        db.facilityAssignment.findMany.mockResolvedValue([]);
        const res = makeResponse();

        await getRouteHandler(dashboardRouter, 'get', '/stats')(
            { user: manager, query: {} } as any,
            res
        );

        expect(db.$queryRaw).not.toHaveBeenCalled();
        expect(db.inventoryItem.count).not.toHaveBeenCalled();
        expect(res.body.data).toEqual(expect.objectContaining({
            lowStockItems: 0,
            quarantinedInventoryItems: 0,
        }));
    });

    it('authorizes an explicit dashboard facility before any inventory query', async () => {
        const res = makeResponse();

        await getRouteHandler(dashboardRouter, 'get', '/stats')(
            { user: manager, query: { facilityId: 'facility-2' } } as any,
            res
        );

        expect(res.statusCode).toBe(403);
        expect(res.body.error.code).toBe('FACILITY_ACCESS_DENIED');
        expect(db.$queryRaw).not.toHaveBeenCalled();
        expect(db.inventoryItem.count).not.toHaveBeenCalled();
    });

    it('binds an authorized selected facility together with tenant and assignment scope', async () => {
        const res = makeResponse();

        await getRouteHandler(dashboardRouter, 'get', '/stats')(
            { user: manager, query: { facilityId: 'facility-1' } } as any,
            res
        );

        expect(res.statusCode).toBe(200);
        const inventorySql = db.$queryRaw.mock.calls[0];
        const inventorySqlText = inventorySql[0].join(' ');
        const inventorySqlTemplate = inventorySql[0]
            .join('__BIND__')
            .replace(/\s+/g, ' ')
            .trim();
        expect(inventorySqlText).toContain('item."deletedAt" IS NULL');
        expect(inventorySqlText).toContain('facility."companyId" = item."companyId"');
        expect(inventorySqlText).toContain('facility."deletedAt" IS NULL');
        expect(inventorySqlText).toContain('facility."isActive" = true');
        expect(inventorySqlTemplate).toContain(
            'AND (__BIND__::text IS NULL OR item."facilityId" = __BIND__)'
        );
        expect(inventorySqlTemplate).toContain(
            'OR item."facilityId" = ANY(__BIND__::text[]))'
        );
        expect(inventorySql).toContain('company-1');
        expect(inventorySql.filter((value: unknown) => value === 'facility-1')).toHaveLength(2);
        expect(inventorySql).toContainEqual(['facility-1']);
    });

    it.each([
        ['blank', ''],
        ['array', ['facility-1']],
        ['object', { id: 'facility-1' }],
    ])('rejects a %s dashboard facility selector with canonical 400 before Prisma', async (_name, facilityId) => {
        const res = makeResponse();

        await getRouteHandler(dashboardRouter, 'get', '/stats')(
            { user: userWithRole(UserRole.ADMIN), query: { facilityId } } as any,
            res
        );

        expect(res.statusCode).toBe(400);
        expect(res.body.error).toEqual({
            code: 'INVALID_FACILITY_SELECTOR',
            message: 'facilityId must be a non-empty scalar string',
        });
        expect(db.facility.findUnique).not.toHaveBeenCalled();
        expect(db.$queryRaw).not.toHaveBeenCalled();
    });

    it('does not serve cached dashboard data after a facility assignment is revoked', async () => {
        db.facilityAssignment.findMany
            .mockResolvedValueOnce([{ facilityId: 'facility-1' }])
            .mockResolvedValueOnce([]);
        db.facility.count.mockResolvedValueOnce(1).mockResolvedValueOnce(0);
        const handler = getRouteHandler(dashboardRouter, 'get', '/stats');

        const first = makeResponse();
        await handler({ user: manager, query: {} } as any, first);
        expect(first.body.data.facilities).toBe(1);

        const afterRevocation = makeResponse();
        await handler({ user: manager, query: {} } as any, afterRevocation);

        expect(afterRevocation.body.data.facilities).toBe(0);
        expect(db.facility.count).toHaveBeenCalledTimes(2);
    });
});
