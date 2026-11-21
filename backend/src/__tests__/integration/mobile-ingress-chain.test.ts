/**
 * Full application middleware chain for the native mobile API.
 *
 * routes/mobile.contract.test.ts mounts only the mobile router, so it cannot
 * see what the global middleware in index.ts does to a mobile request before
 * the router runs. This suite boots the real `app` exported by index.ts (with
 * process-level side effects and data services stubbed) and drives it over
 * HTTP, exactly as the native client does.
 */
import crypto from 'crypto';
import type { AddressInfo } from 'net';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { UserRole } from '@prisma/client';
import * as sharedMobile from '@neryth/shared/mobile';

vi.hoisted(() => {
    process.env.DATABASE_URL = 'postgresql://mobile-chain:unused@127.0.0.1:1/mobile_chain_test';
    process.env.JWT_SECRET = 'mobile-chain-test-jwt-secret-0123456789abcdef';
    process.env.APP_DOMAIN = 'neryth.test';
    delete process.env.CUTOVER_WRITE_MODE;
    delete process.env.ALLOWED_ORIGINS;
});

const harness = vi.hoisted(() => {
    // A Prisma stand-in: every model method resolves to null so tenant
    // resolution and audit hooks take their "not found" paths deterministically.
    const modelCache = new Map<PropertyKey, unknown>();
    const model = () => new Proxy({}, { get: () => async () => null });
    const prisma = new Proxy({
        $connect: async () => undefined,
        $disconnect: async () => undefined,
    } as Record<PropertyKey, unknown>, {
        get(target, prop) {
            if (prop in target) return target[prop];
            if (typeof prop === 'symbol' || prop === 'then') return undefined;
            if (!modelCache.has(prop)) modelCache.set(prop, model());
            return modelCache.get(prop);
        },
    });
    return {
        prisma,
        fakeHttpServer: { listen: () => undefined, on: () => undefined, close: () => undefined },
    };
});

// index.ts creates its own HTTP server and listens on config.port at import.
// Only that server is replaced; the test serves the exported app itself.
vi.mock('http', async (importOriginal) => {
    const actual = await importOriginal<typeof import('http')>();
    return { ...actual, default: { ...actual, createServer: () => harness.fakeHttpServer }, createServer: () => harness.fakeHttpServer };
});
vi.mock('../../config/database', () => ({ prisma: harness.prisma }));
vi.mock('../../services/jobQueue', async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    initJobQueue: async () => undefined,
    stopJobQueue: async () => undefined,
}));
vi.mock('../../workers', async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    initializeWorkers: async () => undefined,
    gracefulShutdown: async () => undefined,
}));
vi.mock('../../queues', async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    checkRedisAvailability: async () => false,
    closeQueues: async () => undefined,
}));
vi.mock('../../services/cacheInvalidator', async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    initCacheInvalidator: async () => undefined,
    closeCacheInvalidator: async () => undefined,
}));
vi.mock('../../socket/socketServer', async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    initSocketServer: () => undefined,
}));
vi.mock('../../workers/mobileSyncWorker', async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    startMobileSyncRecoveryRuntime: () => undefined,
    stopMobileSyncRecoveryRuntime: async () => undefined,
}));
vi.mock('../../services/usageMeteringService', async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    startUsageMeteringFlush: () => undefined,
}));
vi.mock('../../utils/notifications', async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    checkMaintenanceNotifications: async () => undefined,
}));
vi.mock('../../utils/workOrderScheduler', async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    generatePlannedWorkOrders: async () => undefined,
}));

import app from '../../index';
import { mobileAuthService, MobileApiError, type MobileAuthContext } from '../../services/mobileAuthService';
import { mobileSyncService } from '../../services/mobileSyncService';
import { mobileOperationSigningBytes, verifyMobileOperationDeviceSignature } from '../../services/mobileSyncProtocol';
import { MOBILE_MAX_JSON_DEPTH, MOBILE_MAX_REQUEST_BODY_BYTES } from '../../middleware/mobileBoundary';

type SafeParser = { safeParse(value: unknown): { success: boolean } };
const sharedExports = sharedMobile as unknown as Record<string, unknown>;
// The exact schema mobile/src/api/client.ts and runtime/authGateway.ts parse
// every non-2xx response with.
const CanonicalApiErrorSchema = sharedExports.CanonicalApiErrorSchema as SafeParser;
const MOBILE_MAX_PAYLOAD_BYTES = sharedExports.MOBILE_MAX_PAYLOAD_BYTES as number;
const MOBILE_MAX_BATCH_OPERATIONS = sharedExports.MOBILE_MAX_BATCH_OPERATIONS as number;

const CONTRACT_HEADER = 'x-neryth-mobile-contract-version';
const IDS = {
    batch: '11111111-1111-4111-8111-111111111111',
    device: '22222222-2222-4222-8222-222222222222',
    principal: '33333333-3333-4333-8333-333333333333',
    company: '44444444-4444-4444-8444-444444444444',
    facility: '55555555-5555-4555-8555-555555555555',
    entity: '66666666-6666-4666-8666-666666666666',
};

let baseUrl = '';
let closeServer: () => Promise<void> = async () => undefined;

beforeAll(async () => {
    const server = app.listen(0, '127.0.0.1');
    await new Promise<void>((resolve) => server.once('listening', () => resolve()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    closeServer = () => new Promise<void>((resolve) => server.close(() => resolve()));
});

afterAll(async () => {
    await closeServer();
});

afterEach(() => {
    vi.restoreAllMocks();
});

function mobileAuthContext(): MobileAuthContext {
    return {
        claims: {
            type: 'mobile_access', clientType: 'MOBILE', companyId: IDS.company, userId: IDS.principal,
            email: 'crew@example.test', role: UserRole.TECHNICIAN, deviceId: IDS.device, deviceSessionId: 'session-1',
            authzVersion: 'a'.repeat(64), authzWireVersion: 1, iat: 0, exp: 1,
        },
        accessToken: 'mobile-access-token',
        authzFingerprint: 'a'.repeat(64),
        contractVersion: 2,
        accountAccess: {
            state: 'ACTIVE', mode: 'FULL',
            dates: { trialStartedAt: null, trialEndsAt: null, readOnlyEndsAt: null },
            support: { email: null, url: null }, checkoutEnabled: false,
        },
        accountAccessRevision: 'b'.repeat(64),
        device: { id: IDS.device, sessionId: 'session-1', userId: IDS.principal, companyId: IDS.company, platform: 'IOS' },
        user: { id: IDS.principal, companyId: IDS.company, email: 'crew@example.test', name: 'Crew', role: UserRole.TECHNICIAN, rank: null },
    } as MobileAuthContext;
}

function nativeHeaders(extra: Record<string, string> = {}): Record<string, string> {
    return {
        accept: 'application/json',
        'content-type': 'application/json',
        'x-neryth-mobile-protocol-version': '2',
        [CONTRACT_HEADER]: '2',
        authorization: 'Bearer mobile-access-token',
        ...extra,
    };
}

function signedOperation(
    index: number,
    payload: Record<string, unknown>,
    privateKey: crypto.KeyObject | null,
): Record<string, unknown> {
    const operation: Record<string, unknown> = {
        protocolVersion: 2,
        schemaVersion: 1,
        opId: `00000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`,
        batchId: IDS.batch,
        deviceId: IDS.device,
        principalId: IDS.principal,
        companyId: IDS.company,
        facilityId: IDS.facility,
        authzVersion: 1,
        operationType: 'COMMENT_APPEND',
        entityType: 'WorkOrder',
        entityId: IDS.entity,
        baseVersion: null,
        clientTimestamp: '2026-10-28T08:00:00.000Z',
        payloadHash: crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex'),
        dependencyIds: [],
        idempotencyKey: `idempotency-${index}`,
        deviceSignature: '',
        payload,
        state: 'QUEUED',
    };
    operation.deviceSignature = privateKey
        ? crypto.sign(null, mobileOperationSigningBytes(operation), privateKey).toString('base64url')
        : 'A'.repeat(86);
    return operation;
}

function batch(operations: Array<Record<string, unknown>>): Record<string, unknown> {
    return {
        protocolVersion: 2,
        schemaVersion: 1,
        batchId: IDS.batch,
        deviceId: IDS.device,
        principalId: IDS.principal,
        companyId: IDS.company,
        facilityId: IDS.facility,
        authzVersion: 1,
        offlineLeaseToken: 'lease.token.opaque',
        clientTimestamp: '2026-10-28T08:00:00.000Z',
        operations,
    };
}

/** Payload whose JSON.stringify UTF-8 size is exactly `bytes`. */
function payloadOfBytes(bytes: number): Record<string, string> {
    const overhead = Buffer.byteLength(JSON.stringify({ note: '' }), 'utf8');
    return { note: 'x'.repeat(bytes - overhead) };
}

async function send(path: string, init: { method?: string; headers?: Record<string, string>; body?: string } = {}) {
    const response = await fetch(`${baseUrl}${path}`, {
        method: init.method ?? 'POST',
        headers: init.headers ?? nativeHeaders(),
        body: init.body,
    });
    const text = await response.text();
    let body: unknown = text;
    try { body = JSON.parse(text); } catch { /* non-JSON stays as text */ }
    return { response, body };
}

/** What mobile/src/api/client.ts requires before it trusts any response. */
function expectNativeReadableError(
    result: Awaited<ReturnType<typeof send>>,
    status: number,
    code: string,
): void {
    expect(result.response.status).toBe(status);
    expect(result.response.headers.get(CONTRACT_HEADER)).toBe('2');
    expect(result.response.headers.get('cache-control')).toBe('no-store');
    expect(CanonicalApiErrorSchema.safeParse(result.body).success).toBe(true);
    expect((result.body as { error: { code: string } }).error.code).toBe(code);
}

describe('mobile requests through the real application middleware chain', () => {
    it('delivers signed operation payloads byte-for-byte and the signature still verifies', async () => {
        const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
        const encodedKey = publicKey.export({ format: 'der', type: 'spki' }).toString('base64url');
        const hostileLooking = {
            comment: 'pressure > 5 bar and < 7 bar',
            markup: '<b>bold</b> <script>alert(1)</script>',
            hash: 'Pump #',
            dashes: 'drain line --',
            sqlish: "valve 'A' OR '1'='1",
            trailing: 'trailing whitespace   ',
            leading: '   leading whitespace',
            handler: 'onload=x',
            quotedHandler: 'onclick="go()"',
            traversal: '../../etc/passwd',
            scheme: 'javascript:void(0)',
            multiline: 'line one --\nline two #\n',
            'key with spaces': 'kept',
            'x<y>': 'kept',
            nested: { list: ['a > b', 'c #', ' d '] },
        };
        const operations = [signedOperation(0, hostileLooking, privateKey)];
        const expectedBytes = mobileOperationSigningBytes(operations[0]);
        vi.spyOn(mobileAuthService, 'authenticate').mockResolvedValue(mobileAuthContext());
        const accept = vi.spyOn(mobileSyncService, 'acceptBatch').mockImplementation(async (_auth, input) => {
            const received = (input as { operations: Array<Record<string, unknown>> }).operations[0];
            expect(received.payload).toStrictEqual(hostileLooking);
            expect(mobileOperationSigningBytes(received).equals(expectedBytes)).toBe(true);
            expect(() => verifyMobileOperationDeviceSignature(received, encodedKey)).not.toThrow();
            return { accepted: true } as never;
        });

        const result = await send('/api/v1/mobile/sync/batches', { body: JSON.stringify(batch(operations)) });

        expect(result.response.status).toBe(202);
        expect(result.response.headers.get(CONTRACT_HEADER)).toBe('2');
        expect(accept).toHaveBeenCalledOnce();
    });

    it('keeps the browser API sanitizer unchanged outside the mobile prefix', async () => {
        const result = await send('/api/v1/auth/login', {
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ email: "crew@example.test' OR '1'='1", password: 'x' }),
        });
        expect(result.response.status).toBe(400);
        expect(result.response.headers.get(CONTRACT_HEADER)).toBeNull();
        expect(result.body).toEqual({ success: false, error: 'Invalid input detected' });
    });

    it('accepts a batch at exactly the 1 MiB aggregate payload budget', async () => {
        vi.spyOn(mobileAuthService, 'authenticate').mockResolvedValue(mobileAuthContext());
        const accept = vi.spyOn(mobileSyncService, 'acceptBatch').mockResolvedValue({ accepted: true } as never);
        const half = MOBILE_MAX_PAYLOAD_BYTES / 2;
        const operations = [signedOperation(0, payloadOfBytes(half), null), signedOperation(1, payloadOfBytes(half), null)];
        const body = JSON.stringify(batch(operations));
        expect(Buffer.byteLength(body)).toBeGreaterThan(500_000);

        const result = await send('/api/v1/mobile/sync/batches', { body });

        expect(result.response.status).toBe(202);
        expect(accept).toHaveBeenCalledOnce();
    });

    it('accepts the largest contract-shaped batch envelope within the exact byte ceiling', async () => {
        vi.spyOn(mobileAuthService, 'authenticate').mockResolvedValue(mobileAuthContext());
        const accept = vi.spyOn(mobileSyncService, 'acceptBatch').mockResolvedValue({ accepted: true } as never);
        const perOperation = MOBILE_MAX_PAYLOAD_BYTES / MOBILE_MAX_BATCH_OPERATIONS;
        const operations = Array.from({ length: MOBILE_MAX_BATCH_OPERATIONS }, (_, index) => {
            const operation = signedOperation(index, payloadOfBytes(Math.floor(perOperation)), null);
            operation.idempotencyKey = `k${index}`.padEnd(256, 'k');
            operation.baseVersion = 'v'.repeat(256);
            operation.deviceSignature = 'A'.repeat(512);
            return operation;
        });
        const envelope = batch(operations);
        envelope.offlineLeaseToken = 't'.repeat(8_192);
        const body = JSON.stringify(envelope);
        expect(Buffer.byteLength(body)).toBeLessThanOrEqual(MOBILE_MAX_REQUEST_BODY_BYTES);

        const result = await send('/api/v1/mobile/sync/batches', { body });

        expect(result.response.status).toBe(202);
        expect(accept).toHaveBeenCalledOnce();
    });

    it('rejects one byte over the payload budget with a native-readable error', async () => {
        vi.spyOn(mobileAuthService, 'authenticate').mockResolvedValue(mobileAuthContext());
        const accept = vi.spyOn(mobileSyncService, 'acceptBatch');
        const half = MOBILE_MAX_PAYLOAD_BYTES / 2;
        const operations = [signedOperation(0, payloadOfBytes(half), null), signedOperation(1, payloadOfBytes(half + 1), null)];

        const result = await send('/api/v1/mobile/sync/batches', { body: JSON.stringify(batch(operations)) });

        expectNativeReadableError(result, 400, 'MOBILE_BATCH_INVALID');
        expect(accept).not.toHaveBeenCalled();
    });

    it('rejects a body over the exact mobile byte ceiling with a native-readable 413', async () => {
        const authenticate = vi.spyOn(mobileAuthService, 'authenticate');
        const body = JSON.stringify({ padding: 'x'.repeat(MOBILE_MAX_REQUEST_BODY_BYTES) });

        const result = await send('/api/v1/mobile/sync/batches', { body });

        expectNativeReadableError(result, 413, 'MOBILE_PAYLOAD_TOO_LARGE');
        expect(authenticate).not.toHaveBeenCalled();
    });

    it('rejects malformed JSON and excessive nesting with native-readable errors', async () => {
        expectNativeReadableError(
            await send('/api/v1/mobile/sync/batches', { body: '{"protocolVersion":' }),
            400,
            'MOBILE_REQUEST_INVALID',
        );
        let deep: unknown = 'leaf';
        for (let level = 0; level <= MOBILE_MAX_JSON_DEPTH + 1; level += 1) deep = { level: deep };
        expectNativeReadableError(
            await send('/api/v1/mobile/sync/batches', { body: JSON.stringify(deep) }),
            400,
            'MOBILE_PAYLOAD_TOO_DEEP',
        );
        expectNativeReadableError(
            await send('/api/v1/mobile/sync/batches', { body: '{"payload":{"__proto__":{"polluted":true}}}' }),
            400,
            'MOBILE_REQUEST_INVALID',
        );
        expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    });

    it('lets device revocation pass CSRF under DEVICE_RECOVERY when mobile access is disabled', async () => {
        const standard = vi.spyOn(mobileAuthService, 'authenticate')
            .mockRejectedValue(new MobileApiError(403, 'MOBILE_ACCESS_DISABLED', 'Mobile access is disabled'));
        const recovery = vi.spyOn(mobileAuthService, 'authenticateDeviceRecovery').mockResolvedValue(mobileAuthContext());
        const revoke = vi.spyOn(mobileAuthService, 'revokeDevice').mockResolvedValue({ revoked: true });

        const result = await send(`/api/v1/mobile/devices/${IDS.device}`, { method: 'DELETE' });

        expect(result.response.status).toBe(200);
        expect(result.body).toEqual({ revoked: true });
        expect(result.response.headers.get(CONTRACT_HEADER)).toBe('2');
        expect(recovery).toHaveBeenCalled();
        expect(standard).not.toHaveBeenCalled();
        expect(revoke).toHaveBeenCalledOnce();
    });

    it('keeps ordinary mutations on the STANDARD policy at the CSRF boundary', async () => {
        vi.spyOn(mobileAuthService, 'authenticate')
            .mockRejectedValue(new MobileApiError(403, 'MOBILE_ACCESS_DISABLED', 'Mobile access is disabled'));
        const recovery = vi.spyOn(mobileAuthService, 'authenticateDeviceRecovery');

        const result = await send('/api/v1/mobile/bootstrap', { body: '{}' });

        expectNativeReadableError(result, 403, 'MOBILE_ACCESS_DISABLED');
        expect(recovery).not.toHaveBeenCalled();
    });

    it('returns CSRF authorization failures with the status the native client acts on', async () => {
        vi.spyOn(mobileAuthService, 'authenticate')
            .mockRejectedValue(new MobileApiError(401, 'MOBILE_TOKEN_INVALID', 'Mobile access token is invalid or expired'));
        expectNativeReadableError(await send('/api/v1/mobile/bootstrap', { body: '{}' }), 401, 'MOBILE_TOKEN_INVALID');

        vi.spyOn(mobileAuthService, 'authenticate').mockRejectedValue(new Error('browser token'));
        expectNativeReadableError(await send('/api/v1/mobile/bootstrap', { body: '{}' }), 403, 'MOBILE_CSRF_BOUNDARY_REJECTED');
    });

    it('echoes a supported requested contract version on pre-router rejections', async () => {
        vi.spyOn(mobileAuthService, 'authenticate')
            .mockRejectedValue(new MobileApiError(403, 'MOBILE_ACCESS_DISABLED', 'Mobile access is disabled'));
        const legacy = await send('/api/v1/mobile/bootstrap', { body: '{}', headers: nativeHeaders({ [CONTRACT_HEADER]: '1' }) });
        expect(legacy.response.headers.get(CONTRACT_HEADER)).toBe('1');
        const unsupported = await send('/api/v1/mobile/bootstrap', { body: '{}', headers: nativeHeaders({ [CONTRACT_HEADER]: '9' }) });
        expect(unsupported.response.headers.get(CONTRACT_HEADER)).toBe('2');
    });

    it('returns unknown mobile routes and tenant rejections in the native error shape', async () => {
        expectNativeReadableError(await send('/api/v1/mobile/does-not-exist', { method: 'GET' }), 404, 'NOT_FOUND');

        const http = await vi.importActual<typeof import('http')>('http');
        const port = new URL(baseUrl).port;
        const tenant = await new Promise<{ status: number; headers: Record<string, unknown>; body: unknown }>((resolve, reject) => {
            const request = http.request({
                host: '127.0.0.1', port, method: 'GET', path: '/api/v1/mobile/me',
                headers: { host: 'ghost.neryth.test', ...nativeHeaders() },
            }, (response) => {
                let raw = '';
                response.setEncoding('utf8');
                response.on('data', (chunk) => { raw += chunk; });
                response.on('end', () => resolve({ status: response.statusCode ?? 0, headers: response.headers, body: JSON.parse(raw) }));
            });
            request.on('error', reject);
            request.end();
        });
        expect(tenant.status).toBe(404);
        expect(tenant.headers[CONTRACT_HEADER]).toBe('2');
        expect(CanonicalApiErrorSchema.safeParse(tenant.body).success).toBe(true);
        expect(tenant.body).toEqual({ error: { code: 'NOT_FOUND', message: 'Company not found' } });
    });

    // Keep last: it exhausts the process-wide mobile mutation limiter.
    it('returns the mobile mutation limiter 429 with contract headers and Retry-After', async () => {
        let limited: Awaited<ReturnType<typeof send>> | null = null;
        for (let attempt = 0; attempt < 200 && !limited; attempt += 1) {
            const result = await send('/api/v1/mobile/bootstrap', { body: '{}', headers: nativeHeaders({ authorization: '' }) });
            if (result.response.status === 429) limited = result;
        }
        expect(limited).not.toBeNull();
        expectNativeReadableError(limited!, 429, 'MOBILE_RATE_LIMITED');
        expect(Number(limited!.response.headers.get('retry-after'))).toBeGreaterThan(0);
    });
});
