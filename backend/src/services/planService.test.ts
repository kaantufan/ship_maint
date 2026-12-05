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

        service = new PlanService();
    });

    // ═══════════════════════════════════════════════════════════════════════
    // PLAN_DEFINITIONS
    // ═══════════════════════════════════════════════════════════════════════

    describe('PLAN_DEFINITIONS', () => {
        it('should define the exact Fleet Pilot (evaluation) limits', () => {
            expect(PLAN_DEFINITIONS.evaluation).toEqual({
                maxUsers: 5,
                maxFacilities: 1,
                maxStorageMB: 250,
                maxAiAssistsPerUser: 50,
                features: {
                    customDomain: false,
                    apiAccess: true,
                    advancedReports: true,
                    twoFactor: true,
                },
            });
        });

        it('should define correct limits for basic plan', () => {
            expect(PLAN_DEFINITIONS.basic).toEqual({
                maxUsers: 5,
                maxFacilities: 1,
                maxStorageMB: 250,
                maxAiAssistsPerUser: 50,
                features: {
                    customDomain: true,
                    apiAccess: true,
                    advancedReports: true,
                    twoFactor: true,
                },
            });
        });

        it('should define the new fixed limits for team', () => {
            expect(PLAN_DEFINITIONS.team).toEqual({
                maxUsers: 6,
                maxFacilities: 2,
                maxStorageMB: 1024,
                maxAiAssistsPerUser: 80,
                features: {
                    customDomain: true,
                    apiAccess: true,
                    advancedReports: true,
                    twoFactor: true,
                },
            });
        });

        it('should define correct limits for pro plan', () => {
            expect(PLAN_DEFINITIONS.pro).toEqual({
                maxUsers: 999,
                maxFacilities: 4,
                maxStorageMB: 5120,
                maxAiAssistsPerUser: 130,
                features: {
                    customDomain: true,
                    apiAccess: true,
                    advancedReports: true,
                    twoFactor: true,
                },
            });
        });

        it('should define correct limits for enterprise plan', () => {
            expect(PLAN_DEFINITIONS.enterprise).toEqual({
                maxUsers: 999,
                maxFacilities: 999,
                maxStorageMB: 102400,
                maxAiAssistsPerUser: 200,
                features: {
                    customDomain: true,
                    apiAccess: true,
                    advancedReports: true,
                    twoFactor: true,
                },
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
            expect(limits.maxUsers).toBe(5);
            expect(limits.maxFacilities).toBe(1);
            expect(limits.maxStorageMB).toBe(250);
            expect(limits.maxAiAssistsPerUser).toBe(50);
            expect(limits.features.customDomain).toBe(true);
            expect(limits.features.apiAccess).toBe(true);
        });

        it('should return exact evaluation limits including per-user monthly AI assists', async () => {
            mockPrisma.company.findUnique.mockResolvedValue(mockCompany({
                plan: 'evaluation',
                maxUsers: 40,
                maxFacilities: 8,
            }));

            const limits = await service.getEffectiveLimits('company-1');

            expect(limits).toMatchObject({
                plan: 'evaluation',
                maxUsers: 40,
                maxFacilities: 8,
                maxStorageMB: 250,
                maxAiAssistsPerUser: 50,
            });
        });

        it('should return pro plan defaults when company is on pro plan', async () => {
            mockPrisma.company.findUnique.mockResolvedValue(mockCompany({ plan: 'pro' }));

            const limits = await service.getEffectiveLimits('company-1');

            expect(limits.plan).toBe('pro');
            expect(limits.maxUsers).toBe(999);
            expect(limits.maxFacilities).toBe(4);
            expect(limits.maxStorageMB).toBe(5120);
            expect(limits.maxAiAssistsPerUser).toBe(130);
            expect(limits.features.customDomain).toBe(true);
            expect(limits.features.apiAccess).toBe(true);
        });

        it.each([
            ['basic', 'Starter', 50],
            ['team', 'Team', 80],
            ['pro', 'Pro', 130],
            ['enterprise', 'Enterprise', 200],
        ])('should expose the per-user AI assist default for the %s (%s) package', async (plan, _name, expected) => {
            mockPrisma.company.findUnique.mockResolvedValue(mockCompany({ plan }));

            const limits = await service.getEffectiveLimits('company-1');

            expect(limits.maxAiAssistsPerUser).toBe(expected);
        });

        it('should use DB overrides when company has custom maxUsers/maxFacilities', async () => {
            mockPrisma.company.findUnique.mockResolvedValue(
                mockCompany({ plan: 'basic', maxUsers: 25, maxFacilities: 12 })
            );

            const limits = await service.getEffectiveLimits('company-1');

            expect(limits.maxUsers).toBe(25);
            expect(limits.maxFacilities).toBe(12);
            // Storage should still come from plan defaults
            expect(limits.maxStorageMB).toBe(250);
        });

        it('should keep company overrides above fixed package limits for controlled contracts', async () => {
            mockPrisma.company.findUnique.mockResolvedValue(
                mockCompany({ plan: 'enterprise', maxUsers: 75, maxFacilities: 6 })
            );

            const limits = await service.getEffectiveLimits('company-1');

            expect(limits.maxUsers).toBe(75);
            expect(limits.maxFacilities).toBe(6);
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

            expect(limits.maxUsers).toBe(5);
            expect(limits.maxFacilities).toBe(1);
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
            mockPrisma.user.count.mockResolvedValue(1); // 1 of 5

            const result = await service.canCreateUser('company-1');

            expect(result.allowed).toBe(true);
            expect(result.current).toBe(1);
            expect(result.max).toBe(5);
            expect(result.reason).toBeUndefined();
        });

        it('should deny creation when user count is at the limit', async () => {
            mockPrisma.company.findUnique.mockResolvedValue(mockCompany({ plan: 'basic' }));
            mockPrisma.user.count.mockResolvedValue(5); // exactly at limit

            const result = await service.canCreateUser('company-1');

            expect(result.allowed).toBe(false);
            expect(result.current).toBe(5);
            expect(result.max).toBe(5);
            expect(result.reason).toContain('User limit reached');
            expect(result.reason).toContain('5');
        });

        it('should deny creation when user count exceeds the limit', async () => {
            mockPrisma.company.findUnique.mockResolvedValue(mockCompany({ plan: 'basic' }));
            mockPrisma.user.count.mockResolvedValue(6); // over limit

            const result = await service.canCreateUser('company-1');

            expect(result.allowed).toBe(false);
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
            mockPrisma.company.findUnique.mockResolvedValue(mockCompany({ plan: 'basic' }));
            mockPrisma.facility.count.mockResolvedValue(0); // 0 of 1

            const result = await service.canCreateFacility('company-1');

            expect(result.allowed).toBe(true);
            expect(result.current).toBe(0);
            expect(result.max).toBe(1);
        });

        it('should deny creation when facility count is at the limit', async () => {
            mockPrisma.company.findUnique.mockResolvedValue(mockCompany({ plan: 'basic' }));
            mockPrisma.facility.count.mockResolvedValue(1); // exactly at limit

            const result = await service.canCreateFacility('company-1');

            expect(result.allowed).toBe(false);
            expect(result.reason).toContain('Facility limit reached');
            expect(result.reason).toContain('1');
        });

        it('should respect DB override for maxFacilities', async () => {
            mockPrisma.company.findUnique.mockResolvedValue(
                mockCompany({ plan: 'basic', maxFacilities: 50 })
            );
            mockPrisma.facility.count.mockResolvedValue(20);

            const result = await service.canCreateFacility('company-1');

            expect(result.allowed).toBe(true);
            expect(result.max).toBe(50);
        });

        it('should allow pro plan below the four-facility limit', async () => {
            mockPrisma.company.findUnique.mockResolvedValue(mockCompany({ plan: 'pro' }));
            mockPrisma.facility.count.mockResolvedValue(3);

            const result = await service.canCreateFacility('company-1');

            expect(result.allowed).toBe(true);
            expect(result.max).toBe(4);
        });

        it('should deny pro plan at the four-facility limit', async () => {
            mockPrisma.company.findUnique.mockResolvedValue(mockCompany({ plan: 'pro' }));
            mockPrisma.facility.count.mockResolvedValue(4);

            const result = await service.canCreateFacility('company-1');

            expect(result.allowed).toBe(false);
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

            const usage = await service.getUsage('company-1');

            expect(usage).toEqual({
                currentUsers: 10,
                maxUsers: 999,
                currentFacilities: 1,
                maxFacilities: 4,
                plan: 'pro',
                isOverLimit: false,
                gracePeriodEndsAt: null,
            });
        });

        it('should report isOverLimit when users exceed limit', async () => {
            mockPrisma.company.findUnique.mockResolvedValue(mockCompany({ plan: 'basic' }));
            mockPrisma.user.count.mockResolvedValue(6); // over 5
            mockPrisma.facility.count.mockResolvedValue(1);

            const usage = await service.getUsage('company-1');

            expect(usage.isOverLimit).toBe(true);
        });

        it('should report isOverLimit when facilities exceed limit', async () => {
            mockPrisma.company.findUnique.mockResolvedValue(mockCompany({ plan: 'basic' }));
            mockPrisma.user.count.mockResolvedValue(1);
            mockPrisma.facility.count.mockResolvedValue(2); // over 1

            const usage = await service.getUsage('company-1');

            expect(usage.isOverLimit).toBe(true);
        });

        it('should NOT report isOverLimit when at exactly the limit', async () => {
            mockPrisma.company.findUnique.mockResolvedValue(mockCompany({ plan: 'basic' }));
            mockPrisma.user.count.mockResolvedValue(5); // exactly at limit
            mockPrisma.facility.count.mockResolvedValue(1); // exactly at limit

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
                { id: 'c-1', name: 'Good Company', plan: 'basic', maxUsers: null, maxFacilities: null },
            ]);
            mockPrisma.user.count.mockResolvedValue(1);
            mockPrisma.facility.count.mockResolvedValue(1);

            const violations = await service.detectViolations();

            expect(violations).toEqual([]);
        });

        it('should detect a company that exceeds user limits', async () => {
            mockPrisma.company.findMany.mockResolvedValue([
                { id: 'c-1', name: 'Over Company', plan: 'basic', maxUsers: null, maxFacilities: null },
            ]);
            mockPrisma.user.count.mockResolvedValue(6); // over 5
            mockPrisma.facility.count.mockResolvedValue(1);

            const violations = await service.detectViolations();

            expect(violations).toHaveLength(1);
            expect(violations[0].companyId).toBe('c-1');
            expect(violations[0].violations).toContain('Users: 6/5');
        });

        it('should detect a company that exceeds facility limits', async () => {
            mockPrisma.company.findMany.mockResolvedValue([
                { id: 'c-1', name: 'Big Company', plan: 'basic', maxUsers: null, maxFacilities: null },
            ]);
            mockPrisma.user.count.mockResolvedValue(1);
            mockPrisma.facility.count.mockResolvedValue(8); // over 1

            const violations = await service.detectViolations();

            expect(violations).toHaveLength(1);
            expect(violations[0].violations).toContain('Facilities: 8/1');
        });

        it('should detect both user and facility violations on one company', async () => {
            mockPrisma.company.findMany.mockResolvedValue([
                { id: 'c-1', name: 'Problematic', plan: 'basic', maxUsers: null, maxFacilities: null },
            ]);
            mockPrisma.user.count.mockResolvedValue(20);
            mockPrisma.facility.count.mockResolvedValue(10);

            const violations = await service.detectViolations();

            expect(violations).toHaveLength(1);
            expect(violations[0].violations).toHaveLength(2);
        });

        it('should return empty array when there are no companies', async () => {
            mockPrisma.company.findMany.mockResolvedValue([]);

            const violations = await service.detectViolations();

            expect(violations).toEqual([]);
        });

        it('should not report companies that are exactly at their limits', async () => {
            mockPrisma.company.findMany.mockResolvedValue([
                { id: 'c-1', name: 'Borderline', plan: 'basic', maxUsers: null, maxFacilities: null },
            ]);
            mockPrisma.user.count.mockResolvedValue(5); // exactly at limit
            mockPrisma.facility.count.mockResolvedValue(1); // exactly at limit

            const violations = await service.detectViolations();

            // detectViolations uses > (strict greater than)
            expect(violations).toEqual([]);
        });

        it('should respect DB overrides in violation detection', async () => {
            mockPrisma.company.findMany.mockResolvedValue([
                { id: 'c-1', name: 'Custom Limits', plan: 'basic', maxUsers: 100, maxFacilities: 50 },
            ]);
            mockPrisma.user.count.mockResolvedValue(50); // under custom limit of 100
            mockPrisma.facility.count.mockResolvedValue(30); // under custom limit of 50

            const violations = await service.detectViolations();

            expect(violations).toEqual([]);
        });

        it('should handle multiple companies with mixed violation statuses', async () => {
            mockPrisma.company.findMany.mockResolvedValue([
                { id: 'c-1', name: 'Good', plan: 'enterprise', maxUsers: null, maxFacilities: null },
                { id: 'c-2', name: 'Bad', plan: 'basic', maxUsers: null, maxFacilities: null },
            ]);
            // First company: 100 users (under 999), 50 facilities (under 999)
            // Second company: 6 users (over 5), 1 facility (at 1)
            mockPrisma.user.count
                .mockResolvedValueOnce(100)
                .mockResolvedValueOnce(6);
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
                maxStorageMB: 250,
                maxAiAssistsPerUser: 10,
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
            expect(limits).toMatchObject({ maxUsers: 3, maxFacilities: 1, maxStorageMB: 250, maxAiAssistsPerUser: 10 });
            expect(limits.features.apiAccess).toBe(false);
        });
    });

    describe('singleton export', () => {
        it('should export a singleton instance of PlanService', () => {
            expect(planService).toBeInstanceOf(PlanService);
        });
    });
});
