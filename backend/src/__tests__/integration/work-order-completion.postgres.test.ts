import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const databaseUrl = process.env.NERYTH_WO_COMPLETION_TEST_DATABASE_URL;
const describeWithDatabase = databaseUrl ? describe : describe.skip;

describeWithDatabase('work order completion transaction visibility', () => {
    let prisma: any;
    let getTenantPrisma: typeof import('../../config/tenantPrisma').getTenantPrisma;
    let completeWorkOrder: typeof import('../../services/workOrderService').completeWorkOrder;
    let companyId: string;

    beforeAll(async () => {
        process.env.DATABASE_URL = databaseUrl;

        ({ prisma } = await import('../../config/database'));
        ({ getTenantPrisma } = await import('../../config/tenantPrisma'));
        ({ completeWorkOrder } = await import('../../services/workOrderService'));

        const company = await prisma.company.create({
            data: {
                name: 'Work order completion regression tenant',
                subdomain: `wo-completion-${randomUUID()}`,
            },
        });
        companyId = company.id;
    });

    afterAll(async () => {
        if (prisma && companyId) {
            await prisma.company.delete({ where: { id: companyId } });
        }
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
});
