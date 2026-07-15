import crypto from 'node:crypto';
import {
    MaterialRequestStatus,
    NotificationOutboxStatus,
    UserRole,
} from '@prisma/client';
import { prisma } from '../src/config/database';
import { getTenantPrisma } from '../src/config/tenantPrisma';
import { initJobQueue, stopJobQueue } from '../src/services/jobQueue';
import { drainNotificationOutbox } from '../src/services/notificationOutboxService';
import {
    createMaterialRequestDurable,
    submitMaterialRequestDurable,
} from '../src/services/procurementWorkflowService';

const COMPANY_ID = 'codex-cp4-hostile';
const CONFIRMATION = 'NERYTH_DISPOSABLE_CP4';
const DATABASE_URL = process.env.DATABASE_URL ?? '';
const RUN_NONCE = process.env.CP4_FIXTURE_RUN_NONCE ?? '';

function assertSafeDatabaseUrl(): void {
    if (process.env.NODE_ENV !== 'development') {
        throw new Error('CP4 worker rehearsal requires NODE_ENV=development.');
    }
    if (process.env.CP4_FIXTURE_CONFIRM !== CONFIRMATION) {
        throw new Error(`Set CP4_FIXTURE_CONFIRM=${CONFIRMATION} explicitly.`);
    }
    if (RUN_NONCE.length < 24 || !/^[A-Za-z0-9_-]+$/.test(RUN_NONCE)) {
        throw new Error('CP4_FIXTURE_RUN_NONCE must contain at least 24 letters, numbers, _ or -.');
    }
    let parsed: URL;
    try {
        parsed = new URL(DATABASE_URL);
    } catch {
        throw new Error('DATABASE_URL must be a valid PostgreSQL URL.');
    }
    if (!['postgres:', 'postgresql:'].includes(parsed.protocol)
        || !['127.0.0.1', 'localhost'].includes(parsed.hostname)
        || parsed.port !== '55440'
        || parsed.pathname.replace(/^\//, '') !== 'neryth_cp4') {
        throw new Error('CP4 worker rehearsal accepts only localhost:55440/neryth_cp4.');
    }
}

async function main(): Promise<void> {
    assertSafeDatabaseUrl();
    const company = await prisma.company.findUnique({ where: { id: COMPANY_ID }, select: { id: true, features: true } });
    const features = (company?.features ?? {}) as Record<string, unknown>;
    if (!company || features.disposableCp4Fixture !== true || features.runNonce !== RUN_NONCE) {
        throw new Error('Refusing worker rehearsal: the owned disposable CP4 fixture is missing or nonce-mismatched.');
    }

    const db = getTenantPrisma(COMPANY_ID);
    const [technician, manager, facility, inventory] = await Promise.all([
        db.user.findFirst({ where: { companyId: COMPANY_ID, email: 'cp4.technician@codex.test', role: UserRole.TECHNICIAN, isActive: true, deletedAt: null }, select: { id: true, companyId: true, name: true, role: true } }),
        db.user.findFirst({ where: { companyId: COMPANY_ID, email: 'cp4.manager@codex.test', role: UserRole.MANAGER, isActive: true, deletedAt: null }, select: { id: true } }),
        db.facility.findFirst({ where: { companyId: COMPANY_ID, identifier: 'CP4-DISABLED', isActive: true, deletedAt: null }, select: { id: true } }),
        db.inventoryItem.findFirst({ where: { companyId: COMPANY_ID, partNumber: 'CP4-SPARK-01', deletedAt: null }, select: { id: true, name: true, unit: true, partNumber: true, facilityId: true } }),
    ]);
    if (!technician || !manager || !facility || !inventory || inventory.facilityId !== facility.id) {
        throw new Error('CP4 worker rehearsal fixture entities are incomplete or cross-scoped.');
    }

    const actor = { id: technician.id, companyId: COMPANY_ID, name: technician.name, role: technician.role };
    // Start pg-boss before any durable command so its post-commit wake-up is
    // accepted by the real queue instead of producing a "queue unavailable"
    // warning in this rehearsal process.
    await initJobQueue();
    const suffix = crypto.randomUUID();
    const createKey = `cp4-worker-create-${suffix}`;
    const submitKey = `cp4-worker-submit-${suffix}`;
    const created = await createMaterialRequestDurable(db, actor, {
        facilityId: facility.id,
        reason: `CP4 worker rehearsal ${suffix}`,
        items: [{ inventoryItemId: inventory.id, quantity: '1.5' }],
    }, createKey);
    const requestId = (created.result as { id: string }).id;
    const draft = await db.materialRequest.findFirst({ where: { id: requestId, companyId: COMPANY_ID }, select: { version: true, status: true } });
    if (!draft || draft.status !== MaterialRequestStatus.DRAFT || draft.version !== 1) {
        throw new Error('Durable worker rehearsal request did not commit as version-one DRAFT.');
    }

    const submitted = await submitMaterialRequestDurable(db, actor, requestId, draft.version, submitKey);
    const replay = await submitMaterialRequestDurable(db, actor, requestId, draft.version, submitKey);
    if (!replay.replayed || replay.commandId !== submitted.commandId) {
        throw new Error('Durable submit replay did not return the original command.');
    }

    // The command enqueues a pg-boss wake-up. Drain explicitly as the same
    // lease-based worker does, so the rehearsal remains deterministic even if
    // the one-minute recurring schedule has not fired yet.
    const drain = await drainNotificationOutbox(COMPANY_ID, { maxBatches: 3 });
    const outboxRows = await db.notificationOutbox.findMany({
        where: { companyId: COMPANY_ID, domainEventId: submitted.commandId },
        select: { id: true, status: true, attemptCount: true, recipientId: true, channel: true },
    });
    if (outboxRows.length !== 1 || outboxRows[0].status !== NotificationOutboxStatus.SENT || outboxRows[0].recipientId !== manager.id) {
        throw new Error(`Worker did not durably deliver one manager outbox row: ${JSON.stringify(outboxRows)}`);
    }
    const notifications = await db.notification.findMany({
        where: { companyId: COMPANY_ID, outboxId: outboxRows[0].id },
        select: { id: true, outboxId: true, userId: true },
    });
    if (notifications.length !== 1 || notifications[0].userId !== manager.id) {
        throw new Error(`Worker notification upsert count/user mismatch: ${JSON.stringify(notifications)}`);
    }
    const secondDrain = await drainNotificationOutbox(COMPANY_ID, { maxBatches: 3 });
    const notificationCount = await db.notification.count({ where: { companyId: COMPANY_ID, outboxId: outboxRows[0].id } });
    const command = await db.procurementCommand.findFirst({ where: { id: submitted.commandId, companyId: COMPANY_ID }, select: { status: true, commandType: true, result: true } });
    if (!command || command.status !== 'COMPLETED') throw new Error('Worker rehearsal command is not COMPLETED.');
    if (notificationCount !== 1) throw new Error(`Worker replay created duplicate notifications: ${notificationCount}`);

    console.log(JSON.stringify({
        fixture: COMPANY_ID,
        requestId,
        commandId: submitted.commandId,
        outboxRows,
        notifications,
        firstDrain: drain,
        secondDrain,
        commandStatus: command.status,
        commandType: command.commandType,
        notificationCount,
    }, null, 2));

    // Keep the disposable fixture reusable. Delete dependent rows in the same
    // order as the guarded fixture seed; no production row can match this ID.
    await db.notification.deleteMany({ where: { companyId: COMPANY_ID, outboxId: outboxRows[0].id } });
    await db.notificationOutbox.deleteMany({ where: { companyId: COMPANY_ID, domainEventId: submitted.commandId } });
    await db.procurementAudit.deleteMany({ where: { companyId: COMPANY_ID, materialRequestId: requestId } });
    await db.procurementCommand.deleteMany({ where: { companyId: COMPANY_ID, materialRequestId: requestId } });
    await db.materialRequestItem.deleteMany({ where: { companyId: COMPANY_ID, materialRequestId: requestId } });
    await db.materialRequest.deleteMany({ where: { companyId: COMPANY_ID, id: requestId } });
}

main()
    .catch((error: unknown) => {
        console.error(error instanceof Error ? error.message : error);
        process.exitCode = 1;
    })
    .finally(async () => {
        await stopJobQueue();
        await prisma.$disconnect();
    });
