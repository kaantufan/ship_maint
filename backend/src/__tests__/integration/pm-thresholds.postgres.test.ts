import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { PrismaClient, UserRole } from '@prisma/client';

const mocks = vi.hoisted(() => ({
    getTenantPrisma: vi.fn(),
    generateWorkOrderNumber: vi.fn().mockResolvedValue('WO-PM-INTEGRATION'),
}));

vi.mock('../../config/tenantPrisma', () => ({
    getTenantPrisma: mocks.getTenantPrisma,
}));

vi.mock('../../config/logger', () => ({
    default: { error: vi.fn(), warn: vi.fn(), info: vi.fn() },
}));

vi.mock('../../services/workOrderService', () => ({
    generateWorkOrderNumber: mocks.generateWorkOrderNumber,
}));

import { checkAndTriggerPM } from '../../services/pmTriggerService';

const databaseUrl = process.env.PM_TEST_DATABASE_URL;
const describeWithDatabase = databaseUrl ? describe : describe.skip;

function createGate() {
    let open!: () => void;
    const promise = new Promise<void>((resolve) => {
        open = resolve;
    });
    return { open, promise };
}

async function expectStillPending(promise: Promise<unknown>) {
    const state = await Promise.race([
        promise.then(() => 'settled', () => 'settled'),
        new Promise<'pending'>((resolve) => setTimeout(() => resolve('pending'), 100)),
    ]);
    expect(state).toBe('pending');
}

describeWithDatabase('PM thresholds against disposable PostgreSQL', () => {
    const prisma = new PrismaClient({
        // Vitest still evaluates a skipped suite's declaration callback. Keep the
        // constructor valid without making a connection when the opt-in URL is absent.
        datasources: {
            db: {
                url: databaseUrl ?? 'postgresql://unused:unused@127.0.0.1:1/unused',
            },
        },
    });

    const suffix = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
    let companyId: string;
    let userId: string;
    let rankId: string;
    let assignmentId: string;
    let assignedFacilityId: string;
    let assignedPartId: string;
    let unassignedPartId: string;

    beforeAll(async () => {
        await prisma.$connect();

        const company = await prisma.company.create({
            data: {
                name: `PM Integration ${suffix}`,
                subdomain: `pm-integration-${suffix}`,
            },
        });
        companyId = company.id;

        const rank = await prisma.rank.create({
            data: {
                name: `PM Technician ${suffix}`,
                permissions: ['WORK_ORDER_CREATE'],
                companyId,
            },
        });
        rankId = rank.id;
        const user = await prisma.user.create({
            data: {
                email: `pm-${suffix}@example.test`,
                passwordHash: 'not-used-in-integration-test',
                name: 'PM Integration Technician',
                role: UserRole.TECHNICIAN,
                isActive: true,
                rankId: rank.id,
                companyId,
            },
        });
        userId = user.id;

        const [assignedFacility, unassignedFacility] = await Promise.all([
            prisma.facility.create({ data: { name: 'Assigned Vessel', companyId } }),
            prisma.facility.create({ data: { name: 'Unassigned Vessel', companyId } }),
        ]);
        assignedFacilityId = assignedFacility.id;
        const assignment = await prisma.facilityAssignment.create({
            data: { userId, facilityId: assignedFacility.id, companyId },
        });
        assignmentId = assignment.id;

        const [assignedSystem, unassignedSystem] = await Promise.all([
            prisma.system.create({
                data: { name: 'Assigned Main Engine', facilityId: assignedFacility.id, companyId },
            }),
            prisma.system.create({
                data: { name: 'Unassigned Main Engine', facilityId: unassignedFacility.id, companyId },
            }),
        ]);
        const [assignedPart, unassignedPart] = await Promise.all([
            prisma.part.create({
                data: { name: 'Assigned Cylinder', systemId: assignedSystem.id, companyId },
            }),
            prisma.part.create({
                data: { name: 'Unassigned Cylinder', systemId: unassignedSystem.id, companyId },
            }),
        ]);
        assignedPartId = assignedPart.id;
        unassignedPartId = unassignedPart.id;

        await Promise.all([
            prisma.pMThreshold.create({
                data: {
                    name: 'Assigned oil change',
                    triggerValue: 5000,
                    unit: 'hours',
                    partId: assignedPart.id,
                    facilityId: assignedFacility.id,
                    companyId,
                },
            }),
            prisma.pMThreshold.create({
                data: {
                    name: 'Unassigned oil change',
                    triggerValue: 5000,
                    unit: 'hours',
                    partId: unassignedPart.id,
                    facilityId: unassignedFacility.id,
                    companyId,
                },
            }),
        ]);

        mocks.getTenantPrisma.mockReturnValue(prisma);
    }, 30_000);

    afterAll(async () => {
        // PM work orders emit immutable mobile change-feed evidence. The
        // guarded owner cleanup resets the attested disposable database.
        await prisma.$disconnect();
    }, 30_000);

    const actor = () => ({ id: userId, companyId, role: UserRole.TECHNICIAN });

    it('allows exactly one work order across concurrent checks and turns replay into a no-op', async () => {
        const [first, second] = await Promise.all([
            checkAndTriggerPM(actor(), assignedPartId, 5000),
            checkAndTriggerPM(actor(), assignedPartId, 5000),
        ]);

        expect(first.breached + second.breached).toBe(1);
        expect(await prisma.workOrder.count({ where: { companyId, partId: assignedPartId } })).toBe(1);

        const replay = await checkAndTriggerPM(actor(), assignedPartId, 5000);
        expect(replay).toEqual({ breached: 0, triggered: [] });
        expect(await prisma.workOrder.count({ where: { companyId, partId: assignedPartId } })).toBe(1);
    }, 30_000);

    it('waits for the scheduler per-part lock and then skips the part its planned order covers', async () => {
        await prisma.workOrder.updateMany({ where: { companyId, partId: assignedPartId }, data: { status: 'CANCELLED' } });
        const threshold = await prisma.pMThreshold.create({
            data: {
                name: 'Scheduler race threshold',
                triggerValue: 7000,
                unit: 'hours',
                partId: assignedPartId,
                facilityId: assignedFacilityId,
                companyId,
            },
        });

        const schedulerLocked = createGate();
        const releaseScheduler = createGate();
        const scheduler = prisma.$transaction(async (tx) => {
            await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`planned-work-order:${companyId}:${assignedPartId}`}, 0))`;
            schedulerLocked.open();
            await releaseScheduler.promise;
            await tx.workOrder.create({
                data: {
                    workOrderNumber: `WO-SCHED-${suffix}`,
                    title: 'Scheduler planned order',
                    type: 'PLANNED',
                    priority: 'MEDIUM',
                    status: 'OPEN',
                    facilityId: assignedFacilityId,
                    partId: assignedPartId,
                    createdById: userId,
                    companyId,
                },
            });
        });

        await schedulerLocked.promise;
        const check = checkAndTriggerPM(actor(), assignedPartId, 7000);
        await expectStillPending(check);
        releaseScheduler.open();
        await scheduler;

        await expect(check).resolves.toEqual({ breached: 0, triggered: [] });
        const persisted = await prisma.pMThreshold.findUniqueOrThrow({ where: { id: threshold.id } });
        expect(persisted.lastTriggeredAt).toBeNull();
        expect(await prisma.workOrder.count({
            where: { companyId, partId: assignedPartId, status: 'OPEN' },
        })).toBe(1);
    }, 30_000);

    it('denies an unassigned facility without creating or updating operational state', async () => {
        await expect(checkAndTriggerPM(actor(), unassignedPartId, 5000))
            .rejects.toMatchObject({ status: 404, code: 'PART_NOT_FOUND' });

        expect(await prisma.workOrder.count({ where: { companyId, partId: unassignedPartId } })).toBe(0);
        const threshold = await prisma.pMThreshold.findFirstOrThrow({
            where: { companyId, partId: unassignedPartId },
        });
        expect(threshold.lastTriggeredAt).toBeNull();
        expect(threshold.lastTriggeredVal).toBeNull();
    });

    it('rolls back the threshold claim when work-order creation fails twice', async () => {
        // An open planned order would make the check skip before it writes anything.
        await prisma.workOrder.updateMany({ where: { companyId, partId: assignedPartId }, data: { status: 'CANCELLED' } });
        const workOrderCountBefore = await prisma.workOrder.count({ where: { companyId, partId: assignedPartId } });
        const existingCollision = await prisma.workOrder.findFirst({
            where: { workOrderNumber: 'WO-PM-INTEGRATION', companyId },
        });
        if (!existingCollision) {
            await prisma.workOrder.create({
                data: {
                    workOrderNumber: 'WO-PM-INTEGRATION',
                    title: 'Collision fixture',
                    type: 'PLANNED',
                    priority: 'MEDIUM',
                    status: 'CANCELLED',
                    facilityId: assignedFacilityId,
                    partId: assignedPartId,
                    createdById: userId,
                    companyId,
                },
            });
        }

        const threshold = await prisma.pMThreshold.create({
            data: {
                name: 'Collision rollback threshold',
                triggerValue: 6000,
                unit: 'hours',
                partId: assignedPartId,
                facilityId: (await prisma.part.findUniqueOrThrow({
                    where: { id: assignedPartId },
                    select: { system: { select: { facilityId: true } } },
                })).system.facilityId,
                companyId,
            },
        });

        await expect(checkAndTriggerPM(actor(), assignedPartId, 6000))
            .rejects.toMatchObject({ code: 'P2002' });

        const persisted = await prisma.pMThreshold.findUniqueOrThrow({ where: { id: threshold.id } });
        expect(persisted.lastTriggeredAt).toBeNull();
        expect(persisted.lastTriggeredVal).toBeNull();
        expect(await prisma.workOrder.count({ where: { companyId, partId: assignedPartId } }))
            .toBe(workOrderCountBefore + (existingCollision ? 0 : 1));
    }, 30_000);

    it('serializes live role, rank, and assignment revocations before authorizing the check', async () => {
        const guardedThreshold = await prisma.pMThreshold.create({
            data: {
                name: 'Revocation guard threshold',
                triggerValue: 0,
                unit: 'hours',
                partId: assignedPartId,
                facilityId: assignedFacilityId,
                companyId,
            },
        });
        const workOrderCountBefore = await prisma.workOrder.count({
            where: { companyId, partId: assignedPartId },
        });

        const roleLocked = createGate();
        const releaseRole = createGate();
        const revokeRole = prisma.$transaction(async (tx) => {
            await tx.$queryRaw<Array<{ id: string }>>`
                SELECT "id" FROM "users"
                WHERE "id" = ${userId} AND "companyId" = ${companyId}
                FOR UPDATE
            `;
            roleLocked.open();
            await releaseRole.promise;
            await tx.user.update({ where: { id: userId }, data: { role: UserRole.VIEWER } });
        });

        await roleLocked.promise;
        const roleCheck = checkAndTriggerPM(actor(), assignedPartId, 0);
        const roleAssertion = expect(roleCheck)
            .rejects.toMatchObject({ status: 403, code: 'INSUFFICIENT_ROLE' });
        await expectStillPending(roleCheck);
        releaseRole.open();
        await revokeRole;
        await roleAssertion;

        await prisma.user.update({
            where: { id: userId },
            data: { role: UserRole.TECHNICIAN },
        });

        const rankLocked = createGate();
        const releaseRank = createGate();
        const revokeRank = prisma.$transaction(async (tx) => {
            await tx.$queryRaw<Array<{ id: string }>>`
                SELECT "id" FROM "ranks"
                WHERE "id" = ${rankId} AND "companyId" = ${companyId}
                FOR UPDATE
            `;
            rankLocked.open();
            await releaseRank.promise;
            await tx.rank.update({ where: { id: rankId }, data: { permissions: [] } });
        });

        await rankLocked.promise;
        const rankCheck = checkAndTriggerPM(actor(), assignedPartId, 0);
        const rankAssertion = expect(rankCheck)
            .rejects.toMatchObject({ status: 403, code: 'INSUFFICIENT_PERMISSION' });
        await expectStillPending(rankCheck);
        releaseRank.open();
        await revokeRank;
        await rankAssertion;

        await prisma.rank.update({
            where: { id: rankId },
            data: { permissions: ['WORK_ORDER_CREATE'] },
        });

        const assignmentLocked = createGate();
        const releaseAssignment = createGate();
        const revokeAssignment = prisma.$transaction(async (tx) => {
            await tx.$queryRaw<Array<{ id: string }>>`
                SELECT "id" FROM "facility_assignments"
                WHERE "id" = ${assignmentId} AND "companyId" = ${companyId}
                FOR UPDATE
            `;
            assignmentLocked.open();
            await releaseAssignment.promise;
            await tx.facilityAssignment.delete({ where: { id: assignmentId } });
        });

        await assignmentLocked.promise;
        const assignmentCheck = checkAndTriggerPM(actor(), assignedPartId, 0);
        const assignmentAssertion = expect(assignmentCheck)
            .rejects.toMatchObject({ status: 404, code: 'PART_NOT_FOUND' });
        await expectStillPending(assignmentCheck);
        releaseAssignment.open();
        await revokeAssignment;
        await assignmentAssertion;

        const persistedGuard = await prisma.pMThreshold.findUniqueOrThrow({
            where: { id: guardedThreshold.id },
        });
        expect(persistedGuard.lastTriggeredAt).toBeNull();
        expect(persistedGuard.lastTriggeredVal).toBeNull();
        expect(await prisma.workOrder.count({
            where: { companyId, partId: assignedPartId },
        })).toBe(workOrderCountBefore);
    }, 30_000);
});
