import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PrismaClient, UserRole } from '@prisma/client';
import { generateReport } from '../../services/reporting/reportEngine';
import { withLockedWorkOrderAccess } from '../../socket/middleware/socketAuth';

const runPostgresIntegration = process.env.RUN_POSTGRES_INTEGRATION;
const integrationUrl = process.env.NERYTH_OPERATIONS_REMEDIATION_TEST_DATABASE_URL;
const hasIntegrationUrl = typeof integrationUrl === 'string' && integrationUrl.trim().length > 0;
const integrationConfigurationAbsent = runPostgresIntegration === undefined && integrationUrl === undefined;

const operationsAuthorizationRaceTests = () => {
    let db: PrismaClient;
    const companyId = randomUUID();
    const facilityId = randomUUID();
    const technicianId = randomUUID();
    const actor = {
        userId: technicianId,
        companyId,
        role: UserRole.TECHNICIAN,
    };

    beforeAll(async () => {
        db = new PrismaClient({ datasources: { db: { url: integrationUrl! } } });
        const [role] = await db.$queryRaw<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>`
            SELECT "rolsuper", "rolbypassrls"
            FROM "pg_roles"
            WHERE "rolname" = CURRENT_USER
        `;
        expect(role).toEqual({ rolsuper: false, rolbypassrls: false });

        await db.company.create({
            data: {
                id: companyId,
                name: 'Operations remediation',
                subdomain: `operations-remediation-${randomUUID()}`,
            },
        });
        await db.facility.create({
            data: { id: facilityId, companyId, name: 'Operations facility' },
        });
        await db.user.create({
            data: {
                id: technicianId,
                companyId,
                email: `operations-remediation-${randomUUID()}@example.test`,
                passwordHash: 'not-used',
                name: 'Operations technician',
                role: UserRole.TECHNICIAN,
                status: 'APPROVED',
            },
        });
        await db.facilityAssignment.create({
            data: { companyId, facilityId, userId: technicianId },
        });
    });

    afterAll(async () => {
        // Work-order writes emit immutable mobile change-feed rows. This suite
        // therefore runs only against a disposable database whose container is
        // destroyed by the evidence harness instead of weakening that guard.
        await db?.$disconnect();
    });

    async function seedWorkOrder(label: string) {
        return db.workOrder.create({
            data: {
                companyId,
                facilityId,
                workOrderNumber: `WO-${label}-${randomUUID()}`,
                title: `${label} work order`,
                status: 'IN_PROGRESS',
                assignedToId: technicianId,
            },
        });
    }

    async function writeComment(workOrderId: string, content: string) {
        return withLockedWorkOrderAccess(
            actor,
            workOrderId,
            UserRole.TECHNICIAN,
            (tx, access) => tx.workOrderComment.create({
                data: {
                    companyId,
                    workOrderId,
                    userId: access.actor.id,
                    userNameSnapshot: access.actor.name,
                    content,
                },
            }),
        );
    }

    function transactionGate() {
        let started!: () => void;
        let release!: () => void;
        return {
            started: new Promise<void>((resolve) => { started = resolve; }),
            release: new Promise<void>((resolve) => { release = resolve; }),
            markStarted: () => started(),
            continue: () => release(),
        };
    }

    async function expectStillPending(promise: Promise<unknown>): Promise<void> {
        const state = await Promise.race([
            promise.then(() => 'settled', () => 'settled'),
            new Promise<'pending'>((resolve) => setTimeout(() => resolve('pending'), 100)),
        ]);
        expect(state).toBe('pending');
    }

    it('does not create a comment after a concurrent facility assignment revoke commits', async () => {
        const workOrder = await seedWorkOrder('assignment-revoke');
        const gate = transactionGate();
        const revoke = db.$transaction(async (tx) => {
            await tx.facilityAssignment.delete({
                where: { userId_facilityId: { userId: technicianId, facilityId } },
            });
            gate.markStarted();
            await gate.release;
        });
        await gate.started;

        const comment = writeComment(workOrder.id, 'must not survive assignment revoke');
        await expectStillPending(comment);
        gate.continue();
        await revoke;

        await expect(comment).rejects.toMatchObject({ code: 'WORK_ORDER_NOT_FOUND' });
        await expect(db.workOrderComment.count({ where: { companyId, workOrderId: workOrder.id } }))
            .resolves.toBe(0);
        await db.facilityAssignment.create({
            data: { companyId, facilityId, userId: technicianId },
        });
    });

    it('does not create a comment after a concurrent role downgrade commits', async () => {
        const workOrder = await seedWorkOrder('role-downgrade');
        const gate = transactionGate();
        const downgrade = db.$transaction(async (tx) => {
            await tx.user.update({ where: { id: technicianId }, data: { role: UserRole.VIEWER } });
            gate.markStarted();
            await gate.release;
        });
        await gate.started;

        const comment = writeComment(workOrder.id, 'must not survive role downgrade');
        await expectStillPending(comment);
        gate.continue();
        await downgrade;

        await expect(comment).rejects.toMatchObject({ code: 'WORK_ORDER_COMMENT_FORBIDDEN' });
        await expect(db.workOrderComment.count({ where: { companyId, workOrderId: workOrder.id } }))
            .resolves.toBe(0);
        await db.user.update({ where: { id: technicianId }, data: { role: UserRole.TECHNICIAN } });
    });

    it('does not create a comment after a concurrent facility deactivation commits', async () => {
        const workOrder = await seedWorkOrder('facility-deactivate');
        const gate = transactionGate();
        const deactivate = db.$transaction(async (tx) => {
            await tx.facility.update({ where: { id: facilityId }, data: { isActive: false } });
            gate.markStarted();
            await gate.release;
        });
        await gate.started;

        const comment = writeComment(workOrder.id, 'must not survive facility deactivation');
        await expectStillPending(comment);
        gate.continue();
        await deactivate;

        await expect(comment).rejects.toMatchObject({ code: 'WORK_ORDER_NOT_FOUND' });
        await expect(db.workOrderComment.count({ where: { companyId, workOrderId: workOrder.id } }))
            .resolves.toBe(0);
        await db.facility.update({ where: { id: facilityId }, data: { isActive: true } });
    });

    it('does not create a comment after a concurrent work-order soft delete commits', async () => {
        const workOrder = await seedWorkOrder('work-order-delete');
        const gate = transactionGate();
        const softDelete = db.$transaction(async (tx) => {
            await tx.workOrder.update({ where: { id: workOrder.id }, data: { deletedAt: new Date() } });
            gate.markStarted();
            await gate.release;
        });
        await gate.started;

        const comment = writeComment(workOrder.id, 'must not survive work-order deletion');
        await expectStillPending(comment);
        gate.continue();
        await softDelete;

        await expect(comment).rejects.toMatchObject({ code: 'WORK_ORDER_NOT_FOUND' });
        await expect(db.workOrderComment.count({ where: { companyId, workOrderId: workOrder.id } }))
            .resolves.toBe(0);
    });

    it('excludes inactive-facility rows from every administrator org-wide report family', async () => {
        const reportCompany = await db.company.create({
            data: {
                name: 'Operations org-wide report scope',
                subdomain: `operations-report-${randomUUID()}`,
            },
        });
        const [activeFacility, inactiveFacility] = await Promise.all([
            db.facility.create({
                data: { companyId: reportCompany.id, name: 'Active report facility' },
            }),
            db.facility.create({
                data: {
                    companyId: reportCompany.id,
                    name: 'Inactive report facility',
                    isActive: false,
                },
            }),
        ]);
        const [activeSystem, inactiveSystem] = await Promise.all([
            db.system.create({
                data: { companyId: reportCompany.id, facilityId: activeFacility.id, name: 'Active system' },
            }),
            db.system.create({
                data: { companyId: reportCompany.id, facilityId: inactiveFacility.id, name: 'Inactive system' },
            }),
        ]);
        const [activePart, inactivePart] = await Promise.all([
            db.part.create({
                data: { companyId: reportCompany.id, systemId: activeSystem.id, name: 'Active part' },
            }),
            db.part.create({
                data: { companyId: reportCompany.id, systemId: inactiveSystem.id, name: 'Inactive part' },
            }),
        ]);
        const [activeWorkOrder, inactiveWorkOrder] = await Promise.all([
            db.workOrder.create({
                data: {
                    companyId: reportCompany.id,
                    facilityId: activeFacility.id,
                    partId: activePart.id,
                    workOrderNumber: `WO-ACTIVE-${randomUUID()}`,
                    title: 'Active report work order',
                    status: 'IN_PROGRESS',
                    type: 'CORRECTIVE',
                    totalCost: 10,
                },
            }),
            db.workOrder.create({
                data: {
                    companyId: reportCompany.id,
                    facilityId: inactiveFacility.id,
                    partId: inactivePart.id,
                    workOrderNumber: `WO-INACTIVE-${randomUUID()}`,
                    title: 'Inactive report work order',
                    status: 'IN_PROGRESS',
                    type: 'CORRECTIVE',
                    totalCost: 999,
                },
            }),
        ]);
        const [activeSlaConfig, inactiveSlaConfig] = await Promise.all([
            db.sLAConfig.create({
                data: { companyId: reportCompany.id, facilityId: activeFacility.id },
            }),
            db.sLAConfig.create({
                data: { companyId: reportCompany.id, facilityId: inactiveFacility.id },
            }),
        ]);
        const deadline = new Date(Date.now() + 60_000);
        await Promise.all([
            db.workOrderSLA.create({
                data: {
                    companyId: reportCompany.id,
                    facilityId: activeFacility.id,
                    workOrderId: activeWorkOrder.id,
                    slaConfigId: activeSlaConfig.id,
                    responseDeadline: deadline,
                    resolutionDeadline: deadline,
                },
            }),
            db.workOrderSLA.create({
                data: {
                    companyId: reportCompany.id,
                    facilityId: inactiveFacility.id,
                    workOrderId: inactiveWorkOrder.id,
                    slaConfigId: inactiveSlaConfig.id,
                    responseDeadline: deadline,
                    resolutionDeadline: deadline,
                },
            }),
        ]);

        const reportFilters = { companyId: reportCompany.id };
        const [workOrders, maintenance, sla, equipment] = await Promise.all([
            generateReport('WO_SUMMARY', reportFilters),
            generateReport('MAINTENANCE_COST', reportFilters),
            generateReport('SLA_PERFORMANCE', reportFilters),
            generateReport('EQUIPMENT_HEALTH', reportFilters),
        ]);

        expect(workOrders.summary.totalWOs).toBe(1);
        expect(maintenance.summary.totalCost).toBe(10);
        expect(sla.summary.totalTracked).toBe(1);
        expect(equipment.summary).toMatchObject({ totalEquipment: 1, withActiveWOs: 1 });
        expect(equipment.data.topFailures).toEqual([
            expect.objectContaining({ name: 'Active part', woCount: 1 }),
        ]);
    });

    it('leaves a completion dated before creation out of the average resolution time', async () => {
        const reportCompany = await db.company.create({
            data: {
                name: 'Operations resolution time',
                subdomain: `operations-resolution-${randomUUID()}`,
            },
        });
        const reportFacility = await db.facility.create({
            data: { companyId: reportCompany.id, name: 'Resolution facility' },
        });
        const [steady, skewed] = await Promise.all(['Steady', 'Skewed'].map((label) => db.user.create({
            data: {
                companyId: reportCompany.id,
                email: `operations-resolution-${randomUUID()}@example.test`,
                passwordHash: 'not-used',
                name: `${label} resolution technician`,
                role: UserRole.TECHNICIAN,
                status: 'APPROVED',
            },
        })));
        const createdAt = new Date('2026-01-10T08:00:00.000Z');
        const hoursAfter = (hours: number) => new Date(createdAt.getTime() + hours * 3_600_000);
        const completions: Array<[string, string, number]> = [
            ['STEADY-4H', steady.id, 4],
            ['STEADY-8H', steady.id, 8],
            ['STEADY-BEFORE', steady.id, -10],
            ['SKEWED-BEFORE', skewed.id, -10],
        ];
        await Promise.all(completions.map(([label, assignedToId, hours]) => db.workOrder.create({
            data: {
                companyId: reportCompany.id,
                facilityId: reportFacility.id,
                workOrderNumber: `WO-${label}-${randomUUID()}`,
                title: `${label} work order`,
                status: 'COMPLETED',
                assignedToId,
                createdAt,
                completedDate: hoursAfter(hours),
            },
        })));

        const all = await generateReport('WO_SUMMARY', { companyId: reportCompany.id });
        const onlySkewed = await generateReport('WO_SUMMARY', { companyId: reportCompany.id, technicianId: skewed.id });

        expect(all.summary.completedCount).toBe(4);
        expect(all.summary.avgResolutionHours).toBe(6);
        expect(all.data.byTechnician).toEqual(expect.arrayContaining([
            expect.objectContaining({ name: steady.name, completed: 3, avgHours: 6 }),
            expect.objectContaining({ name: skewed.name, completed: 1, avgHours: 0 }),
        ]));
        expect(onlySkewed.summary.avgResolutionHours).toBe(0);
    });
};

if (runPostgresIntegration === '1' && hasIntegrationUrl) {
    describe.sequential(
        'operations authorization races on real PostgreSQL',
        operationsAuthorizationRaceTests,
    );
} else {
    describe('operations authorization races PostgreSQL configuration', () => {
        it('is disabled only when both integration settings are absent', () => {
            if (integrationConfigurationAbsent) {
                expect({ runPostgresIntegration, integrationUrl }).toEqual({
                    runPostgresIntegration: undefined,
                    integrationUrl: undefined,
                });
                return;
            }

            expect(
                { runPostgresIntegration, hasIntegrationUrl },
                'Set both RUN_POSTGRES_INTEGRATION=1 and '
                + 'NERYTH_OPERATIONS_REMEDIATION_TEST_DATABASE_URL, or leave both unset.',
            ).toEqual({ runPostgresIntegration: '1', hasIntegrationUrl: true });
        });
    });
}
