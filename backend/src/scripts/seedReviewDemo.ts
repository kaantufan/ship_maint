import { UserRole, UserStatus, WorkOrderPriority, WorkOrderStatus, WorkOrderType, CriticalLevel } from '@prisma/client';
import { prisma } from '../config/database';
import { getTenantPrisma } from '../config/tenantPrisma';
import { buildScanUrl } from '../services/qrCodeService';
import { lockAndCheckTenantQuota } from '../services/tenantQuotaService';

/**
 * Gives ONE existing, young Free-plan tenant a small realistic data set for App Store review:
 * one facility, nine assets (QR codes derive from the asset ids), eight work orders with
 * yes/no checklists, four assets carrying a meter. Everything is written through the
 * tenant-scoped client in one transaction and is refused for any other kind of tenant.
 *
 *   node dist/scripts/seedReviewDemo.js --company <subdomain> [--dry-run]
 */

export const REVIEW_DEMO_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
export const REVIEW_DEMO_NUMBER_PREFIX = 'RVW-';
const HOUR_MS = 60 * 60 * 1000;

export type ReviewDemoRefusal =
    | 'TENANT_NOT_FOUND'
    | 'TENANT_NOT_FREE_PLAN'
    | 'TENANT_NOT_ACTIVE'
    | 'TENANT_TOO_OLD'
    | 'TENANT_HAS_WORK_ORDERS'
    | 'TENANT_HAS_MULTIPLE_FACILITIES'
    | 'TENANT_HAS_NO_OWNER'
    | 'FACILITY_LIMIT_REACHED'
    | 'EQUIPMENT_LIMIT_REACHED';

export class ReviewDemoRefusedError extends Error {
    constructor(readonly code: ReviewDemoRefusal) {
        super(code);
        this.name = 'ReviewDemoRefusedError';
    }
}

/** A bad command line: the message is safe to print. */
export class ReviewDemoUsageError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'ReviewDemoUsageError';
    }
}

export interface ReviewDemoGuardInput {
    plan: string;
    status: string;
    isActive: boolean;
    createdAt: Date;
    now: Date;
    workOrderCount: number;
    facilityCount: number;
}

/** The only gate between this script and a real customer: free, active, younger than 30 days, no work orders. */
export function assertReviewDemoEligible(input: ReviewDemoGuardInput): void {
    if (input.plan !== 'free') throw new ReviewDemoRefusedError('TENANT_NOT_FREE_PLAN');
    if (!input.isActive || input.status !== 'active') throw new ReviewDemoRefusedError('TENANT_NOT_ACTIVE');
    const age = input.now.getTime() - input.createdAt.getTime();
    // A creation date in the future is as untrustworthy as an old one.
    if (!Number.isFinite(age) || age < 0 || age >= REVIEW_DEMO_MAX_AGE_MS) throw new ReviewDemoRefusedError('TENANT_TOO_OLD');
    if (input.workOrderCount !== 0) throw new ReviewDemoRefusedError('TENANT_HAS_WORK_ORDERS');
    if (input.facilityCount > 1) throw new ReviewDemoRefusedError('TENANT_HAS_MULTIPLE_FACILITIES');
}

export interface ReviewDemoAsset {
    partNumber: string;
    name: string;
    description: string;
    criticality: CriticalLevel;
    systemIndex: number;
    /** Present when the asset carries a running-hours meter (the mobile app then asks for a reading). */
    meterHours?: number;
}

export interface ReviewDemoWorkOrder {
    number: string;
    title: string;
    description: string;
    priority: WorkOrderPriority;
    assetIndex: number;
    /** Due time relative to the seeding moment, in hours. Negative is overdue. */
    dueInHours: number;
    completed: boolean;
    checklist: readonly string[];
}

export interface ReviewDemoPlan {
    facility: { name: string; identifier: string };
    systems: ReadonlyArray<{ name: string; description: string }>;
    assets: readonly ReviewDemoAsset[];
    workOrders: readonly ReviewDemoWorkOrder[];
}

export const REVIEW_DEMO_PLAN: ReviewDemoPlan = Object.freeze({
    facility: { name: 'Main Plant', identifier: 'RVW-PLANT-01' },
    systems: [
        { name: 'Cooling water', description: 'Circulation, heat exchange and cooling tower' },
        { name: 'Compressed air', description: 'Compressor, dryer and receiver' },
        { name: 'Power distribution', description: 'Switchboard, standby generator and emergency lighting' },
    ],
    assets: [
        { partNumber: 'RVW-A01', name: 'Circulation pump P-101', description: 'Primary cooling water pump', criticality: CriticalLevel.HIGH, systemIndex: 0, meterHours: 1240.5 },
        { partNumber: 'RVW-A02', name: 'Heat exchanger HX-102', description: 'Plate heat exchanger', criticality: CriticalLevel.MEDIUM, systemIndex: 0 },
        { partNumber: 'RVW-A03', name: 'Cooling tower fan F-103', description: 'Belt driven axial fan', criticality: CriticalLevel.MEDIUM, systemIndex: 0, meterHours: 3120 },
        { partNumber: 'RVW-A04', name: 'Air compressor C-201', description: 'Screw compressor, 30 kW', criticality: CriticalLevel.CRITICAL, systemIndex: 1, meterHours: 8760 },
        { partNumber: 'RVW-A05', name: 'Air dryer D-202', description: 'Refrigerated dryer', criticality: CriticalLevel.MEDIUM, systemIndex: 1 },
        { partNumber: 'RVW-A06', name: 'Pressure vessel V-203', description: 'Compressed air receiver', criticality: CriticalLevel.HIGH, systemIndex: 1 },
        { partNumber: 'RVW-A07', name: 'Main switchboard SB-301', description: 'Low voltage distribution board', criticality: CriticalLevel.CRITICAL, systemIndex: 2 },
        { partNumber: 'RVW-A08', name: 'Standby generator G-302', description: 'Diesel standby set', criticality: CriticalLevel.HIGH, systemIndex: 2, meterHours: 412 },
        { partNumber: 'RVW-A09', name: 'Emergency lighting EL-303', description: 'Central battery lighting system', criticality: CriticalLevel.LOW, systemIndex: 2 },
    ],
    workOrders: [
        { number: 'RVW-001', title: 'Circulation pump P-101: 500 hour service', description: 'Planned service at the running-hours interval.', priority: WorkOrderPriority.HIGH, assetIndex: 0, dueInHours: -72, completed: false, checklist: ['Is the pump isolated and locked out?', 'Is the bearing temperature within the limit?', 'Is the shaft seal free of leaks?', 'Is the suction strainer clean?'] },
        { number: 'RVW-002', title: 'Air compressor C-201: weekly inspection', description: 'Weekly walk-round with a running-hours reading.', priority: WorkOrderPriority.MEDIUM, assetIndex: 3, dueInHours: -24, completed: false, checklist: ['Is the oil level between the marks?', 'Is the condensate drain working?', 'Are there any unusual noises or vibration?', 'Is the discharge pressure normal?'] },
        { number: 'RVW-003', title: 'Main switchboard SB-301: thermal scan', description: 'Thermal scan of the busbars and breakers under load.', priority: WorkOrderPriority.HIGH, assetIndex: 6, dueInHours: 1, completed: false, checklist: ['Are all panel covers closed and secured?', 'Is every busbar joint below the temperature limit?', 'Are the warning labels legible?'] },
        { number: 'RVW-004', title: 'Standby generator G-302: monthly test run', description: 'Start the set on no load and record the running hours.', priority: WorkOrderPriority.MEDIUM, assetIndex: 7, dueInHours: 2, completed: false, checklist: ['Is the fuel level above one half?', 'Did the set start on the first attempt?', 'Is the coolant level correct?', 'Are there any leaks after the run?'] },
        { number: 'RVW-005', title: 'Cooling tower fan F-103: belt and guard check', description: 'Check belt tension, guard and fan blades.', priority: WorkOrderPriority.MEDIUM, assetIndex: 2, dueInHours: 48, completed: false, checklist: ['Is the fan guard in place and undamaged?', 'Is the belt tension within the range?', 'Are the fan blades free of cracks?'] },
        { number: 'RVW-006', title: 'Pressure vessel V-203: safety valve check', description: 'Visual check of the safety valve and the vessel plate.', priority: WorkOrderPriority.HIGH, assetIndex: 5, dueInHours: 144, completed: false, checklist: ['Is the safety valve seal intact?', 'Is the vessel data plate readable?', 'Is the drain valve closed and dry?'] },
        { number: 'RVW-007', title: 'Heat exchanger HX-102: clean and inspect', description: 'Completed inspection with plates cleaned.', priority: WorkOrderPriority.MEDIUM, assetIndex: 1, dueInHours: -120, completed: true, checklist: ['Were the plates cleaned?', 'Are the gaskets in good condition?'] },
        { number: 'RVW-008', title: 'Emergency lighting EL-303: function test', description: 'Completed function test of the central battery system.', priority: WorkOrderPriority.LOW, assetIndex: 8, dueInHours: -216, completed: true, checklist: ['Did all luminaires light on battery?', 'Did the battery hold the rated duration?'] },
    ],
});

export interface ReviewDemoOptions {
    company: string;
    dryRun: boolean;
}

export function parseReviewDemoArgs(args: string[]): ReviewDemoOptions {
    let company: string | undefined;
    let dryRun = false;
    for (let index = 0; index < args.length; index += 1) {
        const argument = args[index];
        if (argument === '--dry-run') {
            if (dryRun) throw new ReviewDemoUsageError('Duplicate option: --dry-run');
            dryRun = true;
        } else if (argument === '--company') {
            const value = args[index + 1];
            if (company !== undefined) throw new ReviewDemoUsageError('Duplicate option: --company');
            if (!value || value.startsWith('--')) throw new ReviewDemoUsageError('--company requires a value');
            company = value.trim().toLowerCase();
            index += 1;
        } else {
            throw new ReviewDemoUsageError('Unknown command-line argument');
        }
    }
    if (!company || !/^[a-z0-9][a-z0-9-]{0,62}$/.test(company)) throw new ReviewDemoUsageError('--company must be a workspace subdomain');
    return { company, dryRun };
}

type TenantDb = ReturnType<typeof getTenantPrisma>;

export interface ReviewDemoDependencies {
    platformDb: Pick<typeof prisma, 'company'>;
    getTenantDb(companyId: string): TenantDb;
    scanUrl(entityId: string, subdomain: string): string;
    now(): Date;
}

export interface ReviewDemoSummary {
    status: 'DRY_RUN' | 'SEEDED' | 'ALREADY_SEEDED';
    company: string;
    facility: string;
    assets: number;
    workOrders: number;
    scanUrls: ReadonlyArray<{ partNumber: string; name: string; url: string }>;
}

const defaultDependencies: ReviewDemoDependencies = {
    platformDb: prisma,
    getTenantDb: getTenantPrisma,
    scanUrl: (entityId, subdomain) => buildScanUrl('part', entityId, subdomain),
    now: () => new Date(),
};

export async function seedReviewDemo(
    options: ReviewDemoOptions,
    dependencies: ReviewDemoDependencies = defaultDependencies,
): Promise<ReviewDemoSummary> {
    const plan = REVIEW_DEMO_PLAN;
    const now = dependencies.now();
    const company = await dependencies.platformDb.company.findUnique({
        where: { subdomain: options.company },
        select: { id: true, subdomain: true, plan: true, status: true, isActive: true, createdAt: true },
    });
    if (!company) throw new ReviewDemoRefusedError('TENANT_NOT_FOUND');
    const db = dependencies.getTenantDb(company.id);

    const readState = async (client: Pick<TenantDb, 'workOrder' | 'facility' | 'user'>) => {
        const [workOrderCount, seededCount, facilities, owner] = await Promise.all([
            client.workOrder.count({}),
            client.workOrder.count({ where: { workOrderNumber: { startsWith: REVIEW_DEMO_NUMBER_PREFIX } } }),
            client.facility.findMany({ where: { isActive: true }, select: { id: true, name: true }, orderBy: { createdAt: 'asc' } }),
            client.user.findFirst({
                where: { role: UserRole.ADMIN, status: UserStatus.APPROVED, isActive: true, emailVerified: true },
                orderBy: { createdAt: 'asc' },
                select: { id: true, name: true },
            }),
        ]);
        return { workOrderCount, seededCount, facilities, owner };
    };

    const summary = (status: ReviewDemoSummary['status'], facility: string, urls: ReviewDemoSummary['scanUrls']): ReviewDemoSummary => ({
        status, company: company.subdomain, facility, assets: plan.assets.length, workOrders: plan.workOrders.length, scanUrls: urls,
    });
    const scanUrlsFor = (parts: ReadonlyArray<{ id: string; partNumber: string | null; name: string }>) => parts
        .map((part) => ({ partNumber: part.partNumber ?? '', name: part.name, url: dependencies.scanUrl(part.id, company.subdomain) }));

    const before = await readState(db);
    // Re-running the command on a tenant that already carries exactly this data changes nothing.
    if (before.seededCount === plan.workOrders.length && before.workOrderCount === plan.workOrders.length) {
        const parts = await db.part.findMany({
            where: { partNumber: { startsWith: REVIEW_DEMO_NUMBER_PREFIX } },
            select: { id: true, partNumber: true, name: true },
            orderBy: { partNumber: 'asc' },
        });
        return summary('ALREADY_SEEDED', before.facilities[0]?.name ?? plan.facility.name, scanUrlsFor(parts));
    }
    const guard = (counts: { workOrderCount: number; facilityCount: number }) => assertReviewDemoEligible({
        plan: company.plan,
        status: company.status,
        isActive: company.isActive,
        createdAt: company.createdAt,
        now,
        ...counts,
    });
    guard({ workOrderCount: before.workOrderCount, facilityCount: before.facilities.length });
    if (!before.owner) throw new ReviewDemoRefusedError('TENANT_HAS_NO_OWNER');
    if (options.dryRun) return summary('DRY_RUN', before.facilities[0]?.name ?? plan.facility.name, []);

    return db.$transaction(async (tx) => {
        // Same tenant row lock and effective limits the facility and equipment paths use, then the guard again on committed state.
        const siteQuota = await lockAndCheckTenantQuota(tx, company.id, 'facility');
        const locked = await readState(tx);
        guard({ workOrderCount: locked.workOrderCount, facilityCount: locked.facilities.length });
        const owner = locked.owner;
        if (!owner) throw new ReviewDemoRefusedError('TENANT_HAS_NO_OWNER');

        let facility = locked.facilities[0];
        if (!facility) {
            if (!siteQuota.allowed) throw new ReviewDemoRefusedError('FACILITY_LIMIT_REACHED');
            facility = await tx.facility.create({
                data: { name: plan.facility.name, identifier: plan.facility.identifier, companyId: company.id },
                select: { id: true, name: true },
            });
        }

        const equipmentQuota = await lockAndCheckTenantQuota(tx, company.id, 'equipment', plan.assets.length);
        if (!equipmentQuota.allowed) throw new ReviewDemoRefusedError('EQUIPMENT_LIMIT_REACHED');

        const systemIds: string[] = [];
        for (const system of plan.systems) {
            const created = await tx.system.create({
                data: { name: system.name, description: system.description, facilityId: facility.id, companyId: company.id },
                select: { id: true },
            });
            systemIds.push(created.id);
        }

        const parts: Array<{ id: string; partNumber: string | null; name: string }> = [];
        for (const asset of plan.assets) {
            parts.push(await tx.part.create({
                data: {
                    name: asset.name,
                    partNumber: asset.partNumber,
                    description: asset.description,
                    criticality: asset.criticality,
                    systemId: systemIds[asset.systemIndex],
                    companyId: company.id,
                    ...(asset.meterHours === undefined ? {} : {
                        runningHoursEnabled: true,
                        currentRunningHours: asset.meterHours,
                        maintenanceIntervalHours: 500,
                    }),
                },
                select: { id: true, partNumber: true, name: true },
            }));
        }

        for (const workOrder of plan.workOrders) {
            const asset = plan.assets[workOrder.assetIndex];
            const due = new Date(now.getTime() + workOrder.dueInHours * HOUR_MS);
            await tx.workOrder.create({
                data: {
                    workOrderNumber: workOrder.number,
                    type: WorkOrderType.PLANNED,
                    priority: workOrder.priority,
                    status: workOrder.completed ? WorkOrderStatus.COMPLETED : WorkOrderStatus.OPEN,
                    title: workOrder.title,
                    description: workOrder.description,
                    scheduledDate: new Date(due.getTime() - 4 * HOUR_MS),
                    dueDate: due,
                    estimatedHours: 2,
                    facilityId: facility.id,
                    facilityNameSnapshot: facility.name,
                    systemId: systemIds[asset.systemIndex],
                    partId: parts[workOrder.assetIndex].id,
                    partNameSnapshot: asset.name,
                    assignedToId: owner.id,
                    assignedToNameSnapshot: owner.name,
                    createdById: owner.id,
                    createdByNameSnapshot: owner.name,
                    companyId: company.id,
                    ...(workOrder.completed ? {
                        completedDate: due,
                        completedById: owner.id,
                        completedByNameSnapshot: owner.name,
                        actualHours: 2,
                    } : {}),
                    checklist: {
                        create: workOrder.checklist.map((description, sortOrder) => ({
                            description,
                            sortOrder: sortOrder + 1,
                            companyId: company.id,
                            ...(workOrder.completed ? {
                                isCompleted: true,
                                completedAt: due,
                                completedById: owner.id,
                                completedByNameSnapshot: owner.name,
                            } : {}),
                        })),
                    },
                },
                select: { id: true },
            });
        }
        return summary('SEEDED', facility.name, scanUrlsFor(parts));
    });
}

export async function main(
    args: string[] = process.argv.slice(2),
    dependencies: ReviewDemoDependencies = defaultDependencies,
    disconnect: () => Promise<void> = () => prisma.$disconnect(),
): Promise<number> {
    try {
        const result = await seedReviewDemo(parseReviewDemoArgs(args), dependencies);
        process.stdout.write(`${JSON.stringify(result)}\n`);
        return 0;
    } catch (error) {
        const refusal = error instanceof ReviewDemoRefusedError ? error.code : null;
        const code = refusal ?? (error instanceof ReviewDemoUsageError ? 'REVIEW_DEMO_USAGE' : 'REVIEW_DEMO_ABORTED');
        // Only the refusal code or a usage message is printed; database errors never reach the terminal.
        const message = error instanceof ReviewDemoUsageError ? error.message : code;
        process.stderr.write(`${JSON.stringify({ error: { code, message } })}\n`);
        return 1;
    } finally {
        await disconnect();
    }
}

if (require.main === module) {
    void main().then((exitCode) => {
        process.exitCode = exitCode;
    });
}
