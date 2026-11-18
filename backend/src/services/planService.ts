import { Prisma } from '@prisma/client';
import { prisma } from '../config/database';
import { getTenantPrisma } from '../config/tenantPrisma';
import { PLAN_DEFINITIONS } from './planDefinitions';

export { PLAN_DEFINITIONS } from './planDefinitions';

// B-02: Tenant-scoped migration.
// Single-tenant ops (getEffectiveLimits, canCreateUser, canCreateFacility, getUsage)
// now use getTenantPrisma(companyId) → auto-filtered user/facility queries.
// Platform-wide detectViolations keeps global `prisma` (intentional — scans all tenants).

/**
 * Plan definitions — single source of truth for plan limits.
 * DB values (company.maxUsers, company.maxFacilities) override these defaults.
 */
export interface PlanUsage {
    currentUsers: number;
    maxUsers: number;
    currentFacilities: number;
    maxFacilities: number;
    plan: string;
    isOverLimit: boolean;
    gracePeriodEndsAt: Date | null;
}

type EffectiveLimitCompanySelect = {
    plan: true,
    maxUsers: true,
    maxFacilities: true,
    features: true,
    subscriptionEndDate: true,
    trialEndsAt: true,
    status: true,
};

type EffectiveLimitCompany = Prisma.CompanyGetPayload<{
    select: EffectiveLimitCompanySelect;
}>;

/** Minimal database capability required to read the company plan limits. */
export interface EffectiveLimitDb {
    company: {
        findUnique(args: {
            where: { id: string };
            select: EffectiveLimitCompanySelect;
        }): Promise<EffectiveLimitCompany | null>;
    };
}

type PlanDb = EffectiveLimitDb | Prisma.TransactionClient | typeof prisma;


/**
 * Centralized plan enforcement service.
 * All plan limit checks should go through this service.
 */
export class PlanService {
    /**
     * Get the effective limits for a company.
     * DB overrides take precedence over plan defaults.
     */
    async getEffectiveLimits(companyId: string, db: PlanDb = prisma) {
        const company = await db.company.findUnique({
            where: { id: companyId },
            select: {
                plan: true,
                maxUsers: true,
                maxFacilities: true,
                features: true,
                subscriptionEndDate: true,
                trialEndsAt: true,
                status: true,
            } satisfies EffectiveLimitCompanySelect,
        });

        if (!company) throw new Error('Company not found');

        const planDefaults = PLAN_DEFINITIONS[company.plan] || PLAN_DEFINITIONS.basic;

        return {
            plan: company.plan,
            maxUsers: company.maxUsers || planDefaults.maxUsers,
            maxFacilities: company.maxFacilities || planDefaults.maxFacilities,
            maxStorageMB: planDefaults.maxStorageMB,
            maxAiAssistsPerUser: planDefaults.maxAiAssistsPerUser,
            features: {
                ...planDefaults.features,
                ...(typeof company.features === 'object' && company.features !== null ? company.features as Record<string, boolean> : {}),
            },
            status: company.status,
        };
    }

    /**
     * Check if a company can create a new user.
     */
    async canCreateUser(companyId: string): Promise<{ allowed: boolean; reason?: string; current: number; max: number }> {
        const limits = await this.getEffectiveLimits(companyId);
        const db = getTenantPrisma(companyId);
        // Extension auto-filters by companyId + deletedAt
        const currentCount = await db.user.count({ where: { isActive: true } });

        if (currentCount >= limits.maxUsers) {
            return {
                allowed: false,
                reason: `User limit reached (${limits.maxUsers}). Please upgrade your plan.`,
                current: currentCount,
                max: limits.maxUsers,
            };
        }

        return { allowed: true, current: currentCount, max: limits.maxUsers };
    }

    /**
     * Check if a company can create a new facility.
     */
    async canCreateFacility(companyId: string): Promise<{ allowed: boolean; reason?: string; current: number; max: number }> {
        const limits = await this.getEffectiveLimits(companyId);
        const db = getTenantPrisma(companyId);
        // Extension auto-filters by companyId + deletedAt
        const currentCount = await db.facility.count({});

        if (currentCount >= limits.maxFacilities) {
            return {
                allowed: false,
                reason: `Facility limit reached (${limits.maxFacilities}). Please upgrade your plan.`,
                current: currentCount,
                max: limits.maxFacilities,
            };
        }

        return { allowed: true, current: currentCount, max: limits.maxFacilities };
    }

    /**
     * Check if a company has access to a specific feature.
     */
    async canUseFeature(companyId: string, feature: string): Promise<boolean> {
        const limits = await this.getEffectiveLimits(companyId);
        return (limits.features as any)[feature] === true;
    }

    /**
     * Get full usage report for a company.
     */
    async getUsage(companyId: string): Promise<PlanUsage> {
        const limits = await this.getEffectiveLimits(companyId);
        const db = getTenantPrisma(companyId);

        const [currentUsers, currentFacilities] = await Promise.all([
            db.user.count({ where: { isActive: true } }),
            db.facility.count({}),
        ]);

        return {
            currentUsers,
            maxUsers: limits.maxUsers,
            currentFacilities,
            maxFacilities: limits.maxFacilities,
            plan: limits.plan,
            isOverLimit: currentUsers > limits.maxUsers || currentFacilities > limits.maxFacilities,
            gracePeriodEndsAt: null, // Grace period not applicable — enforcement handled at plan level
        };
    }

    /**
     * Detect all companies that are over their plan limits.
     * Used by the plan violation audit job.
     */
    async detectViolations(): Promise<Array<{ companyId: string; companyName: string; violations: string[] }>> {
        const companies = await prisma.company.findMany({
            where: { isActive: true },
            select: { id: true, name: true, plan: true, maxUsers: true, maxFacilities: true },
        });

        const violations: Array<{ companyId: string; companyName: string; violations: string[] }> = [];

        for (const company of companies) {
            const planDefaults = PLAN_DEFINITIONS[company.plan] || PLAN_DEFINITIONS.basic;
            const maxUsers = company.maxUsers || planDefaults.maxUsers;
            const maxFacilities = company.maxFacilities || planDefaults.maxFacilities;

            const [userCount, facilityCount] = await Promise.all([
                prisma.user.count({ where: { companyId: company.id, isActive: true, deletedAt: null } }),
                prisma.facility.count({ where: { companyId: company.id, deletedAt: null } }),
            ]);

            const companyViolations: string[] = [];
            if (userCount > maxUsers) {
                companyViolations.push(`Users: ${userCount}/${maxUsers}`);
            }
            if (facilityCount > maxFacilities) {
                companyViolations.push(`Facilities: ${facilityCount}/${maxFacilities}`);
            }

            if (companyViolations.length > 0) {
                violations.push({
                    companyId: company.id,
                    companyName: company.name,
                    violations: companyViolations,
                });
            }
        }

        return violations;
    }
}

// Singleton instance
export const planService = new PlanService();
