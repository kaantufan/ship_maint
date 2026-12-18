import { UserRole } from '@prisma/client';
import type { TenantPrismaClient } from '../config/tenantPrisma';
import { isRoleAtLeast } from '../config/rbac';
import {
  assertEntityFacilityAccess,
  resolveWorkOrderParent,
  type FacilityScopeUser,
} from './facilityScopeService';
import { assertCanReadMaterialRequest } from './materialRequestService';

const UUID_PATH_SEGMENT = '[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}';
const WORK_ORDER_PATH = new RegExp(`^/work-orders/(${UUID_PATH_SEGMENT})$`, 'i');
const MATERIAL_REQUEST_PATH = new RegExp(`^/material-requests/(${UUID_PATH_SEGMENT})$`, 'i');
const PURCHASE_ORDER_PATH = new RegExp(`^/purchase-orders/(${UUID_PATH_SEGMENT})$`, 'i');
const CERTIFICATE_PATH = new RegExp(`^/certificates/(${UUID_PATH_SEGMENT})$`, 'i');
const SURVEY_PATH = new RegExp(`^/surveys/(${UUID_PATH_SEGMENT})$`, 'i');

type NotificationActionMetadata = {
  actionUrl?: unknown;
  facilityId?: unknown;
};

export type AuthorizedNotificationAction = {
  notificationId: string;
  actionUrl: string;
};

export class NotificationActionAuthorizationError extends Error {
  readonly status: number;
  readonly statusCode: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'NotificationActionAuthorizationError';
    this.status = status;
    this.statusCode = status;
    this.code = code;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

function fail(status: number, code: string, message: string): never {
  throw new NotificationActionAuthorizationError(status, code, message);
}

function parseMetadata(value: unknown): NotificationActionMetadata {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return {};
  }
  return value as NotificationActionMetadata;
}

function parseFacilityId(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string' || value.length === 0 || value.length > 128) {
    fail(422, 'NOTIFICATION_ACTION_UNSUPPORTED', 'Notification action is not supported');
  }
  return value;
}

function parseActionUrl(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 512) {
    fail(422, 'NOTIFICATION_ACTION_UNSUPPORTED', 'Notification action is not supported');
  }
  const containsControlCharacter = Array.from(value).some((character) => {
    const code = character.charCodeAt(0);
    return code < 32 || code === 127;
  });
  if (
    !value.startsWith('/')
    || value.startsWith('//')
    || value.includes('\\')
    || containsControlCharacter
    || /%(?:2f|5c|00|0a|0d)/i.test(value)
    || value.includes('?')
    || value.includes('#')
  ) {
    fail(422, 'NOTIFICATION_ACTION_UNSUPPORTED', 'Notification action is not supported');
  }
  return value;
}

function requireRole(actor: FacilityScopeUser, minimum: UserRole): void {
  if (!isRoleAtLeast(actor.role, minimum)) {
    fail(403, 'NOTIFICATION_ACTION_FORBIDDEN', 'Notification action is no longer available');
  }
}

function assertFacilitySnapshot(currentFacilityId: string, snapshotFacilityId: string | null): void {
  if (snapshotFacilityId && snapshotFacilityId !== currentFacilityId) {
    fail(403, 'NOTIFICATION_ACTION_SCOPE_CHANGED', 'Notification action scope has changed');
  }
}

async function authorizeFacilityOnlyAction(
  db: TenantPrismaClient,
  actor: FacilityScopeUser,
  facilityId: string | null,
  minimumRole: UserRole,
): Promise<void> {
  requireRole(actor, minimumRole);
  if (!facilityId) {
    fail(403, 'NOTIFICATION_ACTION_SCOPE_CHANGED', 'Notification action scope can no longer be verified');
  }
  try {
    await assertEntityFacilityAccess(db, actor, facilityId);
  } catch {
    fail(403, 'NOTIFICATION_ACTION_FORBIDDEN', 'Notification action is no longer available');
  }
}

export async function authorizeNotificationAction(
  db: TenantPrismaClient,
  actor: FacilityScopeUser,
  notificationId: string,
): Promise<AuthorizedNotificationAction> {
  const notification = await db.notification.findFirst({
    where: { id: notificationId, companyId: actor.companyId, userId: actor.id },
    select: { id: true, companyId: true, userId: true, type: true, metadata: true },
  });

  // Tenant Prisma is the primary boundary; these checks also fail closed when a
  // test double, stale cache, or future query refactor returns an unexpected row.
  if (!notification || notification.companyId !== actor.companyId || notification.userId !== actor.id) {
    fail(404, 'NOTIFICATION_ACTION_NOT_FOUND', 'Notification action was not found');
  }

  const metadata = parseMetadata(notification.metadata);
  const actionUrl = parseActionUrl(metadata.actionUrl);
  const snapshotFacilityId = parseFacilityId(metadata.facilityId);

  if (actionUrl === '/') {
    return { notificationId: notification.id, actionUrl };
  }

  // Support replies: the page lists only the caller's own threads, so any signed-in tenant user may open it.
  if (actionUrl === '/support') {
    return { notificationId: notification.id, actionUrl };
  }

  if (actionUrl === '/procurement-inbox') {
    await authorizeFacilityOnlyAction(db, actor, snapshotFacilityId, UserRole.MANAGER);
    return { notificationId: notification.id, actionUrl };
  }

  const workOrderMatch = WORK_ORDER_PATH.exec(actionUrl);
  if (workOrderMatch) {
    let parent;
    try {
      parent = await resolveWorkOrderParent(db, actor, workOrderMatch[1]);
    } catch {
      fail(403, 'NOTIFICATION_ACTION_FORBIDDEN', 'Notification action is no longer available');
    }
    assertFacilitySnapshot(parent.facilityId, snapshotFacilityId);
    return { notificationId: notification.id, actionUrl };
  }

  const materialRequestMatch = MATERIAL_REQUEST_PATH.exec(actionUrl);
  if (materialRequestMatch) {
    const request = await db.materialRequest.findFirst({
      where: { id: materialRequestMatch[1], companyId: actor.companyId },
      select: { id: true, facilityId: true, requestedById: true },
    });
    if (!request) fail(403, 'NOTIFICATION_ACTION_FORBIDDEN', 'Notification action is no longer available');
    assertFacilitySnapshot(request.facilityId, snapshotFacilityId);
    try {
      await assertEntityFacilityAccess(db, actor, request.facilityId);
    } catch {
      fail(403, 'NOTIFICATION_ACTION_FORBIDDEN', 'Notification action is no longer available');
    }
    try {
      // Keep action-time authorization identical to GET /material-requests/:id.
      // Lower roles may open only their own request; managers and admins retain
      // the broader facility-scoped reader contract.
      assertCanReadMaterialRequest({ ...actor, name: '' }, request);
    } catch {
      fail(403, 'NOTIFICATION_ACTION_FORBIDDEN', 'Notification action is no longer available');
    }
    return { notificationId: notification.id, actionUrl };
  }

  // Certificate and survey reminders: readable by anyone who can still see the vessel.
  const certificateMatch = CERTIFICATE_PATH.exec(actionUrl);
  const surveyMatch = certificateMatch ? null : SURVEY_PATH.exec(actionUrl);
  if (certificateMatch || surveyMatch) {
    const where = { id: (certificateMatch ?? surveyMatch)![1], companyId: actor.companyId };
    const record = certificateMatch
      ? await db.certificate.findFirst({ where, select: { id: true, facilityId: true } })
      : await db.survey.findFirst({ where, select: { id: true, facilityId: true } });
    if (!record) fail(403, 'NOTIFICATION_ACTION_FORBIDDEN', 'Notification action is no longer available');
    assertFacilitySnapshot(record.facilityId, snapshotFacilityId);
    try {
      await assertEntityFacilityAccess(db, actor, record.facilityId);
    } catch {
      fail(403, 'NOTIFICATION_ACTION_FORBIDDEN', 'Notification action is no longer available');
    }
    return { notificationId: notification.id, actionUrl };
  }

  const purchaseOrderMatch = PURCHASE_ORDER_PATH.exec(actionUrl);
  if (purchaseOrderMatch) {
    requireRole(actor, UserRole.VIEWER);
    const order = await db.purchaseOrder.findFirst({
      where: { id: purchaseOrderMatch[1], companyId: actor.companyId },
      select: { id: true, facilityId: true },
    });
    if (!order) fail(403, 'NOTIFICATION_ACTION_FORBIDDEN', 'Notification action is no longer available');
    assertFacilitySnapshot(order.facilityId, snapshotFacilityId);
    try {
      await assertEntityFacilityAccess(db, actor, order.facilityId);
    } catch {
      fail(403, 'NOTIFICATION_ACTION_FORBIDDEN', 'Notification action is no longer available');
    }
    return { notificationId: notification.id, actionUrl };
  }

  fail(422, 'NOTIFICATION_ACTION_UNSUPPORTED', 'Notification action is not supported');
}
