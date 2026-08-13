import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  MaterialRequestStatus,
  NotificationOutboxChannel,
  NotificationOutboxStatus,
  NotificationType,
  PrismaClient,
  UserRole,
} from '@prisma/client';
import type { Job } from 'bullmq';
import { getTenantPrisma, type TenantPrismaClient } from '../../config/tenantPrisma';
import type { PDFJobData } from '../../queues';
import {
  authorizeNotificationAction,
} from '../../services/notificationActionAuthorizationService';
import {
  claimNotificationOutboxRows,
  processNotificationOutboxRow,
} from '../../services/notificationOutboxService';
import {
  queuePasswordChangedSecurityEvent,
  queuePasswordResetSecurityEvent,
  SECURITY_PASSWORD_CHANGED,
  SECURITY_PASSWORD_RESET,
} from '../../services/securityEventOutboxService';
import { processPDFJob } from '../../workers/pdfWorker';

// Opt-in only. The test never falls back to DATABASE_URL because that variable
// may point at a developer or production tunnel. The runner must set both this
// explicit guard and DATABASE_URL to the same disposable database for workers.
const integrationUrl = process.env.NERYTH_NOTIFICATION_REPORT_TEST_DATABASE_URL;
const integrationDescribe = integrationUrl ? describe : describe.skip;

integrationDescribe('notification and report lifecycle on real PostgreSQL', () => {
  let db: PrismaClient;
  const suffix = `task34-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  const companyId = crypto.randomUUID();
  const facilityId = crypto.randomUUID();
  const technicianId = crypto.randomUUID();
  const materialRequestId = crypto.randomUUID();
  const inAppOutboxId = crypto.randomUUID();
  const notificationId = crypto.randomUUID();
  const actor = {
    id: technicianId,
    companyId,
    role: UserRole.TECHNICIAN,
  };
  let tenantDb: TenantPrismaClient;

  beforeAll(async () => {
    if (process.env.DATABASE_URL !== integrationUrl) {
      throw new Error(
        'NERYTH_NOTIFICATION_REPORT_TEST_DATABASE_URL must exactly match DATABASE_URL',
      );
    }
    db = new PrismaClient({ datasources: { db: { url: integrationUrl } } });
    tenantDb = getTenantPrisma(companyId);
    const [databaseRole] = await db.$queryRaw<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>`
      SELECT rolsuper, rolbypassrls
        FROM pg_roles
       WHERE rolname = current_user
    `;
    expect(databaseRole).toEqual({ rolsuper: false, rolbypassrls: false });

    await db.company.create({
      data: { id: companyId, name: 'Task34 disposable', subdomain: suffix },
    });
    await db.facility.create({
      data: { id: facilityId, companyId, name: 'Task34 facility' },
    });
    await db.user.create({
      data: {
        id: technicianId,
        companyId,
        email: `${suffix}@example.test`,
        passwordHash: 'not-used',
        name: 'Task34 technician',
        role: UserRole.TECHNICIAN,
        status: 'APPROVED',
      },
    });
    await db.facilityAssignment.create({
      data: { id: crypto.randomUUID(), companyId, facilityId, userId: technicianId },
    });
    await db.materialRequest.create({
      data: {
        id: materialRequestId,
        companyId,
        facilityId,
        requestedById: technicianId,
        status: MaterialRequestStatus.PENDING_APPROVAL,
        reason: 'Task34 lifecycle fixture',
        submittedAt: new Date(),
      },
    });
  });

  afterAll(async () => {
    if (!db) return;
    await db.notification.deleteMany({ where: { companyId } });
    await db.notificationOutbox.deleteMany({ where: { companyId } });
    await db.notificationPreference.deleteMany({ where: { companyId } });
    await db.materialRequest.deleteMany({ where: { companyId } });
    await db.facilityAssignment.deleteMany({ where: { companyId } });
    await db.user.deleteMany({ where: { companyId } });
    await db.facility.deleteMany({ where: { companyId } });
    await db.company.deleteMany({ where: { id: companyId } });
    await db.$disconnect();
  });

  it('persists mandatory security events despite a disabled preference', async () => {
    await db.notificationPreference.create({
      data: {
        companyId,
        userId: technicianId,
        channel: NotificationOutboxChannel.EMAIL,
        type: SECURITY_PASSWORD_CHANGED,
        enabled: false,
      },
    });

    const queued = await queuePasswordChangedSecurityEvent(db, {
      companyId,
      recipientId: technicianId,
    });

    await expect(db.notificationOutbox.findUnique({ where: { id: queued.id } }))
      .resolves.toMatchObject({
        companyId,
        recipientId: technicianId,
        eventType: SECURITY_PASSWORD_CHANGED,
        status: NotificationOutboxStatus.PENDING,
      });
  });

  it('deduplicates the same durable domain event without claiming exactly-once delivery', async () => {
    const intentId = crypto.randomUUID();
    const expiresAt = new Date(Date.now() + 60_000);
    const outcomes = await Promise.allSettled([
      queuePasswordResetSecurityEvent(db, {
        companyId,
        recipientId: technicianId,
        intentId,
        expiresAt,
      }),
      queuePasswordResetSecurityEvent(db, {
        companyId,
        recipientId: technicianId,
        intentId,
        expiresAt,
      }),
    ]);

    expect(outcomes.map(({ status }) => status).sort()).toEqual(['fulfilled', 'rejected']);
    await expect(db.notificationOutbox.count({
      where: {
        companyId,
        recipientId: technicianId,
        eventType: SECURITY_PASSWORD_RESET,
        domainEventId: `${SECURITY_PASSWORD_RESET}:${technicianId}:${intentId}`,
      },
    })).resolves.toBe(1);
  });

  it('persists one in-app notification when the same claimed event races twice', async () => {
    await db.notificationOutbox.create({
      data: {
        id: inAppOutboxId,
        companyId,
        facilityId,
        domainEventId: `material-request:${materialRequestId}:submitted`,
        eventType: 'MATERIAL_REQUEST_SUBMITTED',
        recipientId: technicianId,
        recipientNameSnapshot: 'Task34 technician',
        channel: NotificationOutboxChannel.IN_APP,
        actionUrl: `/material-requests/${materialRequestId}`,
        title: 'Material request submitted',
        message: 'Review the durable request',
      },
    });
    const claimed = await claimNotificationOutboxRows(tenantDb, companyId, 100);
    const row = claimed.find(({ id }) => id === inAppOutboxId);
    expect(row).toBeDefined();

    const outcomes = await Promise.all([
      processNotificationOutboxRow(tenantDb, row!),
      processNotificationOutboxRow(tenantDb, row!),
    ]);
    expect(outcomes).toContain('sent');
    await expect(db.notification.count({ where: { companyId, outboxId: inAppOutboxId } }))
      .resolves.toBe(1);
  });

  it('revalidates a deep link and queued report against current facility membership', async () => {
    await db.notification.create({
      data: {
        id: notificationId,
        outboxId: inAppOutboxId,
        companyId,
        userId: technicianId,
        type: NotificationType.MATERIAL_REQUEST_SUBMITTED,
        title: 'Open request',
        message: 'Action-time authorization required',
        metadata: {
          actionUrl: `/material-requests/${materialRequestId}`,
          facilityId,
        },
      },
    }).catch(async (error) => {
      // The preceding outbox race already materializes the row. Keep its
      // durable identity and only make the action fixture explicit.
      if ((error as { code?: string }).code !== 'P2002') throw error;
      await db.notification.update({
        where: { companyId_outboxId: { companyId, outboxId: inAppOutboxId } },
        data: {
          type: NotificationType.MATERIAL_REQUEST_SUBMITTED,
          metadata: { actionUrl: `/material-requests/${materialRequestId}`, facilityId },
        },
      });
    });
    const notification = await db.notification.findUniqueOrThrow({
      where: { companyId_outboxId: { companyId, outboxId: inAppOutboxId } },
    });

    await expect(authorizeNotificationAction(tenantDb, actor, notification.id)).resolves.toEqual({
      notificationId: notification.id,
      actionUrl: `/material-requests/${materialRequestId}`,
    });

    await db.facilityAssignment.deleteMany({ where: { companyId, facilityId, userId: technicianId } });
    await expect(authorizeNotificationAction(tenantDb, actor, notification.id)).rejects.toMatchObject({
      code: 'NOTIFICATION_ACTION_FORBIDDEN',
      status: 403,
    });

    const revokedReportJob = {
      id: 'task34-revoked-report',
      data: {
        reportType: 'custom',
        companyId,
        facilityId,
        generatedBy: technicianId,
        htmlContent: '<p>must never render after revocation</p>',
        storageConfig: { saveToStorage: false },
      },
      updateProgress: async () => undefined,
    } satisfies Pick<Job<PDFJobData>, 'id' | 'data' | 'updateProgress'>;
    await expect(processPDFJob(revokedReportJob as unknown as Job<PDFJobData>)).rejects.toMatchObject({
      code: 'FACILITY_ACCESS_DENIED',
      status: 403,
    });
  });
});
