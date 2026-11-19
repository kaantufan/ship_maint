import * as Notifications from 'expo-notifications';
import { Platform } from 'react-native';
import {
  MobilePushPayloadSchema,
  MobilePushPlatform,
  type MobilePushPayload,
} from '@neryth/shared/mobile';

import type { ProductionMobileRuntime } from '@/runtime/composition';
import { MobileFieldRuntimeError } from '@/runtime/fieldOperations';
import { useDeliveryStore } from '@/store/deliveryStore';

type DirectPushRegistrationState = {
  lastRegistered: string | null;
  inFlight: Map<string, Promise<void>>;
};

const directPushRegistrations = new WeakMap<ProductionMobileRuntime, DirectPushRegistrationState>();
const BOUNDED_ERROR_CODE = /^[A-Z][A-Z0-9_]{2,95}$/;
export const MAX_PUSH_ENVELOPE_BYTES = 4_096;

function utf8ByteLength(value: string): number {
  let bytes = 0;
  for (const character of value) {
    const codePoint = character.codePointAt(0)!;
    bytes += codePoint <= 0x7f ? 1 : codePoint <= 0x7ff ? 2 : codePoint <= 0xffff ? 3 : 4;
    if (bytes > MAX_PUSH_ENVELOPE_BYTES) return bytes;
  }
  return bytes;
}

export class MobileNotificationError extends Error {
  constructor(readonly code: string, options?: ErrorOptions) {
    super(code, options);
    this.name = 'MobileNotificationError';
  }
}

function errorCode(error: unknown): string {
  if ((error instanceof MobileNotificationError || error instanceof MobileFieldRuntimeError)
    && BOUNDED_ERROR_CODE.test(error.code)) {
    return error.code;
  }
  return 'MOBILE_PUSH_REGISTRATION_FAILED';
}

function normalizeNativeToken(value: unknown, platform: MobilePushPlatform): string {
  if (typeof value !== 'string') throw new MobileNotificationError('MOBILE_PUSH_TOKEN_INVALID');
  const token = platform === MobilePushPlatform.APNS
    ? value.replace(/[<>\s]/g, '')
    : value.trim();
  const valid = platform === MobilePushPlatform.APNS
    // APNs tokens are variable-length hex (Apple: do not hard-code the size); simulators issue 80-byte tokens.
    ? /^(?:[a-fA-F0-9]{2}){32,100}$/.test(token)
    : token.length >= 32 && token.length <= 4_096 && /^[A-Za-z0-9_:.-]+$/.test(token);
  if (!valid) throw new MobileNotificationError('MOBILE_PUSH_TOKEN_INVALID');
  return token;
}

function nativePushPlatform(token: Notifications.DevicePushToken): MobilePushPlatform {
  if (Platform.OS === 'ios' && token.type === 'ios') return MobilePushPlatform.APNS;
  if (Platform.OS === 'android' && token.type === 'android') return MobilePushPlatform.FCM;
  throw new MobileNotificationError('MOBILE_PUSH_PLATFORM_UNSUPPORTED');
}

function canRegisterDirectPush(runtime: ProductionMobileRuntime): boolean {
  const snapshot = runtime.getSnapshot();
  const context = runtime.field.context();
  return snapshot.online
    && snapshot.phase === 'READY'
    && Boolean(context.principal)
    && Boolean(context.facility)
    && Boolean(context.deviceId)
    && context.killSwitches?.mobileAccessDisabled === false
    && context.killSwitches?.fieldOperationsDisabled === false
    && context.killSwitches?.pushRegistrationDisabled === false
    && context.killSwitches?.pushDeliveryDisabled === false;
}

function registrationState(runtime: ProductionMobileRuntime): DirectPushRegistrationState {
  const existing = directPushRegistrations.get(runtime);
  if (existing) return existing;
  const created = { lastRegistered: null, inFlight: new Map<string, Promise<void>>() };
  directPushRegistrations.set(runtime, created);
  return created;
}

async function registerNativeToken(
  runtime: ProductionMobileRuntime,
  native: Notifications.DevicePushToken,
): Promise<void> {
  if (!canRegisterDirectPush(runtime)) {
    throw new MobileNotificationError('MOBILE_PUSH_REGISTRATION_DISABLED');
  }
  const provider = nativePushPlatform(native);
  const token = normalizeNativeToken(native.data, provider);
  const context = runtime.field.context();
  const fingerprint = [
    context.principal!.companyId,
    context.principal!.principalId,
    context.deviceId!,
    provider,
    token,
  ].join(':');
  const state = registrationState(runtime);
  if (state.lastRegistered === fingerprint) return;
  const pending = state.inFlight.get(fingerprint);
  if (pending) return pending;

  const registration = runtime.field.registerPush({
    platform: provider,
    token,
    registeredAt: new Date().toISOString(),
  }).then(() => {
    state.lastRegistered = fingerprint;
  });
  state.inFlight.set(fingerprint, registration);
  try {
    await registration;
  } finally {
    if (state.inFlight.get(fingerprint) === registration) state.inFlight.delete(fingerprint);
  }
}

function recordRegistrationFailure(error: unknown): void {
  useDeliveryStore.getState().setPush('needsAction', errorCode(error));
}

export async function registerDirectPushIfAlreadyGranted(
  runtime: ProductionMobileRuntime,
): Promise<void> {
  if (!canRegisterDirectPush(runtime)) return;
  try {
    const permission = await Notifications.getPermissionsAsync();
    useDeliveryStore.getState().markPushChecked();
    // Denied and not askable again: the only way back is system settings, so surface it as an explicit state.
    if (!permission.granted && permission.canAskAgain === false) {
      useDeliveryStore.getState().setPush('needsAction', 'MOBILE_PUSH_PERMISSION_DENIED');
    }
    if (!permission.granted || !canRegisterDirectPush(runtime)) return;
    const native = await Notifications.getDevicePushTokenAsync();
    await registerNativeToken(runtime, native);
    useDeliveryStore.getState().setPush('ready');
  } catch (error) {
    recordRegistrationFailure(error);
  }
}

export function addDirectPushTokenRegistrationListener(
  runtime: ProductionMobileRuntime,
): () => void {
  const subscription = Notifications.addPushTokenListener((native) => {
    if (!canRegisterDirectPush(runtime)) return;
    void registerNativeToken(runtime, native)
      .then(() => useDeliveryStore.getState().setPush('ready'))
      .catch(recordRegistrationFailure);
  });
  return () => {
    subscription.remove();
    directPushRegistrations.delete(runtime);
  };
}

export async function enableDirectPush(runtime: ProductionMobileRuntime, channelName: string): Promise<void> {
  const store = useDeliveryStore.getState();
  store.setPush('connecting');
  try {
    if (!canRegisterDirectPush(runtime)) {
      throw new MobileNotificationError('MOBILE_PUSH_REGISTRATION_DISABLED');
    }
    if (Platform.OS !== 'ios' && Platform.OS !== 'android') {
      throw new MobileNotificationError('MOBILE_PUSH_PLATFORM_UNSUPPORTED');
    }
    if (Platform.OS === 'android') {
      await Notifications.setNotificationChannelAsync('operational', {
        name: channelName,
        importance: Notifications.AndroidImportance.DEFAULT,
        vibrationPattern: null,
        enableVibrate: false,
        showBadge: false,
      });
    }
    const current = await Notifications.getPermissionsAsync();
    const permission = current.granted ? current : await Notifications.requestPermissionsAsync();
    if (!permission.granted) throw new MobileNotificationError('MOBILE_PUSH_PERMISSION_DENIED');
    const native = await Notifications.getDevicePushTokenAsync();
    await registerNativeToken(runtime, native);
    useDeliveryStore.getState().setPush('ready');
  } catch (error) {
    useDeliveryStore.getState().setPush('needsAction', errorCode(error));
    throw error;
  }
}

export function parseNotificationPayload(value: unknown): MobilePushPayload {
  let normalized = value;
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const entries = Object.entries(value);
    if (entries.length === 1 && entries[0]?.[0] === 'neryth') {
      const envelope = entries[0][1];
      if (typeof envelope === 'string') {
        if (utf8ByteLength(envelope) > MAX_PUSH_ENVELOPE_BYTES) {
          throw new MobileNotificationError('MOBILE_PUSH_PAYLOAD_INVALID');
        }
        try { normalized = JSON.parse(envelope); } catch {
          throw new MobileNotificationError('MOBILE_PUSH_PAYLOAD_INVALID');
        }
      } else {
        normalized = envelope;
      }
    }
  }
  let encoded: string;
  try {
    const serialized = JSON.stringify(normalized);
    if (typeof serialized !== 'string') throw new TypeError('invalid push envelope');
    encoded = serialized;
  } catch {
    throw new MobileNotificationError('MOBILE_PUSH_PAYLOAD_INVALID');
  }
  if (utf8ByteLength(encoded) > MAX_PUSH_ENVELOPE_BYTES) {
    throw new MobileNotificationError('MOBILE_PUSH_PAYLOAD_INVALID');
  }
  const parsed = MobilePushPayloadSchema.safeParse(normalized);
  if (!parsed.success) throw new MobileNotificationError('MOBILE_PUSH_PAYLOAD_INVALID');
  return parsed.data;
}

// A push from anything but Neryth (a plain test push, another sender) has no `neryth` envelope and none of the
// payload's own fields. It is not ours to validate, so it must not flag the Account tab. A `neryth` envelope or a
// payload carrying our fields that fails validation is still a contract problem.
const NERYTH_PAYLOAD_FIELDS = ['neryth', 'protocolVersion', 'eventId', 'eventType'] as const;

function isForeignPush(value: unknown): boolean {
  if (value === null || value === undefined) return true;
  if (typeof value !== 'object' || Array.isArray(value)) return false;
  return !NERYTH_PAYLOAD_FIELDS.some((field) => field in value);
}

export function dispatchDirectPushPayload(
  value: unknown,
  onPayload: (payload: MobilePushPayload) => void | Promise<void>,
): Promise<void> {
  if (isForeignPush(value)) return Promise.resolve();
  let payload: MobilePushPayload;
  try {
    payload = parseNotificationPayload(value);
  } catch {
    useDeliveryStore.getState().setPush('needsAction', 'MOBILE_PUSH_PAYLOAD_INVALID');
    return Promise.resolve();
  }
  return Promise.resolve()
    .then(() => onPayload(payload))
    .catch(() => {
      useDeliveryStore.getState().setPush('needsAction', 'MOBILE_PUSH_DELIVERY_FAILED');
    });
}

// `tapped` is false for a notification that merely arrived while the app was in the foreground and true for one
// the user tapped: only a tap may navigate.
export function addDirectPushListeners(
  onPayload: (payload: MobilePushPayload, tapped: boolean) => void | Promise<void>,
): () => void {
  const received = Notifications.addNotificationReceivedListener((notification) => (
    dispatchDirectPushPayload(notification.request.content.data, (payload) => onPayload(payload, false))
  ));
  const responded = Notifications.addNotificationResponseReceivedListener((response) => (
    dispatchDirectPushPayload(response.notification.request.content.data, (payload) => onPayload(payload, true))
  ));
  return () => {
    received.remove();
    responded.remove();
  };
}
