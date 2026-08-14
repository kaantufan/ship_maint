import * as Linking from 'expo-linking';
import * as SecureStore from 'expo-secure-store';
import { File, Paths } from 'expo-file-system';
import type { CameraCapturedPicture } from 'expo-camera';
import { Platform } from 'react-native';
import { MobileTransportError } from '@/api/client';
import type { SecureSecretStore } from '@/security/secureStore';

const MODE_SENTINEL = 'NERYTH_DISPOSABLE_MOBILE_E2E';
const UNLOCK_SENTINEL = 'NERYTH_DISPOSABLE_SIMULATOR_UNLOCK';
const ANDROID_EMBEDDED_SENTINEL = 'NERYTH_DISPOSABLE_ANDROID_EMBEDDED_DEBUG';
const CONTROL_HOST = 'e2e';
const CONTROL_PATH = 'transport';
const FAULT_FILE = '.neryth-disposable-mobile-e2e-transport-fault';
const FIXTURE_FILE = 'neryth-disposable-mobile-e2e-capture.jpg';

// A tiny baseline JPEG without EXIF metadata. It is materialized only inside
// the application cache and still passes through the production re-encode,
// inspection, hashing, AES-GCM vault and upload pipeline.
const FIXTURE_JPEG_BASE64 = '/9j/2wBDAAMCAgMCAgMDAwMEAwMEBQgFBQQEBQoHBwYIDAoMDAsKCwsNDhIQDQ4RDgsLEBYQERMUFRUVDA8XGBYUGBIUFRT/2wBDAQMEBAUEBQkFBQkUDQsNFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBT/wAARCAAQABADASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAb/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFQEBAQAAAAAAAAAAAAAAAAAABwj/xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oADAMBAAIRAxEAPwCKANaQn//Z';

function developmentFlag(): boolean {
  return typeof __DEV__ !== 'undefined' && __DEV__ === true;
}

export function isDisposableMobileE2eEnabled(
  development = developmentFlag(),
  sentinel = process.env.EXPO_PUBLIC_NERYTH_E2E_SENTINEL,
  platform: string = Platform.OS,
  unlock = process.env.EXPO_PUBLIC_NERYTH_E2E_SIMULATOR_UNLOCK,
  androidEmbedded = process.env.EXPO_PUBLIC_NERYTH_ANDROID_E2E_EMBEDDED_DEBUG,
): boolean {
  const embeddedAndroidDebug = platform === 'android'
    && unlock === UNLOCK_SENTINEL
    && androidEmbedded === ANDROID_EMBEDDED_SENTINEL;
  return sentinel === MODE_SENTINEL && (development || embeddedAndroidDebug);
}

export function isDisposableSimulatorUnlockEnabled(
  development = developmentFlag(),
  mode = process.env.EXPO_PUBLIC_NERYTH_E2E_SENTINEL,
  unlock = process.env.EXPO_PUBLIC_NERYTH_E2E_SIMULATOR_UNLOCK,
  platform: string = Platform.OS,
  androidEmbedded = process.env.EXPO_PUBLIC_NERYTH_ANDROID_E2E_EMBEDDED_DEBUG,
): boolean {
  const embeddedAndroidDebug = platform === 'android'
    && androidEmbedded === ANDROID_EMBEDDED_SENTINEL;
  return mode === MODE_SENTINEL && unlock === UNLOCK_SENTINEL
    && (development || embeddedAndroidDebug);
}

function faultMarker(): File {
  return new File(Paths.document, FAULT_FILE);
}

export function isDevelopmentE2eTransportFaultActive(): boolean {
  return isDisposableMobileE2eEnabled() && faultMarker().exists;
}

export function setDevelopmentE2eTransportFault(active: boolean): void {
  if (!isDisposableMobileE2eEnabled()) throw new Error('MOBILE_E2E_CONTROL_DISABLED');
  const marker = faultMarker();
  if (active) {
    if (!marker.exists) {
      marker.create({ intermediates: true, overwrite: false });
      marker.write('offline');
    }
  } else if (marker.exists) {
    marker.delete();
  }
  if (marker.exists !== active) throw new Error('MOBILE_E2E_CONTROL_PERSISTENCE_FAILED');
}

export function parseDevelopmentE2eTransportControl(url: string): boolean | null {
  if (!isDisposableMobileE2eEnabled()) return null;
  let parsed: ReturnType<typeof Linking.parse>;
  try { parsed = Linking.parse(url); } catch { return null; }
  const normalizedPath = parsed.path?.replace(/^\/+/, '') ?? '';
  if (parsed.scheme !== 'neryth' || parsed.hostname !== CONTROL_HOST || normalizedPath !== CONTROL_PATH) return null;
  const state = parsed.queryParams?.state;
  const sentinel = parsed.queryParams?.sentinel;
  if (sentinel !== MODE_SENTINEL || (state !== 'offline' && state !== 'online')) return null;
  return state === 'offline';
}

function requestUrl(input: RequestInfo | URL): string {
  if (typeof input === 'string') return input;
  if (input instanceof URL) return input.toString();
  return input.url;
}

function exactLoopbackApiOrigin(value: string): URL {
  const origin = new URL(value);
  if (origin.protocol !== 'https:' || origin.hostname !== '127.0.0.1' || origin.pathname !== '/'
    || origin.username || origin.password || origin.search || origin.hash) {
    throw new Error('MOBILE_E2E_API_ORIGIN_INVALID');
  }
  return origin;
}

export async function probeDevelopmentE2eApi(
  fetcher: (input: string, init: RequestInit) => Promise<{ ok: boolean }>,
  apiOriginValue: string,
): Promise<{ isConnected: boolean; isInternetReachable: boolean }> {
  if (!isDisposableMobileE2eEnabled()) throw new Error('MOBILE_E2E_CONTROL_DISABLED');
  const apiOrigin = exactLoopbackApiOrigin(apiOriginValue);
  try {
    const response = await fetcher(new URL('/api/health/live', apiOrigin).toString(), {
      method: 'GET',
      headers: { accept: 'application/json' },
      redirect: 'error',
    });
    return { isConnected: response.ok, isInternetReachable: response.ok };
  } catch {
    return { isConnected: false, isInternetReachable: false };
  }
}

export function createDevelopmentE2eFetch(input: {
  apiOrigin: string;
  attachmentOrigin?: string;
  fetcher?: typeof fetch;
}): typeof fetch {
  const fetcher = input.fetcher ?? fetch;
  if (!isDisposableMobileE2eEnabled()) return fetcher;
  exactLoopbackApiOrigin(input.apiOrigin);
  const attachmentOrigin = input.attachmentOrigin ? new URL(input.attachmentOrigin) : null;
  if (attachmentOrigin && (attachmentOrigin.protocol !== 'https:' || !attachmentOrigin.hostname.endsWith('.local')
    || attachmentOrigin.pathname !== '/' || attachmentOrigin.username || attachmentOrigin.password
    || attachmentOrigin.search || attachmentOrigin.hash)) {
    throw new Error('MOBILE_E2E_ATTACHMENT_ORIGIN_INVALID');
  }
  return (async (request, init) => {
    if (isDevelopmentE2eTransportFaultActive()) throw new MobileTransportError();
    const original = new URL(requestUrl(request));
    if (!attachmentOrigin || original.origin !== attachmentOrigin.origin) return fetcher(request, init);
    original.hostname = '127.0.0.1';
    if (typeof request === 'string' || request instanceof URL) return fetcher(original.toString(), init);
    return fetcher(new Request(original.toString(), request), init);
  }) as typeof fetch;
}

export function createDevelopmentE2eSecretStore(): SecureSecretStore | null {
  if (!isDisposableSimulatorUnlockEnabled()) return null;
  const options: SecureStore.SecureStoreOptions = {
    keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
    requireAuthentication: false,
  };
  return {
    get: (key) => SecureStore.getItemAsync(key, options),
    set: (key, value) => SecureStore.setItemAsync(key, value, options),
    remove: (key) => SecureStore.deleteItemAsync(key),
  };
}

function decodeBase64(value: string): Uint8Array {
  const decoded = globalThis.atob(value);
  return Uint8Array.from(decoded, (character) => character.charCodeAt(0));
}

export function createDevelopmentE2eCameraFixture(): CameraCapturedPicture | null {
  if (!isDisposableMobileE2eEnabled()) return null;
  const file = new File(Paths.cache, FIXTURE_FILE);
  if (file.exists) file.delete();
  file.create({ intermediates: true, overwrite: false });
  file.write(decodeBase64(FIXTURE_JPEG_BASE64));
  if (!file.exists || file.size < 128) throw new Error('MOBILE_E2E_CAMERA_FIXTURE_FAILED');
  return { uri: file.uri, width: 16, height: 16, format: 'jpg' };
}
