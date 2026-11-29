import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const databaseUrl = process.env.NERYTH_WO_COMPLETION_TEST_DATABASE_URL;
const describeWithDatabase = databaseUrl ? describe : describe.skip;

describeWithDatabase('work order completion transaction visibility', () => {
    let prisma: any;
    let getTenantPrisma: typeof import('../../config/tenantPrisma').getTenantPrisma;
    let completeWorkOrder: typeof import('../../services/workOrderService').completeWorkOrder;
    let OptimisticLockError: typeof import('../../services/workOrderService').OptimisticLockError;
    let companyId: string;

    beforeAll(async () => {
        process.env.DATABASE_URL = databaseUrl;

        ({ prisma } = await import('../../config/database'));
        ({ getTenantPrisma } = await import('../../config/tenantPrisma'));
        ({ completeWorkOrder, OptimisticLockError } = await import('../../services/workOrderService'));

        const company = await prisma.company.create({
            data: {
                name: 'Work order completion regression tenant',
                subdomain: `wo-completion-${randomUUID()}`,
            },
        });
        companyId = company.id;
    });

    afterAll(async () => {
        // Work-order writes emit immutable mobile change-feed evidence. The
        // guarded owner cleanup resets the entire attested disposable database.
        await prisma?.$disconnect();
    });

    it('links a maintenance record created earlier in the same transaction', async () => {
        const user = await prisma.user.create({
            data: {
                email: `wo-completion-${randomUUID()}@example.test`,
                passwordHash: 'not-used-in-regression-test',
                name: 'Regression Technician',
                role: 'TECHNICIAN',
                status: 'APPROVED',
                companyId,
            },
        });
        const facility = await prisma.facility.create({
            data: { name: 'Regression Facility', companyId },
        });
        await prisma.facilityAssignment.create({
            data: { companyId, facilityId: facility.id, userId: user.id },
        });
        const system = await prisma.system.create({
            data: {
                name: 'Regression System',
                facilityId: facility.id,
                companyId,
            },
        });
        const part = await prisma.part.create({
            data: {
                name: 'Regression Part',
                systemId: system.id,
                companyId,
            },
        });
        const workOrder = await prisma.workOrder.create({
            data: {
                workOrderNumber: `WO-REG-${randomUUID()}`,
                title: 'Transaction visibility regression',
                status: 'IN_PROGRESS',
                version: 1,
                // Completing is the assignee's (or a work-order manager's) action.
                assignedToId: user.id,
                facilityId: facility.id,
                systemId: system.id,
                partId: part.id,
                companyId,
            },
        });

        const completed = await completeWorkOrder(
            getTenantPrisma(companyId),
            workOrder.id,
            {
                version: 1,
                actualHours: 1,
                workDescription: 'Verified linked maintenance record creation',
            },
            { id: user.id, companyId }
        );

        expect(completed.status).toBe('COMPLETED');
        expect(completed.maintenanceRecordId).toEqual(expect.any(String));

        const persisted = await prisma.workOrder.findUniqueOrThrow({
            where: { id: workOrder.id },
            include: { maintenanceRecord: true },
        });
        expect(persisted.maintenanceRecord?.companyId).toBe(companyId);
        expect(persisted.maintenanceRecord?.partId).toBe(part.id);
    });

    it('allows exactly one concurrent completion for the same version', async () => {
        const user = await prisma.user.create({
            data: {
                email: `wo-completion-cas-${randomUUID()}@example.test`,
                passwordHash: 'not-used-in-regression-test',
                name: 'CAS Regression Technician',
                role: 'TECHNICIAN',
                status: 'APPROVED',
                companyId,
            },
        });
        const facility = await prisma.facility.create({
            data: { name: 'CAS Regression Facility', companyId },
        });
        await prisma.facilityAssignment.create({
            data: { companyId, facilityId: facility.id, userId: user.id },
        });
        const system = await prisma.system.create({
            data: {
                name: 'CAS Regression System',
                facilityId: facility.id,
                companyId,
            },
        });
        const part = await prisma.part.create({
            data: {
                name: 'CAS Regression Part',
                systemId: system.id,
                companyId,
            },
        });
        const workOrder = await prisma.workOrder.create({
            data: {
                workOrderNumber: `WO-CAS-${randomUUID()}`,
                title: 'Concurrent completion regression',
                status: 'IN_PROGRESS',
                version: 1,
                // Completing is the assignee's (or a work-order manager's) action.
                assignedToId: user.id,
                facilityId: facility.id,
                systemId: system.id,
                partId: part.id,
                companyId,
            },
        });
        const input = {
            version: 1,
            actualHours: 1,
            workDescription: 'Verify exactly one concurrent completion',
        };
        const actor = { id: user.id, companyId };
        let initialReadCount = 0;
        let releaseInitialReads: () => void;
        const bothInitialReads = new Promise<void>((resolve) => {
            releaseInitialReads = resolve;
        });
        let completedInitialReadCount = 0;
        let releaseInitialReadResults: () => void;
        const bothInitialReadResults = new Promise<void>((resolve) => {
            releaseInitialReadResults = resolve;
        });
        const db = (getTenantPrisma(companyId) as any).$extends({
            query: {
                workOrder: {
                    async findFirst({ args, query }: any) {
                        const isInitialRead = initialReadCount < 2;
                        if (!isInitialRead) {
                            return query(args);
                        }
                        initialReadCount += 1;
                        if (initialReadCount === 2) {
                            releaseInitialReads!();
                        } else {
                            await bothInitialReads;
                        }
                        const result = await query(args);
                        completedInitialReadCount += 1;
                        if (completedInitialReadCount === 2) {
                            releaseInitialReadResults!();
                        } else {
                            await bothInitialReadResults;
                        }
                        return result;
                    },
                },
            },
        });

        const attempts = await Promise.allSettled([
            completeWorkOrder(db, workOrder.id, input, actor),
            completeWorkOrder(db, workOrder.id, input, actor),
        ]);

        expect(attempts.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
        expect(attempts.filter((result) => result.status === 'rejected')).toHaveLength(1);
        expect(attempts.find((result) => result.status === 'rejected')).toMatchObject({
            reason: expect.any(OptimisticLockError),
        });
        expect(await prisma.maintenanceRecord.count({
            where: { companyId, workOrder: { id: workOrder.id } },
        })).toBe(1);
        expect(await prisma.maintenanceRecord.count({ where: { companyId, partId: part.id } })).toBe(1);
        expect((await prisma.workOrder.findUniqueOrThrow({
            where: { id: workOrder.id },
        })).version).toBe(2);
    });
});
