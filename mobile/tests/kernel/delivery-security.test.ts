import { navigationTargetFromPush, parseNativeDeepLink } from '@/delivery/deepLinks';
import {
  addDirectPushListeners,
  addDirectPushTokenRegistrationListener,
  parseNotificationPayload,
  registerDirectPushIfAlreadyGranted,
} from '@/delivery/notifications';
import { MobileRealtimeClient } from '@/delivery/realtime';
import type { ProductionMobileRuntime } from '@/runtime/composition';
import { useDeliveryStore } from '@/store/deliveryStore';
import type { DevicePushToken } from 'expo-notifications';
import { MobilePushPlatform } from '@neryth/shared/mobile';
import { Platform } from 'react-native';

const mockIo = jest.fn();
const mockGetPermissionsAsync = jest.fn();
const mockRequestPermissionsAsync = jest.fn();
const mockGetDevicePushTokenAsync = jest.fn();
const mockAddPushTokenListener = jest.fn();
const mockAddNotificationReceivedListener = jest.fn();
const mockAddNotificationResponseReceivedListener = jest.fn();

jest.mock('expo-notifications', () => ({
  AndroidImportance: { DEFAULT: 3 },
  getPermissionsAsync: (...args: unknown[]) => mockGetPermissionsAsync(...args),
  requestPermissionsAsync: (...args: unknown[]) => mockRequestPermissionsAsync(...args),
  getDevicePushTokenAsync: (...args: unknown[]) => mockGetDevicePushTokenAsync(...args),
  addPushTokenListener: (...args: unknown[]) => mockAddPushTokenListener(...args),
  setNotificationChannelAsync: jest.fn(),
  addNotificationReceivedListener: (...args: unknown[]) => mockAddNotificationReceivedListener(...args),
  addNotificationResponseReceivedListener: (...args: unknown[]) => mockAddNotificationResponseReceivedListener(...args),
}));

jest.mock('socket.io-client', () => ({
  io: (...args: unknown[]) => mockIo(...args),
}));

class MockSocket {
  connected = false;
  private acknowledgementTimeout = 0;
  private readonly handlers = new Map<string, (...args: unknown[]) => void>();
  readonly acknowledgements = new Map<string, unknown>();
  readonly disconnect = jest.fn(() => { this.connected = false; return this; });
  readonly removeAllListeners = jest.fn(() => { this.handlers.clear(); return this; });
  readonly timeout = jest.fn((milliseconds: number) => {
    this.acknowledgementTimeout = milliseconds;
    return this;
  });
  readonly emit = jest.fn((event: string, _payload: unknown, acknowledgement?: (...args: unknown[]) => void) => {
    if (!acknowledgement) return this;
    if (this.acknowledgements.has(event)) acknowledgement(null, this.acknowledgements.get(event));
    else setTimeout(() => acknowledgement(new Error('ack timeout')), this.acknowledgementTimeout);
    return this;
  });
  readonly on = jest.fn((event: string, handler: (...args: unknown[]) => void) => {
    this.handlers.set(event, handler);
    return this;
  });

  trigger(event: string, ...args: unknown[]) {
    if (event === 'connect') this.connected = true;
    this.handlers.get(event)?.(...args);
  }
}

const recordId = '00000000-0000-4000-8000-000000000010';
const eventId = '00000000-0000-4000-8000-000000000011';

function nativePushToken(seed = 'a'): DevicePushToken {
  return Platform.OS === 'ios'
    ? { type: 'ios', data: seed.repeat(64) }
    : { type: 'android', data: seed.repeat(32) };
}

function pushRuntime(killSwitches: Partial<{
  mobileAccessDisabled: boolean;
  fieldOperationsDisabled: boolean;
  pushRegistrationDisabled: boolean;
  pushDeliveryDisabled: boolean;
}> = {}) {
  const registerPush = jest.fn(async () => undefined);
  const context = {
    online: true,
    phase: 'READY',
    deviceId: '00000000-0000-4000-8000-000000000020',
    principal: {
      companyId: '00000000-0000-4000-8000-000000000001',
      principalId: '00000000-0000-4000-8000-000000000002',
      role: 'TECHNICIAN',
      authzVersion: 7,
    },
    facility: {
      id: '00000000-0000-4000-8000-000000000003',
      name: 'Vessel A',
      manifest: { capabilities: {} },
    },
    killSwitches: {
      mobileAccessDisabled: false,
      offlineWritesDisabled: false,
      pushRegistrationDisabled: false,
      pushDeliveryDisabled: false,
      fieldOperationsDisabled: false,
      realtimeDisabled: false,
      ...killSwitches,
    },
  };
  const runtime = {
    getSnapshot: () => ({ online: true, phase: 'READY' }),
    field: { context: () => context, registerPush },
  } as unknown as ProductionMobileRuntime;
  return { context, registerPush, runtime };
}

test('accepts only bounded native routes that still require server authorization', () => {
  expect(parseNativeDeepLink(`neryth://work/${recordId}`)).toEqual({ target: 'WORK_ORDER', recordId });
  expect(parseNativeDeepLink('neryth://inbox')).toEqual({ target: 'INBOX' });
  expect(parseNativeDeepLink(`neryth://work/${recordId}?facilityId=forged`)).toBeNull();
  expect(parseNativeDeepLink('https://evil.example/work')).toBeNull();
  expect(parseNativeDeepLink('neryth://billing')).toBeNull();
});

test('rejects PII-bearing notification payloads before navigation', () => {
  const payload = {
    protocolVersion: 2,
    eventId,
    eventType: 'RECORD_CHANGED',
    deepLinkHint: { target: 'WORK_ORDER', recordId },
  };
  expect(navigationTargetFromPush(parseNotificationPayload(payload))).toEqual(payload.deepLinkHint);
  expect(() => parseNotificationPayload({ ...payload, facilityName: 'Engine Room' })).toThrow('MOBILE_PUSH_PAYLOAD_INVALID');
  expect(() => parseNotificationPayload({ ...payload, message: 'Hydraulic leak' })).toThrow('MOBILE_PUSH_PAYLOAD_INVALID');
});

describe('direct native push token registration', () => {
  let tokenListener: ((token: DevicePushToken) => void) | null;
  let receivedListener: ((notification: {
    request: { content: { data: unknown } };
  }) => void | Promise<void>) | null;
  const remove = jest.fn();

  beforeEach(() => {
    tokenListener = null;
    receivedListener = null;
    remove.mockReset();
    mockGetPermissionsAsync.mockReset();
    mockRequestPermissionsAsync.mockReset();
    mockGetDevicePushTokenAsync.mockReset();
    mockAddPushTokenListener.mockReset();
    mockAddNotificationReceivedListener.mockReset();
    mockAddNotificationResponseReceivedListener.mockReset();
    mockAddPushTokenListener.mockImplementation((listener: (token: DevicePushToken) => void) => {
      tokenListener = listener;
      return { remove };
    });
    mockAddNotificationReceivedListener.mockImplementation((listener) => {
      receivedListener = listener;
      return { remove: jest.fn() };
    });
    mockAddNotificationResponseReceivedListener.mockReturnValue({ remove: jest.fn() });
    useDeliveryStore.getState().reset();
  });

  test('silently re-registers granted native tokens and deduplicates cold-start and rotation delivery', async () => {
    const initial = nativePushToken('a');
    const rotated = nativePushToken('b');
    const fixture = pushRuntime();
    mockGetPermissionsAsync.mockResolvedValue({ granted: true });
    mockGetDevicePushTokenAsync.mockResolvedValue(initial);
    const unsubscribe = addDirectPushTokenRegistrationListener(fixture.runtime);

    await Promise.all([
      registerDirectPushIfAlreadyGranted(fixture.runtime),
      registerDirectPushIfAlreadyGranted(fixture.runtime),
    ]);
    expect(mockRequestPermissionsAsync).not.toHaveBeenCalled();
    expect(fixture.registerPush).toHaveBeenCalledTimes(1);
    expect(fixture.registerPush).toHaveBeenCalledWith(expect.objectContaining({
      platform: Platform.OS === 'ios' ? MobilePushPlatform.APNS : MobilePushPlatform.FCM,
      token: initial.data,
    }));

    tokenListener!(initial);
    await Promise.resolve();
    expect(fixture.registerPush).toHaveBeenCalledTimes(1);
    tokenListener!(rotated);
    await Promise.resolve();
    await Promise.resolve();
    expect(fixture.registerPush).toHaveBeenCalledTimes(2);
    expect(fixture.registerPush).toHaveBeenLastCalledWith(expect.objectContaining({ token: rotated.data }));
    unsubscribe();
    expect(remove).toHaveBeenCalledTimes(1);
  });

  test('never prompts during silent registration and ignores token changes behind kill switches', async () => {
    const permissionDenied = pushRuntime();
    mockGetPermissionsAsync.mockResolvedValueOnce({ granted: false });
    await registerDirectPushIfAlreadyGranted(permissionDenied.runtime);
    expect(mockRequestPermissionsAsync).not.toHaveBeenCalled();
    expect(mockGetDevicePushTokenAsync).not.toHaveBeenCalled();
    expect(permissionDenied.registerPush).not.toHaveBeenCalled();

    const disabled = pushRuntime({ pushRegistrationDisabled: true });
    addDirectPushTokenRegistrationListener(disabled.runtime);
    tokenListener!(nativePushToken());
    await registerDirectPushIfAlreadyGranted(disabled.runtime);
    expect(disabled.registerPush).not.toHaveBeenCalled();
    expect(mockGetPermissionsAsync).toHaveBeenCalledTimes(1);

    const deliveryDisabled = pushRuntime({ pushDeliveryDisabled: true });
    await registerDirectPushIfAlreadyGranted(deliveryDisabled.runtime);
    expect(deliveryDisabled.registerPush).not.toHaveBeenCalled();
    expect(mockGetPermissionsAsync).toHaveBeenCalledTimes(1);
  });

  test('does not persist hostile provider or transport error messages', async () => {
    const token = nativePushToken('c');
    const fixture = pushRuntime();
    fixture.registerPush.mockRejectedValueOnce(new Error(`provider rejected secret ${token.data}`));
    mockGetPermissionsAsync.mockResolvedValue({ granted: true });
    mockGetDevicePushTokenAsync.mockResolvedValue(token);

    await registerDirectPushIfAlreadyGranted(fixture.runtime);

    expect(useDeliveryStore.getState()).toEqual(expect.objectContaining({
      push: 'needsAction',
      errorCode: 'MOBILE_PUSH_REGISTRATION_FAILED',
    }));
    expect(JSON.stringify(useDeliveryStore.getState())).not.toContain(token.data);
  });

  test('rejects foreign token formats and does not register after device revocation', async () => {
    const foreign = pushRuntime();
    mockGetPermissionsAsync.mockResolvedValue({ granted: true });
    mockGetDevicePushTokenAsync.mockResolvedValue({
      type: Platform.OS === 'ios' ? 'ios' : 'android',
      data: 'ExponentPushToken[foreign-provider-token]',
    });
    await registerDirectPushIfAlreadyGranted(foreign.runtime);
    expect(foreign.registerPush).not.toHaveBeenCalled();
    expect(useDeliveryStore.getState()).toEqual(expect.objectContaining({
      push: 'needsAction', errorCode: 'MOBILE_PUSH_TOKEN_INVALID',
    }));

    const revoked = pushRuntime();
    (revoked.context as { deviceId: string | null }).deviceId = null;
    mockGetDevicePushTokenAsync.mockClear();
    await registerDirectPushIfAlreadyGranted(revoked.runtime);
    expect(revoked.registerPush).not.toHaveBeenCalled();
    expect(mockGetDevicePushTokenAsync).not.toHaveBeenCalled();
  });

  test('contains asynchronous notification handler failures without exposing their errors', async () => {
    const secret = nativePushToken('d').data;
    const handler = jest.fn(async () => {
      throw new Error(`handler leaked ${secret}`);
    });
    addDirectPushListeners(handler);
    await receivedListener!({ request: { content: { data: {
      protocolVersion: 2,
      eventId,
      eventType: 'RECORD_CHANGED',
      deepLinkHint: { target: 'INBOX' },
    } } } });

    expect(handler).toHaveBeenCalledTimes(1);
    expect(useDeliveryStore.getState()).toEqual(expect.objectContaining({
      push: 'needsAction',
      errorCode: 'MOBILE_PUSH_DELIVERY_FAILED',
    }));
    expect(JSON.stringify(useDeliveryStore.getState())).not.toContain(secret);
  });
});

describe('mobile realtime acknowledgement boundaries', () => {
  const facilityId = '00000000-0000-4000-8000-000000000003';
  const flush = async () => { await Promise.resolve(); await Promise.resolve(); };

  beforeEach(() => {
    jest.useFakeTimers();
    mockIo.mockReset();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  function client(accessToken = jest.fn(async () => 'mobile-access-token')) {
    const socket = new MockSocket();
    mockIo.mockReturnValueOnce(socket);
    const onStatus = jest.fn();
    const realtime = new MobileRealtimeClient({
      apiOrigin: 'https://api.neryth.example',
      accessToken,
      subscription: () => ({ facilityId, topic: 'INBOX' }),
      onPayload: jest.fn(),
      onStatus,
      random: () => 0.5,
    });
    return { accessToken, onStatus, realtime, socket };
  }

  test('uses websocket-only mobile namespace and schedules one bounded retry when subscribe ACK is lost', async () => {
    const fixture = client();
    fixture.realtime.start();
    await flush();

    expect(mockIo).toHaveBeenCalledWith('https://api.neryth.example/mobile', expect.objectContaining({
      path: '/socket.io', transports: ['websocket'], upgrade: false, reconnection: false,
    }));
    fixture.socket.trigger('connect');
    expect(fixture.socket.timeout).toHaveBeenCalledWith(10_000);
    jest.advanceTimersByTime(10_000);
    await flush();

    expect(fixture.onStatus).toHaveBeenCalledWith('connecting', 'MOBILE_REALTIME_SUBSCRIPTION_TIMEOUT');
    expect(fixture.socket.disconnect).toHaveBeenCalledTimes(1);
    expect(jest.getTimerCount()).toBe(1);
    jest.advanceTimersByTime(999);
    await flush();
    expect(mockIo).toHaveBeenCalledTimes(1);
    const retrySocket = new MockSocket();
    mockIo.mockReturnValueOnce(retrySocket);
    jest.advanceTimersByTime(1);
    await flush();
    expect(mockIo).toHaveBeenCalledTimes(2);
    retrySocket.trigger('connect');
    jest.advanceTimersByTime(10_000);
    await flush();
    expect(jest.getTimerCount()).toBe(1);
    jest.advanceTimersByTime(1_999);
    await flush();
    expect(mockIo).toHaveBeenCalledTimes(2);
    const thirdSocket = new MockSocket();
    mockIo.mockReturnValueOnce(thirdSocket);
    jest.advanceTimersByTime(1);
    await flush();
    expect(mockIo).toHaveBeenCalledTimes(3);
    fixture.realtime.stop();
  });

  test.each([
    ['token refresh rejection', false],
    ['missing refresh ACK', true],
  ] as const)('fails closed on %s without a reconnect storm', async (_name, tokenSucceeds) => {
    const accessToken = tokenSucceeds
      ? jest.fn(async () => 'mobile-access-token')
      : jest.fn().mockResolvedValueOnce('mobile-access-token').mockRejectedValueOnce(new Error('unauthorized'));
    const fixture = client(accessToken);
    fixture.socket.acknowledgements.set('subscribe', { ok: true });
    fixture.realtime.start();
    await flush();
    fixture.socket.trigger('connect');
    expect(fixture.onStatus).toHaveBeenCalledWith('ready');

    jest.advanceTimersByTime(10 * 60_000);
    await flush();
    if (tokenSucceeds) {
      expect(fixture.socket.timeout).toHaveBeenLastCalledWith(10_000);
      jest.advanceTimersByTime(10_000);
      await flush();
      expect(fixture.onStatus).toHaveBeenCalledWith('needsAction', 'MOBILE_REALTIME_AUTH_REFRESH_TIMEOUT');
    } else {
      expect(fixture.onStatus).toHaveBeenCalledWith('needsAction', 'MOBILE_REALTIME_UNAUTHORIZED');
    }
    expect(fixture.socket.disconnect).toHaveBeenCalledTimes(1);
    expect(jest.getTimerCount()).toBe(0);
    expect(mockIo).toHaveBeenCalledTimes(1);
    fixture.realtime.stop();
  });

  test('fails closed without retry or stale refresh timers when subscription is forbidden', async () => {
    const fixture = client();
    fixture.socket.acknowledgements.set('subscribe', { ok: false });
    fixture.realtime.start();
    await flush();
    fixture.socket.trigger('connect');
    expect(fixture.onStatus).toHaveBeenCalledWith('needsAction', 'MOBILE_REALTIME_SUBSCRIPTION_FORBIDDEN');
    expect(fixture.socket.removeAllListeners).toHaveBeenCalledTimes(1);
    expect(fixture.socket.disconnect).toHaveBeenCalledTimes(1);
    expect(jest.getTimerCount()).toBe(0);
    expect(mockIo).toHaveBeenCalledTimes(1);
    fixture.realtime.stop();
  });

  test('refreshes once on a canonical unauthorized handshake without trusting arbitrary messages', async () => {
    const accessToken = jest.fn(async () => 'mobile-access-token');
    const fixture = client(accessToken);
    fixture.realtime.start();
    await flush();
    fixture.socket.trigger('connect_error', new Error('MOBILE_REALTIME_UNAUTHORIZED'));
    mockIo.mockReturnValueOnce(new MockSocket());
    jest.advanceTimersByTime(1_000);
    await flush();
    expect(accessToken).toHaveBeenLastCalledWith(true);
    expect(accessToken).toHaveBeenCalledTimes(2);
    fixture.realtime.stop();
  });

  test('stops without reconnect when the bound device session is revoked', async () => {
    const fixture = client();
    fixture.socket.acknowledgements.set('subscribe', { ok: true });
    fixture.realtime.start();
    await flush();
    fixture.socket.trigger('connect');
    expect(fixture.onStatus).toHaveBeenCalledWith('ready');
    fixture.socket.trigger('auth:revoked', { reason: 'hostile detail must be ignored' });
    expect(fixture.onStatus).toHaveBeenCalledWith('needsAction', 'MOBILE_REALTIME_UNAUTHORIZED');
    expect(fixture.socket.removeAllListeners).toHaveBeenCalledTimes(1);
    expect(fixture.socket.disconnect).toHaveBeenCalledTimes(1);
    expect(jest.getTimerCount()).toBe(0);
    fixture.realtime.stop();
  });

  test('contains hostile transport messages and asynchronous event handler failures', async () => {
    const secret = 'secret-bearing-provider-message';
    const socket = new MockSocket();
    mockIo.mockReturnValueOnce(socket);
    const onStatus = jest.fn();
    const realtime = new MobileRealtimeClient({
      apiOrigin: 'https://api.neryth.example',
      accessToken: async () => 'mobile-access-token',
      subscription: () => ({ facilityId, topic: 'INBOX' }),
      onPayload: async () => { throw new Error(secret); },
      onStatus,
      random: () => 0.5,
    });
    socket.acknowledgements.set('subscribe', { ok: true });
    realtime.start();
    await flush();
    socket.trigger('connect');
    socket.trigger('mobile:event', {
      protocolVersion: 2,
      eventId,
      eventType: 'RECORD_CHANGED',
      deepLinkHint: { target: 'INBOX' },
    });
    await flush();
    await flush();
    expect(onStatus).toHaveBeenCalledWith('needsAction', 'MOBILE_REALTIME_DELIVERY_FAILED');
    expect(JSON.stringify(onStatus.mock.calls)).not.toContain(secret);
    realtime.stop();

    const reconnect = client();
    reconnect.realtime.start();
    await flush();
    reconnect.socket.trigger('connect_error', new Error(secret));
    expect(reconnect.onStatus).toHaveBeenCalledWith('connecting', 'MOBILE_REALTIME_CONNECT_FAILED');
    expect(JSON.stringify(reconnect.onStatus.mock.calls)).not.toContain(secret);
    reconnect.realtime.stop();
  });
});
