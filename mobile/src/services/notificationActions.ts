import { api } from './api';

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}';
const UUID_ONLY = new RegExp(`^${UUID}$`, 'i');
const WORK_ORDER_PATH = new RegExp(`^/work-orders/(${UUID})$`, 'i');

export type AuthorizedMobileNotificationTarget = {
  screen: 'WorkOrderDetail';
  params: { workOrderId: string };
};

/**
 * Treat every push payload as an untrusted hint. The authenticated API call
 * reloads the notification recipient, role, target row and facility access;
 * only its bounded result may become a native navigation target.
 */
export async function authorizePushNotificationAction(
  pushData: unknown,
): Promise<AuthorizedMobileNotificationTarget | null> {
  if (!pushData || typeof pushData !== 'object' || Array.isArray(pushData)) return null;
  const notificationId = (pushData as { notificationId?: unknown }).notificationId;
  if (typeof notificationId !== 'string' || !UUID_ONLY.test(notificationId)) return null;

  try {
    const response = await api.post<{
      success: true;
      data: { notificationId: string; actionUrl: string };
    }>(`/notifications/${notificationId}/authorize-action`);
    if (
      response.data?.success !== true
      || response.data.data?.notificationId !== notificationId
      || typeof response.data.data.actionUrl !== 'string'
    ) return null;

    const match = WORK_ORDER_PATH.exec(response.data.data.actionUrl);
    if (!match) return null;
    return {
      screen: 'WorkOrderDetail',
      params: { workOrderId: match[1] },
    };
  } catch {
    return null;
  }
}
