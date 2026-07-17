/**
 * Unified notification dispatcher.
 * Routes notifications to the right channels (IN_APP, EMAIL)
 * based on user preferences, with SSE push for real-time delivery.
 */

import { sendMail } from '../config/email';
import { renderEmailTemplate, EmailTemplateId } from '../templates/emailTemplates';
import { getTenantPrisma } from '../config/tenantPrisma';
import { sendSSEToUser } from '../routes/notificationStream';
import logger from '../config/logger';
import { isProcurementNotificationEvent } from './procurementNotificationPolicy';

// Channel types that can be toggled per user
type NotificationChannel = 'EMAIL' | 'IN_APP';

const ALL_CHANNELS: NotificationChannel[] = ['EMAIL', 'IN_APP'];

// Template IDs that are valid for email rendering (all 18 notification types)
const VALID_EMAIL_TEMPLATES = new Set<string>([
  // Auth & Onboarding (3)
  'WELCOME', 'EMAIL_VERIFICATION', 'PASSWORD_RESET',
  // Work Orders (3)
  'WO_ASSIGNED', 'WO_COMPLETED', 'WO_OVERDUE',
  // SLA (2)
  'SLA_WARNING', 'SLA_BREACH',
  // Certificates (2)
  'CERTIFICATE_EXPIRING', 'CERTIFICATE_EXPIRED',
  // Inventory (2)
  'LOW_STOCK', 'STOCK_OUT',
  // Maintenance (4)
  'MAINTENANCE_REMINDER', 'MAINTENANCE_OVERDUE', 'MAINTENANCE_APPROVED', 'MAINTENANCE_REJECTED',
  // Running Hours (2)
  'RUNNING_HOURS_DUE', 'RUNNING_HOURS_OVERDUE',
  // Survey (2)
  'SURVEY_DUE', 'SURVEY_OVERDUE',
  // Reports & System (3)
  'SCHEDULED_REPORT', 'COUNTER_THRESHOLD', 'SYSTEM_ALERT', 'PROCUREMENT_EVENT',
]);

// Critical notification types that should send email even if preferences disabled (fallback)
const CRITICAL_NOTIFICATION_TYPES = new Set<string>([
  'WO_OVERDUE',          // Urgent work orders
  'SLA_BREACH',          // SLA violations
  'CERTIFICATE_EXPIRED', // Expired certificates
  'STOCK_OUT',           // Critical stock out
  'MAINTENANCE_OVERDUE', // Overdue maintenance
  'RUNNING_HOURS_OVERDUE', // Overdue running hours
  'SURVEY_OVERDUE',      // Overdue surveys
  'SYSTEM_ALERT',        // System errors (critical severity only)
]);

function safeErrorCode(error: unknown): string {
  if (
    error
    && typeof error === 'object'
    && (error as { name?: unknown }).name === 'EmailSubmissionError'
    && typeof (error as { code?: unknown }).code === 'string'
  ) {
    return (error as { code: string }).code.slice(0, 128);
  }
  return error instanceof Error ? error.name : 'UNKNOWN_ERROR';
}

function emailDomain(email: string): string | undefined {
  const separator = email.lastIndexOf('@');
  return separator >= 0 ? email.slice(separator + 1).toLowerCase() : undefined;
}

export interface NotificationPayload {
  companyId: string;
  userId: string;
  userEmail: string;
  type: string;               // maps to EmailTemplateId for email channel
  title: string;              // in-app notification title
  message: string;            // in-app notification message
  facilityId?: string;
  actionUrl?: string;
  emailData?: Record<string, any>;  // data for email template rendering
  critical?: boolean;         // force email even if disabled in preferences
}

/**
 * Check if email should be sent based on user preferences.
 * Critical notifications bypass preference checks.
 */
async function shouldSendEmail(
  companyId: string,
  userId: string,
  type: string,
  isCritical: boolean,
): Promise<boolean> {
  // Critical notifications always send email
  if (isCritical || CRITICAL_NOTIFICATION_TYPES.has(type)) {
    return true;
  }

  // Check user preferences
  const channels = await getChannelPreferences(companyId, userId, type);
  return channels.EMAIL;
}

/**
 * Fetch company branding data for tenant-aware emails.
 */
async function getCompanyBranding(companyId: string): Promise<{
  name: string;
  logoUrl?: string;
  primaryColor?: string;
  supportEmail?: string;
} | null> {
  try {
    const db = getTenantPrisma(companyId);
    const company = await db.company.findUnique({
      where: { id: companyId },
      select: {
        name: true,
        logoUrl: true,
        primaryColor: true,
        supportEmail: true,
        appTitle: true,
      },
    });
    if (!company) return null;
    return {
      name: company.appTitle || company.name,
      logoUrl: company.logoUrl || undefined,
      primaryColor: company.primaryColor || undefined,
      supportEmail: company.supportEmail || undefined,
    };
  } catch (error) {
    logger.warn('Failed to fetch company branding', { companyId, errorType: safeErrorCode(error) });
    return null;
  }
}

/**
 * Fetch facility name for facility-aware notifications.
 */
async function getFacilityName(companyId: string, facilityId?: string): Promise<string | undefined> {
  if (!facilityId) return undefined;
  try {
    const db = getTenantPrisma(companyId);
    const facility = await db.facility.findUnique({
      where: { id: facilityId },
      select: { name: true },
    });
    return facility?.name;
  } catch (error) {
    logger.warn('Failed to fetch facility name', { companyId, facilityId, errorType: safeErrorCode(error) });
    return undefined;
  }
}

/**
 * Fetch the user's notification preferences for a given type.
 * Returns a map of channel -> enabled.
 * If no preferences exist, defaults to all channels enabled.
 */
async function getChannelPreferences(
  companyId: string,
  userId: string,
  type: string,
): Promise<Record<NotificationChannel, boolean>> {
  const defaults: Record<NotificationChannel, boolean> = {
    EMAIL: !isProcurementNotificationEvent(type),
    IN_APP: true,
  };

  try {
    const db = getTenantPrisma(companyId);
    const prefs = await db.notificationPreference.findMany({
      where: { userId, type },
    });

    if (prefs.length === 0) {
      return defaults;
    }

    // Start with defaults, then override with explicit preferences
    const result = { ...defaults };
    for (const pref of prefs) {
      const ch = pref.channel as NotificationChannel;
      if (ALL_CHANNELS.includes(ch)) {
        result[ch] = pref.enabled;
      }
    }
    return result;
  } catch (error) {
    logger.warn('Failed to fetch notification preferences, using defaults', {
      userId, type, errorType: safeErrorCode(error),
    });
    return defaults;
  }
}

/**
 * Map a notification type string to a Prisma NotificationType enum value.
 * Falls back to SYSTEM_ALERT for unknown types.
 */
function mapToNotificationType(type: string): string {
  const mapping: Record<string, string> = {
    // Auth & Onboarding
    WELCOME: 'SYSTEM_ALERT',
    EMAIL_VERIFICATION: 'SYSTEM_ALERT',
    PASSWORD_RESET: 'SYSTEM_ALERT',
    // Work Orders
    WO_ASSIGNED: 'WORK_ORDER_ASSIGNED',
    WO_COMPLETED: 'WORK_ORDER_COMPLETED',
    WO_OVERDUE: 'WORK_ORDER_OVERDUE',
    // SLA
    SLA_WARNING: 'SYSTEM_ALERT',
    SLA_BREACH: 'SYSTEM_ALERT',
    // Certificates
    CERTIFICATE_EXPIRING: 'CERTIFICATE_EXPIRING',
    CERTIFICATE_EXPIRED: 'CERTIFICATE_EXPIRED',
    // Inventory
    LOW_STOCK: 'LOW_STOCK',
    STOCK_OUT: 'LOW_STOCK',
    // Maintenance
    MAINTENANCE_REMINDER: 'MAINTENANCE_DUE',
    MAINTENANCE_OVERDUE: 'MAINTENANCE_OVERDUE',
    MAINTENANCE_APPROVED: 'MAINTENANCE_APPROVED',
    MAINTENANCE_REJECTED: 'MAINTENANCE_REJECTED',
    // Running Hours
    RUNNING_HOURS_DUE: 'RUNNING_HOURS_DUE',
    RUNNING_HOURS_OVERDUE: 'RUNNING_HOURS_OVERDUE',
    // Survey
    SURVEY_DUE: 'SURVEY_DUE',
    SURVEY_OVERDUE: 'SURVEY_OVERDUE',
    // Reports & System
    SCHEDULED_REPORT: 'SYSTEM_ALERT',
    COUNTER_THRESHOLD: 'RUNNING_HOURS_DUE',
    SYSTEM_ALERT: 'SYSTEM_ALERT',
    MATERIAL_REQUEST_SUBMITTED: 'MATERIAL_REQUEST_SUBMITTED',
    MATERIAL_REQUEST_APPROVED: 'MATERIAL_REQUEST_APPROVED',
    MATERIAL_REQUEST_REJECTED: 'MATERIAL_REQUEST_REJECTED',
    MATERIAL_REQUEST_CONVERTED: 'MATERIAL_REQUEST_CONVERTED',
    PURCHASE_ORDER_APPROVAL_REQUIRED: 'PURCHASE_ORDER_APPROVAL_REQUIRED',
    PURCHASE_ORDER_APPROVED: 'PURCHASE_ORDER_APPROVED',
    PURCHASE_ORDER_REJECTED: 'PURCHASE_ORDER_REJECTED',
    PURCHASE_ORDER_CANCELLED: 'PURCHASE_ORDER_CANCELLED',
    PURCHASE_ORDER_PARTIALLY_RECEIVED: 'PURCHASE_ORDER_PARTIALLY_RECEIVED',
    PURCHASE_ORDER_RECEIVED: 'PURCHASE_ORDER_RECEIVED',
  };
  return mapping[type] || 'SYSTEM_ALERT';
}

/**
 * Dispatch a notification to a single user across all enabled channels.
 */
export async function dispatchNotification(payload: NotificationPayload): Promise<void> {
  const { companyId, userId, userEmail, type, title, message, facilityId, actionUrl, emailData, critical } = payload;

  const results: { channel: string; success: boolean; error?: string }[] = [];

  // Check if email should be sent (respects preferences, critical override)
  const emailEnabled = await shouldSendEmail(companyId, userId, type, critical || false);

  // IN_APP channel - always create unless explicitly disabled
  const channels = await getChannelPreferences(companyId, userId, type);
  if (channels.IN_APP) {
    try {
      const db = getTenantPrisma(companyId);
      const notificationType = mapToNotificationType(type);

      const notification = await db.notification.create({
        data: {
          userId,
          companyId,
          type: notificationType as any,
          title,
          message,
          metadata: {
            ...(facilityId ? { facilityId } : {}),
            ...(actionUrl ? { actionUrl } : {}),
            originalType: type,
          },
        },
      });

      // Push via SSE for real-time delivery
      sendSSEToUser(userId, {
        type: 'notification',
        data: {
          id: notification.id,
          title,
          message,
          notificationType: type,
          actionUrl,
          createdAt: notification.createdAt,
        },
      });

      results.push({ channel: 'IN_APP', success: true });
    } catch (error) {
      const errorCode = safeErrorCode(error);
      logger.error('Failed to create in-app notification', { userId, type, errorCode });
      results.push({ channel: 'IN_APP', success: false, error: errorCode });
    }
  }

  // EMAIL channel
  const emailTemplateType = isProcurementNotificationEvent(type) ? 'PROCUREMENT_EVENT' : type;
  if (emailEnabled && VALID_EMAIL_TEMPLATES.has(emailTemplateType)) {
    try {
      // Fetch tenant branding and facility info
      const [branding, facilityName] = await Promise.all([
        getCompanyBranding(companyId),
        getFacilityName(companyId, facilityId),
      ]);

      // Merge email data with tenant branding and facility info
      const mergedEmailData = {
        ...emailData,
        companyName: branding?.name,
        facilityName: emailData?.facilityName || facilityName,
        logoUrl: branding?.logoUrl,
        primaryColor: branding?.primaryColor,
        supportEmail: branding?.supportEmail,
      };

      const templateResult = renderEmailTemplate(emailTemplateType as EmailTemplateId, {
        ...mergedEmailData,
        ...(isProcurementNotificationEvent(type) ? { title, message, actionUrl } : {}),
      });
      const submission = await sendMail({
        to: userEmail,
        subject: templateResult.subject,
        html: templateResult.html,
        text: templateResult.text,
      });
      results.push({ channel: 'EMAIL', success: submission.acceptedRecipientCount > 0 });
    } catch (error) {
      const errorCode = safeErrorCode(error);
      logger.error('Failed to submit email notification', {
        userId,
        type,
        recipientDomain: emailDomain(userEmail),
        errorCode,
      });
      results.push({ channel: 'EMAIL', success: false, error: errorCode });
    }
  }

  logger.info('Notification dispatched', {
    userId,
    type,
    critical: critical || false,
    channels: results.map(r => `${r.channel}:${r.success ? 'ok' : 'fail'}`).join(', '),
  });
}

/**
 * Dispatch a notification to all ADMIN users in the company,
 * or users assigned to a specific facility.
 */
export async function dispatchToFacilityAdmins(
  companyId: string,
  facilityId: string,
  type: string,
  title: string,
  message: string,
  emailData?: Record<string, any>,
): Promise<void> {
  try {
    const db = getTenantPrisma(companyId);

    // Find ADMIN users, plus users explicitly assigned to the facility
    const [admins, facilityAssignments] = await Promise.all([
      db.user.findMany({
        where: { role: 'ADMIN', isActive: true, deletedAt: null },
        select: { id: true, email: true },
      }),
      db.facilityAssignment.findMany({
        where: { facilityId },
        select: {
          user: { select: { id: true, email: true, role: true, isActive: true, deletedAt: true } },
        },
      }),
    ]);

    // Merge admin users with facility-assigned users (deduplicate by id)
    const userMap = new Map<string, { id: string; email: string }>();
    for (const admin of admins) {
      userMap.set(admin.id, admin);
    }
    for (const assignment of facilityAssignments) {
      const u = assignment.user;
      if (u.isActive && !u.deletedAt) {
        userMap.set(u.id, { id: u.id, email: u.email });
      }
    }

    const users = Array.from(userMap.values());
    if (users.length === 0) {
      logger.warn('No users found for facility notification dispatch', { companyId, facilityId, type });
      return;
    }

    // Dispatch to each user (fire concurrently but don't let one failure stop others)
    const dispatches = users.map(user =>
      dispatchNotification({
        companyId,
        userId: user.id,
        userEmail: user.email,
        type,
        title,
        message,
        facilityId,
        emailData,
      }).catch(error => {
        logger.error('Failed to dispatch notification to user', {
          userId: user.id, type, errorType: safeErrorCode(error),
        });
      }),
    );

    await Promise.all(dispatches);

    logger.info('Facility notification dispatched', {
      companyId, facilityId, type, recipientCount: users.length,
    });
  } catch (error) {
    logger.error('Failed to dispatch facility admin notifications', {
      companyId, facilityId, type, errorType: safeErrorCode(error),
    });
  }
}
