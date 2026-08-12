import { beforeEach, describe, expect, it, jest } from '@jest/globals';

import { authorizePushNotificationAction } from './notificationActions';

const mockApiPost = jest.fn<(...args: unknown[]) => Promise<unknown>>();

jest.mock('./api', () => ({
  api: { post: (...args: unknown[]) => mockApiPost(...args) },
}));

describe('mobile push notification action authorization', () => {
  beforeEach(() => {
    mockApiPost.mockReset();
  });

  it('navigates only to a server re-authorized work order target', async () => {
    mockApiPost.mockResolvedValue({
      data: {
        success: true,
        data: {
          notificationId: '11111111-1111-4111-8111-111111111111',
          actionUrl: '/work-orders/22222222-2222-4222-8222-222222222222',
        },
      },
    });

    await expect(authorizePushNotificationAction({
      notificationId: '11111111-1111-4111-8111-111111111111',
      actionUrl: '/work-orders/foreign-snapshot-must-not-be-used',
      facilityId: 'foreign-facility-must-not-be-used',
    })).resolves.toEqual({
      screen: 'WorkOrderDetail',
      params: { workOrderId: '22222222-2222-4222-8222-222222222222' },
    });
    expect(mockApiPost).toHaveBeenCalledWith(
      '/notifications/11111111-1111-4111-8111-111111111111/authorize-action',
    );
  });

  it.each([
    {},
    { notificationId: 'not-a-uuid' },
    { notificationId: '//evil.test' },
  ])('fails closed before the network for malformed push data %#', async (payload) => {
    await expect(authorizePushNotificationAction(payload)).resolves.toBeNull();
    expect(mockApiPost).not.toHaveBeenCalled();
  });

  it('fails closed after token, role or facility authorization is revoked', async () => {
    mockApiPost.mockRejectedValue(new Error('forbidden'));

    await expect(authorizePushNotificationAction({
      notificationId: '11111111-1111-4111-8111-111111111111',
    })).resolves.toBeNull();
  });

  it.each([
    'https://evil.test/work-orders/22222222-2222-4222-8222-222222222222',
    '//evil.test/work-orders/22222222-2222-4222-8222-222222222222',
    '/material-requests/22222222-2222-4222-8222-222222222222',
    '/work-orders/not-a-uuid',
  ])('refuses an unsupported server-returned target %s', async (actionUrl) => {
    mockApiPost.mockResolvedValue({
      data: {
        success: true,
        data: {
          notificationId: '11111111-1111-4111-8111-111111111111',
          actionUrl,
        },
      },
    });

    await expect(authorizePushNotificationAction({
      notificationId: '11111111-1111-4111-8111-111111111111',
    })).resolves.toBeNull();
  });
});
