import type { Request, Response } from 'express';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const FACILITY_ID = '11111111-1111-4111-8111-111111111111';
const ENTITY_ID = '22222222-2222-4222-8222-222222222222';

const mocks = vi.hoisted(() => {
  const schema = (data: Record<string, unknown>) => ({ safeParse: vi.fn(() => ({ success: true, data })) });
  return {
    rateLimit: vi.fn((_options: unknown) => vi.fn()),
    schemas: {
      MobilePushRegistrationSchema: schema({ deviceId: 'device-1' }),
      MobileFieldRequestCreateSchema: schema({ protocolVersion: 2 }),
      MobileFieldListQuerySchema: schema({ facilityId: '11111111-1111-4111-8111-111111111111' }),
      MobileMyWorkQuerySchema: schema({ facilityId: '11111111-1111-4111-8111-111111111111', cursor: 'cursor-1', limit: 10 }),
      MobileAssetSearchQuerySchema: schema({ facilityId: '11111111-1111-4111-8111-111111111111', query: 'pump' }),
      MobileContextualQrRequestSchema: schema({ facilityId: '11111111-1111-4111-8111-111111111111', protocolVersion: 2 }),
      MobileWorkOrderCommandSchema: schema({ protocolVersion: 2 }),
      MobileInboxQuerySchema: schema({ facilityId: '11111111-1111-4111-8111-111111111111' }),
      MobileSyncRecoveryCommandSchema: schema({ operationId: '22222222-2222-4222-8222-222222222222', protocolVersion: 2 }),
      MobileDeepLinkAuthorizationRequestSchema: schema({ facilityId: '11111111-1111-4111-8111-111111111111', protocolVersion: 2 }),
      MobileSyncBatchRequestSchema: schema({ protocolVersion: 2 }),
      MobileSyncBatchStatusRequestSchema: schema({ batchId: '22222222-2222-4222-8222-222222222222' }),
      MobileSyncChangesRequestSchema: schema({ cursor: '1' }),
      MobileAttachmentInitRequestSchema: schema({ protocolVersion: 2 }),
      MobileAttachmentCompleteRequestSchema: schema({ attachmentId: '22222222-2222-4222-8222-222222222222' }),
    },
    auth: {
      discoverWorkspace: vi.fn(), issueChallenge: vi.fn(), login: vi.fn(), refresh: vi.fn(),
      revokeDevice: vi.fn(), registerCurrentDevice: vi.fn(), registerPushToken: vi.fn(),
    },
    authorization: { getSnapshot: vi.fn(), bootstrap: vi.fn(), issueLease: vi.fn() },
    field: {
      createRequest: vi.fn(), listRequests: vi.fn(), getRequest: vi.fn(), searchAssets: vi.fn(), getAsset: vi.fn(),
      authorizeQr: vi.fn(), getWorkOrder: vi.fn(), commandWorkOrder: vi.fn(), getInbox: vi.fn(),
      recoverSyncOperation: vi.fn(), getOperationalProjection: vi.fn(), authorizeDeepLink: vi.fn(),
    },
    sync: { getMyWork: vi.fn(), acceptBatch: vi.fn(), getBatch: vi.fn(), getChanges: vi.fn() },
    attachment: { init: vi.fn(), complete: vi.fn(), cancel: vi.fn() },
    loggerError: vi.fn(),
  };
});

vi.mock('express-rate-limit', () => ({ default: mocks.rateLimit }));
vi.mock('@neryth/shared/mobile', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('@neryth/shared/mobile');
  return { ...actual, ...mocks.schemas };
});
vi.mock('../services/mobileAuthService', async () => {
  const actual = await vi.importActual<typeof import('../services/mobileAuthService')>('../services/mobileAuthService');
  return { ...actual, mobileAuthService: mocks.auth };
});
vi.mock('../services/mobileAuthorizationService', () => ({ mobileAuthorizationService: mocks.authorization }));
vi.mock('../services/mobileFieldOperationsService', () => ({ mobileFieldOperationsService: mocks.field }));
vi.mock('../services/mobileSyncService', () => ({ mobileSyncService: mocks.sync }));
vi.mock('../services/mobileAttachmentService', () => ({ mobileAttachmentService: mocks.attachment }));
vi.mock('../config/logger', () => ({
  default: { error: mocks.loggerError, info: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}));

import { MobileApiError } from '../services/mobileAuthService';
import router, { createMobilePublicLimiter, mobileLoginLimiterPolicy } from './mobile';

type RouteLayer = {
  route?: {
    path: string;
    methods: Record<string, boolean>;
    stack: Array<{ handle: (req: Request, res: Response, next: () => void) => Promise<void> }>;
  };
};

function route(method: string, path: string) {
  const layer = (router as unknown as { stack: RouteLayer[] }).stack.find((entry) => entry.route?.path === path && entry.route.methods[method]);
  if (!layer?.route) throw new Error(`Missing ${method.toUpperCase()} ${path}`);
  return layer.route.stack.at(-1)!.handle;
}

function response() {
  const result = { status: vi.fn(), json: vi.fn() };
  result.status.mockReturnValue(result);
  result.json.mockReturnValue(result);
  return result;
}

async function invoke(method: string, path: string, overrides: Record<string, unknown> = {}) {
  const req = {
    body: {}, query: {}, params: {}, headers: {}, path, method: method.toUpperCase(), ip: '203.0.113.7',
    socket: { remoteAddress: '203.0.113.8' }, requestId: 'request-1', mobileAuth: { user: { id: 'user-1' } },
    ...overrides,
  } as unknown as Request;
  const res = response();
  await route(method, path)(req, res as unknown as Response, vi.fn());
  return { req, res };
}

describe('mobile route behavior coverage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    for (const service of [mocks.auth, mocks.authorization, mocks.field, mocks.sync, mocks.attachment]) {
      for (const fn of Object.values(service)) fn.mockResolvedValue({ ok: true });
    }
    for (const schema of Object.values(mocks.schemas)) schema.safeParse.mockImplementation(() => ({ success: true, data: {} }));
    mocks.schemas.MobilePushRegistrationSchema.safeParse.mockReturnValue({ success: true, data: { deviceId: 'device-1' } });
    mocks.schemas.MobileFieldRequestCreateSchema.safeParse.mockReturnValue({ success: true, data: { protocolVersion: 2 } });
    mocks.schemas.MobileFieldListQuerySchema.safeParse.mockReturnValue({ success: true, data: { facilityId: FACILITY_ID } });
    mocks.schemas.MobileMyWorkQuerySchema.safeParse.mockReturnValue({ success: true, data: { facilityId: FACILITY_ID, cursor: 'cursor-1', limit: 10 } });
    mocks.schemas.MobileAssetSearchQuerySchema.safeParse.mockReturnValue({ success: true, data: { facilityId: FACILITY_ID } });
    mocks.schemas.MobileInboxQuerySchema.safeParse.mockReturnValue({ success: true, data: { facilityId: FACILITY_ID } });
    for (const name of ['MobileContextualQrRequestSchema', 'MobileWorkOrderCommandSchema', 'MobileDeepLinkAuthorizationRequestSchema', 'MobileSyncBatchRequestSchema', 'MobileAttachmentInitRequestSchema'] as const) {
      mocks.schemas[name].safeParse.mockReturnValue({ success: true, data: { protocolVersion: 2 } });
    }
    mocks.schemas.MobileSyncRecoveryCommandSchema.safeParse.mockReturnValue({ success: true, data: { operationId: ENTITY_ID, protocolVersion: 2 } });
    mocks.schemas.MobileSyncBatchStatusRequestSchema.safeParse.mockReturnValue({ success: true, data: { batchId: ENTITY_ID } });
    mocks.schemas.MobileSyncChangesRequestSchema.safeParse.mockReturnValue({ success: true, data: {} });
    mocks.schemas.MobileAttachmentCompleteRequestSchema.safeParse.mockReturnValue({ success: true, data: { attachmentId: ENTITY_ID } });
  });

  it('validates and delegates the public authentication lifecycle', async () => {
    await invoke('post', '/auth/workspace', { body: { workspace: ' vessel ' } });
    expect(mocks.auth.discoverWorkspace).toHaveBeenCalledWith('vessel');

    await invoke('post', '/auth/challenge', { body: {
      workspaceToken: 'workspace', identifier: 'crew@example.test', installationId: 'install-1', deviceName: 'Bridge tablet',
      platform: 'IOS', osVersion: '18', appVersion: '1.0', publicKey: 'key',
    } });
    expect(mocks.auth.issueChallenge).toHaveBeenCalledWith(expect.objectContaining({ platform: 'IOS', identifier: 'crew@example.test' }));

    mocks.auth.login.mockResolvedValue({
      accessToken: 'access', refreshToken: 'refresh', tokenType: 'Bearer', expiresInSeconds: 900,
      deviceId: '00000000-0000-4000-8000-000000000003',
      deviceSessionId: '00000000-0000-4000-8000-000000000004', integrityVerification: 'METADATA_ONLY',
    });
    await invoke('post', '/auth/login', { body: { challengeToken: 'challenge', identifier: 'crew@example.test', password: 'secret', integritySignals: { verdict: 'ok' } } });
    expect(mocks.auth.login).toHaveBeenCalledWith(
      expect.objectContaining({ password: 'secret' }),
      expect.objectContaining({ requestId: 'request-1' }),
      1,
    );

    await invoke('post', '/auth/refresh', { body: { refreshToken: 'refresh' } });
    expect(mocks.auth.refresh).toHaveBeenCalledWith(
      'refresh',
      expect.objectContaining({ ipAddress: '203.0.113.7' }),
      1,
    );
  });

  it('covers the authenticated device, snapshot, bootstrap, and lease routes', async () => {
    await invoke('post', '/auth/logout');
    await invoke('get', '/me', { headers: { 'x-neryth-mobile-protocol-version': '2' } });
    await invoke('post', '/devices', { body: { deviceId: 'device-1', deviceName: 'Tablet' } });
    await invoke('delete', '/devices/:deviceId', { params: { deviceId: 'device-2' } });
    await invoke('put', '/devices/:deviceId/push-token', { params: { deviceId: 'device-1' }, body: {} });
    await invoke('post', '/bootstrap', { body: {}, headers: { 'x-neryth-mobile-protocol-version': '2' } });
    await invoke('post', '/offline-lease/refresh', { body: { facilityId: FACILITY_ID, requestedDays: 3 }, headers: { 'x-neryth-mobile-protocol-version': '2' } });
    expect(mocks.authorization.issueLease).toHaveBeenCalledWith(
      expect.anything(), FACILITY_ID, 3, expect.anything(), 2, 1,
    );
  });

  it('delegates every field route with a bounded facility and UUID context', async () => {
    const protocol = { 'x-neryth-mobile-protocol-version': '2' };
    await invoke('post', '/field/requests', { headers: protocol });
    await invoke('get', '/field/requests', { headers: protocol });
    await invoke('get', '/field/requests/:requestId', { headers: protocol, params: { requestId: ENTITY_ID } });
    await invoke('get', '/field/my-work', { headers: protocol });
    await invoke('get', '/field/assets', { headers: protocol });
    await invoke('get', '/field/assets/:assetId', { headers: protocol, params: { assetId: ENTITY_ID } });
    await invoke('post', '/field/qr/authorize', { headers: protocol });
    await invoke('get', '/field/work-orders/:workOrderId', { headers: protocol, params: { workOrderId: ENTITY_ID } });
    await invoke('post', '/field/work-orders/:workOrderId/commands', { headers: protocol, params: { workOrderId: ENTITY_ID } });
    await invoke('get', '/field/inbox', { headers: protocol });
    await invoke('post', '/field/sync-operations/:operationId/recovery', { headers: protocol, params: { operationId: ENTITY_ID } });
    await invoke('get', '/field/operations', { headers: protocol });
    await invoke('post', '/deep-links/authorize', { headers: protocol });
    expect(mocks.field.getRequest).toHaveBeenCalledWith(expect.anything(), FACILITY_ID, ENTITY_ID);
    expect(mocks.field.commandWorkOrder).toHaveBeenCalledWith(expect.anything(), ENTITY_ID, expect.anything());
  });

  it('delegates sync and attachment routes while enforcing protocol and facility headers', async () => {
    const headers = { 'x-neryth-mobile-protocol-version': '2', 'x-neryth-facility-id': FACILITY_ID };
    await invoke('post', '/sync/batches', { headers });
    await invoke('get', '/sync/batches/:batchId', { headers, params: { batchId: ENTITY_ID } });
    await invoke('get', '/sync/changes', { headers });
    await invoke('post', '/attachments/init', { headers });
    await invoke('post', '/attachments/:attachmentId/complete', { headers, params: { attachmentId: ENTITY_ID } });
    await invoke('delete', '/attachments/:attachmentId', { headers, params: { attachmentId: ENTITY_ID } });
    expect(mocks.sync.getChanges).toHaveBeenCalledWith(expect.anything(), FACILITY_ID, expect.anything(), 2);
    expect(mocks.attachment.complete).toHaveBeenCalledWith(expect.anything(), ENTITY_ID, expect.anything(), expect.anything());
  });

  it('fails fast on unknown fields, bad platform, invalid UUID, protocol, facility, and schema mismatch', async () => {
    expect((await invoke('post', '/auth/workspace', { body: [] })).res.status).toHaveBeenCalledWith(400);
    expect((await invoke('post', '/auth/workspace', { body: { workspace: 'ok', extra: true } })).res.status).toHaveBeenCalledWith(400);
    expect((await invoke('post', '/auth/challenge', { body: { platform: 'WINDOWS' } })).res.status).toHaveBeenCalledWith(400);
    expect((await invoke('get', '/field/requests/:requestId', {
      headers: { 'x-neryth-mobile-protocol-version': '2' },
      params: { requestId: 'not-a-uuid' },
    })).res.status).toHaveBeenCalledWith(400);
    expect((await invoke('get', '/me', { headers: { 'x-neryth-mobile-protocol-version': ['2'] } })).res.status).toHaveBeenCalledWith(426);
    expect((await invoke('get', '/sync/changes', { headers: { 'x-neryth-mobile-protocol-version': '2' } })).res.status).toHaveBeenCalledWith(400);
    expect((await invoke('post', '/attachments/init', { headers: {} })).res.status).toHaveBeenCalledWith(426);

    mocks.schemas.MobilePushRegistrationSchema.safeParse.mockReturnValueOnce({ success: true, data: { deviceId: 'other' } });
    expect((await invoke('put', '/devices/:deviceId/push-token', { params: { deviceId: 'device-1' } })).res.status).toHaveBeenCalledWith(400);
  });

  it('maps service errors to the mobile contract and redacts unexpected failures', async () => {
    mocks.auth.discoverWorkspace.mockRejectedValueOnce(new MobileApiError(409, 'MOBILE_WORKSPACE_DISABLED', 'Workspace disabled'));
    const known = await invoke('post', '/auth/workspace', { body: { workspace: 'vessel' } });
    expect(known.res.status).toHaveBeenCalledWith(409);
    expect(known.res.json).toHaveBeenCalledWith({ error: { code: 'MOBILE_WORKSPACE_DISABLED', message: 'Workspace disabled' } });

    mocks.auth.discoverWorkspace.mockRejectedValueOnce(new Error('database secret'));
    const unexpected = await invoke('post', '/auth/workspace', { body: { workspace: 'vessel' } });
    expect(unexpected.res.status).toHaveBeenCalledWith(500);
    expect(mocks.loggerError).toHaveBeenCalledWith('Mobile API request failed', expect.objectContaining({ requestId: 'request-1' }));
  });

  it('configures the public limiter with its explicit ceiling and canonical response', () => {
    expect(mobileLoginLimiterPolicy).toEqual({ loginMax: 5 });
    createMobilePublicLimiter(3);
    const options = mocks.rateLimit.mock.calls.at(-1)![0] as unknown as { max: number; handler: (req: Request, res: Response) => void };
    expect(options.max).toBe(3);
    const res = response();
    options.handler({} as Request, res as unknown as Response);
    expect(res.status).toHaveBeenCalledWith(429);
    expect(res.json).toHaveBeenCalledWith({ error: { code: 'MOBILE_AUTH_RATE_LIMITED', message: 'Mobile authentication is temporarily unavailable' } });
  });
});
