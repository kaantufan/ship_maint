import { File } from 'expo-file-system';
import {
  createDevelopmentE2eFetch,
  recordDevelopmentE2eEvidenceDiagnostic,
  recordDevelopmentE2eSyncProgress,
  recordDevelopmentE2eFetchDiagnostic,
  recordDevelopmentE2eSettingsDiagnostic,
  createDevelopmentE2ePdfDocumentFixture,
  probeDevelopmentE2eApi,
  isDisposableMobileE2eEnabled,
  isDisposableSimulatorUnlockEnabled,
  parseDevelopmentE2ePushControl,
  parseDevelopmentE2eTransportControl,
} from '@/e2e/developmentE2e';
import { MobileTransportError } from '@/api/client';
import * as Linking from 'expo-linking';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const mockFiles = new Map<string, Uint8Array>();

jest.mock('expo-file-system', () => ({
  File: class MockFile {
    readonly uri: string;

    constructor(...parts: (string | { uri: string })[]) {
      this.uri = parts.map((part) => typeof part === 'string' ? part : part.uri)
        .join('/')
        .replace(/\/+/gu, '/');
    }

    get exists() { return mockFiles.has(this.uri); }
    get size() { return mockFiles.get(this.uri)?.byteLength ?? 0; }

    create(options?: { overwrite?: boolean }) {
      if (this.exists && options?.overwrite !== true) throw new Error('FILE_EXISTS');
      mockFiles.set(this.uri, new Uint8Array());
    }

    write(value: string | Uint8Array) {
      mockFiles.set(this.uri, typeof value === 'string'
        ? new TextEncoder().encode(value)
        : new Uint8Array(value));
    }

    delete() { mockFiles.delete(this.uri); }
    async bytes() { return new Uint8Array(mockFiles.get(this.uri) ?? []); }
    async text() { return new TextDecoder().decode(mockFiles.get(this.uri) ?? new Uint8Array()); }
  },
  Paths: { cache: '/cache', document: '/documents' },
}));

jest.mock('expo-constants', () => {
  const ExecutionEnvironment = { Bare: 'bare', Standalone: 'standalone', StoreClient: 'storeClient' };
  return {
    __esModule: true,
    default: { executionEnvironment: ExecutionEnvironment.Bare, expoConfig: { scheme: 'neryth' } },
    ExecutionEnvironment,
  };
});

describe('development E2E deep-link control', () => {
  const previousMode = process.env.EXPO_PUBLIC_NERYTH_E2E_SENTINEL;

  beforeAll(() => {
    process.env.EXPO_PUBLIC_NERYTH_E2E_SENTINEL = 'NERYTH_DISPOSABLE_MOBILE_E2E';
  });

  beforeEach(() => mockFiles.clear());

  afterAll(() => {
    if (previousMode === undefined) delete process.env.EXPO_PUBLIC_NERYTH_E2E_SENTINEL;
    else process.env.EXPO_PUBLIC_NERYTH_E2E_SENTINEL = previousMode;
  });

  it('parses Expo Linking path semantics for exact offline and online controls', () => {
    expect(Linking.parse('neryth://e2e/transport?state=offline&sentinel=NERYTH_DISPOSABLE_MOBILE_E2E')).toMatchObject({
      scheme: 'neryth', hostname: 'e2e', path: 'transport',
      queryParams: { state: 'offline', sentinel: 'NERYTH_DISPOSABLE_MOBILE_E2E' },
    });
    expect(parseDevelopmentE2eTransportControl(
      'neryth://e2e/transport?state=offline&sentinel=NERYTH_DISPOSABLE_MOBILE_E2E',
    )).toBe(true);
    expect(parseDevelopmentE2eTransportControl(
      'neryth://e2e/transport?state=online&sentinel=NERYTH_DISPOSABLE_MOBILE_E2E',
    )).toBe(false);
  });

  it.each([
    'https://e2e/transport?state=offline&sentinel=NERYTH_DISPOSABLE_MOBILE_E2E',
    'neryth://wrong/transport?state=offline&sentinel=NERYTH_DISPOSABLE_MOBILE_E2E',
    'neryth://e2e/wrong?state=offline&sentinel=NERYTH_DISPOSABLE_MOBILE_E2E',
    'neryth://e2e/transport?state=offline&sentinel=wrong',
    'neryth://e2e/transport?state=unknown&sentinel=NERYTH_DISPOSABLE_MOBILE_E2E',
  ])('rejects a hostile or inexact control URL: %s', (url) => {
    expect(parseDevelopmentE2eTransportControl(url)).toBeNull();
  });

  it('uses the exact loopback API health boundary instead of ambient internet reachability', async () => {
    const fetcher = jest.fn(async () => ({ ok: true }));
    await expect(probeDevelopmentE2eApi(fetcher, 'https://127.0.0.1:4443/')).resolves.toEqual({
      isConnected: true,
      isInternetReachable: true,
    });
    expect(fetcher).toHaveBeenCalledWith('https://127.0.0.1:4443/api/health/live', {
      method: 'GET',
      headers: { accept: 'application/json' },
      redirect: 'error',
    });
  });

  it('fails the disposable connectivity probe closed for an unavailable or unsafe API origin', async () => {
    const unavailable = jest.fn(async () => { throw new Error('offline'); });
    await expect(probeDevelopmentE2eApi(unavailable, 'https://127.0.0.1:4443/')).resolves.toEqual({
      isConnected: false,
      isInternetReachable: false,
    });
    await expect(probeDevelopmentE2eApi(unavailable, 'https://api.example.com/'))
      .rejects.toThrow('MOBILE_E2E_API_ORIGIN_INVALID');
  });

  it('materializes the deterministic multipart PDF only at runtime in the app cache', async () => {
    const fixture = JSON.parse(fs.readFileSync(
      path.resolve(__dirname, '../../e2e/fixtures/multipart-pdf-v1.json'),
      'utf8',
    )) as { byteSize: number; sha256: string; displayName: string; partCount: number };

    const document = await createDevelopmentE2ePdfDocumentFixture();
    expect(document).toEqual(expect.objectContaining({
      byteSize: 5 * 1_024 * 1_024 + 1_024,
      sha256: fixture.sha256,
      displayName: fixture.displayName,
      ownedUri: expect.stringMatching(/^\/cache\//u),
      mimeType: 'application/pdf',
      metadataProtection: 'PDF_EXACT_BYTES_NO_METADATA_CLEAN_CLAIM',
    }));
    const bytes = mockFiles.get(document!.ownedUri)!;
    expect(bytes.byteLength).toBe(fixture.byteSize);
    expect(new TextDecoder().decode(bytes.subarray(0, 8))).toBe('%PDF-1.7');
    expect(new TextDecoder().decode(bytes.subarray(-1_024))).toMatch(/%%EOF\s*$/u);
    expect(crypto.createHash('sha256').update(bytes).digest('hex')).toBe(fixture.sha256);
    expect(fixture.partCount).toBe(2);
  });

  it('fails exactly one PDF part-two upload across retries and relaunches without intercepting other traffic', async () => {
    const fetcher = jest.fn(async () => new Response(null, {
      status: 200,
      headers: { etag: 'fixture-etag' },
    }));
    const attachmentOrigin = 'https://neryth-gateway.local:3443/';
    const part = (partNumber: number) => `${attachmentOrigin}mobile-private/${'2'.repeat(64)}`
      + `?upload=${'1'.repeat(64)}&part=${partNumber}&expires=2000000000&cap=${'c'.repeat(43)}`;
    const put = { method: 'PUT', headers: { 'content-type': 'application/pdf' } };

    const unarmed = createDevelopmentE2eFetch({
      apiOrigin: 'https://127.0.0.1:4443/', attachmentOrigin, fetcher: fetcher as typeof fetch,
    });
    await expect(unarmed(part(2), put)).resolves.toBeInstanceOf(Response);
    expect(fetcher).toHaveBeenLastCalledWith(expect.stringContaining('https://127.0.0.1:3443/'), put);

    await createDevelopmentE2ePdfDocumentFixture();
    const firstLaunch = createDevelopmentE2eFetch({
      apiOrigin: 'https://127.0.0.1:4443/', attachmentOrigin, fetcher: fetcher as typeof fetch,
    });
    await expect(firstLaunch(part(1), put)).resolves.toBeInstanceOf(Response);
    await expect(firstLaunch(part(2), put)).rejects.toBeInstanceOf(MobileTransportError);

    const relaunched = createDevelopmentE2eFetch({
      apiOrigin: 'https://127.0.0.1:4443/', attachmentOrigin, fetcher: fetcher as typeof fetch,
    });
    await expect(relaunched(part(2), put)).rejects.toBeInstanceOf(MobileTransportError);
    await expect(relaunched(part(2), put)).resolves.toBeInstanceOf(Response);
    await expect(relaunched(part(2), { method: 'GET' })).resolves.toBeInstanceOf(Response);
    await expect(relaunched('https://other.local/resource?part=2', put)).resolves.toBeInstanceOf(Response);
    expect(fetcher).toHaveBeenLastCalledWith('https://other.local/resource?part=2', put);
  });

  it('recognizes only an exact Android development push control envelope', () => {
    const payload = {
      protocolVersion: 2,
      eventId: '00000000-0000-4000-8000-000000000011',
      eventType: 'RECORD_CHANGED',
      deepLinkHint: { target: 'INBOX' },
    };
    const control = `neryth://e2e/push?sentinel=NERYTH_DISPOSABLE_ANDROID_PUSH_CONTROL&payload=${encodeURIComponent(JSON.stringify(payload))}`;
    expect(parseDevelopmentE2ePushControl(control, 'android')).toEqual({ payload });
    expect(parseDevelopmentE2ePushControl(control, 'ios')).toBeNull();
    expect(parseDevelopmentE2ePushControl(`${control}&extra=1`, 'android')).toBeNull();
    expect(parseDevelopmentE2ePushControl(control.replace('ANDROID_PUSH_CONTROL', 'WRONG'), 'android')).toBeNull();
  });
});

describe('embedded Android Debug E2E boundary', () => {
  const mode = 'NERYTH_DISPOSABLE_MOBILE_E2E';
  const unlock = 'NERYTH_DISPOSABLE_SIMULATOR_UNLOCK';
  const embedded = 'NERYTH_DISPOSABLE_ANDROID_EMBEDDED_DEBUG';

  it('permits the exact Android-only embedded conjunction when __DEV__ is false', () => {
    expect(isDisposableMobileE2eEnabled(false, mode, 'android', unlock, embedded)).toBe(true);
    expect(isDisposableSimulatorUnlockEnabled(false, mode, unlock, 'android', embedded)).toBe(true);
  });

  it.each([
    [undefined, 'android', unlock, embedded],
    [mode, 'android', 'wrong', embedded],
    [mode, 'android', unlock, 'wrong'],
    [mode, 'ios', unlock, embedded],
  ])('rejects a missing, wrong, or non-Android embedded conjunction', (candidateMode, platform, candidateUnlock, candidateEmbedded) => {
    expect(isDisposableMobileE2eEnabled(
      false,
      candidateMode,
      platform,
      candidateUnlock,
      candidateEmbedded,
    )).toBe(false);
    expect(isDisposableSimulatorUnlockEnabled(
      false,
      candidateMode,
      candidateUnlock,
      platform,
      candidateEmbedded,
    )).toBe(false);
  });
});


describe('embedded iOS Debug E2E boundary', () => {
  const mode = 'NERYTH_DISPOSABLE_MOBILE_E2E';
  const unlock = 'NERYTH_DISPOSABLE_SIMULATOR_UNLOCK';
  const ios = 'NERYTH_DISPOSABLE_IOS_EMBEDDED_DEBUG';
  const android = 'NERYTH_DISPOSABLE_ANDROID_EMBEDDED_DEBUG';

  it('permits only mode, unlock and the exact iOS public sentinel on iOS', () => {
    expect(isDisposableMobileE2eEnabled(false, mode, 'ios', unlock, '', ios)).toBe(true);
    expect(isDisposableSimulatorUnlockEnabled(false, mode, unlock, 'ios', '', ios)).toBe(true);
    for (const [candidateMode, platform, candidateUnlock, candidateIos] of [
      ['', 'ios', unlock, ios], [mode, 'ios', '', ios], [mode, 'ios', unlock, ''],
      [mode, 'ios', unlock, 'wrong'], [mode, 'android', unlock, ios], [mode, 'web', unlock, ios],
    ]) {
      expect(isDisposableMobileE2eEnabled(false, candidateMode, platform, candidateUnlock, '', candidateIos)).toBe(false);
      expect(isDisposableSimulatorUnlockEnabled(false, candidateMode, candidateUnlock, platform, '', candidateIos)).toBe(false);
    }
    expect(isDisposableMobileE2eEnabled(false, mode, 'ios', unlock, android, '')).toBe(false);
    expect(isDisposableSimulatorUnlockEnabled(false, mode, unlock, 'ios', android, '')).toBe(false);
  });

  it('never enables Android push controls on iOS, even with both public flags', () => {
    const previous = { ...process.env };
    try {
      process.env.EXPO_PUBLIC_NERYTH_E2E_SENTINEL = mode;
      process.env.EXPO_PUBLIC_NERYTH_E2E_SIMULATOR_UNLOCK = unlock;
      process.env.EXPO_PUBLIC_NERYTH_IOS_E2E_EMBEDDED_DEBUG = ios;
      process.env.EXPO_PUBLIC_NERYTH_ANDROID_E2E_EMBEDDED_DEBUG = android;
      const url = 'neryth://e2e/push?sentinel=NERYTH_DISPOSABLE_ANDROID_PUSH_CONTROL&payload=%7B%7D';
      expect(parseDevelopmentE2ePushControl(url, 'ios')).toBeNull();
    } finally {
      for (const name of Object.keys(process.env)) if (!(name in previous)) delete process.env[name];
      Object.assign(process.env, previous);
    }
  });
});


describe('private disposable evidence diagnostics', () => {
  const previousMode = process.env.EXPO_PUBLIC_NERYTH_E2E_SENTINEL;
  afterEach(() => {
    if (previousMode === undefined) delete process.env.EXPO_PUBLIC_NERYTH_E2E_SENTINEL;
    else process.env.EXPO_PUBLIC_NERYTH_E2E_SENTINEL = previousMode;
    mockFiles.clear();
  });
  it('never writes a journal outside the disposable sentinel', () => {
    delete process.env.EXPO_PUBLIC_NERYTH_E2E_SENTINEL;
    mockFiles.clear();
    recordDevelopmentE2eEvidenceDiagnostic({ stage: 'READ', status: 'START', code: null });
    expect(mockFiles.size).toBe(0);
  });
  it('swallows diagnostic file write failure without creating an unhandled promise', () => {
    process.env.EXPO_PUBLIC_NERYTH_E2E_SENTINEL = 'NERYTH_DISPOSABLE_MOBILE_E2E';
    const write = jest.spyOn(File.prototype, 'write').mockImplementation(() => { throw new Error('private-native-path'); });
    try {
      expect(recordDevelopmentE2eEvidenceDiagnostic({ stage: 'WRITE', status: 'START', code: null })).toBeUndefined();
    } finally { write.mockRestore(); }
  });
  it('caps the journal at32 and rejects unknown codes, extra payload and accessors', () => {
    process.env.EXPO_PUBLIC_NERYTH_E2E_SENTINEL = 'NERYTH_DISPOSABLE_MOBILE_E2E';
    mockFiles.clear();
    for (let i = 0; i < 40; i++) recordDevelopmentE2eEvidenceDiagnostic({ stage: 'READ', status: 'START', code: null });
    const file = '/cache/neryth-disposable-evidence-diagnostics-v1.json';
    const before = mockFiles.get(file);
    recordDevelopmentE2eEvidenceDiagnostic({ stage: 'READ', status: 'FAIL', code: 'private-token' });
    recordDevelopmentE2eEvidenceDiagnostic({ stage: 'READ', status: 'START', code: null, uri: 'private-path' });
    recordDevelopmentE2eEvidenceDiagnostic({ get stage() { throw new Error('must not evaluate'); }, status: 'START', code: null });
    expect(mockFiles.get(file)).toEqual(before);
    const journal = JSON.parse(new TextDecoder().decode(before));
    expect(journal.events).toHaveLength(32);
    expect(journal.events.every((event: unknown) => JSON.stringify(event) === '{"stage":"READ","status":"START","code":null}')).toBe(true);
  });
});

describe('private disposable settings diagnostics', () => {
  const previousMode = process.env.EXPO_PUBLIC_NERYTH_E2E_SENTINEL;
  afterEach(() => {
    if (previousMode === undefined) delete process.env.EXPO_PUBLIC_NERYTH_E2E_SENTINEL;
    else process.env.EXPO_PUBLIC_NERYTH_E2E_SENTINEL = previousMode;
    mockFiles.clear();
  });
  it('does not write outside disposable mode, caps at 32, and excludes invalid payloads', () => {
    delete process.env.EXPO_PUBLIC_NERYTH_E2E_SENTINEL;
    recordDevelopmentE2eSettingsDiagnostic({ event: 'MOUNT' });
    expect(mockFiles.size).toBe(0);

    process.env.EXPO_PUBLIC_NERYTH_E2E_SENTINEL = 'NERYTH_DISPOSABLE_MOBILE_E2E';
    for (let i = 0; i < 40; i++) recordDevelopmentE2eSettingsDiagnostic({ event: 'LOCALE_PRESS' });
    const file = '/cache/neryth-disposable-settings-diagnostics-v1.json';
    const before = mockFiles.get(file);
    recordDevelopmentE2eSettingsDiagnostic({ event: 'PRIVATE_EVENT', payload: 'private' });
    recordDevelopmentE2eSettingsDiagnostic({ get event() { throw new Error('private payload'); } });
    expect(mockFiles.get(file)).toEqual(before);
    const journal = JSON.parse(new TextDecoder().decode(before));
    expect(journal.events).toHaveLength(32);
    expect(journal.events.every((event: unknown) => JSON.stringify(event) === '{"event":"LOCALE_PRESS"}')).toBe(true);
  });
  it('swallows a settings diagnostic filesystem write failure', () => {
    process.env.EXPO_PUBLIC_NERYTH_E2E_SENTINEL = 'NERYTH_DISPOSABLE_MOBILE_E2E';
    const write = jest.spyOn(File.prototype, 'write').mockImplementation(() => { throw new Error('private payload'); });
    try { expect(recordDevelopmentE2eSettingsDiagnostic({ event: 'MOUNT' })).toBeUndefined(); }
    finally { write.mockRestore(); }
  });
  it('production no-op stub does not touch filesystem state', () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const stub = require('@/e2e/developmentE2e.disabled') as typeof import('@/e2e/developmentE2e.disabled');
    stub.recordDevelopmentE2eSettingsDiagnostic({ event: 'MOUNT', payload: 'private' });
    expect(mockFiles.size).toBe(0);
  });
});


describe('disposable sync progress journal', () => {
  const event = { stage: 'POLL', status: 'START', state: 'ACCEPTED', foreground: true, online: true,
    fullAuthority: true, generationCurrent: true, engineCurrent: true, engineGuardChecked: true, onlineFlight: false,
    progressFlight: true, timerScheduled: false };
  const original = process.env.EXPO_PUBLIC_NERYTH_E2E_SENTINEL;
  afterEach(() => {
    if (original === undefined) delete process.env.EXPO_PUBLIC_NERYTH_E2E_SENTINEL; else process.env.EXPO_PUBLIC_NERYTH_E2E_SENTINEL = original;
    mockFiles.clear();
  });
  it('does not write outside disposable mode, coalesces64 bounded events and rejects extra data', async () => {
    delete process.env.EXPO_PUBLIC_NERYTH_E2E_SENTINEL;
    recordDevelopmentE2eSyncProgress(event);
    await Promise.resolve();
    expect(mockFiles.size).toBe(0);
    process.env.EXPO_PUBLIC_NERYTH_E2E_SENTINEL = 'NERYTH_DISPOSABLE_MOBILE_E2E';
    const write = jest.spyOn(File.prototype, 'write');
    try {
      for (let i = 0; i < 70; i++) recordDevelopmentE2eSyncProgress(event);
      recordDevelopmentE2eSyncProgress({ ...event, uri: 'private' });
      expect(write).not.toHaveBeenCalled();
      await Promise.resolve();
      expect(write).toHaveBeenCalledTimes(1);
      const raw = mockFiles.get('/cache/neryth-disposable-sync-progress-v1.json');
      const journal = JSON.parse(new TextDecoder().decode(raw));
      expect(journal.events).toHaveLength(64);
      expect(journal.events.every((value: unknown) => JSON.stringify(value) === JSON.stringify(event))).toBe(true);
    } finally { write.mockRestore(); }
  });
  it('contains deferred write errors and permits a later diagnostic write', async () => {
    process.env.EXPO_PUBLIC_NERYTH_E2E_SENTINEL = 'NERYTH_DISPOSABLE_MOBILE_E2E';
    const write = jest.spyOn(File.prototype, 'write').mockImplementationOnce(() => { throw new Error('private'); });
    try {
      recordDevelopmentE2eSyncProgress(event);
      await Promise.resolve(); await Promise.resolve();
      recordDevelopmentE2eSyncProgress(event);
      await Promise.resolve();
      expect(write).toHaveBeenCalledTimes(2);
    } finally { write.mockRestore(); }
  });
});

describe('disposable fetch boundary diagnostics', () => {
  const previous = process.env.EXPO_PUBLIC_NERYTH_E2E_SENTINEL;
  const file = '/cache/neryth-disposable-fetch-diagnostics-v1.json';
  const events = () => JSON.parse(new TextDecoder().decode(mockFiles.get(file))).events;
  beforeEach(() => {
    mockFiles.clear();
    process.env.EXPO_PUBLIC_NERYTH_E2E_SENTINEL = 'NERYTH_DISPOSABLE_MOBILE_E2E';
  });
  afterEach(() => {
    if (previous === undefined) delete process.env.EXPO_PUBLIC_NERYTH_E2E_SENTINEL;
    else process.env.EXPO_PUBLIC_NERYTH_E2E_SENTINEL = previous;
    jest.restoreAllMocks();
  });
  it('distinguishes native rejection and retains the exact original error without payload', async () => {
    const error = new Error('private-url-secret');
    const fetcher = jest.fn().mockRejectedValue(error);
    const wrapped = createDevelopmentE2eFetch({ apiOrigin: 'https://127.0.0.1:4443', fetcher });
    await expect(wrapped('https://127.0.0.1:4443/api/private')).rejects.toBe(error);
    await Promise.resolve();
    expect(events().slice(-4)).toEqual([
      { stage: 'MARKER_READ', status: 'PASS' }, { stage: 'URL_PARSE', status: 'PASS' },
      { stage: 'NATIVE_FETCH', status: 'START' }, { stage: 'NATIVE_FETCH', status: 'FAIL' },
    ]);
    expect(JSON.stringify(events())).not.toMatch(/private|secret/);
  });
  it('distinguishes a marker read exception from intentional offline injection', async () => {
    const error = new Error('private-native-marker');
    const getter = jest.spyOn(File.prototype, 'exists', 'get').mockImplementationOnce(() => { throw error; });
    const fetcher = jest.fn();
    const wrapped = createDevelopmentE2eFetch({ apiOrigin: 'https://127.0.0.1:4443', fetcher });
    await expect(wrapped('https://127.0.0.1:4443')).rejects.toBe(error);
    await Promise.resolve();
    expect(events().slice(-1)).toEqual([{ stage: 'MARKER_READ', status: 'FAIL' }]);
    getter.mockRestore();
    mockFiles.set('/documents/.neryth-disposable-mobile-e2e-transport-fault', new Uint8Array());
    await expect(wrapped('https://127.0.0.1:4443')).rejects.toBeInstanceOf(MobileTransportError);
    await Promise.resolve();
    expect(events().slice(-1)).toEqual([{ stage: 'OFFLINE_INJECTED', status: 'FAIL' }]);
    expect(fetcher).not.toHaveBeenCalled();
  });
  it('attributes malformed request URLs before native fetch and preserves successful response identity', async () => {
    const response = {} as Response;
    const fetcher = jest.fn().mockResolvedValue(response);
    const wrapped = createDevelopmentE2eFetch({ apiOrigin: 'https://127.0.0.1:4443', fetcher });
    await expect(wrapped('invalid-private-url')).rejects.toThrow();
    await Promise.resolve();
    expect(events().slice(-1)).toEqual([{ stage: 'URL_PARSE', status: 'FAIL' }]);
    expect(fetcher).not.toHaveBeenCalled();
    const init = { method: 'GET' };
    await expect(wrapped('https://127.0.0.1:4443', init)).resolves.toBe(response);
    expect(fetcher).toHaveBeenCalledWith('https://127.0.0.1:4443', init);
  });
  it('keeps successful and rejected fetch results when deferred journal writes fail', async () => {
    jest.spyOn(File.prototype, 'write').mockImplementation(() => { throw new Error('private-write'); });
    const response = {} as Response;
    const error = new Error('original-native-error');
    const fetcher = jest.fn().mockResolvedValueOnce(response).mockRejectedValueOnce(error);
    const wrapped = createDevelopmentE2eFetch({ apiOrigin: 'https://127.0.0.1:4443', fetcher });
    await expect(wrapped('https://127.0.0.1:4443')).resolves.toBe(response);
    await expect(wrapped('https://127.0.0.1:4443')).rejects.toBe(error);
    await Promise.resolve(); await Promise.resolve();
  });
  it('coalesces bounded diagnostics and contains write errors; disabled mode returns the same fetcher', async () => {
    const write = jest.spyOn(File.prototype, 'write').mockImplementationOnce(() => { throw new Error('private'); });
    for (let i = 0; i < 70; i++) recordDevelopmentE2eFetchDiagnostic({ stage: 'NATIVE_FETCH', status: 'START' });
    expect(write).not.toHaveBeenCalled();
    await Promise.resolve(); await Promise.resolve();
    recordDevelopmentE2eFetchDiagnostic({ stage: 'NATIVE_FETCH', status: 'PASS' });
    recordDevelopmentE2eFetchDiagnostic({ stage: 'NATIVE_FETCH', status: 'PASS', url: 'private' });
    await Promise.resolve();
    expect(events()).toHaveLength(64);
    delete process.env.EXPO_PUBLIC_NERYTH_E2E_SENTINEL;
    const fetcher = jest.fn();
    expect(createDevelopmentE2eFetch({ apiOrigin: 'ignored', fetcher })).toBe(fetcher);
  });
});
