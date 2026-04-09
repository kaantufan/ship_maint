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

// Channel types that can be toggled per user
type NotificationChannel = 'EMAIL' | 'IN_APP';

const ALL_CHANNELS: NotificationChannel[] = ['EMAIL', 'IN_APP'];

// Template IDs that are valid for email rendering
const VALID_EMAIL_TEMPLATES = new Set<string>([
  'WELCOME', 'EMAIL_VERIFICATION', 'PASSWORD_RESET',
  'WO_ASSIGNED', 'WO_COMPLETED',
  'SLA_WARNING', 'SLA_BREACH',
  'CERTIFICATE_EXPIRING', 'LOW_STOCK',
  'MAINTENANCE_REMINDER', 'SCHEDULED_REPORT',
  'COUNTER_THRESHOLD',
]);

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
  const defaults: Record<NotificationChannel, boolean> = { EMAIL: true, IN_APP: true };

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
      userId, type, error,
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
    WO_ASSIGNED: 'WORK_ORDER_ASSIGNED',
    WO_COMPLETED: 'WORK_ORDER_COMPLETED',
    SLA_WARNING: 'SYSTEM_ALERT',
    SLA_BREACH: 'SYSTEM_ALERT',
    CERTIFICATE_EXPIRING: 'CERTIFICATE_EXPIRING',
    LOW_STOCK: 'LOW_STOCK',
    MAINTENANCE_REMINDER: 'MAINTENANCE_DUE',
    SCHEDULED_REPORT: 'SYSTEM_ALERT',
    COUNTER_THRESHOLD: 'RUNNING_HOURS_DUE',
    WELCOME: 'SYSTEM_ALERT',
    EMAIL_VERIFICATION: 'SYSTEM_ALERT',
    PASSWORD_RESET: 'SYSTEM_ALERT',
  };
  return mapping[type] || 'SYSTEM_ALERT';
}

/**
 * Dispatch a notification to a single user across all enabled channels.
 */
export async function dispatchNotification(payload: NotificationPayload): Promise<void> {
  const { companyId, userId, userEmail, type, title, message, facilityId, actionUrl, emailData } = payload;

  const channels = await getChannelPreferences(companyId, userId, type);

  const results: { channel: string; success: boolean; error?: string }[] = [];

  // IN_APP channel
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
      const errMsg = error instanceof Error ? error.message : String(error);
      logger.error('Failed to create in-app notification', { userId, type, error: errMsg });
      results.push({ channel: 'IN_APP', success: false, error: errMsg });
    }
  }

  // EMAIL channel
  if (channels.EMAIL && emailData && VALID_EMAIL_TEMPLATES.has(type)) {
    try {
      const templateResult = renderEmailTemplate(type as EmailTemplateId, emailData);
      const sent = await sendMail({
        to: userEmail,
        subject: templateResult.subject,
        html: templateResult.html,
        text: templateResult.text,
      });
      results.push({ channel: 'EMAIL', success: sent });
    } catch (error) {
      const errMsg = error instanceof Error ? error.message : String(error);
      logger.error('Failed to send email notification', { userId, userEmail, type, error: errMsg });
      results.push({ channel: 'EMAIL', success: false, error: errMsg });
    }
  }

  logger.info('Notification dispatched', {
    userId,
    type,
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
          userId: user.id, type, error: error instanceof Error ? error.message : String(error),
        });
      }),
    );

    await Promise.all(dispatches);

    logger.info('Facility notification dispatched', {
      companyId, facilityId, type, recipientCount: users.length,
    });
  } catch (error) {
    logger.error('Failed to dispatch facility admin notifications', {
      companyId, facilityId, type, error: error instanceof Error ? error.message : String(error),
    });
  }
}
