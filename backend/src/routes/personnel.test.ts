import { describe, it, expect, vi, beforeEach } from 'vitest';

// ─── Mocks ────────────────────────────────────────────────────────────
vi.mock('../config/tenantPrisma', () => ({
    getTenantPrisma: vi.fn()}));
vi.mock('../config/logger', () => ({
    default: { error: vi.fn(), warn: vi.fn(), info: vi.fn() }}));
vi.mock('../middleware', () => ({
    authenticate: (_req: any, _res: any, next: any) => next(),
    authorize: () => (_req: any, _res: any, next: any) => next(),
    canManagePersonnelMiddleware: (_req: any, _res: any, next: any) => next(),
    checkUserLimit: (_req: any, _res: any, next: any) => next(),
    hasPermission: () => (_req: any, _res: any, next: any) => next()}));
vi.mock('express-validator', async (importOriginal) => {
    const actual = await importOriginal<typeof import('express-validator')>();
    return {
        ...actual,
        validationResult: vi.fn(actual.validationResult),
    };
});
vi.mock('bcryptjs', () => ({
    default: { hash: vi.fn().mockResolvedValue('hashed-password') }}));
vi.mock('../utils/password', () => ({
    generateSecurePassword: vi.fn().mockReturnValue('SecurePass123!')}));
vi.mock('../utils/usernameGenerator', () => ({
    generateUsername: vi.fn().mockResolvedValue('john.doe')}));
vi.mock('../utils/emailVerifier', () => ({
    verifyEmailMx: vi.fn().mockResolvedValue(true)}));
vi.mock('../services/emailService', () => ({
    sendVerificationEmail: vi.fn().mockResolvedValue(undefined),
    sendPasswordResetEmail: vi.fn().mockResolvedValue(true),
    sendPasswordEmail: vi.fn().mockResolvedValue(undefined),
    sendWelcomeEmail: vi.fn().mockResolvedValue(undefined)}));
vi.mock('../socket/socketServer', () => ({
    disconnectPersonnelSockets: vi.fn().mockReturnValue(0),
}));
vi.mock('../services/authorizationBarrierService', () => ({
    runUserAuthorizationMutation: vi.fn(),
}));

import { getTenantPrisma } from '../config/tenantPrisma';
import { validationResult } from 'express-validator';
import { disconnectPersonnelSockets } from '../socket/socketServer';
import { runUserAuthorizationMutation } from '../services/authorizationBarrierService';
import { HttpError } from '../utils/errors';
import { createMockReq, createMockRes, createMockUser } from '../__tests__/helpers';
import { createMockPrisma } from '../__tests__/helpers/mockPrisma';
import { buildUser, buildPersonnel } from '../__tests__/helpers/factories';

// ─── Router import and handler extraction ─────────────────────────────
import router from './personnel';

function getRouteHandler(r: any, method: string, path: string) {
    for (const layer of r.stack) {
        if (layer.route && layer.route.path === path && layer.route.methods[method]) {
            const stack = layer.route.stack;
            return stack[stack.length - 1].handle;
        }
    }
    throw new Error(`Route ${method} ${path} not found`);
}

function getRouteStack(r: any, method: string, path: string) {
    for (const layer of r.stack) {
        if (layer.route && layer.route.path === path && layer.route.methods[method]) {
            return layer.route.stack.map((entry: any) => entry.handle);
        }
    }
    throw new Error(`Route ${method} ${path} not found`);
}

async function runRouteStack(
    stack: Array<(req: any, res: any, next: (error?: unknown) => unknown) => unknown>,
    req: any,
    res: any,
): Promise<void> {
    const dispatch = async (index: number): Promise<void> => {
        if (index >= stack.length) return;
        let nextPromise: Promise<void> | undefined;
        const next = (error?: unknown) => {
            if (error) throw error;
            nextPromise = dispatch(index + 1);
            return nextPromise;
        };
        await stack[index](req, res, next);
        if (nextPromise) await nextPromise;
    };
    await dispatch(0);
}

// ─── Shared state ─────────────────────────────────────────────────────
let mockPrisma: ReturnType<typeof createMockPrisma>;
const beginAuthorizationBarrier = vi.fn().mockResolvedValue(undefined);

function validRequest() {
    (validationResult as any).mockReturnValue({ isEmpty: () => true, array: () => [] });
}

async function useRealRequestValidation(): Promise<void> {
    const actual = await vi.importActual<typeof import('express-validator')>('express-validator');
    (validationResult as any).mockImplementation(actual.validationResult);
}

function invalidRequest(errors: any[] = [{ msg: 'Invalid', path: 'name' }]) {
    (validationResult as any).mockReturnValue({ isEmpty: () => false, array: () => errors });
}

function lockedActorRecord(
    actor = createMockUser(),
    facilityIds: string[] = ['facility-1'],
) {
    return buildUser({
        id: actor.id,
        email: actor.email,
        name: actor.name,
        username: actor.email,
        companyId: actor.companyId,
        role: actor.role,
        rankId: actor.rankId,
        rank: actor.rank,
        status: 'APPROVED',
        passwordHash: 'hashed-password',
        invitedById: null,
        emailVerified: true,
        createdAt: new Date('2026-07-01T00:00:00.000Z'),
        isActive: true,
        deletedAt: null,
        facilityAssignments: facilityIds.map((facilityId) => ({ facilityId })),
        partAssignments: [],
    });
}

function mockLockedTargetsFor(actor: any, targets: any[], facilityIds?: string[]) {
    mockPrisma.user.findMany.mockResolvedValue([
        lockedActorRecord(actor, facilityIds),
        ...targets,
    ]);
}

function mockLockedTargets(...targets: any[]) {
    mockLockedTargetsFor(createMockUser(), targets);
}

function mockLockedTargetsWithAdminGuard(actor: any, targets: any[]) {
    const lockedRows = [lockedActorRecord(actor), ...targets];
    mockPrisma.user.findMany
        .mockResolvedValueOnce(lockedRows)
        .mockResolvedValueOnce(lockedRows)
        .mockResolvedValue(targets);
}

function createRankManager(overrides: Record<string, unknown> = {}) {
    return createMockUser({
        id: 'manager-1',
        role: 'MANAGER' as any,
        rankId: 'rank-manager',
        rank: {
            id: 'rank-manager',
            name: 'Maintenance Manager',
            level: 1,
            canApprove: true,
            department: 'TECHNICAL' as any,
            permissions: [],
            canManagePersonnel: true,
            maxManageableLevel: 10,
            canAssignPermissions: false,
            canCreateRanks: false,
        },
        ...overrides,
    });
}

beforeEach(() => {
    vi.clearAllMocks();
    mockPrisma = createMockPrisma();
    mockPrisma.user.updateMany.mockResolvedValue({ count: 1 });
    mockPrisma.user.findMany.mockResolvedValue([lockedActorRecord()]);
    mockPrisma.company.findUnique.mockResolvedValue({
        plan: 'basic',
        maxUsers: 30,
        maxFacilities: 10,
    } as any);
    mockPrisma.user.count.mockResolvedValue(0);
    (mockPrisma as any).activityLog = { create: vi.fn().mockResolvedValue({}) };
    (mockPrisma as any).deviceSession = { updateMany: vi.fn().mockResolvedValue({ count: 0 }) };
    (getTenantPrisma as any).mockReturnValue(mockPrisma);
    (runUserAuthorizationMutation as any).mockImplementation(
        async (db: ReturnType<typeof createMockPrisma>, _companyId: string, _userId: string, mutation: any) => {
            const result = await db.$transaction((tx: any) => mutation(tx, beginAuthorizationBarrier));
            return result.value;
        },
    );
    validRequest();
});

// =====================================================================
// GET / - List all personnel
// =====================================================================
describe('GET / - list personnel', () => {
    const handler = getRouteHandler(router, 'get', '/');

    it('should return all personnel successfully', async () => {
        const personnelList = [
            buildPersonnel({ id: 'p1', name: 'Alice' }),
            buildPersonnel({ id: 'p2', name: 'Bob' }),
        ];
        mockPrisma.user.findMany.mockResolvedValue(personnelList);

        const req = createMockReq({ user: createMockUser() });
        const res = createMockRes();

        await handler(req, res);

        expect(res.statusCode).toBe(200);
        expect(res.body.success).toBe(true);
        expect(disconnectPersonnelSockets).not.toHaveBeenCalled();
        expect(res.body.data).toEqual(personnelList);
        expect(mockPrisma.user.findMany).toHaveBeenCalledTimes(1);
    });

    it('should return empty array when no personnel exist', async () => {
        mockPrisma.user.findMany.mockResolvedValue([]);

        const req = createMockReq({ user: createMockUser() });
        const res = createMockRes();

        await handler(req, res);

        expect(res.statusCode).toBe(200);
        expect(res.body.data).toEqual([]);
    });

    it('should return 500 when database throws', async () => {
        mockPrisma.user.findMany.mockRejectedValue(new Error('DB connection error'));

        const req = createMockReq({ user: createMockUser() });
        const res = createMockRes();

        await handler(req, res);

        expect(res.statusCode).toBe(500);
        expect(res.body.success).toBe(false);
        expect(res.body.error).toEqual({
            code: 'PERSONNEL_FETCH_FAILED',
            message: 'Failed to fetch personnel',
        });
    });

    it('should exclude tenant SUPER_ADMIN accounts without hiding peer roles', async () => {
        const peerAdmin = buildUser({ id: 'admin-2', role: 'ADMIN', status: 'APPROVED' });
        mockPrisma.user.findMany.mockResolvedValue([peerAdmin]);

        const req = createMockReq({ user: createMockUser() });
        const res = createMockRes();

        await handler(req, res);

        const callArgs = mockPrisma.user.findMany.mock.calls[0][0];
        expect(callArgs.where.role).toEqual({ not: 'SUPER_ADMIN' });
        expect(res.body.data).toEqual([peerAdmin]);
    });

    it('fails closed for a rank-less non-admin instead of exposing peer ADMIN rows', async () => {
        const req = createMockReq({
            user: createMockUser({ role: 'MANAGER' as any, rank: null }),
        });
        const res = createMockRes();

        await handler(req, res);

        expect(res.statusCode).toBe(403);
        expect(res.body.error.code).toBe('PERSONNEL_RANK_FORBIDDEN');
        expect(mockPrisma.user.findMany).not.toHaveBeenCalled();
    });

    it('constrains a rank manager list to targets wholly inside the actor facility scope', async () => {
        const actor = createRankManager();
        mockPrisma.facilityAssignment.findMany.mockResolvedValue([
            { facilityId: 'facility-1' },
            { facilityId: 'facility-2' },
        ]);
        mockPrisma.user.findMany.mockResolvedValue([]);

        const req = createMockReq({ user: actor });
        const res = createMockRes();
        await handler(req, res);

        expect(res.statusCode).toBe(200);
        expect(mockPrisma.user.findMany).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({
                facilityAssignments: {
                    some: { facilityId: { in: ['facility-1', 'facility-2'] } },
                    none: { facilityId: { notIn: ['facility-1', 'facility-2'] } },
                },
            }),
        }));
    });

    it('redacts tenant security metadata from rank-manager personnel rows', async () => {
        const actor = createRankManager();
        const visibleTarget = buildPersonnel({
            id: 'tech-visible',
            role: 'TECHNICIAN',
            email: 'tech@example.com',
            username: 'tech',
            status: 'APPROVED',
            isActive: true,
            emailVerified: true,
            facilityAssignments: [{ facilityId: 'facility-1', facility: { id: 'facility-1', name: 'Workshop' } }],
            partAssignments: [{ partId: 'part-1', part: { id: 'part-1', name: 'Pump' } }],
        });
        mockPrisma.facilityAssignment.findMany.mockResolvedValue([{ facilityId: 'facility-1' }]);
        mockPrisma.user.findMany.mockResolvedValue([visibleTarget]);

        const req = createMockReq({ user: actor });
        const res = createMockRes();
        await handler(req, res);

        expect(res.statusCode).toBe(200);
        expect(res.body.data).toEqual([expect.objectContaining({
            id: 'tech-visible',
            name: visibleTarget.name,
            rankId: visibleTarget.rankId,
        })]);
        expect(res.body.data[0]).not.toHaveProperty('email');
        expect(res.body.data[0]).not.toHaveProperty('role');
        expect(res.body.data[0]).not.toHaveProperty('status');
        expect(res.body.data[0]).not.toHaveProperty('isActive');
        expect(res.body.data[0]).not.toHaveProperty('emailVerified');
    });

    it('returns no personnel for a rank manager whose only assignments are inactive or deleted', async () => {
        const actor = createRankManager();
        // The centralized scope resolver excludes inactive and soft-deleted
        // facilities before returning assignment IDs.
        mockPrisma.facilityAssignment.findMany.mockResolvedValue([]);

        const req = createMockReq({ user: actor });
        const res = createMockRes();
        await handler(req, res);

        expect(res.statusCode).toBe(200);
        expect(res.body.data).toEqual([]);
        expect(mockPrisma.facilityAssignment.findMany).toHaveBeenCalledWith({
            where: {
                userId: actor.id,
                facility: { deletedAt: null, isActive: true },
            },
            select: { facilityId: true },
        });
        expect(mockPrisma.user.findMany).not.toHaveBeenCalled();
    });
});

// =====================================================================
// GET /:id - Get single personnel detail
// =====================================================================
describe('GET /:id - get personnel detail', () => {
    const handler = getRouteHandler(router, 'get', '/:id');

    it('should return personnel details when found', async () => {
        const personnel = buildPersonnel({
            id: 'p1',
            name: 'Alice',
            facilityAssignments: [],
            partAssignments: [],
            maintenanceRecords: []});
        mockPrisma.user.findFirst.mockResolvedValue(personnel);

        const req = createMockReq({ user: createMockUser(), params: { id: 'p1' } });
        const res = createMockRes();

        await handler(req, res);

        expect(res.statusCode).toBe(200);
        expect(res.body.success).toBe(true);
        expect(res.body.data).toEqual(personnel);
    });

    it('should return 404 when personnel not found', async () => {
        mockPrisma.user.findFirst.mockResolvedValue(null);

        const req = createMockReq({ user: createMockUser(), params: { id: 'non-existent' } });
        const res = createMockRes();

        await handler(req, res);

        expect(res.statusCode).toBe(404);
        expect(res.body.error.code).toBe('PERSONNEL_NOT_FOUND');
        expect(res.body.error.message).toBe('Personnel not found');
    });

    it('should return 500 when database throws', async () => {
        mockPrisma.user.findFirst.mockRejectedValue(new Error('DB error'));

        const req = createMockReq({ user: createMockUser(), params: { id: 'p1' } });
        const res = createMockRes();

        await handler(req, res);

        expect(res.statusCode).toBe(500);
        expect(res.body.error.code).toBe('PERSONNEL_FETCH_FAILED');
        expect(res.body.error.message).toBe('Failed to fetch personnel');
    });

    it('should exclude a SUPER_ADMIN target without hardcoding TECHNICIAN', async () => {
        mockPrisma.user.findFirst.mockResolvedValue(null);

        const req = createMockReq({ user: createMockUser(), params: { id: 'p1' } });
        const res = createMockRes();

        await handler(req, res);

        const callArgs = mockPrisma.user.findFirst.mock.calls[0][0];
        expect(callArgs.where.role).toEqual({ not: 'SUPER_ADMIN' });
        expect(callArgs.where.id).toBe('p1');
    });

    it('allows an ADMIN to view a peer ADMIN personnel account', async () => {
        const peerAdmin = buildUser({ id: 'admin-2', role: 'ADMIN', status: 'APPROVED' });
        mockPrisma.user.findFirst.mockResolvedValue(peerAdmin);

        const req = createMockReq({
            user: createMockUser({ id: 'admin-1', role: 'ADMIN' as any }),
            params: { id: 'admin-2' }});
        const res = createMockRes();

        await handler(req, res);

        expect(res.statusCode).toBe(200);
        expect(res.body.data.role).toBe('ADMIN');
    });

    it('does not expose a peer ADMIN detail to a rank manager', async () => {
        const peerAdmin = buildUser({ id: 'admin-2', role: 'ADMIN', status: 'APPROVED', rank: null });
        mockPrisma.user.findFirst.mockResolvedValue(peerAdmin);
        const req = createMockReq({
            user: createMockUser({
                role: 'MANAGER' as any,
                rank: {
                    id: 'rank-manager',
                    name: 'Manager',
                    level: 1,
                    canApprove: false,
                    department: 'TECHNICAL' as any,
                    permissions: [],
                    canManagePersonnel: true,
                    maxManageableLevel: 10,
                    canAssignPermissions: false,
                    canCreateRanks: false,
                },
            }),
            params: { id: 'admin-2' },
        });
        const res = createMockRes();

        await handler(req, res);

        expect(res.statusCode).toBe(403);
        expect(res.body.error.code).toBe('PERSONNEL_RANK_FORBIDDEN');
    });

    it('denies rank-manager detail access when any target facility is outside scope', async () => {
        const actor = createRankManager();
        const target = buildPersonnel({
            id: 'tech-foreign',
            rank: { id: 'rank-tech', level: 5 },
            facilityAssignments: [
                { facilityId: 'facility-1', facility: { id: 'facility-1' } },
                { facilityId: 'facility-foreign', facility: { id: 'facility-foreign' } },
            ],
        });
        mockPrisma.user.findFirst.mockResolvedValue(target);
        mockPrisma.facilityAssignment.findMany.mockResolvedValue([{ facilityId: 'facility-1' }]);

        const req = createMockReq({ user: actor, params: { id: target.id } });
        const res = createMockRes();
        await handler(req, res);

        expect(res.statusCode).toBe(403);
        expect(res.body.error.code).toBe('PERSONNEL_FACILITY_SCOPE_FORBIDDEN');
    });

    it('returns only maintenance records inside the rank manager current facility scope', async () => {
        const actor = createRankManager();
        const target = buildPersonnel({
            id: 'tech-scoped',
            rank: { id: 'rank-tech', level: 5 },
            facilityAssignments: [
                { facilityId: 'facility-b', facility: { id: 'facility-b' } },
            ],
        });
        const historicalRecords = [
            {
                id: 'maintenance-a',
                workDescription: 'Historical work in inaccessible Facility A',
                facilityId: 'facility-a',
                part: { id: 'part-a', name: 'Part A' },
            },
            {
                id: 'maintenance-b',
                workDescription: 'Visible work in Facility B',
                facilityId: 'facility-b',
                part: { id: 'part-b', name: 'Part B' },
            },
        ];
        mockPrisma.facilityAssignment.findMany.mockResolvedValue([
            { facilityId: 'facility-b' },
        ]);
        mockPrisma.user.findFirst.mockImplementation(async (args: any) => {
            const allowedFacilityIds = args.select.maintenanceRecords.where
                .part.system.facilityId.in as string[];
            return {
                ...target,
                maintenanceRecords: historicalRecords
                    .filter((record) => allowedFacilityIds.includes(record.facilityId))
                    .map(({ facilityId: _facilityId, ...record }) => record),
            };
        });

        const req = createMockReq({ user: actor, params: { id: target.id } });
        const res = createMockRes();
        await handler(req, res);

        expect(res.statusCode).toBe(200);
        expect(mockPrisma.user.findFirst).toHaveBeenCalledWith(expect.objectContaining({
            select: expect.objectContaining({
                maintenanceRecords: expect.objectContaining({
                    where: {
                        part: {
                            system: {
                                facilityId: { in: ['facility-b'] },
                            },
                        },
                    },
                }),
            }),
        }));
        expect(res.body.data.maintenanceRecords.map((record: any) => record.id)).toEqual([
            'maintenance-b',
        ]);
    });

    it('preserves unfiltered maintenance history for a tenant ADMIN', async () => {
        const target = buildPersonnel({
            id: 'tech-admin-visible',
            maintenanceRecords: [
                { id: 'maintenance-a', part: { id: 'part-a', name: 'Part A' } },
                { id: 'maintenance-b', part: { id: 'part-b', name: 'Part B' } },
            ],
        });
        mockPrisma.user.findFirst.mockResolvedValue(target);

        const req = createMockReq({
            user: createMockUser({ role: 'ADMIN' as any }),
            params: { id: target.id },
        });
        const res = createMockRes();
        await handler(req, res);

        const detailQuery = mockPrisma.user.findFirst.mock.calls[0][0];
        expect(detailQuery.select.maintenanceRecords.where).toBeUndefined();
        expect(res.body.data.maintenanceRecords).toHaveLength(2);
        expect(mockPrisma.facilityAssignment.findMany).not.toHaveBeenCalled();
    });
});

// =====================================================================
// POST / - Create personnel
// =====================================================================
describe('POST / - create personnel', () => {
    const handler = getRouteHandler(router, 'post', '/');

    it('should create personnel successfully with minimal fields', async () => {
        const newUser = buildPersonnel({ id: 'new-1', name: 'Jane Doe', email: 'jane@test.com', username: 'john.doe', rankId: null });
        mockPrisma.user.findFirst.mockResolvedValue(null); // no existing email
        mockPrisma.$transaction.mockImplementation(async (fn: any) => {
            const txMock = { ...mockPrisma };
            txMock.user = { ...mockPrisma.user, create: vi.fn().mockResolvedValue(newUser) };
            return fn(txMock);
        });

        const req = createMockReq({
            user: createMockUser(),
            body: { name: 'Jane Doe', email: 'jane@test.com' }});
        const res = createMockRes();

        await handler(req, res);

        expect(res.statusCode).toBe(201);
        expect(res.body.success).toBe(true);
        expect(res.body.data.name).toBe('Jane Doe');
    });

    it('re-checks the user quota under the company lock before a fresh create', async () => {
        mockPrisma.user.findFirst.mockResolvedValue(null);
        mockPrisma.user.count.mockResolvedValue(30);
        const req = createMockReq({
            user: createMockUser(),
            body: { name: 'Jane Doe', email: 'jane@test.com' },
        });
        const res = createMockRes();

        await handler(req, res);

        expect(res.statusCode).toBe(403);
        expect(res.body.error).toEqual({
            code: 'USER_LIMIT_REACHED',
            message: 'User limit reached (30). Please upgrade your plan.',
        });
        expect(mockPrisma.user.count).toHaveBeenCalledWith({
            where: {
                companyId: 'company-1',
                isActive: true,
                deletedAt: null,
            },
        });
        expect(mockPrisma.user.create).not.toHaveBeenCalled();
    });

    it('should return 400 when validation fails', async () => {
        invalidRequest([{ msg: 'name too short', path: 'name' }]);

        const req = createMockReq({
            user: createMockUser(),
            body: { name: 'J', email: 'bad' }});
        const res = createMockRes();

        await handler(req, res);

        expect(res.statusCode).toBe(400);
        expect(res.body.success).toBe(false);
        expect(res.body.error.code).toBe('VALIDATION_ERROR');
    });

    it('returns the standard 400 contract for invalid facility/part UUID elements', async () => {
        invalidRequest([
            { msg: 'Invalid value', path: 'facilityIds[0]', value: 'not-a-uuid' },
            { msg: 'Invalid value', path: 'partIds[0]', value: 'still-not-a-uuid' },
        ]);

        const req = createMockReq({
            user: createMockUser(),
            body: {
                name: 'Jane',
                email: 'jane@test.com',
                facilityIds: ['not-a-uuid'],
                partIds: ['still-not-a-uuid'],
            },
        });
        const res = createMockRes();

        await handler(req, res);

        expect(res.statusCode).toBe(400);
        expect(res.body.error).toEqual({
            code: 'VALIDATION_ERROR',
            message: 'Validation failed',
        });
        expect(res.body.details).toEqual(expect.arrayContaining([
            expect.objectContaining({ path: 'facilityIds[0]' }),
            expect.objectContaining({ path: 'partIds[0]' }),
        ]));
        expect(mockPrisma.user.findFirst).not.toHaveBeenCalled();
    });

    it('should return 400 (generic, anti-enumeration) when email already in use', async () => {
        mockPrisma.user.findFirst.mockResolvedValue(buildUser({ email: 'existing@test.com' }));

        const req = createMockReq({
            user: createMockUser(),
            body: { name: 'Jane', email: 'existing@test.com' }});
        const res = createMockRes();

        await handler(req, res);

        // V7.2: duplicate email returns the SAME generic 400 'Validation failed'
        // as a syntactically-invalid email, so a tenant member cannot enumerate
        // which emails already belong to the company.
        expect(res.statusCode).toBe(400);
        expect(res.body.error.code).toBe('VALIDATION_ERROR');
    });

    it('should return 400 when invalid rank is provided', async () => {
        // First call: check email uniqueness -> null (no dup)
        // Second call: check rank -> null (not found)
        mockPrisma.user.findFirst.mockResolvedValue(null);
        mockPrisma.rank.findFirst.mockResolvedValue(null);

        const req = createMockReq({
            user: createMockUser(),
            body: { name: 'Jane', email: 'jane@test.com', rankId: 'bad-rank' }});
        const res = createMockRes();

        await handler(req, res);

        expect(res.statusCode).toBe(400);
        expect(res.body.error.code).toBe('INVALID_RANK');
    });

    it('should return 400 when invalid facility assignments provided', async () => {
        mockPrisma.user.findFirst.mockResolvedValue(null);
        mockPrisma.facility.count.mockResolvedValue(1); // only 1 found but 2 requested

        const req = createMockReq({
            user: createMockUser(),
            body: { name: 'Jane', email: 'jane@test.com', facilityIds: ['f1', 'f2'] }});
        const res = createMockRes();

        await handler(req, res);

        expect(res.statusCode).toBe(400);
        expect(res.body.error.code).toBe('INVALID_FACILITY_ASSIGNMENT');
    });

    it('should return 400 when invalid part assignments provided', async () => {
        mockPrisma.user.findFirst.mockResolvedValue(null);
        mockPrisma.part.count.mockResolvedValue(0); // none found

        const req = createMockReq({
            user: createMockUser(),
            body: { name: 'Jane', email: 'jane@test.com', partIds: ['p1'] }});
        const res = createMockRes();

        await handler(req, res);

        expect(res.statusCode).toBe(400);
        expect(res.body.error.code).toBe('INVALID_PART_ASSIGNMENT');
    });

    it('should create facility and part assignments in transaction', async () => {
        const newUser = buildPersonnel({ id: 'new-1', name: 'Jane', email: 'jane@test.com', username: 'jane.doe', rankId: null });
        mockPrisma.user.findFirst.mockResolvedValue(null);
        mockPrisma.facility.findMany.mockResolvedValue([{ id: 'f1' }, { id: 'f2' }]);
        mockPrisma.part.findMany.mockResolvedValue([
            {
                id: 'p1',
                systemId: 'system-1',
                system: {
                    id: 'system-1',
                    companyId: 'company-1',
                    facilityId: 'f1',
                    deletedAt: null,
                },
            },
        ]);

        const txCreateMany = vi.fn().mockResolvedValue({ count: 2 });
        const txPartCreateMany = vi.fn().mockResolvedValue({ count: 1 });

        mockPrisma.$transaction.mockImplementation(async (fn: any) => {
            const txMock: any = {
                $queryRaw: vi.fn().mockResolvedValue([]),
                user: {
                    findMany: vi.fn().mockResolvedValue([lockedActorRecord()]),
                    count: vi.fn().mockResolvedValue(0),
                    create: vi.fn().mockResolvedValue(newUser),
                },
                company: {
                    findUnique: vi.fn().mockResolvedValue({
                        plan: 'basic',
                        maxUsers: 30,
                        maxFacilities: 10,
                    }),
                },
                facility: { findMany: mockPrisma.facility.findMany },
                part: { findMany: mockPrisma.part.findMany },
                facilityAssignment: { createMany: txCreateMany },
                partAssignment: { createMany: txPartCreateMany },
                activityLog: { create: vi.fn().mockResolvedValue({}) }};
            return fn(txMock);
        });

        const req = createMockReq({
            user: createMockUser(),
            body: { name: 'Jane', email: 'jane@test.com', facilityIds: ['f1', 'f2'], partIds: ['p1'] }});
        const res = createMockRes();

        await handler(req, res);

        expect(res.statusCode).toBe(201);
        expect(txCreateMany).toHaveBeenCalledTimes(1);
        expect(txPartCreateMany).toHaveBeenCalledTimes(1);
    });

    it('should return 500 when transaction fails', async () => {
        mockPrisma.user.findFirst.mockResolvedValue(null);
        mockPrisma.$transaction.mockRejectedValue(new Error('Transaction error'));

        const req = createMockReq({
            user: createMockUser(),
            body: { name: 'Jane', email: 'jane@test.com' }});
        const res = createMockRes();

        await handler(req, res);

        expect(res.statusCode).toBe(500);
        expect(res.body.error.code).toBe('PERSONNEL_CREATE_FAILED');
    });

    it('rejects an explicit invalid role instead of silently creating a technician', async () => {
        mockPrisma.user.findFirst.mockResolvedValue(null);

        const req = createMockReq({
            user: createMockUser({ role: 'ADMIN' as any }),
            body: { name: 'Jane', email: 'jane@test.com', role: 'OWNER' }});
        const res = createMockRes();

        await handler(req, res);

        expect(res.statusCode).toBe(400);
        expect(res.body.error).toEqual({
            code: 'INVALID_ROLE',
            message: 'Invalid tenant role',
        });
        expect(mockPrisma.user.create).not.toHaveBeenCalled();
    });

    it('rejects SUPER_ADMIN as an explicit tenant role', async () => {
        const req = createMockReq({
            user: createMockUser({ role: 'ADMIN' as any }),
            body: { name: 'Jane', email: 'jane@test.com', role: 'SUPER_ADMIN' }});
        const res = createMockRes();

        await handler(req, res);

        expect(res.statusCode).toBe(403);
        expect(res.body.error.code).toBe('TENANT_SUPER_ADMIN_FORBIDDEN');
        expect(mockPrisma.user.create).not.toHaveBeenCalled();
    });

    it('restores a soft-deleted account through the tenant client and audits it', async () => {
        const deletedUser = buildPersonnel({
            id: 'deleted-1',
            email: 'jane@test.com',
            deletedAt: new Date('2026-01-01T00:00:00.000Z'),
            isActive: false,
            status: 'APPROVED',
        });
        mockPrisma.user.findFirst.mockResolvedValue(deletedUser);
        mockLockedTargets(deletedUser);
        mockPrisma.user.updateMany.mockResolvedValue({ count: 1 });

        const req = createMockReq({
            user: createMockUser({ role: 'ADMIN' as any }),
            body: { name: 'Jane', email: 'jane@test.com', role: 'TECHNICIAN' }});
        const res = createMockRes();

        await handler(req, res);

        expect(res.statusCode).toBe(201);
        expect(mockPrisma.user.updateMany).toHaveBeenCalledWith({
            where: expect.objectContaining({
                id: 'deleted-1',
                updatedAt: expect.any(Date),
                deletedAt: expect.any(Date),
            }),
            data: expect.objectContaining({ deletedAt: null, isActive: true }),
        });
        expect(mockPrisma.facilityAssignment.deleteMany).toHaveBeenCalledWith({
            where: { userId: 'deleted-1' },
        });
        expect(mockPrisma.refreshToken.updateMany).toHaveBeenCalled();
        expect((mockPrisma as any).deviceSession.updateMany).toHaveBeenCalled();
        expect((mockPrisma as any).activityLog.create).toHaveBeenCalledTimes(1);
    });

    it('does not restore and reinvite a deleted account when the active-user quota is full', async () => {
        const deletedUser = buildPersonnel({
            id: 'deleted-at-limit',
            email: 'restore@test.com',
            deletedAt: new Date('2026-01-01T00:00:00.000Z'),
            isActive: false,
            status: 'APPROVED',
        });
        mockPrisma.user.findFirst.mockResolvedValue(deletedUser);
        mockLockedTargets(deletedUser);
        mockPrisma.user.count.mockResolvedValue(30);
        const req = createMockReq({
            user: createMockUser({ role: 'ADMIN' as any }),
            body: { name: 'Restored User', email: 'restore@test.com', role: 'TECHNICIAN' },
        });
        const res = createMockRes();

        await handler(req, res);

        expect(res.statusCode).toBe(403);
        expect(res.body.error.code).toBe('USER_LIMIT_REACHED');
        expect(mockPrisma.user.updateMany).not.toHaveBeenCalled();
        expect(mockPrisma.facilityAssignment.deleteMany).not.toHaveBeenCalled();
        expect(mockPrisma.refreshToken.updateMany).not.toHaveBeenCalled();
    });
});

// =====================================================================
// PUT /:id - Update personnel
// =====================================================================
describe('PUT /:id - update personnel', () => {
    const handler = getRouteHandler(router, 'put', '/:id');
    const stack = getRouteStack(router, 'put', '/:id');

    it('should update personnel name successfully', async () => {
        const existing = buildPersonnel({ id: 'p1' });
        mockPrisma.user.findFirst
            .mockResolvedValueOnce(existing) // existence check
            .mockResolvedValueOnce({ ...existing, name: 'Updated Name' }); // refetch after update
        mockLockedTargetsWithAdminGuard(createMockUser(), [existing]);
        mockPrisma.user.updateMany.mockResolvedValue({ count: 1 });

        const req = createMockReq({
            user: createMockUser(),
            params: { id: 'p1' },
            body: { name: 'Updated Name' }});
        const res = createMockRes();

        await handler(req, res);

        expect(res.statusCode).toBe(200);
        expect(res.body.success).toBe(true);
        expect(beginAuthorizationBarrier).not.toHaveBeenCalled();
    });

    it('should return 404 when personnel not found', async () => {
        mockPrisma.user.findFirst.mockResolvedValue(null);

        const req = createMockReq({
            user: createMockUser(),
            params: { id: 'non-existent' },
            body: { name: 'Updated' }});
        const res = createMockRes();

        await handler(req, res);

        expect(res.statusCode).toBe(404);
        expect(res.body.error.code).toBe('PERSONNEL_NOT_FOUND');
    });

    it('should return 400 when validation fails', async () => {
        invalidRequest([{ msg: 'name too long', path: 'name' }]);

        const req = createMockReq({
            user: createMockUser(),
            params: { id: 'p1' },
            body: { name: 'x'.repeat(200) }});
        const res = createMockRes();

        await handler(req, res);

        expect(res.statusCode).toBe(400);
        expect(res.body.error.code).toBe('VALIDATION_ERROR');
    });

    it('stops a malformed facility assignment in the real validator stack before the barrier wrapper', async () => {
        await useRealRequestValidation();
        const req = createMockReq({
            user: createMockUser(),
            params: { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' },
            body: { facilityIds: ['not-a-uuid'] },
        });
        const res = createMockRes();

        await runRouteStack(stack, req, res);

        expect(res.statusCode).toBe(400);
        expect(res.body.error.code).toBe('VALIDATION_ERROR');
        expect(runUserAuthorizationMutation).not.toHaveBeenCalled();
        expect(mockPrisma.user.findFirst).not.toHaveBeenCalled();
    });

    it('should replace facility assignments when facilityIds provided', async () => {
        const targetId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
        const facilityIds = [
            '44444444-4444-4444-8444-444444444444',
            '55555555-5555-4555-8555-555555555555',
        ];
        const existing = buildPersonnel({ id: targetId });
        mockPrisma.user.findFirst
            .mockResolvedValueOnce(existing)
            .mockResolvedValueOnce({ ...existing, facilityAssignments: [] });

        const txDeleteMany = vi.fn().mockResolvedValue({ count: 1 });
        const txCreateMany = vi.fn().mockResolvedValue({ count: 2 });
        const txUserUpdateMany = vi.fn().mockResolvedValue({ count: 1 });
        const txRefreshTokenUpdateMany = vi.fn().mockResolvedValue({ count: 1 });
        const txDeviceSessionUpdateMany = vi.fn().mockResolvedValue({ count: 1 });
        const txActivityLogCreate = vi.fn().mockResolvedValue({});

        mockPrisma.$transaction.mockImplementation(async (fn: any) => {
            const txMock: any = {
                $queryRaw: vi.fn().mockResolvedValue([]),
                user: {
                    findMany: vi.fn().mockResolvedValue([lockedActorRecord(), existing]),
                    updateMany: txUserUpdateMany,
                },
                facility: { findMany: vi.fn().mockResolvedValue(facilityIds.map((id) => ({ id }))) },
                part: { findMany: vi.fn().mockResolvedValue([]) },
                facilityAssignment: { deleteMany: txDeleteMany, createMany: txCreateMany },
                partAssignment: { deleteMany: vi.fn(), createMany: vi.fn() },
                refreshToken: { updateMany: txRefreshTokenUpdateMany },
                deviceSession: { updateMany: txDeviceSessionUpdateMany },
                activityLog: { create: txActivityLogCreate }};
            return fn(txMock);
        });

        const req = createMockReq({
            user: createMockUser(),
            params: { id: targetId },
            body: { facilityIds }});
        const res = createMockRes();

        await handler(req, res);

        expect(res.statusCode).toBe(200);
        expect(txDeleteMany).toHaveBeenCalledWith({ where: { userId: targetId } });
        expect(txCreateMany).toHaveBeenCalledTimes(1);
        expect(disconnectPersonnelSockets).toHaveBeenCalledWith(
            expect.any(String),
            [targetId],
            'authorization-changed',
        );
        expect(txRefreshTokenUpdateMany).toHaveBeenCalledWith({
            where: { userId: { in: [targetId] }, revokedAt: null },
            data: { revokedAt: expect.any(Date) },
        });
        expect(txDeviceSessionUpdateMany).toHaveBeenCalledWith({
            where: { userId: { in: [targetId] }, isActive: true },
            data: { isActive: false },
        });
        expect(txRefreshTokenUpdateMany.mock.invocationCallOrder[0]).toBeLessThan(
            txActivityLogCreate.mock.invocationCallOrder[0],
        );
        expect(txDeviceSessionUpdateMany.mock.invocationCallOrder[0]).toBeLessThan(
            txActivityLogCreate.mock.invocationCallOrder[0],
        );
        expect(beginAuthorizationBarrier.mock.invocationCallOrder[0]).toBeLessThan(
            txUserUpdateMany.mock.invocationCallOrder[0],
        );
    });

    it('should replace part assignments when partIds provided', async () => {
        const targetId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
        const facilityId = '44444444-4444-4444-8444-444444444444';
        const partId = '66666666-6666-4666-8666-666666666666';
        const systemId = '77777777-7777-4777-8777-777777777777';
        const existing = buildPersonnel({
            id: targetId,
            facilityAssignments: [{ facilityId }],
        });
        mockPrisma.user.findFirst
            .mockResolvedValueOnce(existing)
            .mockResolvedValueOnce({ ...existing, partAssignments: [] });

        const txPartDeleteMany = vi.fn().mockResolvedValue({ count: 1 });
        const txPartCreateMany = vi.fn().mockResolvedValue({ count: 1 });
        const txUserUpdateMany = vi.fn().mockResolvedValue({ count: 1 });
        const txRefreshTokenUpdateMany = vi.fn().mockResolvedValue({ count: 1 });
        const txDeviceSessionUpdateMany = vi.fn().mockResolvedValue({ count: 1 });
        const txActivityLogCreate = vi.fn().mockResolvedValue({});

        mockPrisma.$transaction.mockImplementation(async (fn: any) => {
            const txMock: any = {
                $queryRaw: vi.fn().mockResolvedValue([]),
                user: {
                    findMany: vi.fn().mockResolvedValue([lockedActorRecord(), existing]),
                    updateMany: txUserUpdateMany,
                },
                facility: { findMany: vi.fn().mockResolvedValue([{ id: facilityId }]) },
                part: {
                    findMany: vi.fn().mockResolvedValue([
                        {
                            id: partId,
                            systemId,
                            system: {
                                id: systemId,
                                companyId: 'company-1',
                                facilityId,
                                deletedAt: null,
                            },
                        },
                    ]),
                },
                facilityAssignment: { deleteMany: vi.fn(), createMany: vi.fn() },
                partAssignment: { deleteMany: txPartDeleteMany, createMany: txPartCreateMany },
                refreshToken: { updateMany: txRefreshTokenUpdateMany },
                deviceSession: { updateMany: txDeviceSessionUpdateMany },
                activityLog: { create: txActivityLogCreate }};
            return fn(txMock);
        });

        const req = createMockReq({
            user: createMockUser(),
            params: { id: targetId },
            body: { partIds: [partId] }});
        const res = createMockRes();

        await handler(req, res);

        expect(res.statusCode).toBe(200);
        expect(txPartDeleteMany).toHaveBeenCalledWith({ where: { userId: targetId } });
        expect(txPartCreateMany).toHaveBeenCalledTimes(1);
        expect(txRefreshTokenUpdateMany).toHaveBeenCalledWith({
            where: { userId: { in: [targetId] }, revokedAt: null },
            data: { revokedAt: expect.any(Date) },
        });
        expect(txDeviceSessionUpdateMany).toHaveBeenCalledWith({
            where: { userId: { in: [targetId] }, isActive: true },
            data: { isActive: false },
        });
        expect(txRefreshTokenUpdateMany.mock.invocationCallOrder[0]).toBeLessThan(
            txActivityLogCreate.mock.invocationCallOrder[0],
        );
        expect(txDeviceSessionUpdateMany.mock.invocationCallOrder[0]).toBeLessThan(
            txActivityLogCreate.mock.invocationCallOrder[0],
        );
        expect(beginAuthorizationBarrier.mock.invocationCallOrder[0]).toBeLessThan(
            txUserUpdateMany.mock.invocationCallOrder[0],
        );
    });

    it.each([
        [
            'AUTHORIZATION_BARRIER_PREPARATION_FAILED',
            'The access change could not be safely started',
            false,
        ],
        [
            'AUTHORIZATION_BARRIER_FINALIZATION_FAILED',
            'The access change committed but authorization remains blocked',
            true,
        ],
        [
            'AUTHORIZATION_MUTATION_OUTCOME_UNRESOLVED',
            'The access change outcome is uncertain and authorization remains blocked',
            true,
        ],
        [
            'AUTHORIZATION_BARRIER_RECONCILIATION_FAILED',
            'The access change outcome was read but authorization remains blocked',
            true,
        ],
    ])('returns the phase-faithful typed %s failure as exact canonical 503', async (code, message, writesReachedCommitBoundary) => {
        const targetId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
        const facilityId = '44444444-4444-4444-8444-444444444444';
        const actor = createMockUser();
        const existing = buildPersonnel({ id: targetId });
        mockPrisma.user.findFirst.mockResolvedValueOnce(existing);
        mockLockedTargetsFor(actor, [existing]);
        mockPrisma.facility.findMany.mockResolvedValue([{ id: facilityId }]);
        (runUserAuthorizationMutation as any).mockImplementationOnce(
            async (db: ReturnType<typeof createMockPrisma>, _companyId: string, _userId: string, mutation: any) => {
                await db.$transaction((tx: any) => mutation(tx, async () => {
                    if (!writesReachedCommitBoundary) {
                        throw new HttpError(503, code, message);
                    }
                }));
                throw new HttpError(503, code, message);
            },
        );
        await useRealRequestValidation();

        const req = createMockReq({
            user: actor,
            params: { id: targetId },
            body: { facilityIds: [facilityId] },
        });
        const res = createMockRes();

        await runRouteStack(stack, req, res);

        expect(res.statusCode).toBe(503);
        expect(res.body).toEqual({ error: { code, message } });
        if (writesReachedCommitBoundary) {
            expect(mockPrisma.user.updateMany).toHaveBeenCalledTimes(1);
            expect(mockPrisma.facilityAssignment.deleteMany).toHaveBeenCalledTimes(1);
            expect(mockPrisma.facilityAssignment.createMany).toHaveBeenCalledTimes(1);
            expect(mockPrisma.refreshToken.updateMany).toHaveBeenCalledTimes(1);
            expect((mockPrisma as any).deviceSession.updateMany).toHaveBeenCalledTimes(1);
            expect((mockPrisma as any).activityLog.create).toHaveBeenCalledTimes(1);
        } else {
            expect(mockPrisma.user.updateMany).not.toHaveBeenCalled();
            expect(mockPrisma.facilityAssignment.deleteMany).not.toHaveBeenCalled();
            expect(mockPrisma.refreshToken.updateMany).not.toHaveBeenCalled();
            expect((mockPrisma as any).deviceSession.updateMany).not.toHaveBeenCalled();
            expect((mockPrisma as any).activityLog.create).not.toHaveBeenCalled();
        }
        expect(disconnectPersonnelSockets).not.toHaveBeenCalled();
    });

    it('should return 500 when transaction fails during update', async () => {
        const existing = buildPersonnel({ id: 'p1' });
        mockPrisma.user.findFirst.mockResolvedValueOnce(existing);
        mockPrisma.$transaction.mockRejectedValue(new Error('Tx error'));

        const req = createMockReq({
            user: createMockUser(),
            params: { id: 'p1' },
            body: { name: 'Updated' }});
        const res = createMockRes();

        await handler(req, res);

        expect(res.statusCode).toBe(500);
        expect(res.body.error.code).toBe('PERSONNEL_UPDATE_FAILED');
    });

    it('persists an authorized canonical role change and returns the stored role', async () => {
        const existing = buildPersonnel({ id: 'p1', role: 'TECHNICIAN' });
        mockPrisma.user.findFirst
            .mockResolvedValueOnce(existing)
            .mockResolvedValueOnce({ ...existing, role: 'MANAGER' });
        const actor = createMockUser({ id: 'admin-1', role: 'ADMIN' as any });
        mockLockedTargetsWithAdminGuard(actor, [existing]);

        const req = createMockReq({
            user: actor,
            params: { id: 'p1' },
            body: { role: 'MANAGER' }});
        const res = createMockRes();

        await handler(req, res);

        expect(res.statusCode).toBe(200);
        expect(beginAuthorizationBarrier).toHaveBeenCalledTimes(1);
        expect(mockPrisma.user.updateMany).toHaveBeenCalledWith({
            where: expect.objectContaining({ id: 'p1', deletedAt: null, updatedAt: expect.any(Date) }),
            data: expect.objectContaining({ role: 'MANAGER' }),
        });
        expect(res.body.data.role).toBe('MANAGER');
        expect(disconnectPersonnelSockets).toHaveBeenCalledWith(
            expect.any(String),
            ['p1'],
            'authorization-changed',
        );
    });

    it('does not let a platform actor demote the last active tenant ADMIN', async () => {
        const target = buildUser({
            id: 'admin-2',
            role: 'ADMIN',
            status: 'APPROVED',
            isActive: true,
            deletedAt: null,
            rank: null,
        });
        mockPrisma.user.findFirst.mockResolvedValue(target);
        const actor = createMockUser({ id: 'platform-1', role: 'SUPER_ADMIN' as any });
        mockLockedTargetsWithAdminGuard(actor, [target]);
        mockPrisma.user.count.mockResolvedValue(1);

        const req = createMockReq({
            user: actor,
            params: { id: 'admin-2' },
            body: { role: 'MANAGER' }});
        const res = createMockRes();

        await handler(req, res);

        expect(res.statusCode).toBe(409);
        expect(res.body.error.code).toBe('LAST_ACTIVE_ADMIN_REQUIRED');
        expect(mockPrisma.user.updateMany).not.toHaveBeenCalled();
    });

    it('allows an ADMIN to demote a peer ADMIN when another active ADMIN remains', async () => {
        const target = buildUser({
            id: 'admin-2',
            role: 'ADMIN',
            status: 'APPROVED',
            isActive: true,
            deletedAt: null,
            rank: null,
        });
        mockPrisma.user.findFirst
            .mockResolvedValueOnce(target)
            .mockResolvedValueOnce({ ...target, role: 'MANAGER' });
        const actor = createMockUser({ id: 'admin-1', role: 'ADMIN' as any });
        mockLockedTargetsWithAdminGuard(actor, [target]);
        mockPrisma.user.count.mockResolvedValue(2);

        const req = createMockReq({
            user: actor,
            params: { id: 'admin-2' },
            body: { role: 'MANAGER' }});
        const res = createMockRes();

        await handler(req, res);

        expect(res.statusCode).toBe(200);
        expect(mockPrisma.user.updateMany).toHaveBeenCalledWith({
            where: expect.objectContaining({ id: 'admin-2', deletedAt: null, updatedAt: expect.any(Date) }),
            data: expect.objectContaining({ role: 'MANAGER' }),
        });
    });

    it('denies self activation changes', async () => {
        const existing = buildUser({ id: 'admin-1', role: 'ADMIN', rank: null });
        mockPrisma.user.findFirst.mockResolvedValue(existing);

        const req = createMockReq({
            user: createMockUser({ id: 'admin-1', role: 'ADMIN' as any }),
            params: { id: 'admin-1' },
            body: { isActive: false }});
        const res = createMockRes();

        await handler(req, res);

        expect(res.statusCode).toBe(403);
        expect(res.body.error.code).toBe('SELF_ACCOUNT_CHANGE_FORBIDDEN');
        expect(mockPrisma.user.updateMany).not.toHaveBeenCalled();
    });

    it('denies a rank manager changing canonical security on a rank-less ADMIN', async () => {
        const target = buildUser({ id: 'admin-2', role: 'ADMIN', rank: null });
        mockPrisma.user.findFirst.mockResolvedValue(target);

        const req = createMockReq({
            user: createMockUser({
                id: 'manager-1',
                role: 'MANAGER' as any,
                rank: {
                    id: 'rank-manager',
                    name: 'Maintenance Manager',
                    level: 1,
                    canApprove: true,
                    department: 'TECHNICAL' as any,
                    permissions: [],
                    canManagePersonnel: true,
                    maxManageableLevel: 10,
                    canAssignPermissions: false,
                    canCreateRanks: false,
                },
            }),
            params: { id: 'admin-2' },
            body: { isActive: false }});
        const res = createMockRes();

        await handler(req, res);

        expect(res.statusCode).toBe(403);
        expect(res.body.error.code).toBe('TENANT_SECURITY_CHANGE_FORBIDDEN');
        expect(mockPrisma.user.updateMany).not.toHaveBeenCalled();
    });

    it('reserves rankId changes for ADMIN even when the rank manager controls the target', async () => {
        const target = buildUser({
            id: 'tech-1',
            role: 'TECHNICIAN',
            rank: { id: 'rank-tech', level: 5 },
        });
        const req = createMockReq({
            user: createMockUser({
                id: 'manager-1',
                role: 'MANAGER' as any,
                rank: {
                    id: 'rank-manager',
                    name: 'Maintenance Manager',
                    level: 1,
                    canApprove: true,
                    department: 'TECHNICAL' as any,
                    permissions: [],
                    canManagePersonnel: true,
                    maxManageableLevel: 10,
                    canAssignPermissions: true,
                    canCreateRanks: false,
                },
            }),
            params: { id: 'tech-1' },
            body: { rankId: '11111111-1111-4111-8111-111111111111' },
        });
        const res = createMockRes();
        mockPrisma.user.findFirst.mockResolvedValue(target);

        await handler(req, res);

        expect(res.statusCode).toBe(403);
        expect(res.body.error.code).toBe('TENANT_SECURITY_CHANGE_FORBIDDEN');
        expect(mockPrisma.rank.findFirst).not.toHaveBeenCalled();
        expect(mockPrisma.user.updateMany).not.toHaveBeenCalled();
    });

    it('denies a rank manager updating a target assigned outside the locked facility scope', async () => {
        const actor = createRankManager();
        const target = buildPersonnel({
            id: 'tech-foreign',
            rank: { id: 'rank-tech', level: 5 },
            facilityAssignments: [{ facilityId: 'facility-foreign' }],
            partAssignments: [],
        });
        mockPrisma.user.findFirst.mockResolvedValue(target);
        mockLockedTargetsFor(actor, [target], ['facility-1']);

        const req = createMockReq({
            user: actor,
            params: { id: target.id },
            body: { name: 'Blocked Rename' },
        });
        const res = createMockRes();
        await handler(req, res);

        expect(res.statusCode).toBe(403);
        expect(res.body.error.code).toBe('PERSONNEL_FACILITY_SCOPE_FORBIDDEN');
        expect(mockPrisma.user.updateMany).not.toHaveBeenCalled();
    });

    it('denies a rank manager mutation when its only locked assignments are inactive or deleted', async () => {
        const actor = createRankManager();
        const target = buildPersonnel({
            id: 'tech-active-facility',
            rank: { id: 'rank-tech', level: 5 },
            facilityAssignments: [{ facilityId: 'facility-b' }],
            partAssignments: [],
        });
        mockPrisma.user.findFirst.mockResolvedValue(target);
        // The locked relation projection filters inactive/deleted facilities,
        // so the actor's stale assignment is absent from the authorization snapshot.
        mockLockedTargetsFor(actor, [target], []);

        const req = createMockReq({
            user: actor,
            params: { id: target.id },
            body: { name: 'Blocked Inactive Scope Rename' },
        });
        const res = createMockRes();
        await handler(req, res);

        expect(res.statusCode).toBe(403);
        expect(res.body.error.code).toBe('PERSONNEL_FACILITY_SCOPE_FORBIDDEN');
        expect(mockPrisma.user.updateMany).not.toHaveBeenCalled();
        const lockedAuthorizationRead = mockPrisma.user.findMany.mock.calls[1][0];
        expect(lockedAuthorizationRead.select.facilityAssignments).toEqual({
            where: {
                facility: { deletedAt: null, isActive: true },
            },
            select: { facilityId: true },
        });
    });

    it('does not let facilityIds empty bypass a foreign target facility check', async () => {
        const actor = createRankManager();
        const target = buildPersonnel({
            id: 'tech-foreign',
            rank: { id: 'rank-tech', level: 5 },
            facilityAssignments: [{ facilityId: 'facility-foreign' }],
            partAssignments: [],
        });
        mockPrisma.user.findFirst.mockResolvedValue(target);
        mockLockedTargetsFor(actor, [target], ['facility-1']);

        const req = createMockReq({
            user: actor,
            params: { id: target.id },
            body: { facilityIds: [] },
        });
        const res = createMockRes();
        await handler(req, res);

        expect(res.statusCode).toBe(403);
        expect(res.body.error.code).toBe('PERSONNEL_FACILITY_SCOPE_FORBIDDEN');
        expect(mockPrisma.facilityAssignment.deleteMany).not.toHaveBeenCalled();
    });

    it('denies a canonical update when the locked actor was demoted after request auth', async () => {
        const requestActor = createMockUser({ id: 'admin-1', role: 'ADMIN' as any });
        const currentActor = lockedActorRecord(createMockUser({
            id: requestActor.id,
            email: requestActor.email,
            name: requestActor.name,
            companyId: requestActor.companyId,
            role: 'MANAGER' as any,
            rankId: null,
            rank: null,
        }));
        const target = buildPersonnel({ id: 'tech-1', facilityAssignments: [{ facilityId: 'facility-1' }] });
        mockPrisma.user.findFirst.mockResolvedValue(target);
        mockPrisma.user.findMany
            .mockResolvedValueOnce([
                { id: requestActor.id, rankId: null },
                { id: target.id, rankId: target.rankId },
            ])
            .mockResolvedValueOnce([currentActor, target]);

        const req = createMockReq({
            user: requestActor,
            params: { id: target.id },
            body: { role: 'MANAGER' },
        });
        const res = createMockRes();
        await handler(req, res);

        expect(res.statusCode).toBe(403);
        expect(res.body.error.code).toBe('TENANT_SECURITY_CHANGE_FORBIDDEN');
        expect(mockPrisma.user.updateMany).not.toHaveBeenCalled();
    });

    it('denies an update when the actor was deactivated after request auth', async () => {
        const requestActor = createMockUser({ id: 'admin-1', role: 'ADMIN' as any });
        const inactiveActor = {
            ...lockedActorRecord(requestActor),
            isActive: false,
        };
        const target = buildPersonnel({ id: 'tech-1' });
        mockPrisma.user.findFirst.mockResolvedValue(target);
        mockPrisma.user.findMany
            .mockResolvedValueOnce([
                { id: requestActor.id, rankId: requestActor.rankId },
                { id: target.id, rankId: target.rankId },
            ])
            .mockResolvedValueOnce([inactiveActor, target]);

        const req = createMockReq({
            user: requestActor,
            params: { id: target.id },
            body: { name: 'Blocked Rename' },
        });
        const res = createMockRes();
        await handler(req, res);

        expect(res.statusCode).toBe(403);
        expect(res.body.error.code).toBe('PERSONNEL_ACTOR_STATE_CHANGED');
        expect(mockPrisma.user.updateMany).not.toHaveBeenCalled();
    });

    it('revokes dormant and live sessions when ADMIN changes rankId', async () => {
        const actor = createMockUser({ id: 'admin-1', role: 'ADMIN' as any });
        const target = buildPersonnel({ id: 'tech-1' });
        const requestedRank = {
            id: 'rank-new',
            level: 4,
            maxManageableLevel: null,
            canManagePersonnel: false,
            permissions: [],
            canApprove: false,
            canAssignPermissions: false,
            canCreateRanks: false,
        };
        mockPrisma.user.findFirst
            .mockResolvedValueOnce(target)
            .mockResolvedValueOnce({ ...target, rankId: requestedRank.id });
        mockPrisma.rank.findFirst.mockResolvedValue(requestedRank);
        mockLockedTargetsFor(actor, [target]);

        const req = createMockReq({
            user: actor,
            params: { id: target.id },
            body: { rankId: requestedRank.id },
        });
        const res = createMockRes();
        await handler(req, res);

        expect(res.statusCode).toBe(200);
        expect(mockPrisma.refreshToken.updateMany).toHaveBeenCalledWith(expect.objectContaining({
            where: { userId: { in: [target.id] }, revokedAt: null },
        }));
        expect((mockPrisma as any).deviceSession.updateMany).toHaveBeenCalledWith(expect.objectContaining({
            where: { userId: { in: [target.id] }, isActive: true },
        }));
        expect(disconnectPersonnelSockets).toHaveBeenCalledWith(
            actor.companyId,
            [target.id],
            'authorization-changed',
        );
    });

    it('re-reads assignment sets under lock before validating an omitted facility set', async () => {
        const outerSnapshot = buildPersonnel({
            id: 'p1',
            facilityAssignments: [{ facilityId: 'facility-before' }],
            partAssignments: [],
        });
        const lockedSnapshot = {
            ...outerSnapshot,
            facilityAssignments: [{ facilityId: 'facility-current' }],
        };
        const actor = createMockUser({ role: 'ADMIN' as any });
        const lockedActor = lockedActorRecord(actor);
        mockPrisma.user.findFirst.mockResolvedValue(outerSnapshot);
        mockPrisma.user.findMany
            .mockResolvedValueOnce([
                { id: lockedActor.id, rankId: lockedActor.rankId },
                { id: 'p1', rankId: outerSnapshot.rankId },
            ])
            .mockResolvedValueOnce([lockedActor, lockedSnapshot]);
        mockPrisma.facility.findMany.mockResolvedValue([{ id: 'facility-current' }]);
        mockPrisma.part.findMany.mockResolvedValue([{
            id: 'part-before',
            systemId: 'system-before',
            system: {
                id: 'system-before',
                companyId: 'company-1',
                facilityId: 'facility-before',
                deletedAt: null,
            },
        }]);

        const req = createMockReq({
            user: actor,
            params: { id: 'p1' },
            body: { partIds: ['part-before'] },
        });
        const res = createMockRes();

        await handler(req, res);

        expect(res.statusCode).toBe(400);
        expect(res.body.error.code).toBe('PART_FACILITY_MISMATCH');
        expect(mockPrisma.partAssignment.deleteMany).not.toHaveBeenCalled();
        expect(mockPrisma.user.updateMany).not.toHaveBeenCalled();
    });

    it('re-runs central authorization against the locked target snapshot', async () => {
        const outerTarget = buildUser({
            id: 'tech-1',
            role: 'TECHNICIAN',
            rank: { id: 'rank-tech', level: 5 },
        });
        const currentTarget = { ...outerTarget, role: 'ADMIN', rankId: null, rank: null };
        const actor = createMockUser({
            id: 'manager-1',
            role: 'MANAGER' as any,
            rank: {
                id: 'rank-manager',
                name: 'Maintenance Manager',
                level: 1,
                canApprove: false,
                department: 'TECHNICAL' as any,
                permissions: [],
                canManagePersonnel: true,
                maxManageableLevel: 10,
                canAssignPermissions: false,
                canCreateRanks: false,
            },
        });
        const lockedActor = lockedActorRecord(actor);
        mockPrisma.user.findFirst.mockResolvedValue(outerTarget);
        mockPrisma.user.findMany
            .mockResolvedValueOnce([
                { id: lockedActor.id, rankId: lockedActor.rankId },
                { id: 'tech-1', rankId: null },
            ])
            .mockResolvedValueOnce([lockedActor, currentTarget]);

        const req = createMockReq({
            user: actor,
            params: { id: 'tech-1' },
            body: { name: 'Updated Name' },
        });
        const res = createMockRes();

        await handler(req, res);

        expect(res.statusCode).toBe(403);
        expect(res.body.error.code).toBe('PERSONNEL_TARGET_FORBIDDEN');
        expect(mockPrisma.user.updateMany).not.toHaveBeenCalled();
    });

    it('validates assignment targets before deleting existing assignments', async () => {
        const existing = buildPersonnel({
            id: 'p1',
            facilityAssignments: [{ facilityId: 'facility-old' }],
        });
        mockPrisma.user.findFirst.mockResolvedValue(existing);
        const actor = createMockUser({ id: 'admin-1', role: 'ADMIN' as any });
        mockLockedTargetsFor(actor, [existing]);
        mockPrisma.facility.findMany.mockResolvedValue([]);

        const req = createMockReq({
            user: actor,
            params: { id: 'p1' },
            body: { facilityIds: ['foreign-facility'] }});
        const res = createMockRes();

        await handler(req, res);

        expect(res.statusCode).toBe(400);
        expect(res.body.error.code).toBe('INVALID_FACILITY_ASSIGNMENT');
        expect(mockPrisma.facilityAssignment.deleteMany).not.toHaveBeenCalled();
    });
});

// =====================================================================
// DELETE /:id - Deactivate personnel (soft delete)
// =====================================================================
describe('DELETE /:id - deactivate personnel', () => {
    const handler = getRouteHandler(router, 'delete', '/:id');

    it('should deactivate personnel successfully', async () => {
        const existing = buildPersonnel({ id: 'p1', isActive: true });
        mockPrisma.user.findFirst.mockResolvedValue(existing);
        mockLockedTargetsWithAdminGuard(createMockUser(), [existing]);
        mockPrisma.user.updateMany.mockResolvedValue({ count: 1 });

        const req = createMockReq({ user: createMockUser(), params: { id: 'p1' } });
        const res = createMockRes();

        await handler(req, res);

        expect(res.statusCode).toBe(200);
        expect(res.body.success).toBe(true);
        expect(res.body.message).toBe('Personnel deactivated');
        expect(mockPrisma.refreshToken.updateMany).toHaveBeenCalled();
        expect((mockPrisma as any).deviceSession.updateMany).toHaveBeenCalled();
        expect(disconnectPersonnelSockets).toHaveBeenCalledWith(
            expect.any(String),
            ['p1'],
            'account-deactivated',
        );
        expect(mockPrisma.user.updateMany).toHaveBeenCalledWith({
            where: expect.objectContaining({ id: 'p1', deletedAt: null, updatedAt: expect.any(Date) }),
            data: expect.objectContaining({
                isActive: false,
                passwordResetToken: null,
                passwordResetExpires: null,
                emailVerificationToken: null,
                emailVerificationExpires: null,
            })});
    });

    it('should return 404 when personnel not found', async () => {
        mockPrisma.user.findFirst.mockResolvedValue(null);

        const req = createMockReq({ user: createMockUser(), params: { id: 'non-existent' } });
        const res = createMockRes();

        await handler(req, res);

        expect(res.statusCode).toBe(404);
        expect(res.body.error.code).toBe('PERSONNEL_NOT_FOUND');
    });

    it('should return 500 when database update fails', async () => {
        const existing = buildPersonnel({ id: 'p1' });
        mockPrisma.user.findFirst.mockResolvedValue(existing);
        mockLockedTargetsWithAdminGuard(createMockUser(), [existing]);
        mockPrisma.user.updateMany.mockRejectedValue(new Error('DB error'));

        const req = createMockReq({ user: createMockUser(), params: { id: 'p1' } });
        const res = createMockRes();

        await handler(req, res);

        expect(res.statusCode).toBe(500);
        expect(res.body.error.code).toBe('PERSONNEL_DEACTIVATE_FAILED');
    });

    it('should filter by deletedAt null when looking up the user', async () => {
        mockPrisma.user.findFirst.mockResolvedValue(null);

        const req = createMockReq({ user: createMockUser(), params: { id: 'p1' } });
        const res = createMockRes();

        await handler(req, res);

        const callArgs = mockPrisma.user.findFirst.mock.calls[0][0];
        expect(callArgs.where.deletedAt).toBeNull();
    });

    it('does not deactivate the last active tenant ADMIN', async () => {
        const target = buildUser({
            id: 'admin-2',
            role: 'ADMIN',
            status: 'APPROVED',
            isActive: true,
            deletedAt: null,
            rank: null,
        });
        mockPrisma.user.findFirst.mockResolvedValue(target);
        const actor = createMockUser({ id: 'platform-1', role: 'SUPER_ADMIN' as any });
        mockLockedTargetsWithAdminGuard(actor, [target]);
        mockPrisma.user.count.mockResolvedValue(1);

        const req = createMockReq({
            user: actor,
            params: { id: 'admin-2' }});
        const res = createMockRes();

        await handler(req, res);

        expect(res.statusCode).toBe(409);
        expect(res.body.error.code).toBe('LAST_ACTIVE_ADMIN_REQUIRED');
        expect(mockPrisma.user.updateMany).not.toHaveBeenCalled();
    });
});

// =====================================================================
// POST /:id/reset-password - Reset password
// =====================================================================
describe('POST /:id/reset-password - reset password', () => {
    const handler = getRouteHandler(router, 'post', '/:id/reset-password');

    it('initiates a one-time reset and returns no credentials', async () => {
        const user = buildUser({ id: 'p1', email: 'user@test.com', username: 'user1', name: 'User' });
        mockPrisma.user.findFirst.mockResolvedValue(user);
        mockLockedTargets(user);

        const req = createMockReq({ user: createMockUser(), params: { id: 'p1' } });
        const res = createMockRes();

        await handler(req, res);

        expect(res.statusCode).toBe(200);
        expect(res.body.success).toBe(true);
        expect(res.body.data).toBeUndefined();
        expect(res.body.message).toContain('one-time password reset link');
    });

    it('returns the standard not-found contract', async () => {
        mockPrisma.user.findFirst.mockResolvedValue(null);

        const req = createMockReq({ user: createMockUser(), params: { id: 'non-existent' } });
        const res = createMockRes();

        await handler(req, res);

        expect(res.statusCode).toBe(404);
        expect(res.body.error).toEqual({
            code: 'PERSONNEL_NOT_FOUND',
            message: 'Personnel not found',
        });
    });

    it('stores a reset token, audits the action and never writes a temporary password', async () => {
        const user = buildUser({ id: 'p1', email: 'user@test.com', name: 'User' });
        mockPrisma.user.findFirst.mockResolvedValue(user);
        mockLockedTargets(user);

        const req = createMockReq({ user: createMockUser(), params: { id: 'p1' } });
        const res = createMockRes();

        await handler(req, res);

        expect(mockPrisma.user.updateMany).toHaveBeenCalledWith({
            where: expect.objectContaining({ id: 'p1', deletedAt: null, updatedAt: expect.any(Date) }),
            data: expect.objectContaining({
                passwordResetToken: expect.any(String),
                passwordResetExpires: expect.any(Date),
            }),
        });
        expect(mockPrisma.user.updateMany.mock.calls[0][0].data).not.toHaveProperty('passwordHash');
        expect(mockPrisma.refreshToken.updateMany).toHaveBeenCalled();
        expect((mockPrisma as any).deviceSession.updateMany).toHaveBeenCalled();
        expect(disconnectPersonnelSockets).toHaveBeenCalledWith(
            expect.any(String),
            ['p1'],
            'password-reset-required',
        );
        expect((mockPrisma as any).activityLog.create).toHaveBeenCalledTimes(1);
    });

    it('returns the standard error contract when persistence fails', async () => {
        const user = buildUser({ id: 'p1' });
        mockPrisma.user.findFirst.mockResolvedValue(user);
        mockLockedTargets(user);
        mockPrisma.user.updateMany.mockRejectedValue(new Error('DB error'));

        const req = createMockReq({ user: createMockUser(), params: { id: 'p1' } });
        const res = createMockRes();

        await handler(req, res);

        expect(res.statusCode).toBe(500);
        expect(res.body.error.code).toBe('PERSONNEL_PASSWORD_RESET_FAILED');
    });

    it('emails only the one-time reset link', async () => {
        const { sendPasswordEmail, sendPasswordResetEmail } = await import('../services/emailService');
        const user = buildUser({ id: 'p1', email: 'user@test.com', username: 'user1', name: 'User' });
        mockPrisma.user.findFirst.mockResolvedValue(user);
        const actor = createMockUser({ id: 'admin-1', role: 'ADMIN' as any });
        mockLockedTargetsFor(actor, [user]);

        const req = createMockReq({
            user: actor,
            params: { id: 'p1' }});
        const res = createMockRes();

        await handler(req, res);

        expect(res.statusCode).toBe(200);
        expect(res.body.data).toBeUndefined();
        expect(sendPasswordResetEmail).toHaveBeenCalledWith(
            'user@test.com',
            expect.any(String),
            'User',
        );
        expect(sendPasswordEmail).not.toHaveBeenCalled();
    });
});

describe('personnel security mutation routes', () => {
    it('PATCH /:id/approve uses activation flow without generating credentials', async () => {
        const handler = getRouteHandler(router, 'patch', '/:id/approve');
        const { sendVerificationEmail, sendPasswordEmail } = await import('../services/emailService');
        const pending = buildPersonnel({
            id: 'p1',
            status: 'PENDING',
            email: 'user@test.com',
            name: 'User',
        });
        mockPrisma.user.findFirst.mockResolvedValue(pending);
        mockLockedTargets(pending);

        const req = createMockReq({ user: createMockUser(), params: { id: 'p1' } });
        const res = createMockRes();

        await handler(req, res);

        expect(res.statusCode).toBe(200);
        expect(res.body.data).toBeUndefined();
        expect(mockPrisma.user.updateMany.mock.calls[0][0].data).not.toHaveProperty('passwordHash');
        expect(sendVerificationEmail).toHaveBeenCalledWith('user@test.com', expect.any(String), 'User');
        expect(sendPasswordEmail).not.toHaveBeenCalled();
        expect((mockPrisma as any).activityLog.create).toHaveBeenCalledTimes(1);
    });

    it('PATCH /:id/approve rejects a status change observed after the row lock', async () => {
        const handler = getRouteHandler(router, 'patch', '/:id/approve');
        const { sendVerificationEmail } = await import('../services/emailService');
        const pending = buildPersonnel({ id: 'p1', status: 'PENDING' });
        const alreadyApproved = { ...pending, status: 'APPROVED' };
        const actor = createMockUser();
        const lockedActor = lockedActorRecord(actor);
        mockPrisma.user.findFirst.mockResolvedValue(pending);
        mockPrisma.user.findMany
            .mockResolvedValueOnce([
                { id: lockedActor.id, rankId: lockedActor.rankId },
                { id: 'p1', rankId: pending.rankId },
            ])
            .mockResolvedValueOnce([lockedActor, alreadyApproved]);

        const req = createMockReq({ user: actor, params: { id: 'p1' } });
        const res = createMockRes();

        await handler(req, res);

        expect(res.statusCode).toBe(409);
        expect(res.body.error.code).toBe('PERSONNEL_STATE_CHANGED');
        expect(mockPrisma.user.updateMany).not.toHaveBeenCalled();
        expect((mockPrisma as any).activityLog.create).not.toHaveBeenCalled();
        expect(sendVerificationEmail).not.toHaveBeenCalled();
    });

    it('POST /bulk-approve sends activation links without returning passwords', async () => {
        const handler = getRouteHandler(router, 'post', '/bulk-approve');
        const pending = buildPersonnel({
            id: 'p1',
            status: 'PENDING',
            email: 'user@test.com',
            name: 'User',
        });
        const actor = createMockUser();
        mockPrisma.user.findMany
            .mockResolvedValueOnce([pending])
            .mockResolvedValue([lockedActorRecord(actor), pending]);

        const req = createMockReq({ user: actor, body: { ids: ['p1'] } });
        const res = createMockRes();

        await handler(req, res);

        expect(res.statusCode).toBe(200);
        expect(res.body.data).toEqual([{ id: 'p1', name: 'User' }]);
        expect(JSON.stringify(res.body)).not.toContain('password');
        expect((mockPrisma as any).activityLog.create).toHaveBeenCalledTimes(1);
    });

    it('POST /:id/resend-confirmation is centrally authorized and audited', async () => {
        const handler = getRouteHandler(router, 'post', '/:id/resend-confirmation');
        const pending = buildPersonnel({ id: 'p1', status: 'PENDING' });
        mockPrisma.user.findFirst.mockResolvedValue(pending);
        mockLockedTargets(pending);

        const req = createMockReq({ user: createMockUser(), params: { id: 'p1' } });
        const res = createMockRes();

        await handler(req, res);

        expect(res.statusCode).toBe(200);
        expect((mockPrisma as any).activityLog.create).toHaveBeenCalledTimes(1);
    });

    it('PATCH /:id/inline audits an operational name update', async () => {
        const handler = getRouteHandler(router, 'patch', '/:id/inline');
        const target = buildPersonnel({ id: 'p1', status: 'APPROVED' });
        mockPrisma.user.findFirst
            .mockResolvedValueOnce(target)
            .mockResolvedValueOnce({ id: 'p1', name: 'Updated' });
        mockLockedTargets(target);

        const req = createMockReq({
            user: createMockUser(),
            params: { id: 'p1' },
            body: { field: 'name', value: 'Updated' }});
        const res = createMockRes();

        await handler(req, res);

        expect(res.statusCode).toBe(200);
        expect(mockPrisma.user.updateMany).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({ id: target.id, updatedAt: target.updatedAt }),
            data: expect.objectContaining({ name: 'Updated', updatedAt: target.updatedAt }),
        }));
        expect((mockPrisma as any).activityLog.create).toHaveBeenCalledTimes(1);
    });

    it('PATCH /:id/inline atomically invalidates credentials when email changes', async () => {
        const handler = getRouteHandler(router, 'patch', '/:id/inline');
        const { sendVerificationEmail } = await import('../services/emailService');
        const target = buildPersonnel({
            id: 'p1',
            name: 'User',
            email: 'old@test.com',
            emailVerified: true,
        });
        mockPrisma.user.findFirst
            .mockResolvedValueOnce(target)
            .mockResolvedValueOnce(null)
            .mockResolvedValueOnce(null)
            .mockResolvedValueOnce({ id: 'p1', name: 'User', email: 'new@test.com' });
        mockLockedTargets(target);

        const req = createMockReq({
            user: createMockUser({ role: 'ADMIN' as any }),
            params: { id: 'p1' },
            body: { field: 'email', value: 'new@test.com' },
        });
        const res = createMockRes();

        await handler(req, res);

        expect(res.statusCode).toBe(200);
        expect(mockPrisma.user.updateMany).toHaveBeenCalledWith({
            where: expect.objectContaining({ id: 'p1', updatedAt: expect.any(Date) }),
            data: expect.objectContaining({
                email: 'new@test.com',
                emailVerified: false,
                emailVerificationToken: expect.any(String),
                emailVerificationExpires: expect.any(Date),
                passwordResetToken: null,
                passwordResetExpires: null,
            }),
        });
        expect(mockPrisma.refreshToken.updateMany).toHaveBeenCalled();
        expect((mockPrisma as any).deviceSession.updateMany).toHaveBeenCalled();
        expect(disconnectPersonnelSockets).toHaveBeenCalledWith(
            expect.any(String),
            ['p1'],
            'email-verification-required',
        );
        expect(sendVerificationEmail).toHaveBeenCalledWith(
            'new@test.com',
            expect.any(String),
            'User',
        );
    });

    it('POST /bulk-delete preserves the last active tenant ADMIN', async () => {
        const handler = getRouteHandler(router, 'post', '/bulk-delete');
        const target = buildUser({
            id: 'admin-2',
            role: 'ADMIN',
            status: 'APPROVED',
            isActive: true,
            deletedAt: null,
        });
        const actor = createMockUser({ id: 'platform-1', role: 'SUPER_ADMIN' as any });
        const lockedRows = [lockedActorRecord(actor), target];
        mockPrisma.user.findMany
            .mockResolvedValueOnce([target])
            .mockResolvedValueOnce(lockedRows)
            .mockResolvedValueOnce(lockedRows)
            .mockResolvedValue([target]);
        mockPrisma.user.count.mockResolvedValue(1);

        const req = createMockReq({
            user: actor,
            body: { ids: ['admin-2'] }});
        const res = createMockRes();

        await handler(req, res);

        expect(res.statusCode).toBe(409);
        expect(res.body.error.code).toBe('LAST_ACTIVE_ADMIN_REQUIRED');
        expect(mockPrisma.user.updateMany).not.toHaveBeenCalled();
    });

    it('POST /restore restores through tenant updateMany and audits every target', async () => {
        const handler = getRouteHandler(router, 'post', '/restore');
        const target = buildPersonnel({
            id: 'p1',
            status: 'APPROVED',
            isActive: false,
            deletedAt: new Date('2026-01-01T00:00:00.000Z'),
        });
        const actor = createMockUser();
        mockPrisma.user.findMany
            .mockResolvedValueOnce([target])
            .mockResolvedValue([lockedActorRecord(actor), target]);
        mockPrisma.user.updateMany.mockResolvedValue({ count: 1 });

        const req = createMockReq({ user: actor, body: { ids: ['p1'] } });
        const res = createMockRes();

        await handler(req, res);

        expect(res.statusCode).toBe(200);
        expect(mockPrisma.user.updateMany).toHaveBeenCalledWith({
            where: expect.objectContaining({
                id: 'p1',
                updatedAt: expect.any(Date),
                deletedAt: expect.any(Date),
            }),
            data: expect.objectContaining({
                isActive: true,
                deletedAt: null,
                passwordResetToken: null,
                passwordResetExpires: null,
                emailVerificationToken: null,
                emailVerificationExpires: null,
            }),
        });
        expect(mockPrisma.refreshToken.updateMany).toHaveBeenCalled();
        expect((mockPrisma as any).deviceSession.updateMany).toHaveBeenCalled();
        expect((mockPrisma as any).activityLog.create).toHaveBeenCalledTimes(1);
    });
});
