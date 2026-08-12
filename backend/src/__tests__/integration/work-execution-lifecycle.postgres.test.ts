import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PrismaClient, UserRole } from '@prisma/client';
import { getTenantPrisma } from '../../config/tenantPrisma';
import {
    BusinessRuleError,
    changeWorkOrderStatus,
    completeWorkOrder,
    WorkOrderAuthorizationError,
    addWorkOrderChecklistItem,
} from '../../services/workOrderService';
import {
    ActiveTimerExistsError,
    getTimeEntriesByWorkOrder,
    startTimer,
} from '../../services/timeEntryService';
import {
    calculateNextMaintenanceDate,
    reviewMaintenanceRecord,
} from '../../services/maintenanceService';
import { submitResponse } from '../../services/checklistService';

const integrationUrl = process.env.NERYTH_WORK_EXECUTION_TEST_DATABASE_URL;
const integrationDescribe = process.env.RUN_POSTGRES_INTEGRATION === '1' && integrationUrl
    ? describe
    : describe.skip;

integrationDescribe('work execution lifecycle PostgreSQL contract (opt-in)', () => {
    let db: PrismaClient;
    const companyId = randomUUID();
    let technicianId: string;
    let adminId: string;
    let facilityId: string;
    let foreignFacilityId: string;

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
                name: 'Work execution lifecycle',
                subdomain: `work-execution-${randomUUID()}`,
            },
        });
        const facilities = await Promise.all([
            db.facility.create({ data: { companyId, name: 'Assigned facility' } }),
            db.facility.create({ data: { companyId, name: 'Foreign facility' } }),
        ]);
        [facilityId, foreignFacilityId] = facilities.map(({ id }) => id);
        const [technician, admin] = await Promise.all([
            db.user.create({ data: {
                companyId,
                email: `work-execution-${randomUUID()}@example.test`,
                passwordHash: 'not-used',
                name: 'Lifecycle technician',
                role: UserRole.TECHNICIAN,
                status: 'APPROVED',
            } }),
            db.user.create({ data: {
                companyId,
                email: `work-execution-admin-${randomUUID()}@example.test`,
                passwordHash: 'not-used',
                name: 'Lifecycle admin',
                role: UserRole.ADMIN,
                status: 'APPROVED',
            } }),
        ]);
        technicianId = technician.id;
        adminId = admin.id;
        await db.facilityAssignment.create({
            data: { companyId, facilityId, userId: technicianId },
        });
    });

    afterAll(async () => {
        await db?.company.delete({ where: { id: companyId } }).catch(() => undefined);
        await db?.$disconnect();
    });

    async function seedWorkOrder(
        label: string,
        options: { facilityId?: string; checklist?: boolean; partId?: string } = {},
    ) {
        return db.workOrder.create({
            data: {
                companyId,
                facilityId: options.facilityId ?? facilityId,
                workOrderNumber: `WO-${label}-${randomUUID()}`,
                title: `${label} work order`,
                status: 'IN_PROGRESS',
                version: 1,
                assignedToId: technicianId,
                partId: options.partId,
                checklist: options.checklist
                    ? {
                        create: [{
                            companyId,
                            description: 'Required incomplete step',
                            isCompleted: false,
                        }],
                    }
                    : undefined,
            },
        });
    }

    const actor = () => ({ id: technicianId, companyId, role: UserRole.TECHNICIAN });
    const adminActor = () => ({
        id: adminId,
        companyId,
        role: UserRole.ADMIN,
        name: 'Lifecycle admin',
        rank: null,
    });

    async function seedPart(label: string, maintenanceIntervalDays = 30) {
        const system = await db.system.create({
            data: { companyId, facilityId, name: `${label} system` },
        });
        return db.part.create({
            data: {
                companyId,
                systemId: system.id,
                name: `${label} part`,
                maintenanceIntervalDays,
            },
        });
    }

    async function expectStillPending(promise: Promise<unknown>): Promise<void> {
        const state = await Promise.race([
            promise.then(() => 'settled', () => 'settled'),
            new Promise<'pending'>((resolve) => setTimeout(() => resolve('pending'), 100)),
        ]);
        expect(state).toBe('pending');
    }

    it('serializes concurrent timer starts so exactly one active timer exists', async () => {
        const workOrder = await seedWorkOrder('timer-race');
        const input = {
            companyId,
            workOrderId: workOrder.id,
            userId: technicianId,
        };

        const attempts = await Promise.allSettled([
            startTimer(getTenantPrisma(companyId), input),
            startTimer(getTenantPrisma(companyId), input),
        ]);

        expect(attempts.filter(({ status }) => status === 'fulfilled')).toHaveLength(1);
        expect(attempts.filter(({ status }) => status === 'rejected')).toHaveLength(1);
        expect(attempts.find(({ status }) => status === 'rejected')).toMatchObject({
            reason: expect.any(ActiveTimerExistsError),
        });
        expect(await db.timeEntry.count({
            where: { companyId, userId: technicianId, endTime: null },
        })).toBe(1);
    });

    it('rejects a foreign-facility timer without disclosing or mutating the work order', async () => {
        await db.timeEntry.deleteMany({ where: { companyId, userId: technicianId } });
        const workOrder = await seedWorkOrder('foreign-timer', { facilityId: foreignFacilityId });

        await expect(startTimer(getTenantPrisma(companyId), {
            companyId,
            workOrderId: workOrder.id,
            userId: technicianId,
        })).rejects.toMatchObject({ code: 'FACILITY_ACCESS_DENIED' });
        expect(await db.timeEntry.count({ where: { companyId, workOrderId: workOrder.id } })).toBe(0);
    });

    it('does not disclose historical time entries from a foreign facility', async () => {
        const workOrder = await seedWorkOrder('foreign-time-read', { facilityId: foreignFacilityId });
        await db.timeEntry.create({
            data: {
                companyId,
                workOrderId: workOrder.id,
                userId: technicianId,
                startTime: new Date('2026-08-12T10:00:00.000Z'),
                endTime: new Date('2026-08-12T11:00:00.000Z'),
                duration: 60,
            },
        });

        await expect(getTimeEntriesByWorkOrder(
            getTenantPrisma(companyId),
            workOrder.id,
            companyId,
            actor(),
        )).rejects.toMatchObject({ code: 'FACILITY_ACCESS_DENIED' });
    });

    it('rolls completion back while any work-order checklist step is incomplete', async () => {
        const workOrder = await seedWorkOrder('incomplete-checklist', { checklist: true });

        await expect(completeWorkOrder(
            getTenantPrisma(companyId),
            workOrder.id,
            { version: 1, workDescription: 'Must not complete yet' },
            actor(),
        )).rejects.toBeInstanceOf(BusinessRuleError);

        expect(await db.workOrder.findUniqueOrThrow({ where: { id: workOrder.id } }))
            .toMatchObject({ status: 'IN_PROGRESS', version: 1, maintenanceRecordId: null });
        expect(await db.maintenanceRecord.count({ where: { companyId, workOrder: { id: workOrder.id } } }))
            .toBe(0);
    });

    it('forbids the generic status command from bypassing completion validation', async () => {
        const workOrder = await seedWorkOrder('completion-bypass', { checklist: true });

        await expect(changeWorkOrderStatus(
            getTenantPrisma(companyId),
            workOrder.id,
            'COMPLETED',
            1,
            actor(),
        )).rejects.toMatchObject({ code: 'WORK_ORDER_COMPLETION_REQUIRED' });

        expect(await db.workOrder.findUniqueOrThrow({ where: { id: workOrder.id } }))
            .toMatchObject({ status: 'IN_PROGRESS', version: 1 });
    });

    it('fails completion after a concurrent live role downgrade commits', async () => {
        const workOrder = await seedWorkOrder('completion-role-revoke');
        let releaseMutation!: () => void;
        let markMutationStarted!: () => void;
        const mutationStarted = new Promise<void>((resolve) => { markMutationStarted = resolve; });
        const release = new Promise<void>((resolve) => { releaseMutation = resolve; });
        const downgrade = db.$transaction(async (tx) => {
            await tx.user.update({ where: { id: technicianId }, data: { role: UserRole.VIEWER } });
            markMutationStarted();
            await release;
        });
        await mutationStarted;

        const completion = completeWorkOrder(
            getTenantPrisma(companyId),
            workOrder.id,
            { version: 1 },
            actor(),
        );
        await expectStillPending(completion);
        releaseMutation();
        await downgrade;

        await expect(completion).rejects.toBeInstanceOf(WorkOrderAuthorizationError);
        expect(await db.workOrder.findUniqueOrThrow({ where: { id: workOrder.id } }))
            .toMatchObject({ status: 'IN_PROGRESS', version: 1 });
        await db.user.update({ where: { id: technicianId }, data: { role: UserRole.TECHNICIAN } });
    });

    it('fails completion after a concurrent facility deactivation commits', async () => {
        const workOrder = await seedWorkOrder('completion-facility-revoke');
        let releaseMutation!: () => void;
        let markMutationStarted!: () => void;
        const mutationStarted = new Promise<void>((resolve) => { markMutationStarted = resolve; });
        const release = new Promise<void>((resolve) => { releaseMutation = resolve; });
        const deactivate = db.$transaction(async (tx) => {
            await tx.facility.update({ where: { id: facilityId }, data: { isActive: false } });
            markMutationStarted();
            await release;
        });
        await mutationStarted;

        const completion = completeWorkOrder(
            getTenantPrisma(companyId),
            workOrder.id,
            { version: 1 },
            actor(),
        );
        await expectStillPending(completion);
        releaseMutation();
        await deactivate;

        await expect(completion).rejects.toBeInstanceOf(WorkOrderAuthorizationError);
        expect(await db.workOrder.findUniqueOrThrow({ where: { id: workOrder.id } }))
            .toMatchObject({ status: 'IN_PROGRESS', version: 1 });
        await db.facility.update({ where: { id: facilityId }, data: { isActive: true } });
    });

    it('fails completion after a concurrent facility assignment revoke commits', async () => {
        const workOrder = await seedWorkOrder('completion-assignment-revoke');
        let releaseMutation!: () => void;
        let markMutationStarted!: () => void;
        const mutationStarted = new Promise<void>((resolve) => { markMutationStarted = resolve; });
        const release = new Promise<void>((resolve) => { releaseMutation = resolve; });
        const revoke = db.$transaction(async (tx) => {
            await tx.facilityAssignment.delete({
                where: { userId_facilityId: { userId: technicianId, facilityId } },
            });
            markMutationStarted();
            await release;
        });
        await mutationStarted;

        const completion = completeWorkOrder(
            getTenantPrisma(companyId),
            workOrder.id,
            { version: 1 },
            actor(),
        );
        await expectStillPending(completion);
        releaseMutation();
        await revoke;

        await expect(completion).rejects.toBeInstanceOf(WorkOrderAuthorizationError);
        expect(await db.workOrder.findUniqueOrThrow({ where: { id: workOrder.id } }))
            .toMatchObject({ status: 'IN_PROGRESS', version: 1 });
        await db.facilityAssignment.create({
            data: { companyId, facilityId, userId: technicianId },
        });
    });

    it('serializes completion against a concurrent required checklist insertion', async () => {
        const workOrder = await seedWorkOrder('completion-checklist-race');
        const attempts = await Promise.allSettled([
            completeWorkOrder(
                getTenantPrisma(companyId),
                workOrder.id,
                { version: 1 },
                actor(),
            ),
            addWorkOrderChecklistItem(
                getTenantPrisma(companyId),
                workOrder.id,
                'Concurrent required step',
                actor(),
            ),
        ]);

        expect(attempts.filter(({ status }) => status === 'fulfilled')).toHaveLength(1);
        expect(attempts.filter(({ status }) => status === 'rejected')).toHaveLength(1);
        const persisted = await db.workOrder.findUniqueOrThrow({
            where: { id: workOrder.id },
            include: { checklist: true },
        });
        if (persisted.status === 'COMPLETED') {
            expect(persisted.checklist).toHaveLength(0);
        } else {
            expect(persisted).toMatchObject({ status: 'IN_PROGRESS', version: 1 });
            expect(persisted.checklist).toEqual([
                expect.objectContaining({ isCompleted: false }),
            ]);
        }
    });

    it('serializes completion against timer start and never leaves a completed order with an active timer', async () => {
        await db.timeEntry.deleteMany({ where: { companyId, userId: technicianId } });
        const workOrder = await seedWorkOrder('completion-timer-race');
        const attempts = await Promise.allSettled([
            completeWorkOrder(
                getTenantPrisma(companyId),
                workOrder.id,
                { version: 1 },
                actor(),
            ),
            startTimer(getTenantPrisma(companyId), {
                companyId,
                workOrderId: workOrder.id,
                userId: technicianId,
            }),
        ]);

        expect(attempts.filter(({ status }) => status === 'fulfilled')).toHaveLength(1);
        expect(attempts.filter(({ status }) => status === 'rejected')).toHaveLength(1);
        const persisted = await db.workOrder.findUniqueOrThrow({ where: { id: workOrder.id } });
        const activeTimerCount = await db.timeEntry.count({
            where: { companyId, workOrderId: workOrder.id, endTime: null },
        });
        expect(persisted.status === 'COMPLETED' && activeTimerCount > 0).toBe(false);
    });

    it('requires configured checklist evidence and replays an identical concurrent submit once', async () => {
        const workOrder = await seedWorkOrder('checklist-evidence');
        const template = await db.checklistTemplate.create({
            data: {
                companyId,
                facilityId,
                name: 'Required evidence',
                fields: [{ id: 'photo', type: 'PHOTO', label: 'Completion photo', required: true }],
            },
        });
        const command = {
            templateId: template.id,
            workOrderId: workOrder.id,
            submittedById: technicianId,
            values: { photo: 'protected-proof.jpg' },
        };

        await expect(submitResponse(actor(), { ...command, values: {} }))
            .rejects.toMatchObject({ code: 'CHECKLIST_REQUIRED_FIELD_MISSING' });
        const [first, replay] = await Promise.all([
            submitResponse(actor(), command),
            submitResponse(actor(), command),
        ]);
        expect(first.id).toBe(replay.id);
        expect(await db.checklistResponse.count({
            where: { companyId, templateId: template.id, workOrderId: workOrder.id },
        })).toBe(1);
        await expect(submitResponse(actor(), {
            ...command,
            values: { photo: 'different-proof.jpg' },
        })).rejects.toMatchObject({ code: 'CHECKLIST_RESPONSE_CONFLICT' });
    });

    it('rejects checklist evidence submitted after work execution is completed', async () => {
        const workOrder = await seedWorkOrder('late-checklist-evidence');
        await db.workOrder.update({
            where: { id: workOrder.id },
            data: { status: 'COMPLETED', version: { increment: 1 } },
        });
        const template = await db.checklistTemplate.create({
            data: {
                companyId,
                facilityId,
                name: 'Late evidence guard',
                fields: [{ id: 'photo', type: 'PHOTO', label: 'Proof', required: true }],
            },
        });

        await expect(submitResponse(actor(), {
            templateId: template.id,
            workOrderId: workOrder.id,
            values: { photo: 'too-late.jpg' },
            submittedById: technicianId,
        })).rejects.toMatchObject({ code: 'WORK_ORDER_NOT_EXECUTABLE' });
        expect(await db.checklistResponse.count({
            where: { companyId, workOrderId: workOrder.id },
        })).toBe(0);
    });

    it('completes linked maintenance once and makes a missed approval retry idempotently fail', async () => {
        const part = await seedPart('positive-lifecycle');
        const workOrder = await seedWorkOrder('positive-lifecycle', { partId: part.id });

        const completed = await completeWorkOrder(
            getTenantPrisma(companyId),
            workOrder.id,
            { version: 1, workDescription: 'Completed with evidence contract' },
            actor(),
        );
        expect(completed).toMatchObject({ status: 'COMPLETED', version: 2 });
        const record = await db.maintenanceRecord.findUniqueOrThrow({
            where: { id: completed.maintenanceRecordId },
        });
        expect(record.status).toBe('PENDING');

        const attempts = await Promise.allSettled([
            reviewMaintenanceRecord(getTenantPrisma(companyId), record.id, { status: 'APPROVED' }, adminActor()),
            reviewMaintenanceRecord(getTenantPrisma(companyId), record.id, { status: 'APPROVED' }, adminActor()),
        ]);
        expect(attempts.filter(({ status }) => status === 'fulfilled')).toHaveLength(1);
        expect(attempts.filter(({ status }) => status === 'rejected')).toHaveLength(1);

        const persistedPart = await db.part.findUniqueOrThrow({ where: { id: part.id } });
        expect(persistedPart.version).toBe(2);
        expect(persistedPart.nextMaintenanceDate?.toISOString()).toBe(
            calculateNextMaintenanceDate(record.performedDate, 30).toISOString(),
        );
        expect(await db.maintenanceRecord.count({
            where: { id: record.id, status: 'APPROVED' },
        })).toBe(1);
    });
});
