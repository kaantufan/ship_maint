import { Prisma } from '@prisma/client';
import { PLAN_DEFINITIONS } from './planDefinitions';

export type TenantQuotaResource = 'user' | 'facility';

export interface TenantQuotaCheck {
    allowed: boolean;
    current: number;
    max: number;
}

/**
 * Serialize quota-increasing writes on the tenant row and re-check usage in
 * the caller's transaction. Middleware checks remain a fast UX guard, but
 * this is the authoritative commit-time invariant.
 */
export async function lockAndCheckTenantQuota(
    tx: any,
    companyId: string,
    resource: TenantQuotaResource,
): Promise<TenantQuotaCheck> {
    await tx.$queryRaw(Prisma.sql`
        SELECT "id"
        FROM "companies"
        WHERE "id" = ${companyId}
        FOR UPDATE
    `);
    const company = await tx.company.findUnique({
        where: { id: companyId },
        select: { plan: true, maxUsers: true, maxFacilities: true },
    });
    if (!company) throw new Error('Company not found');

    const defaults = PLAN_DEFINITIONS[company.plan] || PLAN_DEFINITIONS.basic;
    if (resource === 'user') {
        const max = company.maxUsers || defaults.maxUsers;
        const current = await tx.user.count({
            where: { companyId, isActive: true, deletedAt: null },
        });
        return { allowed: current < max, current, max };
    }

    const max = company.maxFacilities || defaults.maxFacilities;
    const current = await tx.facility.count({
        where: { companyId, isActive: true, deletedAt: null },
    });
    return { allowed: current < max, current, max };
}
