import { Prisma } from '@prisma/client';
import { invalidateUserCacheAcrossInstances } from '../middleware/auth';
import { disconnectPersonnelSocketsAcrossInstances } from '../socket/socketServer';
import { HttpError } from '../utils/errors';
import { nextAuthorizationUpdatedAt } from '../utils/userAuthorizationVersion';

export const RESERVED_TENANT_SUBDOMAINS = new Set([
    'admin', 'api', 'www', 'app', 'mail', 'smtp', 'ftp', 'ns1', 'ns2', 'cdn', 'static', 'assets',
]);

export const DEFAULT_TENANT_LIMITS = {
    basic: { maxUsers: 10, maxFacilities: 5 },
    pro: { maxUsers: 50, maxFacilities: 20 },
    enterprise: { maxUsers: 999, maxFacilities: 999 },
} as const;

export const DEFAULT_RANKS = [
    { name: 'Chief Engineer', level: 1, canApprove: true, department: 'TECHNICAL', permissions: ['MAINTENANCE_VIEW', 'MAINTENANCE_CREATE', 'MAINTENANCE_APPROVE', 'WORK_ORDER_VIEW', 'WORK_ORDER_CREATE', 'WORK_ORDER_MANAGE', 'INVENTORY_VIEW', 'INVENTORY_MANAGE', 'DOCUMENT_MANAGE'] },
    { name: '2nd Engineer', level: 2, canApprove: false, department: 'TECHNICAL', permissions: ['MAINTENANCE_VIEW', 'MAINTENANCE_CREATE', 'WORK_ORDER_VIEW', 'WORK_ORDER_CREATE', 'INVENTORY_VIEW'] },
    { name: 'Technician', level: 3, canApprove: false, department: 'TECHNICAL', permissions: ['MAINTENANCE_VIEW', 'MAINTENANCE_CREATE', 'WORK_ORDER_VIEW', 'INVENTORY_VIEW'] },
] as const;

export const DEFAULT_FACILITY_TYPES = [
    { name: 'Vessel', description: 'Maritime vessels' },
    { name: 'Workshop', description: 'Maintenance workshop' },
    { name: 'Facility', description: 'Shore facility / factory' },
] as const;

export const DEFAULT_MAINTENANCE_TYPES = [
    { name: 'Periodic Maintenance', description: 'Scheduled periodic maintenance', color: '#3B82F6' },
    { name: 'Corrective Maintenance', description: 'Maintenance due to failure', color: '#EF4444' },
    { name: 'Overhaul', description: 'Comprehensive overhaul', color: '#F59E0B' },
    { name: 'Emergency Repair', description: 'Emergency repair', color: '#DC2626' },
] as const;

export class TenantMembershipChangedError extends Error {
    constructor() {
        super('Tenant membership changed before authorization barriers were prepared');
        this.name = 'TenantMembershipChangedError';
    }
}

export function sortedUniqueIds(ids: string[]): string[] {
    return [...new Set(ids)].sort();
}

export function sameIds(left: string[], right: string[]): boolean {
    return left.length === right.length && left.every((id, index) => id === right[index]);
}

export async function findTenantUserIds(db: any, companyId: string): Promise<string[]> {
    const users = await db.user.findMany({
        where: { companyId },
        select: { id: true },
        orderBy: { id: 'asc' },
    });
    return sortedUniqueIds(users.map((user: { id: string }) => user.id));
}

export async function lockTenantUsers(tx: any, companyId: string, userIds: string[]): Promise<void> {
    if (userIds.length === 0) return;
    await tx.$queryRaw(Prisma.sql`
        SELECT "id" FROM "users"
        WHERE "companyId" = ${companyId}
          AND "id" IN (${Prisma.join(userIds)})
        ORDER BY "id"
        FOR UPDATE
    `);
}

export async function lockTenantCompany(tx: any, companyId: string): Promise<void> {
    await tx.$queryRaw(Prisma.sql`
        SELECT "id" FROM "companies"
        WHERE "id" = ${companyId}
        FOR UPDATE
    `);
}

export async function bumpTenantUserAuthorizationRevisions(
    tx: any,
    companyId: string,
    users: Array<{ id: string; updatedAt: Date }>,
): Promise<void> {
    if (users.length === 0) return;
    const maximumPrevious = Math.max(...users.map((user) => user.updatedAt.getTime()));
    const updatedAt = nextAuthorizationUpdatedAt(new Date(maximumPrevious));
    const chunkSize = 500;
    for (let offset = 0; offset < users.length; offset += chunkSize) {
        const chunk = users.slice(offset, offset + chunkSize);
        const result = await tx.user.updateMany({
            where: {
                companyId,
                OR: chunk.map((user) => ({ id: user.id, updatedAt: user.updatedAt })),
            },
            data: { updatedAt },
        });
        if (result.count !== chunk.length) {
            throw new HttpError(409, 'TENANT_USER_REVISION_CONFLICT', 'Tenant authorization state changed concurrently');
        }
    }
}

export async function propagateTenantAuthorizationChange(
    companyId: string,
    userIds: string[],
    reason: string,
): Promise<void> {
    const ids = sortedUniqueIds(userIds);
    const outcomes: PromiseSettledResult<void>[] = new Array(ids.length);
    let nextIndex = 0;
    const worker = async () => {
        while (true) {
            const index = nextIndex;
            nextIndex += 1;
            if (index >= ids.length) return;
            const userId = ids[index];
            try {
                const effects = await Promise.allSettled([
                    invalidateUserCacheAcrossInstances(userId),
                    disconnectPersonnelSocketsAcrossInstances(companyId, [userId], reason),
                ]);
                if (effects.some((effect) => effect.status === 'rejected')) {
                    throw new Error('Tenant authorization propagation was not accepted');
                }
                outcomes[index] = { status: 'fulfilled', value: undefined };
            } catch (error) {
                outcomes[index] = { status: 'rejected', reason: error };
            }
        }
    };
    await Promise.all(Array.from({ length: Math.min(16, ids.length) }, () => worker()));
    if (outcomes.some((outcome) => outcome.status === 'rejected')) {
        throw new HttpError(
            503,
            'TENANT_AUTHORIZATION_PROPAGATION_FAILED',
            'The tenant change committed but authorization propagation is incomplete',
        );
    }
}
