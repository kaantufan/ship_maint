import { sanitizeFetchDiagnostic, type FetchDiagnostic } from './fetchDiagnostics';
import { sanitizeSyncProgressDiagnostic, type SyncProgressDiagnostic } from '@/sync/progressDiagnostics';
import { sanitizeEvidenceDiagnostic, type EvidenceDiagnostic } from '@/evidence/diagnostics';
import * as Linking from 'expo-linking';
import * as SecureStore from 'expo-secure-store';
import { File, Paths } from 'expo-file-system';
import type { CameraCapturedPicture } from 'expo-camera';
import { Platform } from 'react-native';
import { MobileTransportError } from '@/api/client';
import type { OwnedPdfDocument } from '@/evidence/document';
import { inspectExactPdf } from '@/evidence/pdf';
import type { SecureSecretStore } from '@/security/secureStore';
import { sanitizeSettingsDiagnostic, type SettingsDiagnostic } from './settingsDiagnostics';

const MODE_SENTINEL = 'NERYTH_DISPOSABLE_MOBILE_E2E';
const UNLOCK_SENTINEL = 'NERYTH_DISPOSABLE_SIMULATOR_UNLOCK';
const ANDROID_EMBEDDED_SENTINEL = 'NERYTH_DISPOSABLE_ANDROID_EMBEDDED_DEBUG';
const IOS_EMBEDDED_SENTINEL = 'NERYTH_DISPOSABLE_IOS_EMBEDDED_DEBUG';
const CONTROL_HOST = 'e2e';
const CONTROL_PATH = 'transport';
const PUSH_CONTROL_PATH = 'push';
const PUSH_CONTROL_SENTINEL = 'NERYTH_DISPOSABLE_ANDROID_PUSH_CONTROL';
const FAULT_FILE = '.neryth-disposable-mobile-e2e-transport-fault';
const MULTIPART_PART_TWO_FAULT_FILE = '.neryth-disposable-mobile-e2e-pdf-part-two-fault-v1';
const FIXTURE_FILE = 'neryth-disposable-mobile-e2e-capture.jpg';
const PDF_FIXTURE_FILE = 'neryth-disposable-mobile-e2e-multipart.pdf';
const PDF_FIXTURE_SIZE = 5 * 1_024 * 1_024 + 1_024;
const PDF_FIXTURE_SHA256 = '52ec77ee4c8d390cbf0dc9724ed7b95d33d1b393b856634032d352d60da3789e';
const PDF_FIXTURE_HEADER = new TextEncoder().encode('%PDF-1.7\n%Neryth disposable multipart fixture\n');
const PDF_FIXTURE_EOF = new TextEncoder().encode('\n%%EOF\n');
const MULTIPART_FAILURE_ATTEMPTS = 2;
const MAX_PUSH_CONTROL_PAYLOAD_CHARACTERS = 4_096;
const PRIVATE_OBJECT_PATH = /^\/mobile-private\/[0-9a-f]{64}$/u;
const UPLOAD_ID = /^[0-9a-f]{64}$/u;
const EXPIRATION = /^[1-9][0-9]{0,11}$/u;
const CAPABILITY = /^[A-Za-z0-9_-]{43}$/u;

export type DevelopmentE2ePushControl = Readonly<{ payload: unknown }>;

let multipartFaultMutation = Promise.resolve();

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
  iosEmbedded = process.env.EXPO_PUBLIC_NERYTH_IOS_E2E_EMBEDDED_DEBUG,
): boolean {
  const embeddedAndroidDebug = platform === 'android'
    && unlock === UNLOCK_SENTINEL
    && androidEmbedded === ANDROID_EMBEDDED_SENTINEL;
  const embeddedIosDebug = platform === 'ios'
    && unlock === UNLOCK_SENTINEL
    && iosEmbedded === IOS_EMBEDDED_SENTINEL;
  return sentinel === MODE_SENTINEL && (development || embeddedAndroidDebug || embeddedIosDebug);
}

export function isDisposableSimulatorUnlockEnabled(
  development = developmentFlag(),
  mode = process.env.EXPO_PUBLIC_NERYTH_E2E_SENTINEL,
  unlock = process.env.EXPO_PUBLIC_NERYTH_E2E_SIMULATOR_UNLOCK,
  platform: string = Platform.OS,
  androidEmbedded = process.env.EXPO_PUBLIC_NERYTH_ANDROID_E2E_EMBEDDED_DEBUG,
  iosEmbedded = process.env.EXPO_PUBLIC_NERYTH_IOS_E2E_EMBEDDED_DEBUG,
): boolean {
  const embeddedAndroidDebug = platform === 'android'
    && androidEmbedded === ANDROID_EMBEDDED_SENTINEL;
  const embeddedIosDebug = platform === 'ios'
    && iosEmbedded === IOS_EMBEDDED_SENTINEL;
  return mode === MODE_SENTINEL && unlock === UNLOCK_SENTINEL
    && (development || embeddedAndroidDebug || embeddedIosDebug);
}

function faultMarker(): File {
  return new File(Paths.document, FAULT_FILE);
}

function multipartPartTwoFaultMarker(): File {
  return new File(Paths.document, MULTIPART_PART_TWO_FAULT_FILE);
}

async function withMultipartFaultLock<T>(operation: () => Promise<T>): Promise<T> {
  const preceding = multipartFaultMutation;
  let release: () => void = () => {};
  multipartFaultMutation = new Promise<void>((resolve) => { release = resolve; });
  await preceding;
  try {
    return await operation();
  } finally {
    release();
  }
}

async function writeMultipartFaultAttempt(attempt: number): Promise<void> {
  const marker = multipartPartTwoFaultMarker();
  if (!marker.exists) marker.create({ intermediates: true, overwrite: false });
  marker.write(String(attempt));
  if (!marker.exists || marker.size !== 1 || await marker.text() !== String(attempt)) {
    throw new Error('MOBILE_E2E_CONTROL_PERSISTENCE_FAILED');
  }
}

async function armMultipartPartTwoFault(): Promise<void> {
  await withMultipartFaultLock(() => writeMultipartFaultAttempt(0));
}

async function consumeMultipartPartTwoFault(): Promise<boolean> {
  return withMultipartFaultLock(async () => {
    const marker = multipartPartTwoFaultMarker();
    if (!marker.exists) return false;
    const raw = await marker.text();
    if (!/^[0-2]$/u.test(raw)) throw new Error('MOBILE_E2E_CONTROL_PERSISTENCE_FAILED');
    const attempt = Number(raw);
    if (attempt >= MULTIPART_FAILURE_ATTEMPTS) return false;
    await writeMultipartFaultAttempt(attempt + 1);
    return true;
  });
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

export function parseDevelopmentE2ePushControl(
  url: string,
  platform: string = Platform.OS,
): DevelopmentE2ePushControl | null {
  if (platform !== 'android' || !isDisposableMobileE2eEnabled(
    developmentFlag(),
    process.env.EXPO_PUBLIC_NERYTH_E2E_SENTINEL,
    platform,
    process.env.EXPO_PUBLIC_NERYTH_E2E_SIMULATOR_UNLOCK,
    process.env.EXPO_PUBLIC_NERYTH_ANDROID_E2E_EMBEDDED_DEBUG,
  )) return null;
  let parsed: URL;
  try { parsed = new URL(url); } catch { return null; }
  const payload = parsed.searchParams.get('payload');
  if (parsed.protocol !== 'neryth:' || parsed.hostname !== CONTROL_HOST || parsed.pathname !== `/${PUSH_CONTROL_PATH}`
    || parsed.username || parsed.password || parsed.hash || parsed.searchParams.size !== 2
    || parsed.searchParams.get('sentinel') !== PUSH_CONTROL_SENTINEL
    || payload === null || payload.length < 2 || payload.length > MAX_PUSH_CONTROL_PAYLOAD_CHARACTERS) {
    return null;
  }
  try {
    return Object.freeze({ payload: JSON.parse(payload) as unknown });
  } catch {
    return Object.freeze({ payload });
  }
}

function requestUrl(input: RequestInfo | URL): string {
  if (typeof input === 'string') return input;
  if (input instanceof URL) return input.toString();
  return input.url;
}

function requestMethod(input: RequestInfo | URL, init: RequestInit | undefined): string {
  const request = typeof Request !== 'undefined' && input instanceof Request ? input : null;
  return String(init?.method ?? request?.method ?? 'GET').toUpperCase();
}

function requestHeaders(input: RequestInfo | URL, init: RequestInit | undefined): Headers {
  const request = typeof Request !== 'undefined' && input instanceof Request ? input : null;
  return new Headers(init?.headers ?? request?.headers);
}

function isExactPdfPartTwoUpload(
  input: RequestInfo | URL,
  init: RequestInit | undefined,
  original: URL,
  attachmentOrigin: URL,
): boolean {
  if (original.origin !== attachmentOrigin.origin || requestMethod(input, init) !== 'PUT'
    || requestHeaders(input, init).get('content-type')?.toLowerCase() !== 'application/pdf'
    || !PRIVATE_OBJECT_PATH.test(original.pathname) || original.searchParams.size !== 4
    || !UPLOAD_ID.test(original.searchParams.get('upload') ?? '')
    || original.searchParams.get('part') !== '2'
    || !EXPIRATION.test(original.searchParams.get('expires') ?? '')
    || !CAPABILITY.test(original.searchParams.get('cap') ?? '')) {
    return false;
  }
  return true;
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
    let stage: FetchDiagnostic['stage'] = 'MARKER_READ';
    recordDevelopmentE2eFetchDiagnostic({ stage, status: 'START' });
    try {
      const offline = isDevelopmentE2eTransportFaultActive();
      recordDevelopmentE2eFetchDiagnostic({ stage, status: 'PASS' });
      if (offline) {
        stage = 'OFFLINE_INJECTED';
        throw new MobileTransportError();
      }
      stage = 'URL_PARSE';
      const original = new URL(requestUrl(request));
      recordDevelopmentE2eFetchDiagnostic({ stage, status: 'PASS' });
      let target = request;
      if (attachmentOrigin && original.origin === attachmentOrigin.origin) {
        stage = 'ATTACHMENT_REWRITE';
        if (isExactPdfPartTwoUpload(request, init, original, attachmentOrigin)
          && await consumeMultipartPartTwoFault()) {
          stage = 'MULTIPART_FAULT';
          throw new MobileTransportError();
        }
        original.hostname = '127.0.0.1';
        target = typeof request === 'string' || request instanceof URL
          ? original.toString() : new Request(original.toString(), request);
        recordDevelopmentE2eFetchDiagnostic({ stage, status: 'PASS' });
      }
      stage = 'NATIVE_FETCH';
      recordDevelopmentE2eFetchDiagnostic({ stage, status: 'START' });
      const response = await fetcher(target, init);
      recordDevelopmentE2eFetchDiagnostic({ stage, status: 'PASS' });
      return response;
    } catch (error) {
      recordDevelopmentE2eFetchDiagnostic({ stage, status: 'FAIL' });
      throw error;
    }
  }) as typeof fetch;
}

let disposableSecretStore: SecureSecretStore | null = null;

export function createDevelopmentE2eSecretStore(): SecureSecretStore | null {
  if (!isDisposableSimulatorUnlockEnabled()) return null;
  if (disposableSecretStore) return disposableSecretStore;
  // Runtime peer fencing keys the physical credential store by object identity.
  // Provider remounts share this adapter, never an authenticated session or value.
  const options: SecureStore.SecureStoreOptions = {
    keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
    requireAuthentication: false,
  };
  disposableSecretStore = Object.freeze({
    get: (key: string) => SecureStore.getItemAsync(key, options),
    set: (key: string, value: string) => SecureStore.setItemAsync(key, value, options),
    remove: (key: string) => SecureStore.deleteItemAsync(key),
  });
  return disposableSecretStore;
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

function deterministicPdfFixtureBytes(): Uint8Array {
  const bytes = new Uint8Array(PDF_FIXTURE_SIZE);
  bytes.fill(0x20);
  bytes.set(PDF_FIXTURE_HEADER, 0);
  bytes.set(PDF_FIXTURE_EOF, bytes.byteLength - PDF_FIXTURE_EOF.byteLength);
  return bytes;
}

export async function createDevelopmentE2ePdfDocumentFixture(): Promise<OwnedPdfDocument | null> {
  if (!isDisposableMobileE2eEnabled()) return null;
  const file = new File(Paths.cache, PDF_FIXTURE_FILE);
  if (file.exists) file.delete();
  file.create({ intermediates: true, overwrite: false });
  file.write(deterministicPdfFixtureBytes());
  if (!file.exists || file.size !== PDF_FIXTURE_SIZE) throw new Error('MOBILE_E2E_PDF_FIXTURE_FAILED');
  const inspection = inspectExactPdf(await file.bytes());
  if (inspection.byteSize !== PDF_FIXTURE_SIZE || inspection.sha256 !== PDF_FIXTURE_SHA256) {
    throw new Error('MOBILE_E2E_PDF_FIXTURE_FAILED');
  }
  await armMultipartPartTwoFault();
  return Object.freeze({
    ...inspection,
    ownedUri: file.uri,
    displayName: 'neryth-e2e-multipart.pdf',
  });
}

// Disposable-only, bounded, strict projection: no exception text, paths, IDs or evidence content.
const evidenceDiagnosticJournal: EvidenceDiagnostic[] = [];
export function recordDevelopmentE2eEvidenceDiagnostic(value: unknown): void {
  if (!isDisposableMobileE2eEnabled()) return;
  const event = sanitizeEvidenceDiagnostic(value);
  if (!event) return;
  try {
    evidenceDiagnosticJournal.push(event);
    if (evidenceDiagnosticJournal.length > 32) evidenceDiagnosticJournal.shift();
    const file = new File(Paths.cache, 'neryth-disposable-evidence-diagnostics-v1.json');
    file.write(JSON.stringify({ version: 1, events: evidenceDiagnosticJournal }));
  } catch { /* Diagnostic storage is best effort and must never alter the evidence operation. */ }
}

// Coalesce synchronous bursts; no filesystem work is awaited by sync operations.
const syncProgressJournal: SyncProgressDiagnostic[] = [];
let syncProgressWriteQueued = false;
export function recordDevelopmentE2eSyncProgress(value: unknown): void {
  if (!isDisposableMobileE2eEnabled()) return;
  const event = sanitizeSyncProgressDiagnostic(value);
  if (!event) return;
  syncProgressJournal.push(event);
  if (syncProgressJournal.length > 64) syncProgressJournal.shift();
  if (syncProgressWriteQueued) return;
  syncProgressWriteQueued = true;
  void Promise.resolve().then(() => {
    syncProgressWriteQueued = false;
    if (!isDisposableMobileE2eEnabled()) return;
    new File(Paths.cache, 'neryth-disposable-sync-progress-v1.json')
      .write(JSON.stringify({ version: 1, events: syncProgressJournal }));
  }).catch(() => { /* Diagnostic storage never changes sync authority or progress. */ });
}

// Fixed, payload-free stages only. Storage is never awaited by the fetch wrapper.
const fetchDiagnosticJournal: FetchDiagnostic[] = [];
let fetchDiagnosticWriteQueued = false;
export function recordDevelopmentE2eFetchDiagnostic(value: unknown): void {
  if (!isDisposableMobileE2eEnabled()) return;
  const event = sanitizeFetchDiagnostic(value);
  if (!event) return;
  fetchDiagnosticJournal.push(event);
  if (fetchDiagnosticJournal.length > 64) fetchDiagnosticJournal.shift();
  if (fetchDiagnosticWriteQueued) return;
  fetchDiagnosticWriteQueued = true;
  void Promise.resolve().then(() => {
    fetchDiagnosticWriteQueued = false;
    if (!isDisposableMobileE2eEnabled()) return;
    new File(Paths.cache, 'neryth-disposable-fetch-diagnostics-v1.json')
      .write(JSON.stringify({ version: 1, events: fetchDiagnosticJournal }));
  }).catch(() => { /* Optional diagnostic storage never changes the fetch result. */ });
}

const settingsDiagnosticJournal: SettingsDiagnostic[] = [];
export function recordDevelopmentE2eSettingsDiagnostic(value: unknown): void {
  try {
    if (!isDisposableMobileE2eEnabled()) return;
    const event = sanitizeSettingsDiagnostic(value);
    if (!event) return;
    settingsDiagnosticJournal.push(event);
    if (settingsDiagnosticJournal.length > 32) settingsDiagnosticJournal.shift();
    new File(Paths.cache, 'neryth-disposable-settings-diagnostics-v1.json')
      .write(JSON.stringify({ version: 1, events: settingsDiagnosticJournal }));
  } catch { /* Diagnostics are best effort; never affect settings commands. */ }
}
