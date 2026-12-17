import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createMockPrisma } from '../__tests__/helpers/mockPrisma';
import { buildCompany, resetFactoryCounters } from '../__tests__/helpers/factories';

// ─── Mocks ──────────────────────────────────────────────────────────────────

// vi.hoisted ensures mockPrisma is available when vi.mock factories run (they are hoisted).
const { mockPrisma } = vi.hoisted(() => {
    return { mockPrisma: {} as any };
});

// Populate mockPrisma with mock models. The object reference from vi.hoisted is captured
// by the vi.mock factory below, so we mutate it in-place here.
(function populateMockPrisma() {
    function makeMockModel() {
        return {
            findUnique: vi.fn().mockResolvedValue(null),
            findFirst: vi.fn().mockResolvedValue(null),
            findMany: vi.fn().mockResolvedValue([]),
            create: vi.fn().mockResolvedValue({}),
            createMany: vi.fn().mockResolvedValue({ count: 0 }),
            update: vi.fn().mockResolvedValue({}),
            updateMany: vi.fn().mockResolvedValue({ count: 0 }),
            delete: vi.fn().mockResolvedValue({}),
            deleteMany: vi.fn().mockResolvedValue({ count: 0 }),
            count: vi.fn().mockResolvedValue(0),
            aggregate: vi.fn().mockResolvedValue({}),
            groupBy: vi.fn().mockResolvedValue([]),
        };
    }

    const models = [
        'user', 'company', 'facility', 'system', 'part',
        'maintenanceRecord', 'inventoryItem', 'stockMovement',
        'workOrder', 'workOrderChecklist', 'notification',
        'refreshToken', 'adminUser', 'rank', 'supplier',
        'facilityAssignment', 'partAssignment', 'tenantDomain',
        'auditLog', 'document', 'facilityType', 'maintenanceType',
    ];

    for (const m of models) {
        mockPrisma[m] = makeMockModel();
    }
    mockPrisma.$queryRaw = vi.fn().mockResolvedValue([]);
    mockPrisma.$queryRawUnsafe = vi.fn().mockResolvedValue([]);
    mockPrisma.$executeRaw = vi.fn().mockResolvedValue(0);
    mockPrisma.$executeRawUnsafe = vi.fn().mockResolvedValue(0);
    mockPrisma.$transaction = vi.fn().mockImplementation((fn: any) => {
        if (typeof fn === 'function') return fn(mockPrisma);
        return Promise.all(fn);
    });
    mockPrisma.$connect = vi.fn().mockResolvedValue(undefined);
    mockPrisma.$disconnect = vi.fn().mockResolvedValue(undefined);
    // Drift fix: getTenantPrisma() calls prisma.$extends — simulate it.
    // The extension wraps every model op, but for unit tests of PlanService we
    // just need the proxy to forward calls to the underlying mocked prisma so
    // count/findMany etc. still hit our spies.
    mockPrisma.$extends = (_config: any) => mockPrisma;
})();

vi.mock('../config/database', () => ({
    prisma: mockPrisma,
}));

// Import AFTER mocks
import { PlanService, planService, PLAN_DEFINITIONS } from './planService';

// ─── Helpers ────────────────────────────────────────────────────────────────

function mockCompany(overrides: Record<string, any> = {}) {
    return {
        plan: 'basic',
        maxUsers: null,
        maxFacilities: null,
        maxEquipment: null,
        maxStorageMB: null,
        features: null,
        subscriptionEndDate: null,
        trialEndsAt: null,
        status: 'active',
        ...overrides,
    };
}

// ─── Tests ──────────────────────────────────────────────────────────────────

describe('PlanService', () => {
    let service: PlanService;

    beforeEach(() => {
        vi.clearAllMocks();
        resetFactoryCounters();

        // Reset mockPrisma defaults
        mockPrisma.company.findUnique.mockResolvedValue(null);
        mockPrisma.company.findMany.mockResolvedValue([]);
        mockPrisma.user.count.mockResolvedValue(0);
        mockPrisma.facility.count.mockResolvedValue(0);
        mockPrisma.part.count.mockResolvedValue(0);

        service = new PlanService();
    });

    // ═══════════════════════════════════════════════════════════════════════
    // PLAN_DEFINITIONS
    // ═══════════════════════════════════════════════════════════════════════

    describe('PLAN_DEFINITIONS', () => {
        const PAID = { customDomain: true, apiAccess: true, advancedReports: true, twoFactor: true };
        const STARTER = { maxUsers: 8, maxFacilities: 999, maxEquipment: 2000, maxStorageMB: 10240, aiAssistsPerMonth: 400 };
        const PROFESSIONAL = { maxUsers: 25, maxFacilities: 999, maxEquipment: 10000, maxStorageMB: 51200, aiAssistsPerMonth: 1500 };

        it('should define the Pilot (evaluation) with Professional limits and no custom domain', () => {
            expect(PLAN_DEFINITIONS.evaluation).toEqual({ ...PROFESSIONAL, features: { ...PAID, customDomain: false } });
        });

        it('should define Starter limits for basic', () => {
            expect(PLAN_DEFINITIONS.basic).toEqual({ ...STARTER, features: PAID });
        });

        it('should give the legacy team plan Starter limits', () => {
            expect(PLAN_DEFINITIONS.team).toEqual({ ...STARTER, features: PAID });
        });

        it('should define Professional limits for pro', () => {
            expect(PLAN_DEFINITIONS.pro).toEqual({ ...PROFESSIONAL, features: PAID });
        });

        it('should define the enterprise contract defaults', () => {
            expect(PLAN_DEFINITIONS.enterprise).toEqual({
                maxUsers: 999,
                maxFacilities: 999,
                maxEquipment: 100000,
                maxStorageMB: 102400,
                aiAssistsPerMonth: 5000,
                features: PAID,
            });
        });
    });

    // ═══════════════════════════════════════════════════════════════════════
    // getEffectiveLimits
    // ═══════════════════════════════════════════════════════════════════════

    describe('getEffectiveLimits', () => {
        it('should throw when company is not found', async () => {
            mockPrisma.company.findUnique.mockResolvedValue(null);

            await expect(service.getEffectiveLimits('non-existent')).rejects.toThrow(
                'Company not found'
            );
        });

        it('should return basic plan defaults when company has no overrides', async () => {
            mockPrisma.company.findUnique.mockResolvedValue(mockCompany({ plan: 'basic' }));

            const limits = await service.getEffectiveLimits('company-1');

            expect(limits.plan).toBe('basic');
            expect(limits.maxUsers).toBe(8);
            expect(limits.maxFacilities).toBe(999);
            expect(limits.maxEquipment).toBe(2000);
            expect(limits.maxStorageMB).toBe(10240);
            expect(limits.aiAssistsPerMonth).toBe(400);
            expect(limits.features.customDomain).toBe(true);
            expect(limits.features.apiAccess).toBe(true);
        });

        it('should return evaluation limits, keep the maxUsers override and ignore the site override', async () => {
            mockPrisma.company.findUnique.mockResolvedValue(mockCompany({
                plan: 'evaluation',
                maxUsers: 40,
                maxFacilities: 8,
            }));

            const limits = await service.getEffectiveLimits('company-1');

            expect(limits).toMatchObject({
                plan: 'evaluation',
                maxUsers: 40,
                maxFacilities: 999,
                maxEquipment: 10000,
                maxStorageMB: 51200,
                aiAssistsPerMonth: 1500,
            });
        });

        it('should return pro plan defaults when company is on pro plan', async () => {
            mockPrisma.company.findUnique.mockResolvedValue(mockCompany({ plan: 'pro' }));

            const limits = await service.getEffectiveLimits('company-1');

            expect(limits.plan).toBe('pro');
            expect(limits.maxUsers).toBe(25);
            expect(limits.maxFacilities).toBe(999);
            expect(limits.maxEquipment).toBe(10000);
            expect(limits.maxStorageMB).toBe(51200);
            expect(limits.aiAssistsPerMonth).toBe(1500);
            expect(limits.features.customDomain).toBe(true);
            expect(limits.features.apiAccess).toBe(true);
        });

        it.each([
            ['free', 'Free', 20],
            ['basic', 'Starter', 400],
            ['team', 'Team', 400],
            ['pro', 'Professional', 1500],
            ['enterprise', 'Enterprise', 5000],
        ])('should expose the monthly workspace AI assist pool for the %s (%s) package', async (plan, _name, expected) => {
            mockPrisma.company.findUnique.mockResolvedValue(mockCompany({ plan }));

            const limits = await service.getEffectiveLimits('company-1');

            expect(limits.aiAssistsPerMonth).toBe(expected);
            expect(limits).not.toHaveProperty('maxAiAssistsPerUser');
        });

        it('should use DB overrides for users, equipment and storage but ignore sites on an unlimited-site plan', async () => {
            mockPrisma.company.findUnique.mockResolvedValue(
                mockCompany({ plan: 'basic', maxUsers: 25, maxFacilities: 12, maxEquipment: 4000, maxStorageMB: 20480 })
            );

            const limits = await service.getEffectiveLimits('company-1');

            expect(limits.maxUsers).toBe(25);
            expect(limits.maxFacilities).toBe(999);
            expect(limits.maxEquipment).toBe(4000);
            expect(limits.maxStorageMB).toBe(20480);
        });

        it('should honour the site override on a plan with a site limit', async () => {
            mockPrisma.company.findUnique.mockResolvedValue(mockCompany({ plan: 'free', maxFacilities: 3 }));

            const limits = await service.getEffectiveLimits('company-1');

            expect(limits.maxFacilities).toBe(3);
        });

        it('should keep plan defaults for equipment and storage when the overrides are null', async () => {
            mockPrisma.company.findUnique.mockResolvedValue(mockCompany({ plan: 'pro', maxUsers: 25 }));

            const limits = await service.getEffectiveLimits('company-1');

            expect(limits.maxEquipment).toBe(10000);
            expect(limits.maxStorageMB).toBe(51200);
        });

        it('should keep company overrides above fixed package limits for controlled contracts', async () => {
            mockPrisma.company.findUnique.mockResolvedValue(
                mockCompany({ plan: 'enterprise', maxUsers: 75, maxFacilities: 6 })
            );

            const limits = await service.getEffectiveLimits('company-1');

            expect(limits.maxUsers).toBe(75);
            // Enterprise sites are unlimited (999), so a stored site override is ignored.
            expect(limits.maxFacilities).toBe(999);
        });

        it('should merge DB feature overrides with plan defaults', async () => {
            mockPrisma.company.findUnique.mockResolvedValue(
                mockCompany({
                    plan: 'basic',
                    features: { apiAccess: true }, // override just one feature
                })
            );

            const limits = await service.getEffectiveLimits('company-1');

            // apiAccess overridden to true
            expect(limits.features.apiAccess).toBe(true);
            // Others stay as basic plan defaults
            expect(limits.features.customDomain).toBe(true);
            expect(limits.features.advancedReports).toBe(true);
            expect(limits.features.twoFactor).toBe(true);
        });

        it('should fall back to basic plan when company plan is unknown', async () => {
            mockPrisma.company.findUnique.mockResolvedValue(
                mockCompany({ plan: 'nonexistent-plan' })
            );

            const limits = await service.getEffectiveLimits('company-1');

            expect(limits.maxUsers).toBe(8);
            expect(limits.maxFacilities).toBe(999);
        });

        it('should handle null features from DB gracefully', async () => {
            mockPrisma.company.findUnique.mockResolvedValue(
                mockCompany({ plan: 'pro', features: null })
            );

            const limits = await service.getEffectiveLimits('company-1');

            // Should just use plan defaults
            expect(limits.features.customDomain).toBe(true);
            expect(limits.features.apiAccess).toBe(true);
        });

        it('should include company status in the returned limits', async () => {
            mockPrisma.company.findUnique.mockResolvedValue(
                mockCompany({ plan: 'pro', status: 'suspended' })
            );

            const limits = await service.getEffectiveLimits('company-1');
            expect(limits.status).toBe('suspended');
        });
    });

    // ═══════════════════════════════════════════════════════════════════════
    // canCreateUser
    // ═══════════════════════════════════════════════════════════════════════

    describe('canCreateUser', () => {
        it('should allow creation when user count is below limit', async () => {
            mockPrisma.company.findUnique.mockResolvedValue(mockCompany({ plan: 'basic' }));
            mockPrisma.user.count.mockResolvedValue(1); // 1 of 8

            const result = await service.canCreateUser('company-1');

            expect(result.allowed).toBe(true);
            expect(result.current).toBe(1);
            expect(result.max).toBe(8);
            expect(result.reason).toBeUndefined();
        });

        it('should deny creation when user count is at the limit', async () => {
            mockPrisma.company.findUnique.mockResolvedValue(mockCompany({ plan: 'basic' }));
            mockPrisma.user.count.mockResolvedValue(8); // exactly at limit

            const result = await service.canCreateUser('company-1');

            expect(result.allowed).toBe(false);
            expect(result.current).toBe(8);
            expect(result.max).toBe(8);
            expect(result.reason).toContain('User limit reached');
            expect(result.reason).toContain('8');
        });

        it('should deny creation when user count exceeds the limit', async () => {
            mockPrisma.company.findUnique.mockResolvedValue(mockCompany({ plan: 'basic' }));
            mockPrisma.user.count.mockResolvedValue(9); // over limit

            const result = await service.canCreateUser('company-1');

            expect(result.allowed).toBe(false);
        });

        it('should count only active operation users (viewers and requesters are free)', async () => {
            mockPrisma.company.findUnique.mockResolvedValue(mockCompany({ plan: 'basic' }));

            await service.canCreateUser('company-1');

            expect(mockPrisma.user.count).toHaveBeenCalledWith({
                where: expect.objectContaining({
                    isActive: true,
                    role: { in: ['ADMIN', 'MANAGER', 'TECHNICIAN'] },
                }),
            });
        });

        it('should respect DB override for maxUsers', async () => {
            mockPrisma.company.findUnique.mockResolvedValue(
                mockCompany({ plan: 'basic', maxUsers: 100 })
            );
            mockPrisma.user.count.mockResolvedValue(50);

            const result = await service.canCreateUser('company-1');

            expect(result.allowed).toBe(true);
            expect(result.max).toBe(100);
        });

        it('should allow when count is 0 (empty company)', async () => {
            mockPrisma.company.findUnique.mockResolvedValue(mockCompany({ plan: 'basic' }));
            mockPrisma.user.count.mockResolvedValue(0);

            const result = await service.canCreateUser('company-1');

            expect(result.allowed).toBe(true);
            expect(result.current).toBe(0);
        });

        it('should allow enterprise plan to have many users', async () => {
            mockPrisma.company.findUnique.mockResolvedValue(mockCompany({ plan: 'enterprise' }));
            mockPrisma.user.count.mockResolvedValue(500);

            const result = await service.canCreateUser('company-1');

            expect(result.allowed).toBe(true);
            expect(result.max).toBe(999);
        });
    });

    // ═══════════════════════════════════════════════════════════════════════
    // canCreateFacility
    // ═══════════════════════════════════════════════════════════════════════

    describe('canCreateFacility', () => {
        it('should allow creation when facility count is below limit', async () => {
            mockPrisma.company.findUnique.mockResolvedValue(mockCompany({ plan: 'free' }));
            mockPrisma.facility.count.mockResolvedValue(0); // 0 of 1

            const result = await service.canCreateFacility('company-1');

            expect(result.allowed).toBe(true);
            expect(result.current).toBe(0);
            expect(result.max).toBe(1);
        });

        it('should deny creation when facility count is at the limit', async () => {
            mockPrisma.company.findUnique.mockResolvedValue(mockCompany({ plan: 'free' }));
            mockPrisma.facility.count.mockResolvedValue(1); // exactly at limit

            const result = await service.canCreateFacility('company-1');

            expect(result.allowed).toBe(false);
            expect(result.reason).toContain('Facility limit reached');
            expect(result.reason).toContain('1');
        });

        it('should respect DB override for maxFacilities on a plan with a site limit', async () => {
            mockPrisma.company.findUnique.mockResolvedValue(
                mockCompany({ plan: 'free', maxFacilities: 50 })
            );
            mockPrisma.facility.count.mockResolvedValue(20);

            const result = await service.canCreateFacility('company-1');

            expect(result.allowed).toBe(true);
            expect(result.max).toBe(50);
        });

        it('should give paid plans unlimited sites even with a stale stored site limit', async () => {
            mockPrisma.company.findUnique.mockResolvedValue(mockCompany({ plan: 'pro', maxFacilities: 4 }));
            mockPrisma.facility.count.mockResolvedValue(4);

            const result = await service.canCreateFacility('company-1');

            expect(result.allowed).toBe(true);
            expect(result.max).toBe(999);
        });

        it('should count only active facilities', async () => {
            mockPrisma.company.findUnique.mockResolvedValue(mockCompany({ plan: 'free' }));

            await service.canCreateFacility('company-1');

            expect(mockPrisma.facility.count).toHaveBeenCalledWith({ where: expect.objectContaining({ isActive: true }) });
        });
    });

    // ═══════════════════════════════════════════════════════════════════════
    // canUseFeature
    // ═══════════════════════════════════════════════════════════════════════

    describe('canUseFeature', () => {
        it('should return true for apiAccess on the Starter-mapped basic plan', async () => {
            mockPrisma.company.findUnique.mockResolvedValue(mockCompany({ plan: 'basic' }));

            const result = await service.canUseFeature('company-1', 'apiAccess');
            expect(result).toBe(true);
        });

        it('should return true for apiAccess on pro plan', async () => {
            mockPrisma.company.findUnique.mockResolvedValue(mockCompany({ plan: 'pro' }));

            const result = await service.canUseFeature('company-1', 'apiAccess');
            expect(result).toBe(true);
        });

        it('should return true for customDomain on enterprise plan', async () => {
            mockPrisma.company.findUnique.mockResolvedValue(mockCompany({ plan: 'enterprise' }));

            const result = await service.canUseFeature('company-1', 'customDomain');
            expect(result).toBe(true);
        });

        it('should return true for customDomain on the Starter-mapped basic plan', async () => {
            mockPrisma.company.findUnique.mockResolvedValue(mockCompany({ plan: 'basic' }));

            const result = await service.canUseFeature('company-1', 'customDomain');
            expect(result).toBe(true);
        });

        it('should respect DB feature overrides', async () => {
            mockPrisma.company.findUnique.mockResolvedValue(
                mockCompany({
                    plan: 'basic',
                    features: { apiAccess: true }, // override
                })
            );

            const result = await service.canUseFeature('company-1', 'apiAccess');
            expect(result).toBe(true);
        });

        it('should return false for a nonexistent feature', async () => {
            mockPrisma.company.findUnique.mockResolvedValue(mockCompany({ plan: 'pro' }));

            const result = await service.canUseFeature('company-1', 'nonexistentFeature');
            expect(result).toBe(false);
        });
    });

    // ═══════════════════════════════════════════════════════════════════════
    // getUsage
    // ═══════════════════════════════════════════════════════════════════════

    describe('getUsage', () => {
        it('should return a full usage report for a company under limits', async () => {
            mockPrisma.company.findUnique.mockResolvedValue(mockCompany({ plan: 'pro' }));
            mockPrisma.user.count.mockResolvedValue(10);
            mockPrisma.facility.count.mockResolvedValue(1);
            mockPrisma.part.count.mockResolvedValue(300);

            const usage = await service.getUsage('company-1');

            // Parts under a deleted system or facility cannot be reached, so they do not count.
            expect(mockPrisma.part.count).toHaveBeenCalledWith({ where: { deletedAt: null, system: { deletedAt: null, facility: { deletedAt: null } } } });
            expect(usage).toEqual({
                currentUsers: 10,
                maxUsers: 25,
                currentFacilities: 1,
                maxFacilities: 999,
                currentEquipment: 300,
                maxEquipment: 10000,
                plan: 'pro',
                isOverLimit: false,
                gracePeriodEndsAt: null,
            });
        });

        it('should report isOverLimit when users exceed limit', async () => {
            mockPrisma.company.findUnique.mockResolvedValue(mockCompany({ plan: 'basic' }));
            mockPrisma.user.count.mockResolvedValue(9); // over 8
            mockPrisma.facility.count.mockResolvedValue(1);

            const usage = await service.getUsage('company-1');

            expect(usage.isOverLimit).toBe(true);
        });

        it('should report isOverLimit when facilities exceed limit', async () => {
            mockPrisma.company.findUnique.mockResolvedValue(mockCompany({ plan: 'free' }));
            mockPrisma.user.count.mockResolvedValue(1);
            mockPrisma.facility.count.mockResolvedValue(2); // over 1

            const usage = await service.getUsage('company-1');

            expect(usage.isOverLimit).toBe(true);
        });

        it('should report isOverLimit when equipment exceeds limit', async () => {
            mockPrisma.company.findUnique.mockResolvedValue(mockCompany({ plan: 'free' }));
            mockPrisma.part.count.mockResolvedValue(101); // over 100

            const usage = await service.getUsage('company-1');

            expect(usage.currentEquipment).toBe(101);
            expect(usage.isOverLimit).toBe(true);
        });

        it('should NOT report isOverLimit when at exactly the limit', async () => {
            mockPrisma.company.findUnique.mockResolvedValue(mockCompany({ plan: 'basic' }));
            mockPrisma.user.count.mockResolvedValue(8); // exactly at limit
            mockPrisma.facility.count.mockResolvedValue(1);
            mockPrisma.part.count.mockResolvedValue(2000); // exactly at limit

            const usage = await service.getUsage('company-1');

            // isOverLimit uses > (strict greater than), not >=
            expect(usage.isOverLimit).toBe(false);
        });

        it('should return zeros for an empty company', async () => {
            mockPrisma.company.findUnique.mockResolvedValue(mockCompany({ plan: 'basic' }));
            mockPrisma.user.count.mockResolvedValue(0);
            mockPrisma.facility.count.mockResolvedValue(0);

            const usage = await service.getUsage('company-1');

            expect(usage.currentUsers).toBe(0);
            expect(usage.currentFacilities).toBe(0);
            expect(usage.isOverLimit).toBe(false);
        });
    });

    // ═══════════════════════════════════════════════════════════════════════
    // detectViolations
    // ═══════════════════════════════════════════════════════════════════════

    describe('detectViolations', () => {
        it('should return empty array when no companies are over their limits', async () => {
            mockPrisma.company.findMany.mockResolvedValue([
                { id: 'c-1', name: 'Good Company', plan: 'basic', maxUsers: null, maxFacilities: null, maxEquipment: null, maxStorageMB: null },
            ]);
            mockPrisma.user.count.mockResolvedValue(1);
            mockPrisma.facility.count.mockResolvedValue(1);

            const violations = await service.detectViolations();

            expect(violations).toEqual([]);
            expect(mockPrisma.part.count).toHaveBeenCalledWith({ where: { companyId: 'c-1', deletedAt: null, system: { deletedAt: null, facility: { deletedAt: null } } } });
        });

        it('should detect a company that exceeds user limits', async () => {
            mockPrisma.company.findMany.mockResolvedValue([
                { id: 'c-1', name: 'Over Company', plan: 'basic', maxUsers: null, maxFacilities: null, maxEquipment: null, maxStorageMB: null },
            ]);
            mockPrisma.user.count.mockResolvedValue(9); // over 8
            mockPrisma.facility.count.mockResolvedValue(1);

            const violations = await service.detectViolations();

            expect(violations).toHaveLength(1);
            expect(violations[0].companyId).toBe('c-1');
            expect(violations[0].violations).toContain('Users: 9/8');
        });

        it('should detect a company that exceeds facility limits', async () => {
            mockPrisma.company.findMany.mockResolvedValue([
                { id: 'c-1', name: 'Big Company', plan: 'free', maxUsers: null, maxFacilities: null, maxEquipment: null, maxStorageMB: null },
            ]);
            mockPrisma.user.count.mockResolvedValue(1);
            mockPrisma.facility.count.mockResolvedValue(8); // over 1

            const violations = await service.detectViolations();

            expect(violations).toHaveLength(1);
            expect(violations[0].violations).toContain('Facilities: 8/1');
        });

        it('should detect both user and facility violations on one company', async () => {
            mockPrisma.company.findMany.mockResolvedValue([
                { id: 'c-1', name: 'Problematic', plan: 'free', maxUsers: null, maxFacilities: null, maxEquipment: null, maxStorageMB: null },
            ]);
            mockPrisma.user.count.mockResolvedValue(20);
            mockPrisma.facility.count.mockResolvedValue(10);

            const violations = await service.detectViolations();

            expect(violations).toHaveLength(1);
            expect(violations[0].violations).toHaveLength(2);
        });

        it('should detect a company that exceeds its equipment limit', async () => {
            mockPrisma.company.findMany.mockResolvedValue([
                { id: 'c-1', name: 'Full Yard', plan: 'free', maxUsers: null, maxFacilities: null, maxEquipment: null, maxStorageMB: null },
            ]);
            mockPrisma.part.count.mockResolvedValue(150);

            const violations = await service.detectViolations();

            expect(violations).toHaveLength(1);
            expect(violations[0].violations).toEqual(['Equipment: 150/100']);
        });

        it('should not flag sites on a paid plan with a stale stored site limit', async () => {
            mockPrisma.company.findMany.mockResolvedValue([
                { id: 'c-1', name: 'Fleet', plan: 'pro', maxUsers: 25, maxFacilities: 4, maxEquipment: null, maxStorageMB: null },
            ]);
            mockPrisma.facility.count.mockResolvedValue(10);

            await expect(service.detectViolations()).resolves.toEqual([]);
        });

        it('should return empty array when there are no companies', async () => {
            mockPrisma.company.findMany.mockResolvedValue([]);

            const violations = await service.detectViolations();

            expect(violations).toEqual([]);
        });

        it('should not report companies that are exactly at their limits', async () => {
            mockPrisma.company.findMany.mockResolvedValue([
                { id: 'c-1', name: 'Borderline', plan: 'basic', maxUsers: null, maxFacilities: null, maxEquipment: null, maxStorageMB: null },
            ]);
            mockPrisma.user.count.mockResolvedValue(8); // exactly at limit
            mockPrisma.facility.count.mockResolvedValue(1);

            const violations = await service.detectViolations();

            // detectViolations uses > (strict greater than)
            expect(violations).toEqual([]);
        });

        it('should respect DB overrides in violation detection', async () => {
            mockPrisma.company.findMany.mockResolvedValue([
                { id: 'c-1', name: 'Custom Limits', plan: 'free', maxUsers: 100, maxFacilities: 50, maxEquipment: null, maxStorageMB: null },
            ]);
            mockPrisma.user.count.mockResolvedValue(50); // under custom limit of 100
            mockPrisma.facility.count.mockResolvedValue(30); // under custom limit of 50

            const violations = await service.detectViolations();

            expect(violations).toEqual([]);
        });

        it('should handle multiple companies with mixed violation statuses', async () => {
            mockPrisma.company.findMany.mockResolvedValue([
                { id: 'c-1', name: 'Good', plan: 'enterprise', maxUsers: null, maxFacilities: null, maxEquipment: null, maxStorageMB: null },
                { id: 'c-2', name: 'Bad', plan: 'basic', maxUsers: null, maxFacilities: null, maxEquipment: null, maxStorageMB: null },
            ]);
            // First company: 100 users (under 999), 50 facilities (under 999)
            // Second company: 9 users (over 8), 1 facility
            mockPrisma.user.count
                .mockResolvedValueOnce(100)
                .mockResolvedValueOnce(9);
            mockPrisma.facility.count
                .mockResolvedValueOnce(50)
                .mockResolvedValueOnce(1);

            const violations = await service.detectViolations();

            expect(violations).toHaveLength(1);
            expect(violations[0].companyId).toBe('c-2');
            expect(violations[0].companyName).toBe('Bad');
        });
    });

    // ═══════════════════════════════════════════════════════════════════════
    // ═══════════════════════════════════════════════════════════════════════

    describe('free plan (open sign-up)', () => {
        it('defines the permanent free limits and no paid features', () => {
            expect(PLAN_DEFINITIONS.free).toEqual({
                maxUsers: 3,
                maxFacilities: 1,
                maxEquipment: 100,
                maxStorageMB: 250,
                aiAssistsPerMonth: 20,
                features: { customDomain: false, apiAccess: false, advancedReports: false, twoFactor: false },
            });
        });

        it('admits the 3rd user and rejects the 4th', async () => {
            mockPrisma.company.findUnique.mockResolvedValue(mockCompany({ plan: 'free', maxUsers: 3, maxFacilities: 1 }));
            mockPrisma.user.count.mockResolvedValue(2);
            await expect(service.canCreateUser('company-1')).resolves.toMatchObject({ allowed: true, max: 3 });

            mockPrisma.user.count.mockResolvedValue(3);
            const rejected = await service.canCreateUser('company-1');
            expect(rejected.allowed).toBe(false);
            expect(rejected.reason).toContain('User limit reached (3)');
        });

        it('rejects a second facility', async () => {
            mockPrisma.company.findUnique.mockResolvedValue(mockCompany({ plan: 'free', maxUsers: 3, maxFacilities: 1 }));
            mockPrisma.facility.count.mockResolvedValue(0);
            await expect(service.canCreateFacility('company-1')).resolves.toMatchObject({ allowed: true, max: 1 });

            mockPrisma.facility.count.mockResolvedValue(1);
            const rejected = await service.canCreateFacility('company-1');
            expect(rejected.allowed).toBe(false);
            expect(rejected.reason).toContain('Facility limit reached (1)');
        });

        it('falls back to the free plan table when the company overrides are empty and keeps API access off', async () => {
            mockPrisma.company.findUnique.mockResolvedValue(mockCompany({ plan: 'free' }));
            const limits = await service.getEffectiveLimits('company-1');
            expect(limits).toMatchObject({ maxUsers: 3, maxFacilities: 1, maxEquipment: 100, maxStorageMB: 250, aiAssistsPerMonth: 20 });
            expect(limits.features.apiAccess).toBe(false);
        });
    });

    describe('singleton export', () => {
        it('should export a singleton instance of PlanService', () => {
            expect(planService).toBeInstanceOf(PlanService);
        });
    });
});
