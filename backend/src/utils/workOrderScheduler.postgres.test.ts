/**
 * Planned-maintenance generator against a REAL PostgreSQL database.
 *
 * Opt-in: set NERYTH_FUNCTIONAL_TEST_DATABASE_URL to a disposable, migrated database and
 * point DATABASE_URL at the same one (the scheduler uses the shared unscoped client).
 *   U=postgresql://...; NERYTH_FUNCTIONAL_TEST_DATABASE_URL=$U DATABASE_URL=$U vitest run <this file>
 *
 * Covers FUN-02 (one open generated WO per due cycle, also under concurrency), FUN-03/DB-11/DB-12
 * (soft-delete, archived facility, inactive company, ON_HOLD, bounded batches) and the
 * DB-01 history written by the real complete/approve flow.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import crypto from 'crypto';
import { UserRole } from '@prisma/client';

const testUrl = process.env.NERYTH_FUNCTIONAL_TEST_DATABASE_URL;
const dbDescribe = testUrl ? describe : describe.skip;

dbDescribe('planned work order generation on real PostgreSQL', () => {
    const DAY = 24 * 60 * 60 * 1000;
    const base = new Date('2030-03-01T08:00:00.000Z');
    const suffix = `fun02-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
    const companyIds: string[] = [];

    let prisma: typeof import('../config/database').prisma;
    let generatePlannedWorkOrders: typeof import('./workOrderScheduler').generatePlannedWorkOrders;
    let getTenantPrisma: typeof import('../config/tenantPrisma').getTenantPrisma;
    let completeWorkOrder: typeof import('../services/workOrderService').completeWorkOrder;
    let reviewMaintenanceRecord: typeof import('../services/maintenanceService').reviewMaintenanceRecord;

    beforeAll(async () => {
        if (process.env.DATABASE_URL !== testUrl) {
            throw new Error('NERYTH_FUNCTIONAL_TEST_DATABASE_URL must exactly match DATABASE_URL');
        }
        ({ prisma } = await import('../config/database'));
        ({ generatePlannedWorkOrders } = await import('./workOrderScheduler'));
        ({ getTenantPrisma } = await import('../config/tenantPrisma'));
        ({ completeWorkOrder } = await import('../services/workOrderService'));
        ({ reviewMaintenanceRecord } = await import('../services/maintenanceService'));
    });

    beforeEach(() => {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(base);
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    afterAll(async () => {
        if (!prisma) return;
        // Best effort: mobile_change_events is append-only (trigger), so a tenant that produced
        // mobile events cannot be removed. The database is disposable and every run uses fresh ids.
        for (const id of companyIds) {
            await prisma.notification.deleteMany({ where: { companyId: id } }).catch(() => undefined);
            await prisma.workOrderAudit.deleteMany({ where: { companyId: id } }).catch(() => undefined);
            await prisma.company.deleteMany({ where: { id } }).catch(() => undefined);
        }
        await prisma.$disconnect();
    });

    /** One tenant with a facility, system, admin and one part due in 2 days. */
    async function tenant(opts: {
        company?: Record<string, unknown>;
        facility?: Record<string, unknown>;
        withTechnician?: boolean;
        parts?: number;
    } = {}) {
        const companyId = crypto.randomUUID();
        const facilityId = crypto.randomUUID();
        const systemId = crypto.randomUUID();
        const adminId = crypto.randomUUID();
        const tag = `${suffix}-${companyIds.length}`;
        companyIds.push(companyId);
        await prisma.company.create({ data: { id: companyId, name: tag, subdomain: tag, ...opts.company } });
        await prisma.facility.create({ data: { id: facilityId, companyId, name: `F ${tag}`, ...opts.facility } });
        await prisma.system.create({ data: { id: systemId, companyId, facilityId, name: `S ${tag}` } });
        await prisma.user.create({
            data: { id: adminId, companyId, email: `admin-${tag}@example.test`, passwordHash: 'x', name: 'Admin', role: UserRole.ADMIN, status: 'APPROVED' },
        });
        let technicianId: string | null = null;
        if (opts.withTechnician) {
            technicianId = crypto.randomUUID();
            await prisma.user.create({
                data: { id: technicianId, companyId, email: `tech-${tag}@example.test`, passwordHash: 'x', name: 'Tech', role: UserRole.TECHNICIAN, status: 'APPROVED' },
            });
            await prisma.facilityAssignment.create({ data: { id: crypto.randomUUID(), companyId, facilityId, userId: technicianId } });
        }
        const partIds: string[] = [];
        for (let i = 0; i < (opts.parts ?? 1); i++) {
            const partId = crypto.randomUUID();
            partIds.push(partId);
            await prisma.part.create({
                data: {
                    id: partId, companyId, systemId, name: `Part ${i}`,
                    maintenanceIntervalDays: 90, warningDaysBefore: 7,
                    nextMaintenanceDate: new Date(base.getTime() + 2 * DAY),
                },
            });
            if (technicianId) {
                await prisma.partAssignment.create({ data: { companyId, userId: technicianId, partId } });
            }
        }
        return { companyId, facilityId, systemId, adminId, technicianId, partId: partIds[0], partIds };
    }

    const workOrdersFor = (partId: string, where: Record<string, unknown> = {}) =>
        prisma.workOrder.findMany({ where: { partId, ...where }, orderBy: { createdAt: 'asc' } });

    describe('FUN-02 idempotency', () => {
        it('creates exactly one work order however many times the scheduler runs', async () => {
            const t = await tenant();

            await generatePlannedWorkOrders();
            await generatePlannedWorkOrders();

            const orders = await workOrdersFor(t.partId);
            expect(orders).toHaveLength(1);
            expect(orders[0]).toMatchObject({ type: 'PLANNED', companyId: t.companyId, facilityId: t.facilityId, createdById: t.adminId });
        });

        it('creates exactly one work order for two concurrent scheduler runs', async () => {
            const t = await tenant({ parts: 3 });

            await Promise.all([generatePlannedWorkOrders(), generatePlannedWorkOrders(), generatePlannedWorkOrders()]);

            for (const partId of t.partIds) expect(await workOrdersFor(partId)).toHaveLength(1);
        });

        it('does not regenerate on later days while the previous order is completed but its record is not yet approved', async () => {
            const t = await tenant({ withTechnician: true });
            await generatePlannedWorkOrders();
            const [wo] = await workOrdersFor(t.partId);
            // As completion does: the PENDING maintenance record is what keeps the cycle closed.
            const record = await prisma.maintenanceRecord.create({
                data: {
                    partId: t.partId, companyId: t.companyId, performedById: t.adminId, performedByNameSnapshot: 'Admin',
                    performedDate: new Date(), workDescription: 'done', status: 'PENDING',
                },
            });
            await prisma.workOrder.update({
                where: { id: wo.id },
                data: { status: 'COMPLETED', completedDate: new Date(), maintenanceRecordId: record.id },
            });

            for (let day = 1; day <= 3; day++) {
                vi.setSystemTime(new Date(base.getTime() + day * DAY));
                await generatePlannedWorkOrders();
            }

            expect(await workOrdersFor(t.partId)).toHaveLength(1);
        });

        it('does not regenerate a CANCELLED order for the same due date (the cycle was decided)', async () => {
            const t = await tenant();
            await generatePlannedWorkOrders();
            await prisma.workOrder.updateMany({ where: { partId: t.partId }, data: { status: 'CANCELLED' } });

            vi.setSystemTime(new Date(base.getTime() + DAY));
            await generatePlannedWorkOrders();

            expect(await workOrdersFor(t.partId)).toHaveLength(1);
        });

        it('treats an ON_HOLD work order as open work (no duplicate), even for a different due date', async () => {
            const t = await tenant();
            await generatePlannedWorkOrders();
            const [wo] = await workOrdersFor(t.partId);
            await prisma.workOrder.update({ where: { id: wo.id }, data: { status: 'ON_HOLD', scheduledDate: new Date(base.getTime() - 40 * DAY) } });

            await generatePlannedWorkOrders();

            expect(await workOrdersFor(t.partId)).toHaveLength(1);
        });

        it('after complete + approve through the real services, the NEXT cycle generates exactly one new order', async () => {
            const t = await tenant({ withTechnician: true });
            await generatePlannedWorkOrders();
            const [first] = await workOrdersFor(t.partId);
            expect(first.assignedToId).toBe(t.technicianId);

            // Real flow: start -> complete (PENDING record) -> approve (advances the part's cycle).
            const db = getTenantPrisma(t.companyId);
            await prisma.workOrder.update({ where: { id: first.id }, data: { status: 'IN_PROGRESS' } });
            const live = await prisma.workOrder.findUniqueOrThrow({ where: { id: first.id } });
            const admin = { id: t.adminId, companyId: t.companyId, role: UserRole.ADMIN, name: 'Admin' };
            const completed = await completeWorkOrder(db, first.id, { version: live.version }, admin);
            expect(completed.maintenanceRecordId).toBeTruthy();

            // Approval not given yet: later days must not duplicate.
            vi.setSystemTime(new Date(base.getTime() + 3 * DAY));
            await generatePlannedWorkOrders();
            expect(await workOrdersFor(t.partId)).toHaveLength(1);

            await reviewMaintenanceRecord(db, completed.maintenanceRecordId!, { status: 'APPROVED' }, admin);
            const partAfter = await prisma.part.findUniqueOrThrow({ where: { id: t.partId } });
            expect(partAfter.nextMaintenanceDate!.getTime()).toBeGreaterThan(base.getTime() + 80 * DAY);

            // Not yet in the next warning window: still one.
            await generatePlannedWorkOrders();
            expect(await workOrdersFor(t.partId)).toHaveLength(1);

            // Inside the next window: exactly one new order, however many runs.
            vi.setSystemTime(new Date(partAfter.nextMaintenanceDate!.getTime() - 3 * DAY));
            await Promise.all([generatePlannedWorkOrders(), generatePlannedWorkOrders()]);
            await generatePlannedWorkOrders();

            const orders = await workOrdersFor(t.partId);
            expect(orders).toHaveLength(2);
            expect(orders[1].scheduledDate!.getTime()).toBe(partAfter.nextMaintenanceDate!.getTime());

            // DB-01 history of the first order: completion then approval, in the same transactions.
            const audit = await prisma.workOrderAudit.findMany({ where: { workOrderId: first.id }, orderBy: { createdAt: 'asc' } });
            expect(audit.map((a) => [a.action, a.oldValue, a.newValue, a.changedById])).toEqual([
                ['STATUS_CHANGE', 'IN_PROGRESS', 'COMPLETED', t.adminId],
                ['APPROVAL', 'PENDING', 'APPROVED', t.adminId],
            ]);
            expect(audit.every((a) => a.companyId === t.companyId)).toBe(true);
        });
    });

    describe('REV-F-01 / REV-F-02 dedupe does not depend on scheduledDate or on an unreviewed record', () => {
        /** Real flow: start the generated order and complete it, which creates a PENDING maintenance record. */
        async function completeForReal(t: { companyId: string; adminId: string }, woId: string) {
            await prisma.workOrder.update({ where: { id: woId }, data: { status: 'IN_PROGRESS' } });
            const live = await prisma.workOrder.findUniqueOrThrow({ where: { id: woId } });
            const admin = { id: t.adminId, companyId: t.companyId, role: UserRole.ADMIN, name: 'Admin' };
            const completed = await completeWorkOrder(getTenantPrisma(t.companyId), woId, { version: live.version }, admin);
            expect(completed.maintenanceRecordId).toBeTruthy();
            return { admin, recordId: completed.maintenanceRecordId! };
        }

        it('does not duplicate when the generated order is rescheduled, completed and its record is pending (3 daily runs)', async () => {
            const t = await tenant({ withTechnician: true });
            await generatePlannedWorkOrders();
            const [wo] = await workOrdersFor(t.partId);
            await prisma.workOrder.update({ where: { id: wo.id }, data: { scheduledDate: new Date(base.getTime() + 5 * DAY) } });
            await completeForReal(t, wo.id);

            for (let day = 1; day <= 3; day++) {
                vi.setSystemTime(new Date(base.getTime() + day * DAY));
                await generatePlannedWorkOrders();
            }

            expect(await workOrdersFor(t.partId)).toHaveLength(1);
        });

        it('regenerates exactly once when a COMPLETED order has no maintenance record (legacy row or deleted record)', async () => {
            const t = await tenant();
            await generatePlannedWorkOrders();
            const [wo] = await workOrdersFor(t.partId);
            await prisma.workOrder.update({
                where: { id: wo.id },
                data: { status: 'COMPLETED', completedDate: new Date(), scheduledDate: new Date(base.getTime() + 5 * DAY) },
            });
            expect(wo.maintenanceRecordId).toBeNull();

            for (let day = 1; day <= 3; day++) {
                vi.setSystemTime(new Date(base.getTime() + day * DAY));
                await generatePlannedWorkOrders();
            }

            // The record-less completed order must not wedge the part; the new open order then blocks further runs.
            expect(await workOrdersFor(t.partId)).toHaveLength(2);
        });

        it('generates exactly one new order after the record of the completed order is REJECTED', async () => {
            const t = await tenant({ withTechnician: true });
            await generatePlannedWorkOrders();
            const [first] = await workOrdersFor(t.partId);
            const { admin, recordId } = await completeForReal(t, first.id);

            await reviewMaintenanceRecord(getTenantPrisma(t.companyId), recordId, { status: 'REJECTED', reviewComment: 'redo' }, admin);
            const part = await prisma.part.findUniqueOrThrow({ where: { id: t.partId } });
            // Rejection leaves the part due, and the completed order still carries the old due date.
            expect(part.nextMaintenanceDate!.getTime()).toBe(first.scheduledDate!.getTime());

            vi.setSystemTime(new Date(base.getTime() + DAY));
            await Promise.all([generatePlannedWorkOrders(), generatePlannedWorkOrders()]);
            const afterFirstRun = await workOrdersFor(t.partId);
            expect(afterFirstRun).toHaveLength(2);
            expect(afterFirstRun[1]).toMatchObject({ status: 'OPEN', type: 'PLANNED', companyId: t.companyId, maintenanceRecordId: null });
            expect(afterFirstRun[1].scheduledDate!.getTime()).toBe(part.nextMaintenanceDate!.getTime());

            vi.setSystemTime(new Date(base.getTime() + 2 * DAY));
            await generatePlannedWorkOrders();
            expect(await workOrdersFor(t.partId)).toHaveLength(2);
        });

        it('adds nothing when the part already has several open planned orders (duplicates created by the old bug)', async () => {
            const t = await tenant();
            await generatePlannedWorkOrders();
            const [first] = await workOrdersFor(t.partId);
            for (const [i, status] of (['OPEN', 'DRAFT'] as const).entries()) {
                await prisma.workOrder.create({
                    data: {
                        workOrderNumber: `WO-${suffix}-dup-${t.partId.slice(0, 8)}-${i}`, title: 'old duplicate', type: 'PLANNED', status,
                        companyId: t.companyId, facilityId: t.facilityId, systemId: t.systemId, partId: t.partId,
                        createdById: t.adminId, scheduledDate: first.scheduledDate, dueDate: first.scheduledDate,
                    },
                });
            }
            expect(await workOrdersFor(t.partId)).toHaveLength(3);

            await generatePlannedWorkOrders();
            vi.setSystemTime(new Date(base.getTime() + DAY));
            await generatePlannedWorkOrders();

            expect(await workOrdersFor(t.partId)).toHaveLength(3);
        });
    });

    describe('FUN-03 / DB-12 eligibility', () => {
        it('regenerates after a user soft-deletes the generated order (a deleted order does not block forever)', async () => {
            const t = await tenant();
            await generatePlannedWorkOrders();
            await prisma.workOrder.updateMany({ where: { partId: t.partId }, data: { deletedAt: new Date() } });

            await generatePlannedWorkOrders();

            const all = await workOrdersFor(t.partId);
            expect(all).toHaveLength(2);
            expect(all.filter((w) => w.deletedAt === null)).toHaveLength(1);
        });

        it('does not notify about overdue work orders that were soft-deleted', async () => {
            // Real clock: notification.createdAt is set by the database, and the daily dedupe compares it with "today".
            vi.useRealTimers();
            const t = await tenant({ withTechnician: true });
            const overdue = (title: string, deletedAt: Date | null) => prisma.workOrder.create({
                data: {
                    workOrderNumber: `WO-${suffix}-${title}`, title, type: 'CORRECTIVE', status: 'OPEN', companyId: t.companyId,
                    facilityId: t.facilityId, assignedToId: t.technicianId, createdById: t.adminId,
                    dueDate: new Date(Date.now() - DAY), deletedAt,
                },
            });
            const live = await overdue('live', null);
            const deleted = await overdue('deleted', new Date());

            await generatePlannedWorkOrders();
            await generatePlannedWorkOrders(); // second run must not notify again today

            const notes = await prisma.notification.findMany({ where: { companyId: t.companyId, type: 'WORK_ORDER_OVERDUE' } });
            const ids = notes.map((n) => (n.metadata as { workOrderId: string }).workOrderId);
            expect(ids).toEqual([live.id]);
            expect(ids).not.toContain(deleted.id);
        });

        it('does not notify an assignee who is no longer assigned to the order facility', async () => {
            vi.useRealTimers();
            const t = await tenant({ withTechnician: true });
            await prisma.workOrder.create({
                data: {
                    workOrderNumber: `WO-${suffix}-lost`, title: 'lost access', type: 'CORRECTIVE', status: 'OPEN', companyId: t.companyId,
                    facilityId: t.facilityId, assignedToId: t.technicianId, createdById: t.adminId, dueDate: new Date(Date.now() - DAY),
                },
            });
            await prisma.facilityAssignment.deleteMany({ where: { userId: t.technicianId!, facilityId: t.facilityId } });

            await generatePlannedWorkOrders();

            expect(await prisma.notification.count({ where: { companyId: t.companyId, type: 'WORK_ORDER_OVERDUE' } })).toBe(0);
        });

        it('does not notify a deactivated assignee', async () => {
            vi.useRealTimers();
            const t = await tenant({ withTechnician: true });
            await prisma.workOrder.create({
                data: {
                    workOrderNumber: `WO-${suffix}-inactive`, title: 'inactive assignee', type: 'CORRECTIVE', status: 'OPEN', companyId: t.companyId,
                    facilityId: t.facilityId, assignedToId: t.technicianId, createdById: t.adminId, dueDate: new Date(Date.now() - DAY),
                },
            });
            await prisma.user.update({ where: { id: t.technicianId! }, data: { isActive: false } });

            await generatePlannedWorkOrders();

            expect(await prisma.notification.count({ where: { companyId: t.companyId, type: 'WORK_ORDER_OVERDUE' } })).toBe(0);
        });

        it('does not generate work or overdue notifications for an archived (inactive) facility', async () => {
            vi.useRealTimers();
            const overdueIn = (t: { companyId: string; facilityId: string; technicianId: string | null; adminId: string }, tag: string) =>
                prisma.workOrder.create({
                    data: {
                        workOrderNumber: `WO-${suffix}-${tag}`, title: 'late', type: 'CORRECTIVE', status: 'OPEN', companyId: t.companyId,
                        facilityId: t.facilityId, assignedToId: t.technicianId, createdById: t.adminId, dueDate: new Date(Date.now() - DAY),
                    },
                });
            const archived = await tenant({ facility: { isActive: false }, withTechnician: true });
            const control = await tenant({ withTechnician: true });
            await overdueIn(archived, 'archived');
            await overdueIn(control, 'control');

            await generatePlannedWorkOrders();

            expect(await prisma.notification.count({ where: { companyId: control.companyId, type: 'WORK_ORDER_OVERDUE' } })).toBe(1);
            expect(await prisma.notification.count({ where: { companyId: archived.companyId } })).toBe(0);
            expect(await workOrdersFor(archived.partId, { type: 'PLANNED' })).toHaveLength(0);
        });

        it.each([
            ['inactive', { isActive: false }],
            ['suspended', { status: 'suspended' }],
            ['subscription ended', { subscriptionEndDate: new Date(base.getTime() - DAY) }],
        ])('does not generate work for a %s company', async (_label, company) => {
            const t = await tenant({ company });
            await generatePlannedWorkOrders();
            expect(await workOrdersFor(t.partId)).toHaveLength(0);
        });

        it('leaves a deactivated assignee out and opens the order unassigned (OPEN)', async () => {
            const t = await tenant({ withTechnician: true });
            await prisma.user.update({ where: { id: t.technicianId! }, data: { isActive: false } });

            await generatePlannedWorkOrders();

            const [wo] = await workOrdersFor(t.partId);
            expect(wo).toMatchObject({ assignedToId: null, status: 'OPEN' });
        });
    });

    describe('tenant isolation of writes', () => {
        it('writes every order, notification and attribution with the company of the part it came from', async () => {
            const a = await tenant({ withTechnician: true });
            const b = await tenant({ withTechnician: true });

            await generatePlannedWorkOrders();

            for (const [own, other] of [[a, b], [b, a]] as const) {
                const orders = await workOrdersFor(own.partId);
                expect(orders).toHaveLength(1);
                expect(orders[0]).toMatchObject({
                    companyId: own.companyId, facilityId: own.facilityId, systemId: own.systemId,
                    createdById: own.adminId, assignedToId: own.technicianId,
                });
                const notes = await prisma.notification.findMany({ where: { userId: { in: [own.adminId, own.technicianId!] } } });
                expect(notes.length).toBeGreaterThan(0);
                expect(notes.every((n) => n.companyId === own.companyId)).toBe(true);
                expect(notes.some((n) => n.userId === other.adminId || n.userId === other.technicianId)).toBe(false);
            }
        });
    });

    describe('DB-11 bounded batches', () => {
        it('processes more parts than one batch holds (cursor pagination loses and repeats nothing)', async () => {
            const { PART_SCAN_BATCH_SIZE } = await import('./notifications');
            const t = await tenant({ parts: 1 });
            // Pad the table past one batch with parts that are NOT due, then one more due part after them.
            const farPartIds = Array.from({ length: PART_SCAN_BATCH_SIZE + 5 }, () => crypto.randomUUID());
            await prisma.part.createMany({
                data: farPartIds.map((id) => ({
                    id, companyId: t.companyId, systemId: t.systemId, name: 'far', warningDaysBefore: 7,
                    nextMaintenanceDate: new Date(base.getTime() + 300 * DAY),
                })),
            });
            const lateId = `ffffffff-${crypto.randomUUID().slice(9)}`; // sorts after every random uuid v4 prefix below f
            await prisma.part.create({
                data: { id: lateId, companyId: t.companyId, systemId: t.systemId, name: 'late', warningDaysBefore: 7, nextMaintenanceDate: new Date(base.getTime() + DAY) },
            });

            await generatePlannedWorkOrders();

            expect(await workOrdersFor(t.partId)).toHaveLength(1);
            expect(await workOrdersFor(lateId)).toHaveLength(1);
            expect(await prisma.workOrder.count({ where: { partId: { in: farPartIds } } })).toBe(0);
        }, 120_000);
    });
});
