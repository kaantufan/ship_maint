import express from 'express';
import fs from 'fs';
import path from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { UserRole } from '@prisma/client';
import { MobilePushRegistrationSchema } from '@neryth/shared/mobile';
import router, { createMobilePublicLimiter, mobileLoginLimiter, mobileLoginLimiterPolicy, requestedMobileContractVersion } from './mobile';
import { MOBILE_CHALLENGE_TOKEN_MAX_LENGTH } from '../services/mobileTokenService';
import { mobileAuthorizationService } from '../services/mobileAuthorizationService';
import { mobileSyncService } from '../services/mobileSyncService';
import { mobileAttachmentService } from '../services/mobileAttachmentService';
import { mobileDeletionService } from '../services/mobileDeletionService';
import { mobileFieldOperationsService } from '../services/mobileFieldOperationsService';
import { mobileAuthService, MobileApiError, type MobileAuthContext } from '../services/mobileAuthService';
import * as mobileRealtime from '../socket/mobileRealtime';

const servers: Array<ReturnType<ReturnType<typeof express>['listen']>> = [];

afterEach(async () => {
    vi.restoreAllMocks();
    await Promise.all(servers.splice(0).map((server) => new Promise<void>((resolve) => server.close(() => resolve()))));
});

type TestResponse = {
    statusCode: number;
    body: unknown;
    status: ReturnType<typeof vi.fn>;
    json: ReturnType<typeof vi.fn>;
};
type RouteHandler = (req: Record<string, unknown>, res: TestResponse) => Promise<void> | void;
type RouteLayer = {
    route?: {
        path: string;
        methods: Record<string, boolean>;
        stack: Array<{ handle: RouteHandler }>;
    };
};
type InspectableRouter = { stack: RouteLayer[] };

function accountAccess(mode: 'FULL' | 'READ_ONLY' | 'BLOCKED' = 'FULL') {
    if (mode === 'READ_ONLY') {
        return {
            state: 'READ_ONLY_GRACE' as const, mode,
            dates: { trialStartedAt: null, trialEndsAt: null, readOnlyEndsAt: '2026-08-27T00:00:00.000Z' },
            support: { email: null, url: null }, checkoutEnabled: false as const,
        };
    }
    if (mode === 'BLOCKED') {
        return {
            state: 'SUSPENDED' as const, mode,
            dates: { trialStartedAt: null, trialEndsAt: null, readOnlyEndsAt: null },
            support: { email: null, url: null }, checkoutEnabled: false as const,
        };
    }
    return {
        state: 'ACTIVE' as const, mode,
        dates: { trialStartedAt: null, trialEndsAt: null, readOnlyEndsAt: null },
        support: { email: null, url: null }, checkoutEnabled: false as const,
    };
}

function mobileAuth(
    mode: 'FULL' | 'READ_ONLY' | 'BLOCKED' = 'FULL',
    contractVersion: 1 | 2 = 2,
): MobileAuthContext {
    return {
        claims: {
            type: 'mobile_access', clientType: 'MOBILE', companyId: 'company-1', userId: 'user-1',
            email: 'crew@example.test', role: UserRole.TECHNICIAN, deviceId: 'device-1', deviceSessionId: 'session-1',
            authzVersion: 'a'.repeat(64), authzWireVersion: 1, iat: 0, exp: 1,
        },
        accessToken: 'access-token',
        authzFingerprint: 'a'.repeat(64),
        contractVersion,
        accountAccess: accountAccess(mode),
        accountAccessRevision: 'b'.repeat(64),
        device: { id: 'device-1', sessionId: 'session-1', userId: 'user-1', companyId: 'company-1', platform: 'IOS' },
        user: { id: 'user-1', companyId: 'company-1', email: 'crew@example.test', name: 'Crew', role: UserRole.TECHNICIAN, rank: null },
    };
}

function safeDeviceListResponse() {
    return {
        devices: [{
            deviceId: '00000000-0000-4000-8000-000000000003',
            deviceName: 'Bridge iPad',
            platform: 'IOS' as const,
            osVersion: '18.0',
            appVersion: null,
            registeredAt: '2026-08-20T08:00:00.000Z',
            lastSeenAt: '2026-08-27T08:00:00.000Z',
            isCurrent: true,
            status: 'ACTIVE' as const,
        }],
    };
}

function safeDeletionCreateResponse() {
    return {
        deletionRequestId: '77777777-7777-4777-8777-777777777777',
        status: 'PSEUDONYMIZATION_PENDING' as const,
        requestedAt: '2026-08-26T09:00:00.000Z',
        pseudonymizationComplete: false,
        legalAuditReferencesPreserved: true as const,
        replayed: false,
        privacyStatusToken: 'opaque-privacy-status-token',
        tokenType: 'Bearer' as const,
        expiresInSeconds: 900,
        access: 'PRIVACY_STATUS_ONLY' as const,
    };
}

function getHandler(method: string, routePath: string): RouteHandler {
    const layer = (router as InspectableRouter).stack.find((entry) =>
        entry.route?.path === routePath && entry.route?.methods[method],
    );
    if (!layer) throw new Error(`No route found for ${method.toUpperCase()} ${routePath}`);
    return layer.route!.stack.at(-1)!.handle;
}

function response(): TestResponse {
    const res: TestResponse = {
        statusCode: 200,
        body: undefined,
        status: vi.fn((statusCode: number) => {
            res.statusCode = statusCode;
            return res;
        }),
        json: vi.fn((body: unknown) => {
            res.body = body;
            return res;
        }),
    };
    return res;
}

function errorCode(res: TestResponse): unknown {
    const { body } = res;
    if (!body || typeof body !== 'object' || !('error' in body)) return undefined;
    const { error } = body;
    return error && typeof error === 'object' && 'code' in error ? error.code : undefined;
}

function syncBatchRequest(protocolVersion: 1 | 2) {
    const batchId = '11111111-1111-4111-8111-111111111111';
    const companyId = '22222222-2222-4222-8222-222222222222';
    const principalId = '33333333-3333-4333-8333-333333333333';
    const facilityId = '44444444-4444-4444-8444-444444444444';
    const deviceId = '55555555-5555-4555-8555-555555555555';
    return {
        protocolVersion,
        schemaVersion: 1,
        batchId,
        deviceId,
        principalId,
        companyId,
        facilityId,
        authzVersion: 7,
        offlineLeaseToken: 'lease.v1.opaque-signed-token',
        clientTimestamp: '2026-08-05T09:30:00.000Z',
        operations: [{
            protocolVersion,
            schemaVersion: 1,
            opId: '77777777-7777-4777-8777-777777777777',
            batchId,
            deviceId,
            principalId,
            companyId,
            facilityId,
            authzVersion: 7,
            operationType: 'WORK_ORDER_START',
            entityType: 'WorkOrder',
            entityId: '88888888-8888-4888-8888-888888888888',
            baseVersion: null,
            clientTimestamp: '2026-08-05T09:30:00.000Z',
            payloadHash: 'a'.repeat(64),
            dependencyIds: [],
            idempotencyKey: 'mobile-op-77777777',
            deviceSignature: 'A'.repeat(86),
            payload: { workOrderId: '88888888-8888-4888-8888-888888888888' },
            state: 'QUEUED',
        }],
    };
}

function attachmentInitRequest(protocolVersion = 2) {
    return {
        protocolVersion,
        schemaVersion: 1,
        clientEvidenceId: '77777777-7777-4777-8777-777777777777',
        idempotencyKey: 'attachment-route-77777777',
        facilityId: '44444444-4444-4444-8444-444444444444',
        entityType: 'WorkOrder',
        entityId: '88888888-8888-4888-8888-888888888888',
        fileName: 'evidence.jpg',
        ...(protocolVersion >= 2 ? { evidenceKind: 'PHOTO' } : {}),
        mimeType: 'image/jpeg',
        byteSize: 128,
        sha256: 'a'.repeat(64),
    };
}

async function startMountedMobileRouter(): Promise<string> {
    const app = express();
    app.set('trust proxy', 1);
    app.use(express.json());
    app.use('/api/v1/mobile', router);
    const server = app.listen(0);
    servers.push(server);
    await new Promise<void>((resolve) => server.once('listening', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('test server failed');
    return `http://127.0.0.1:${address.port}/api/v1/mobile`;
}

function authenticatedHeaders(
    protocolVersion: 1 | 2,
    contractVersion: 1 | 2 = protocolVersion,
): Record<string, string> {
    return {
        authorization: 'Bearer mobile-access-token',
        'content-type': 'application/json',
        'x-neryth-mobile-protocol-version': String(protocolVersion),
        'x-neryth-mobile-contract-version': String(contractVersion),
    };
}

function protocolMutationFixtures(protocolVersion: 1 | 2) {
    const deviceId = '55555555-5555-4555-8555-555555555555';
    const facilityId = '44444444-4444-4444-8444-444444444444';
    const recordId = '88888888-8888-4888-8888-888888888888';
    const operationId = '77777777-7777-4777-8777-777777777777';
    return {
        deviceId,
        facilityId,
        recordId,
        operationId,
        push: {
            protocolVersion, schemaVersion: 1, deviceId, platform: 'APNS',
            token: 'a'.repeat(64), registeredAt: '2026-08-05T09:30:00.000Z',
        },
        request: {
            protocolVersion, schemaVersion: 1,
            requestId: '99999999-9999-4999-8999-999999999999', facilityId,
            title: 'Hydraulic leak', description: 'Leak below pump housing', priority: 'HIGH', assetId: null,
        },
        qr: { protocolVersion, schemaVersion: 1, facilityId, qrValue: `/scan/facility/${facilityId}` },
        command: { protocolVersion, schemaVersion: 1, facilityId, command: 'RESUME', expectedVersion: 3 },
        recovery: {
            protocolVersion, schemaVersion: 1, facilityId, operationId,
            expectedState: 'RETRYABLE', expectedBaseVersion: '3',
            idempotencyKey: 'recovery-route-0001', action: 'RETRY',
        },
        deepLink: { protocolVersion, schemaVersion: 1, facilityId, target: 'INBOX' },
        deletion: {
            protocolVersion,
            schemaVersion: 1,
            confirmation: 'DELETE_MY_ACCOUNT',
            currentPassword: 'current-password',
        },
        attachment: attachmentInitRequest(protocolVersion),
    };
}

describe('mobile route contract', () => {
    it('exposes the exact versioned auth, field, sync and privacy route pairs', () => {
        const routes = (router as InspectableRouter).stack
            .filter((entry): entry is Required<Pick<RouteLayer, 'route'>> => entry.route !== undefined)
            .map((entry) => `${Object.keys(entry.route.methods)[0].toUpperCase()} ${entry.route.path}`);
        expect(routes).toEqual([
            'POST /auth/workspace',
            'POST /auth/challenge',
            'POST /auth/login',
            'POST /auth/refresh',
            'POST /auth/logout',
            'GET /me',
            'GET /devices',
            'POST /devices',
            'DELETE /devices/:deviceId',
            'PUT /devices/:deviceId/push-token',
            'POST /bootstrap',
            'POST /offline-lease/refresh',
            'POST /field/requests',
            'GET /field/requests',
            'GET /field/requests/:requestId',
            'GET /field/my-work',
            'GET /field/assets',
            'GET /field/assets/:assetId',
            'POST /field/qr/authorize',
            'GET /field/work-orders/:workOrderId',
            'POST /field/work-orders/:workOrderId/commands',
            'GET /field/inbox',
            'POST /field/sync-operations/:operationId/recovery',
            'GET /field/operations',
            'POST /deep-links/authorize',
            'POST /ai/chat',
            'POST /sync/batches',
            'GET /sync/batches/:batchId',
            'GET /sync/changes',
            'POST /attachments/init',
            'POST /attachments/:attachmentId/complete',
            'DELETE /attachments/:attachmentId',
            'POST /privacy/deletion-requests',
            'GET /privacy/deletion-requests/current',
        ]);
        const routeIndex = fs.readFileSync(path.resolve(__dirname, 'index.ts'), 'utf8');
        expect(routeIndex).toContain("router.use('/v1/mobile', mobileRoutes)");
        expect(routeIndex).not.toContain("v1.use('/mobile', mobileRoutes)");
    });

    it('keeps the privacy-status credential route-isolated from ordinary mobile authorization', () => {
        const routeSource = fs.readFileSync(path.resolve(__dirname, 'mobile.ts'), 'utf8');
        expect(routeSource).toContain("router.get('/privacy/deletion-requests/current', route(");
        expect(routeSource).not.toContain("router.get('/privacy/deletion-requests/current', authenticateMobile");
        expect(routeSource).toContain("disconnectPersonnelSockets(auth.user.companyId, [auth.user.id], 'account-deletion-requested')");
        expect(routeSource).toContain('invalidateUserCache(auth.user.id)');
        for (const routePath of ['/me', '/sync/batches/:batchId', '/sync/changes']) {
            expect(routeSource).toContain(`router.get('${routePath}', authenticateMobile`);
        }
        expect(routeSource).toContain("router.get('/devices', authenticateMobileDeviceRecovery");
        expect(routeSource).toContain("router.delete('/devices/:deviceId', authenticateMobileDeviceRecovery");
        expect(routeSource).toContain("router.post('/devices', authenticateMobile");
        expect(routeSource).toContain("router.put('/devices/:deviceId/push-token', authenticateMobile");
        expect(routeSource).toContain("router.post('/auth/refresh', mobileRefreshLimiter");
    });

    it('cryptographically separates privacy credentials from normal access credentials without auth fallback', async () => {
        const normalAuth = mobileAuth('FULL', 2);
        const authenticate = vi.spyOn(mobileAuthService, 'authenticate').mockResolvedValue(normalAuth);
        const verifyPrivacyStatusToken = vi.spyOn(mobileAuthService.tokenService, 'verifyPrivacyStatusToken');
        const current = vi.spyOn(mobileDeletionService, 'current').mockResolvedValue(null);
        const currentWithPrivacyToken = vi.spyOn(mobileDeletionService, 'currentWithPrivacyToken').mockResolvedValue({
            deletionRequestId: '77777777-7777-4777-8777-777777777777',
            status: 'PROCESSING',
            requestedAt: '2026-08-26T09:00:00.000Z',
            pseudonymizationComplete: false,
            legalAuditReferencesPreserved: true,
        });
        const forbiddenWrites = [
            vi.spyOn(mobileAuthService, 'registerCurrentDevice'),
            vi.spyOn(mobileAuthService, 'revokeDevice'),
            vi.spyOn(mobileDeletionService, 'create'),
            vi.spyOn(mobileSyncService, 'acceptBatch'),
            vi.spyOn(mobileAttachmentService, 'init'),
            vi.spyOn(mobileFieldOperationsService, 'createRequest'),
        ];
        const baseUrl = await startMountedMobileRouter();
        const privacyToken = mobileAuthService.tokenService.issuePrivacyStatusToken({
            companyId: 'company-1', userId: 'user-1',
            deletionRequestId: '77777777-7777-4777-8777-777777777777',
        });

        const normalResult = await fetch(`${baseUrl}/privacy/deletion-requests/current`, {
            headers: authenticatedHeaders(2),
        });
        expect(normalResult.status).toBe(200);
        expect(await normalResult.json()).toEqual({ deletionRequest: null });
        expect(normalResult.headers.get('x-neryth-mobile-contract-version')).toBe('2');
        expect(authenticate).toHaveBeenCalledOnce();
        expect(current).toHaveBeenCalledWith(normalAuth);
        expect(currentWithPrivacyToken).not.toHaveBeenCalled();

        authenticate.mockClear();
        const privacyResult = await fetch(`${baseUrl}/privacy/deletion-requests/current`, {
            headers: {
                ...authenticatedHeaders(2),
                authorization: `Bearer ${privacyToken}`,
            },
        });
        expect(privacyResult.status).toBe(200);
        expect(await privacyResult.json()).toMatchObject({ deletionRequest: { status: 'PROCESSING' } });
        expect(verifyPrivacyStatusToken).toHaveBeenCalledWith(privacyToken);
        expect(currentWithPrivacyToken).toHaveBeenCalledWith(privacyToken);
        expect(authenticate).not.toHaveBeenCalled();
        expect(current).toHaveBeenCalledTimes(1);
        for (const forbiddenWrite of forbiddenWrites) expect(forbiddenWrite).not.toHaveBeenCalled();
    });

    it('preserves the bound protocol-v1 privacy status drain without opening normal auth', async () => {
        const authenticate = vi.spyOn(mobileAuthService, 'authenticate');
        const currentWithPrivacyToken = vi.spyOn(mobileDeletionService, 'currentWithPrivacyToken').mockResolvedValue({
            deletionRequestId: '77777777-7777-4777-8777-777777777777',
            status: 'PSEUDONYMIZATION_PENDING',
            requestedAt: '2026-08-26T09:00:00.000Z',
            pseudonymizationComplete: false,
            legalAuditReferencesPreserved: true,
        });
        const privacyToken = mobileAuthService.tokenService.issuePrivacyStatusToken({
            companyId: 'company-1', userId: 'user-1',
            deletionRequestId: '77777777-7777-4777-8777-777777777777',
        });
        const baseUrl = await startMountedMobileRouter();

        const result = await fetch(`${baseUrl}/privacy/deletion-requests/current`, {
            headers: {
                ...authenticatedHeaders(1, 1),
                authorization: `Bearer ${privacyToken}`,
            },
        });
        expect(result.status).toBe(200);
        expect(result.headers.get('x-neryth-mobile-contract-version')).toBe('1');
        expect(await result.json()).toMatchObject({
            deletionRequest: { status: 'PSEUDONYMIZATION_PENDING' },
        });
        expect(authenticate).not.toHaveBeenCalled();
        expect(currentWithPrivacyToken).toHaveBeenCalledWith(privacyToken);
    });

    it('fails invalid and expired privacy credentials closed without exposing or cascading them', async () => {
        const authenticate = vi.spyOn(mobileAuthService, 'authenticate');
        const current = vi.spyOn(mobileDeletionService, 'current');
        const currentWithPrivacyToken = vi.spyOn(mobileDeletionService, 'currentWithPrivacyToken');
        const baseUrl = await startMountedMobileRouter();
        const nowSeconds = Math.floor(Date.now() / 1_000);
        const expiredToken = mobileAuthService.tokenService.issuePrivacyStatusToken({
            companyId: 'company-1', userId: 'user-1',
            deletionRequestId: '77777777-7777-4777-8777-777777777777',
        }, nowSeconds - 901);
        const invalidParts = expiredToken.split('.');
        invalidParts[4] = `${invalidParts[4]!.slice(0, -1)}x`;
        const invalidToken = invalidParts.join('.');

        for (const token of [expiredToken, invalidToken]) {
            const result = await fetch(`${baseUrl}/privacy/deletion-requests/current`, {
                headers: {
                    ...authenticatedHeaders(2),
                    authorization: `Bearer ${token}`,
                },
            });
            expect(result.status).toBe(401);
            const wire = JSON.stringify(await result.json());
            expect(wire).toContain('MOBILE_TOKEN_INVALID');
            expect(wire).not.toContain(token);
        }
        expect(authenticate).not.toHaveBeenCalled();
        expect(current).not.toHaveBeenCalled();
        expect(currentWithPrivacyToken).not.toHaveBeenCalled();
    });

    it('rejects a normal access credential when its signed contract does not match the requested contract', async () => {
        const authenticate = vi.spyOn(mobileAuthService, 'authenticate').mockResolvedValue(mobileAuth('FULL', 2));
        const current = vi.spyOn(mobileDeletionService, 'current');
        const currentWithPrivacyToken = vi.spyOn(mobileDeletionService, 'currentWithPrivacyToken');
        const baseUrl = await startMountedMobileRouter();

        const result = await fetch(`${baseUrl}/privacy/deletion-requests/current`, {
            headers: authenticatedHeaders(2, 1),
        });
        expect(result.status).toBe(426);
        expect(await result.json()).toMatchObject({ error: { code: 'MOBILE_CONTRACT_UNSUPPORTED' } });
        expect(authenticate).toHaveBeenCalledOnce();
        expect(current).not.toHaveBeenCalled();
        expect(currentWithPrivacyToken).not.toHaveBeenCalled();
    });

    it('rejects malformed deletion status service responses at the route boundary', async () => {
        vi.spyOn(mobileAuthService, 'authenticate').mockResolvedValue(mobileAuth());
        vi.spyOn(mobileDeletionService, 'current').mockResolvedValue({
            deletionRequestId: '77777777-7777-4777-8777-777777777777',
            status: 'PROCESSING',
            requestedAt: '2026-08-26T09:00:00.000Z',
            pseudonymizationComplete: false,
            legalAuditReferencesPreserved: true,
            providerReceipt: 'must-not-cross-boundary',
        } as never);
        const baseUrl = await startMountedMobileRouter();

        const result = await fetch(`${baseUrl}/privacy/deletion-requests/current`, {
            headers: authenticatedHeaders(2),
        });
        expect(result.status).toBe(500);
        expect(await result.json()).toEqual({
            error: { code: 'MOBILE_INTERNAL_ERROR', message: 'Mobile request could not be completed' },
        });
    });

    it('rejects malformed deletion create receipts at the route boundary', async () => {
        const auth = mobileAuth();
        vi.spyOn(mobileDeletionService, 'create').mockResolvedValue({
            ...safeDeletionCreateResponse(),
            tokenType: undefined,
        } as never);
        const res = response();

        await getHandler('post', '/privacy/deletion-requests')({
            body: protocolMutationFixtures(2).deletion,
            headers: { 'x-neryth-mobile-protocol-version': '2' },
            mobileAuth: auth,
            ip: '127.0.0.1',
        }, res);

        expect(res.statusCode).toBe(500);
        expect(errorCode(res)).toBe('MOBILE_INTERNAL_ERROR');
    });

    it('requires a bounded current password and returns only the strict accepted deletion receipt', async () => {
        const auth = mobileAuth();
        vi.spyOn(mobileAuthService, 'authenticate').mockResolvedValue(auth);
        const create = vi.spyOn(mobileDeletionService, 'create')
            .mockResolvedValue(safeDeletionCreateResponse());
        const baseUrl = await startMountedMobileRouter();
        const headers = authenticatedHeaders(2);
        const valid = protocolMutationFixtures(2).deletion;

        for (const body of [
            { ...valid, currentPassword: undefined },
            { ...valid, currentPassword: 'x'.repeat(1_025) },
        ]) {
            const result = await fetch(`${baseUrl}/privacy/deletion-requests`, {
                method: 'POST', headers, body: JSON.stringify(body),
            });
            expect(result.status).toBe(400);
            await expect(result.json()).resolves.toMatchObject({
                error: { code: 'MOBILE_DELETION_REQUEST_INVALID' },
            });
        }
        expect(create).not.toHaveBeenCalled();

        const accepted = await fetch(`${baseUrl}/privacy/deletion-requests`, {
            method: 'POST', headers, body: JSON.stringify(valid),
        });
        expect(accepted.status).toBe(202);
        await expect(accepted.json()).resolves.toEqual(safeDeletionCreateResponse());
        expect(create).toHaveBeenCalledWith(
            auth,
            valid,
            expect.objectContaining({ ipAddress: expect.any(String) }),
        );
    });

    it('loads and executes the real @neryth/shared/mobile runtime schema from the file dependency', () => {
        const registration = {
            protocolVersion: 1,
            schemaVersion: 1,
            deviceId: '00000000-0000-4000-8000-000000000003',
            platform: 'APNS',
            token: 'a'.repeat(64),
            registeredAt: '2026-08-04T20:00:00.000Z',
        };
        expect(MobilePushRegistrationSchema.parse(registration)).toEqual(registration);
        expect(() => MobilePushRegistrationSchema.parse({ ...registration, companyId: 'client-authority' })).toThrow();
    });

    it('uses the token service challenge ceiling at the login route boundary', () => {
        const routeSource = fs.readFileSync(path.resolve(__dirname, 'mobile.ts'), 'utf8');
        expect(MOBILE_CHALLENGE_TOKEN_MAX_LENGTH).toBeGreaterThan(0);
        expect(routeSource).toContain("requiredString(body, 'challengeToken', MOBILE_CHALLENGE_TOKEN_MAX_LENGTH)");
        expect(routeSource).not.toContain("requiredString(body, 'challengeToken', 12_288)");
    });

    it('passes a validated N-1 protocol header through every negotiated mobile response boundary', async () => {
        const auth = mobileAuth('FULL', 1);
        const snapshot = vi.spyOn(mobileAuthorizationService, 'getSnapshot').mockResolvedValue({} as Awaited<ReturnType<typeof mobileAuthorizationService.getSnapshot>>);
        const bootstrap = vi.spyOn(mobileAuthorizationService, 'bootstrap').mockResolvedValue({} as Awaited<ReturnType<typeof mobileAuthorizationService.bootstrap>>);
        const issueLease = vi.spyOn(mobileAuthorizationService, 'issueLease').mockResolvedValue({} as Awaited<ReturnType<typeof mobileAuthorizationService.issueLease>>);
        const changes = vi.spyOn(mobileSyncService, 'getChanges').mockResolvedValue({} as Awaited<ReturnType<typeof mobileSyncService.getChanges>>);

        await getHandler('get', '/me')({
            headers: {
                'x-neryth-mobile-protocol-version': '1',
                'x-neryth-mobile-contract-version': '1',
            },
            rawHeaders: ['x-neryth-mobile-contract-version', '1'],
            mobileAuth: auth,
        }, response());
        await getHandler('post', '/bootstrap')({
            headers: {
                'x-neryth-mobile-protocol-version': '1',
                'x-neryth-mobile-contract-version': '1',
            },
            rawHeaders: ['x-neryth-mobile-contract-version', '1'],
            body: {}, mobileAuth: auth,
        }, response());
        await getHandler('post', '/offline-lease/refresh')({
            headers: {
                'x-neryth-mobile-protocol-version': '1',
                'x-neryth-mobile-contract-version': '1',
            },
            rawHeaders: ['x-neryth-mobile-contract-version', '1'],
            body: { facilityId: '00000000-0000-4000-8000-000000000005' },
            mobileAuth: auth,
        }, response());
        await getHandler('get', '/sync/changes')({
            headers: {
                'x-neryth-mobile-protocol-version': '1',
                'x-neryth-facility-id': '00000000-0000-4000-8000-000000000005',
            },
            query: {},
            mobileAuth: auth,
        }, response());

        expect(snapshot).toHaveBeenCalledWith(auth, 1, 1);
        expect(bootstrap).toHaveBeenCalledWith(auth, expect.any(Object), 1, 1);
        expect(issueLease).toHaveBeenCalledWith(
            auth,
            '00000000-0000-4000-8000-000000000005',
            undefined,
            expect.any(Object),
            1,
            1,
        );
        expect(changes).toHaveBeenCalledWith(
            auth,
            '00000000-0000-4000-8000-000000000005',
            {},
            1,
        );
    });

    it('rejects missing, malformed or unsupported protocol headers canonically', async () => {
        const auth = mobileAuth();
        const snapshot = vi.spyOn(mobileAuthorizationService, 'getSnapshot').mockResolvedValue({} as Awaited<ReturnType<typeof mobileAuthorizationService.getSnapshot>>);

        for (const header of [undefined, '0', '3', '1.0', ' 1', ['1', '2']]) {
            const res = response();
            await getHandler('get', '/me')({
                headers: header === undefined ? {} : { 'x-neryth-mobile-protocol-version': header },
                mobileAuth: auth,
            }, res);
            expect(res.statusCode).toBe(426);
            expect(res.body).toEqual({
                error: {
                    code: 'MOBILE_PROTOCOL_UNSUPPORTED',
                    message: 'Mobile protocol is unsupported; use version 1 or 2',
                },
            });
        }
        expect(snapshot).not.toHaveBeenCalled();
    });

    it('lets supported v1 and v2 requests reach the route while rejecting missing or unsupported versions', async () => {
        const discoverWorkspace = vi.spyOn(mobileAuthService, 'discoverWorkspace')
            .mockResolvedValue({} as Awaited<ReturnType<typeof mobileAuthService.discoverWorkspace>>);
        const app = express();
        app.use(express.json());
        app.use('/api/v1/mobile', router);
        const server = app.listen(0);
        servers.push(server);
        await new Promise<void>((resolve) => server.once('listening', resolve));
        const address = server.address();
        if (!address || typeof address === 'string') throw new Error('test server failed');
        const url = `http://127.0.0.1:${address.port}/api/v1/mobile/auth/workspace`;

        for (const header of ['1', '2']) {
            const response = await fetch(url, {
                method: 'POST',
                headers: {
                    'content-type': 'application/json',
                    'x-neryth-mobile-protocol-version': header,
                },
                body: JSON.stringify({ workspace: 'fleet.example.com' }),
            });
            expect(response.status).toBe(200);
        }
        expect(discoverWorkspace).toHaveBeenCalledTimes(2);

        for (const header of [undefined, '0', '3', 'invalid']) {
            const response = await fetch(url, {
                method: 'POST',
                headers: {
                    'content-type': 'application/json',
                    ...(header === undefined ? {} : { 'x-neryth-mobile-protocol-version': header }),
                },
                body: JSON.stringify({ workspace: 'fleet.example.com' }),
            });
            expect(response.status).toBe(426);
            expect(await response.json()).toMatchObject({ error: { code: 'MOBILE_PROTOCOL_UNSUPPORTED' } });
        }
        expect(discoverWorkspace).toHaveBeenCalledTimes(2);
    });

    it('negotiates the login contract independently over the real Express chain and never caches auth responses', async () => {
        const discoverWorkspace = vi.spyOn(mobileAuthService, 'discoverWorkspace')
            .mockResolvedValue({ workspaceToken: 'opaque', expiresInSeconds: 300, next: 'CHALLENGE' });
        const baseUrl = await startMountedMobileRouter();

        for (const [protocolVersion, contractVersion, expectedContract] of [
            ['1', undefined, '1'],
            ['1', '2', '2'],
            ['2', '1', '1'],
            ['2', '2', '2'],
        ] as const) {
            const result = await fetch(`${baseUrl}/auth/workspace`, {
                method: 'POST',
                headers: {
                    'content-type': 'application/json',
                    'x-neryth-mobile-protocol-version': protocolVersion,
                    ...(contractVersion === undefined ? {} : { 'x-neryth-mobile-contract-version': contractVersion }),
                },
                body: JSON.stringify({ workspace: 'fleet.example.com' }),
            });
            expect(result.status).toBe(200);
            expect(result.headers.get('x-neryth-mobile-contract-version')).toBe(expectedContract);
            expect(result.headers.get('cache-control')).toBe('no-store');
            expect(result.headers.get('pragma')).toBe('no-cache');
            expect(result.headers.get('vary')?.toLowerCase()).toContain('x-neryth-mobile-contract-version');
        }
        expect(discoverWorkspace).toHaveBeenCalledTimes(4);

        for (const contractVersion of ['0', '3', '2.0', '1, 2', 'invalid']) {
            const result = await fetch(`${baseUrl}/auth/workspace`, {
                method: 'POST',
                headers: {
                    'content-type': 'application/json',
                    'x-neryth-mobile-protocol-version': '2',
                    'x-neryth-mobile-contract-version': contractVersion,
                },
                body: JSON.stringify({ workspace: 'fleet.example.com' }),
            });
            expect(result.status).toBe(426);
            await expect(result.json()).resolves.toEqual({
                error: {
                    code: 'MOBILE_CONTRACT_UNSUPPORTED',
                    message: 'Mobile contract is unsupported; use version 1 or 2',
                },
            });
        }
        expect(discoverWorkspace).toHaveBeenCalledTimes(4);

        for (const [header, rawHeaders] of [
            [' 2', ['x-neryth-mobile-contract-version', ' 2']],
            ['2 ', ['x-neryth-mobile-contract-version', '2 ']],
            [['1', '2'], ['x-neryth-mobile-contract-version', '1', 'x-neryth-mobile-contract-version', '2']],
        ] as const) {
            expect(() => requestedMobileContractVersion({
                headers: { 'x-neryth-mobile-contract-version': header }, rawHeaders,
            } as unknown as Parameters<typeof requestedMobileContractVersion>[0])).toThrowError(expect.objectContaining({
                statusCode: 426, code: 'MOBILE_CONTRACT_UNSUPPORTED',
            }));
        }
    });

    it('returns strict legacy and v2 login bodies and redacts unexpected failures over the mounted router', async () => {
        const accountAccessRevision = 'b'.repeat(64);
        const accountAccess = {
            state: 'ACTIVE' as const, mode: 'FULL' as const,
            dates: { trialStartedAt: null, trialEndsAt: null, readOnlyEndsAt: null },
            support: { email: null, url: null }, checkoutEnabled: false as const,
        };
        const session = {
            accessToken: 'access', refreshToken: 'refresh', tokenType: 'Bearer' as const, expiresInSeconds: 900,
            deviceId: '00000000-0000-4000-8000-000000000003',
            deviceSessionId: '00000000-0000-4000-8000-000000000004', integrityVerification: 'METADATA_ONLY' as const,
        };
        const privacy = {
            privacyStatusToken: 'privacy', tokenType: 'Bearer' as const,
            expiresInSeconds: 900, access: 'PRIVACY_STATUS_ONLY' as const,
        };
        const login = vi.spyOn(mobileAuthService, 'login')
            .mockResolvedValueOnce(session)
            .mockResolvedValueOnce(privacy)
            .mockResolvedValueOnce({ outcome: 'SESSION', accountAccess, accountAccessRevision, ...session })
            .mockResolvedValueOnce({
                outcome: 'RESTRICTED',
                accountAccess: { ...accountAccess, state: 'SUSPENDED', mode: 'BLOCKED' },
                accountAccessRevision,
            })
            .mockResolvedValueOnce({ outcome: 'PRIVACY_ONLY', ...privacy })
            .mockRejectedValueOnce(new Error('database contains tenant-secret'));
        const baseUrl = await startMountedMobileRouter();
        const body = JSON.stringify({
            challengeToken: 'opaque-challenge', identifier: 'crew@example.com', password: 'password',
            integritySignals: { provider: 'UNAVAILABLE', verdict: 'NOT_CONFIGURED', generatedAt: '2026-08-26T00:00:00.000Z' },
        });
        const cases = [
            { contract: undefined, expected: session },
            { contract: '1', expected: privacy },
            { contract: '2', expected: { outcome: 'SESSION', accountAccess, accountAccessRevision, ...session } },
            {
                contract: '2',
                expected: {
                    outcome: 'RESTRICTED',
                    accountAccess: { ...accountAccess, state: 'SUSPENDED', mode: 'BLOCKED' },
                    accountAccessRevision,
                },
            },
            { contract: '2', expected: { outcome: 'PRIVACY_ONLY', ...privacy } },
        ];
        for (const [index, fixture] of cases.entries()) {
            const result = await fetch(`${baseUrl}/auth/login`, {
                method: 'POST',
                headers: {
                    'content-type': 'application/json', 'x-neryth-mobile-protocol-version': '2',
                    'x-forwarded-for': `192.0.2.${index + 1}`,
                    ...(fixture.contract ? { 'x-neryth-mobile-contract-version': fixture.contract } : {}),
                },
                body,
            });
            expect(result.status).toBe(200);
            expect(await result.json()).toStrictEqual(fixture.expected);
            expect(result.headers.get('cache-control')).toBe('no-store');
            expect(result.headers.get('pragma')).toBe('no-cache');
        }

        const failed = await fetch(`${baseUrl}/auth/login`, {
            method: 'POST',
            headers: {
                'content-type': 'application/json', 'x-neryth-mobile-protocol-version': '2',
                'x-neryth-mobile-contract-version': '2', 'x-forwarded-for': '192.0.2.99',
            },
            body,
        });
        expect(failed.status).toBe(500);
        expect(await failed.json()).toStrictEqual({
            error: { code: 'MOBILE_INTERNAL_ERROR', message: 'Mobile request could not be completed' },
        });
        expect(failed.headers.get('cache-control')).toBe('no-store');
        expect(failed.headers.get('x-neryth-mobile-contract-version')).toBe('2');
        expect(login).toHaveBeenCalledTimes(6);
        expect(login.mock.calls.map((call) => call[2])).toStrictEqual([1, 1, 2, 2, 2, 2]);
    });

    it('keeps legacy and v2 public credential failures on the same generic 401 wire shape', async () => {
        const login = vi.spyOn(mobileAuthService, 'login').mockRejectedValue(
            new MobileApiError(401, 'MOBILE_AUTH_FAILED', 'Unable to complete mobile authentication'),
        );
        const baseUrl = await startMountedMobileRouter();
        const body = JSON.stringify({
            challengeToken: 'opaque-challenge', identifier: 'crew@example.com', password: 'wrong',
            integritySignals: { provider: 'UNAVAILABLE', verdict: 'NOT_CONFIGURED', generatedAt: '2026-08-26T00:00:00.000Z' },
        });

        for (const [index, contract] of [undefined, '1', '2'].entries()) {
            const result = await fetch(`${baseUrl}/auth/login`, {
                method: 'POST',
                headers: {
                    'content-type': 'application/json', 'x-neryth-mobile-protocol-version': '2',
                    'x-forwarded-for': `198.51.100.${index + 1}`,
                    ...(contract ? { 'x-neryth-mobile-contract-version': contract } : {}),
                },
                body,
            });
            expect(result.status).toBe(401);
            expect(await result.json()).toStrictEqual({
                error: { code: 'MOBILE_AUTH_FAILED', message: 'Unable to complete mobile authentication' },
            });
            expect(result.headers.get('cache-control')).toBe('no-store');
        }
        expect(login).toHaveBeenCalledTimes(3);
    });

    it('returns strict refresh contracts and rejects refresh-token/header contract confusion with 426', async () => {
        const fullAccess = accountAccess('FULL');
        const legacy = {
            accessToken: 'legacy-access', refreshToken: 'legacy-refresh',
            tokenType: 'Bearer' as const, expiresInSeconds: 900,
        };
        const current = {
            accessToken: 'current-access', refreshToken: 'current-refresh',
            tokenType: 'Bearer' as const, expiresInSeconds: 900,
            accountAccess: fullAccess,
            accountAccessRevision: 'b'.repeat(64),
        };
        const refresh = vi.spyOn(mobileAuthService, 'refresh')
            .mockResolvedValueOnce(legacy)
            .mockResolvedValueOnce(current)
            .mockRejectedValueOnce(new MobileApiError(
                426,
                'MOBILE_CONTRACT_UNSUPPORTED',
                'Mobile contract does not match the authenticated session',
            ))
            .mockRejectedValueOnce(new MobileApiError(
                426,
                'MOBILE_CONTRACT_UNSUPPORTED',
                'Mobile contract does not match the authenticated session',
            ));
        const baseUrl = await startMountedMobileRouter();

        for (const fixture of [
            { contract: '1', expectedStatus: 200, expectedBody: legacy },
            { contract: '2', expectedStatus: 200, expectedBody: current },
            { contract: '1', expectedStatus: 426, expectedBody: null },
            { contract: '2', expectedStatus: 426, expectedBody: null },
        ]) {
            const result = await fetch(`${baseUrl}/auth/refresh`, {
                method: 'POST',
                headers: {
                    'content-type': 'application/json',
                    'x-neryth-mobile-protocol-version': '2',
                    'x-neryth-mobile-contract-version': fixture.contract,
                    'x-forwarded-for': `198.51.100.${refresh.mock.calls.length + 1}`,
                },
                body: JSON.stringify({ refreshToken: 'r'.repeat(64) }),
            });
            expect(result.status).toBe(fixture.expectedStatus);
            if (fixture.expectedBody) {
                expect(await result.json()).toStrictEqual(fixture.expectedBody);
            } else {
                expect(await result.json()).toEqual({
                    error: {
                        code: 'MOBILE_CONTRACT_UNSUPPORTED',
                        message: 'Mobile contract does not match the authenticated session',
                    },
                });
            }
        }
        expect(refresh).toHaveBeenCalledTimes(4);
        expect(refresh.mock.calls.map((call) => call[2])).toStrictEqual([1, 2, 1, 2]);
    });

    it('rejects authenticated contract downgrade and upgrade requests before protected service work', async () => {
        const authenticate = vi.spyOn(mobileAuthService, 'authenticate')
            .mockResolvedValueOnce(mobileAuth('FULL', 2))
            .mockResolvedValueOnce(mobileAuth('FULL', 1));
        const snapshot = vi.spyOn(mobileAuthorizationService, 'getSnapshot').mockResolvedValue({} as never);
        const listRequests = vi.spyOn(mobileFieldOperationsService, 'listRequests').mockResolvedValue({} as never);
        const baseUrl = await startMountedMobileRouter();

        for (const [contract, path] of [
            ['1', '/me'],
            ['2', '/field/requests?facilityId=44444444-4444-4444-8444-444444444444'],
        ]) {
            const result = await fetch(`${baseUrl}${path}`, {
                method: 'GET', headers: authenticatedHeaders(2, Number(contract) as 1 | 2),
            });
            expect(result.status).toBe(426);
            expect(await result.json()).toEqual({
                error: {
                    code: 'MOBILE_CONTRACT_UNSUPPORTED',
                    message: 'Mobile contract does not match the authenticated session',
                },
            });
        }
        expect(authenticate).toHaveBeenCalledTimes(2);
        expect(snapshot).not.toHaveBeenCalled();
        expect(listRequests).not.toHaveBeenCalled();
    });

    it('returns only the strict current-principal device wire and fails closed on secret fields', async () => {
        const auth = mobileAuth();
        const authenticate = vi.spyOn(mobileAuthService, 'authenticateDeviceRecovery').mockResolvedValue(auth);
        const safeResponse = safeDeviceListResponse();
        const listDevices = vi.spyOn(mobileAuthService, 'listDevices')
            .mockResolvedValueOnce(safeResponse)
            .mockResolvedValueOnce({
                devices: [{ ...safeResponse.devices[0], installationId: 'secret-installation' }],
            } as never);
        const baseUrl = await startMountedMobileRouter();

        const listed = await fetch(`${baseUrl}/devices`, { headers: authenticatedHeaders(2) });
        expect(listed.status).toBe(200);
        await expect(listed.json()).resolves.toStrictEqual(safeResponse);
        expect(listDevices).toHaveBeenCalledWith(auth);

        const corrupt = await fetch(`${baseUrl}/devices`, { headers: authenticatedHeaders(2) });
        expect(corrupt.status).toBe(500);
        const corruptBody = await corrupt.json();
        expect(corruptBody).toStrictEqual({
            error: { code: 'MOBILE_INTERNAL_ERROR', message: 'Mobile request could not be completed' },
        });
        expect(JSON.stringify(corruptBody)).not.toContain('secret-installation');
        expect(authenticate).toHaveBeenCalledTimes(2);
    });

    it('revokes current or other owned devices and disconnects only the exact successful target', async () => {
        const auth = mobileAuth();
        vi.spyOn(mobileAuthService, 'authenticateDeviceRecovery').mockResolvedValue(auth);
        const otherDeviceId = '00000000-0000-4000-8000-000000000008';
        const missingDeviceId = '00000000-0000-4000-8000-000000000009';
        const revokeDevice = vi.spyOn(mobileAuthService, 'revokeDevice')
            .mockResolvedValueOnce({ revoked: true })
            .mockResolvedValueOnce({ revoked: true })
            .mockRejectedValueOnce(new MobileApiError(404, 'MOBILE_DEVICE_NOT_FOUND', 'Mobile device not found'));
        const disconnect = vi.spyOn(mobileRealtime, 'disconnectMobileDeviceSockets');
        const baseUrl = await startMountedMobileRouter();
        const headers = authenticatedHeaders(2);

        for (const target of [auth.device.id, otherDeviceId]) {
            const result = await fetch(`${baseUrl}/devices/${target}`, { method: 'DELETE', headers });
            expect(result.status).toBe(200);
            await expect(result.json()).resolves.toStrictEqual({ revoked: true });
        }
        const missing = await fetch(`${baseUrl}/devices/${missingDeviceId}`, { method: 'DELETE', headers });
        expect(missing.status).toBe(404);
        await expect(missing.json()).resolves.toStrictEqual({
            error: { code: 'MOBILE_DEVICE_NOT_FOUND', message: 'Mobile device not found' },
        });
        expect(revokeDevice.mock.calls.map((call) => call[1])).toStrictEqual([
            auth.device.id,
            otherDeviceId,
            missingDeviceId,
        ]);
        expect(disconnect).toHaveBeenCalledTimes(2);
        expect(disconnect).toHaveBeenNthCalledWith(1, 'company-1', 'user-1', auth.device.id, 'DEVICE_REVOKED');
        expect(disconnect).toHaveBeenNthCalledWith(2, 'company-1', 'user-1', otherDeviceId, 'DEVICE_REVOKED');
    });

    it('uses recovery authentication only for device list and revoke while standard routes keep the kill switch', async () => {
        const auth = mobileAuth('READ_ONLY', 1);
        const standard = vi.spyOn(mobileAuthService, 'authenticate').mockRejectedValue(
            new MobileApiError(403, 'MOBILE_ACCESS_DISABLED', 'Mobile access is disabled'),
        );
        const recovery = vi.spyOn(mobileAuthService, 'authenticateDeviceRecovery').mockResolvedValue(auth);
        const listDevices = vi.spyOn(mobileAuthService, 'listDevices').mockResolvedValue(safeDeviceListResponse());
        const revokeDevice = vi.spyOn(mobileAuthService, 'revokeDevice').mockResolvedValue({ revoked: true });
        const snapshot = vi.spyOn(mobileAuthorizationService, 'getSnapshot');
        const register = vi.spyOn(mobileAuthService, 'registerCurrentDevice');
        const baseUrl = await startMountedMobileRouter();
        const headers = authenticatedHeaders(1);

        const list = await fetch(`${baseUrl}/devices`, { headers });
        const revoke = await fetch(`${baseUrl}/devices/device-1`, { method: 'DELETE', headers });
        const me = await fetch(`${baseUrl}/me`, { headers });
        const registerResult = await fetch(`${baseUrl}/devices`, {
            method: 'POST', headers: authenticatedHeaders(2, 1), body: '{}',
        });

        expect(list.status).toBe(200);
        expect(revoke.status).toBe(200);
        expect(me.status).toBe(403);
        expect(registerResult.status).toBe(403);
        await expect(me.json()).resolves.toMatchObject({ error: { code: 'MOBILE_ACCESS_DISABLED' } });
        await expect(registerResult.json()).resolves.toMatchObject({ error: { code: 'MOBILE_ACCESS_DISABLED' } });
        expect(recovery).toHaveBeenCalledTimes(2);
        expect(standard).toHaveBeenCalledTimes(2);
        expect(listDevices).toHaveBeenCalledOnce();
        expect(revokeDevice).toHaveBeenCalledOnce();
        expect(snapshot).not.toHaveBeenCalled();
        expect(register).not.toHaveBeenCalled();
    });

    it.each([
        ['blocked authority', new MobileApiError(403, 'MOBILE_ACCOUNT_ACCESS_RESTRICTED', 'Mobile account access is restricted')],
        ['malformed token', new MobileApiError(401, 'MOBILE_TOKEN_INVALID', 'Mobile access token is invalid or expired')],
        ['stale authorization', new MobileApiError(401, 'MOBILE_AUTHORIZATION_CHANGED', 'Authorization changed; sign in again')],
        ['expired session', new MobileApiError(401, 'MOBILE_DEVICE_NOT_AUTHORIZED', 'Mobile device session is not authorized')],
    ])('fails device recovery closed for %s before service or socket effects', async (_label, authError) => {
        vi.spyOn(mobileAuthService, 'authenticateDeviceRecovery').mockRejectedValue(authError);
        const listDevices = vi.spyOn(mobileAuthService, 'listDevices');
        const revokeDevice = vi.spyOn(mobileAuthService, 'revokeDevice');
        const disconnect = vi.spyOn(mobileRealtime, 'disconnectMobileDeviceSockets');
        const baseUrl = await startMountedMobileRouter();

        const list = await fetch(`${baseUrl}/devices`, { headers: authenticatedHeaders(2) });
        const revoke = await fetch(`${baseUrl}/devices/device-1`, {
            method: 'DELETE', headers: authenticatedHeaders(2),
        });

        expect(list.status).toBe(authError.statusCode);
        expect(revoke.status).toBe(authError.statusCode);
        expect(listDevices).not.toHaveBeenCalled();
        expect(revokeDevice).not.toHaveBeenCalled();
        expect(disconnect).not.toHaveBeenCalled();
    });

    it('uses real Express middleware to allow only the protocol-v1 drain and safety allowlist', async () => {
        const auth = mobileAuth('FULL', 1);
        const authenticate = vi.spyOn(mobileAuthService, 'authenticate').mockResolvedValue(auth);
        const authenticateRecovery = vi.spyOn(mobileAuthService, 'authenticateDeviceRecovery').mockResolvedValue(auth);
        const acceptBatch = vi.spyOn(mobileSyncService, 'acceptBatch').mockResolvedValue({} as never);
        const getBatch = vi.spyOn(mobileSyncService, 'getBatch').mockResolvedValue({} as never);
        const getChanges = vi.spyOn(mobileSyncService, 'getChanges').mockResolvedValue({} as never);
        const authorizeQr = vi.spyOn(mobileFieldOperationsService, 'authorizeQr').mockResolvedValue({} as never);
        const bootstrap = vi.spyOn(mobileAuthorizationService, 'bootstrap').mockResolvedValue({ leases: [] } as never);
        const revokeDevice = vi.spyOn(mobileAuthService, 'revokeDevice').mockResolvedValue({ revoked: true });
        const listDevices = vi.spyOn(mobileAuthService, 'listDevices').mockResolvedValue(safeDeviceListResponse());
        const baseUrl = await startMountedMobileRouter();
        const fixture = protocolMutationFixtures(1);
        const headers = authenticatedHeaders(1);

        const responses = await Promise.all([
            fetch(`${baseUrl}/sync/batches`, { method: 'POST', headers, body: JSON.stringify(syncBatchRequest(1)) }),
            fetch(`${baseUrl}/sync/batches/11111111-1111-4111-8111-111111111111`, { method: 'GET', headers }),
            fetch(`${baseUrl}/sync/changes`, {
                method: 'GET', headers: { ...headers, 'x-neryth-facility-id': fixture.facilityId },
            }),
            fetch(`${baseUrl}/field/qr/authorize`, { method: 'POST', headers, body: JSON.stringify(fixture.qr) }),
            fetch(`${baseUrl}/bootstrap`, { method: 'POST', headers, body: '{}' }),
            fetch(`${baseUrl}/auth/logout`, { method: 'POST', headers, body: '{}' }),
            fetch(`${baseUrl}/devices`, { method: 'GET', headers }),
            fetch(`${baseUrl}/devices/device-1`, { method: 'DELETE', headers }),
        ]);

        expect(responses.map(({ status }) => status)).toEqual([202, 200, 200, 200, 200, 200, 200, 200]);
        expect(acceptBatch).toHaveBeenCalledOnce();
        expect(getBatch).toHaveBeenCalledOnce();
        expect(getChanges).toHaveBeenCalledOnce();
        expect(authorizeQr).toHaveBeenCalledOnce();
        expect(bootstrap).toHaveBeenCalledWith(auth, expect.any(Object), 1, 1);
        expect(listDevices).toHaveBeenCalledWith(auth);
        expect(revokeDevice).toHaveBeenCalledTimes(2);
        expect(authenticate).toHaveBeenCalledTimes(6);
        expect(authenticateRecovery).toHaveBeenCalledTimes(2);
    });

    it('rejects every protocol-v1 current-only mutation before authentication or domain/provider work', async () => {
        const authenticate = vi.spyOn(mobileAuthService, 'authenticate').mockResolvedValue(mobileAuth());
        const serviceSpies = [
            vi.spyOn(mobileAuthService, 'registerCurrentDevice').mockResolvedValue({} as never),
            vi.spyOn(mobileAuthService, 'registerPushToken').mockResolvedValue({} as never),
            vi.spyOn(mobileAuthorizationService, 'issueLease').mockResolvedValue({} as never),
            vi.spyOn(mobileFieldOperationsService, 'createRequest').mockResolvedValue({} as never),
            vi.spyOn(mobileFieldOperationsService, 'commandWorkOrder').mockResolvedValue({} as never),
            vi.spyOn(mobileFieldOperationsService, 'recoverSyncOperation').mockResolvedValue({} as never),
            vi.spyOn(mobileAttachmentService, 'init').mockResolvedValue({} as never),
            vi.spyOn(mobileAttachmentService, 'complete').mockResolvedValue({} as never),
            vi.spyOn(mobileAttachmentService, 'cancel').mockResolvedValue({} as never),
            vi.spyOn(mobileDeletionService, 'create').mockResolvedValue(safeDeletionCreateResponse()),
        ];
        const baseUrl = await startMountedMobileRouter();
        const fixture = protocolMutationFixtures(1);
        const headers = authenticatedHeaders(1);
        const cases: Array<[string, string, unknown?]> = [
            ['POST', '/devices', { deviceId: fixture.deviceId, deviceName: 'Bridge iPad' }],
            ['PUT', `/devices/${fixture.deviceId}/push-token`, fixture.push],
            ['POST', '/offline-lease/refresh', { facilityId: fixture.facilityId }],
            ['POST', '/field/requests', fixture.request],
            ['POST', `/field/work-orders/${fixture.recordId}/commands`, fixture.command],
            ['POST', `/field/sync-operations/${fixture.operationId}/recovery`, fixture.recovery],
            ['POST', '/attachments/init', fixture.attachment],
            ['POST', `/attachments/${fixture.operationId}/complete`, {
                attachmentId: fixture.operationId, uploadId: 'upload-1', parts: [{ partNumber: 1, etag: 'etag-1' }],
            }],
            ['DELETE', `/attachments/${fixture.operationId}`],
            ['POST', '/privacy/deletion-requests', fixture.deletion],
        ];

        for (const [method, path, body] of cases) {
            const result = await fetch(`${baseUrl}${path}`, {
                method,
                headers,
                ...(body === undefined ? {} : { body: JSON.stringify(body) }),
            });
            expect(result.status, `${method} ${path}`).toBe(426);
            await expect(result.json()).resolves.toMatchObject({
                error: { code: 'MOBILE_PROTOCOL_UPGRADE_REQUIRED' },
            });
        }
        expect(authenticate).not.toHaveBeenCalled();
        for (const serviceSpy of serviceSpies) expect(serviceSpy).not.toHaveBeenCalled();
    });

    it('keeps every current-only mutation reachable with protocol v2 in real Express order', async () => {
        const authenticate = vi.spyOn(mobileAuthService, 'authenticate').mockResolvedValue(mobileAuth());
        const serviceSpies = [
            vi.spyOn(mobileAuthService, 'registerCurrentDevice').mockResolvedValue({} as never),
            vi.spyOn(mobileAuthService, 'registerPushToken').mockResolvedValue({} as never),
            vi.spyOn(mobileAuthorizationService, 'issueLease').mockResolvedValue({} as never),
            vi.spyOn(mobileFieldOperationsService, 'createRequest').mockResolvedValue({} as never),
            vi.spyOn(mobileFieldOperationsService, 'commandWorkOrder').mockResolvedValue({} as never),
            vi.spyOn(mobileFieldOperationsService, 'recoverSyncOperation').mockResolvedValue({} as never),
            vi.spyOn(mobileSyncService, 'acceptBatch').mockResolvedValue({} as never),
            vi.spyOn(mobileAttachmentService, 'init').mockResolvedValue({} as never),
            vi.spyOn(mobileAttachmentService, 'complete').mockResolvedValue({} as never),
            vi.spyOn(mobileAttachmentService, 'cancel').mockResolvedValue({} as never),
            vi.spyOn(mobileDeletionService, 'create').mockResolvedValue(safeDeletionCreateResponse()),
        ];
        const baseUrl = await startMountedMobileRouter();
        const fixture = protocolMutationFixtures(2);
        const headers = authenticatedHeaders(2);
        const cases: Array<[string, string, unknown?]> = [
            ['POST', '/devices', { deviceId: fixture.deviceId, deviceName: 'Bridge iPad' }],
            ['PUT', `/devices/${fixture.deviceId}/push-token`, fixture.push],
            ['POST', '/offline-lease/refresh', { facilityId: fixture.facilityId }],
            ['POST', '/field/requests', fixture.request],
            ['POST', `/field/work-orders/${fixture.recordId}/commands`, fixture.command],
            ['POST', `/field/sync-operations/${fixture.operationId}/recovery`, fixture.recovery],
            ['POST', '/sync/batches', syncBatchRequest(2)],
            ['POST', '/attachments/init', fixture.attachment],
            ['POST', `/attachments/${fixture.operationId}/complete`, {
                attachmentId: fixture.operationId, uploadId: 'upload-1', parts: [{ partNumber: 1, etag: 'etag-1' }],
            }],
            ['DELETE', `/attachments/${fixture.operationId}`],
            ['POST', '/privacy/deletion-requests', fixture.deletion],
        ];

        for (const [method, path, body] of cases) {
            const result = await fetch(`${baseUrl}${path}`, {
                method,
                headers,
                ...(body === undefined ? {} : { body: JSON.stringify(body) }),
            });
            expect(result.status, `${method} ${path}`).toBeLessThan(300);
        }
        expect(authenticate).toHaveBeenCalledTimes(cases.length);
        for (const serviceSpy of serviceSpies) expect(serviceSpy).toHaveBeenCalledOnce();
    });

    it('rejects every guarded domain mutation for read-only accounts before domain or provider work', async () => {
        const authenticate = vi.spyOn(mobileAuthService, 'authenticate').mockResolvedValue(mobileAuth('READ_ONLY'));
        const serviceSpies = [
            vi.spyOn(mobileAuthService, 'registerCurrentDevice').mockResolvedValue({} as never),
            vi.spyOn(mobileAuthService, 'registerPushToken').mockResolvedValue({} as never),
            vi.spyOn(mobileAuthorizationService, 'issueLease').mockResolvedValue({} as never),
            vi.spyOn(mobileFieldOperationsService, 'createRequest').mockResolvedValue({} as never),
            vi.spyOn(mobileFieldOperationsService, 'commandWorkOrder').mockResolvedValue({} as never),
            vi.spyOn(mobileFieldOperationsService, 'recoverSyncOperation').mockResolvedValue({} as never),
            vi.spyOn(mobileSyncService, 'acceptBatch').mockResolvedValue({} as never),
            vi.spyOn(mobileAttachmentService, 'init').mockResolvedValue({} as never),
            vi.spyOn(mobileAttachmentService, 'complete').mockResolvedValue({} as never),
            vi.spyOn(mobileAttachmentService, 'cancel').mockResolvedValue({} as never),
        ];
        const baseUrl = await startMountedMobileRouter();
        const fixture = protocolMutationFixtures(2);
        const headers = authenticatedHeaders(2);
        const cases: Array<[string, string, unknown?]> = [
            ['POST', '/devices', {}],
            ['PUT', `/devices/${fixture.deviceId}/push-token`, {}],
            ['POST', '/offline-lease/refresh', {}],
            ['POST', '/field/requests', {}],
            ['POST', `/field/work-orders/${fixture.recordId}/commands`, {}],
            ['POST', `/field/sync-operations/${fixture.operationId}/recovery`, {}],
            ['POST', '/ai/chat', {}],
            ['POST', '/sync/batches', {}],
            ['POST', '/attachments/init', {}],
            ['POST', `/attachments/${fixture.operationId}/complete`, {}],
            ['DELETE', `/attachments/${fixture.operationId}`],
        ];

        for (const [method, routePath, body] of cases) {
            const result = await fetch(`${baseUrl}${routePath}`, {
                method,
                headers,
                ...(body === undefined ? {} : { body: JSON.stringify(body) }),
            });
            expect(result.status, `${method} ${routePath}`).toBe(403);
            await expect(result.json()).resolves.toEqual({
                error: {
                    code: 'MOBILE_ACCOUNT_READ_ONLY',
                    message: 'Mobile account is read-only; changes are unavailable',
                },
            });
        }
        expect(authenticate).toHaveBeenCalledTimes(cases.length);
        for (const serviceSpy of serviceSpies) expect(serviceSpy).not.toHaveBeenCalled();
    });

    it('fails guarded routes closed for blocked or missing account policy', async () => {
        const authenticate = vi.spyOn(mobileAuthService, 'authenticate')
            .mockResolvedValueOnce(mobileAuth('BLOCKED'))
            .mockResolvedValueOnce({ ...mobileAuth(), accountAccess: undefined } as unknown as MobileAuthContext);
        const register = vi.spyOn(mobileAuthService, 'registerCurrentDevice').mockResolvedValue({} as never);
        const baseUrl = await startMountedMobileRouter();

        for (const expectedCall of [1, 2]) {
            const result = await fetch(`${baseUrl}/devices`, {
                method: 'POST', headers: authenticatedHeaders(2), body: '{}',
            });
            expect(result.status).toBe(403);
            await expect(result.json()).resolves.toEqual({
                error: {
                    code: 'MOBILE_ACCOUNT_ACCESS_RESTRICTED',
                    message: 'Mobile account access is restricted',
                },
            });
            expect(authenticate).toHaveBeenCalledTimes(expectedCall);
        }
        expect(register).not.toHaveBeenCalled();
    });

    it('keeps read-only-safe reads, authorization and self-service routes reachable', async () => {
        const auth = mobileAuth('READ_ONLY');
        vi.spyOn(mobileAuthService, 'authenticate').mockResolvedValue(auth);
        vi.spyOn(mobileAuthService, 'authenticateDeviceRecovery').mockResolvedValue(auth);
        const serviceSpies = [
            vi.spyOn(mobileAuthService, 'revokeDevice').mockResolvedValue({ revoked: true }),
            vi.spyOn(mobileAuthorizationService, 'getSnapshot').mockResolvedValue({} as never),
            vi.spyOn(mobileAuthorizationService, 'bootstrap').mockResolvedValue({ leases: [] } as never),
            vi.spyOn(mobileFieldOperationsService, 'authorizeQr').mockResolvedValue({} as never),
            vi.spyOn(mobileFieldOperationsService, 'authorizeDeepLink').mockResolvedValue({} as never),
            vi.spyOn(mobileDeletionService, 'create').mockResolvedValue(safeDeletionCreateResponse()),
        ];
        const readSpies = [
            vi.spyOn(mobileAuthService, 'listDevices').mockResolvedValue(safeDeviceListResponse()),
            vi.spyOn(mobileFieldOperationsService, 'listRequests').mockResolvedValue({} as never),
            vi.spyOn(mobileFieldOperationsService, 'getRequest').mockResolvedValue({} as never),
            vi.spyOn(mobileSyncService, 'getMyWork').mockResolvedValue({} as never),
            vi.spyOn(mobileFieldOperationsService, 'searchAssets').mockResolvedValue({} as never),
            vi.spyOn(mobileFieldOperationsService, 'getAsset').mockResolvedValue({} as never),
            vi.spyOn(mobileFieldOperationsService, 'getWorkOrder').mockResolvedValue({} as never),
            vi.spyOn(mobileFieldOperationsService, 'getInbox').mockResolvedValue({} as never),
            vi.spyOn(mobileFieldOperationsService, 'getOperationalProjection').mockResolvedValue({} as never),
            vi.spyOn(mobileSyncService, 'getBatch').mockResolvedValue({} as never),
            vi.spyOn(mobileSyncService, 'getChanges').mockResolvedValue({} as never),
            vi.spyOn(mobileDeletionService, 'current').mockResolvedValue(null),
        ];
        const baseUrl = await startMountedMobileRouter();
        const fixture = protocolMutationFixtures(2);
        const headers = authenticatedHeaders(2);
        const cases: Array<[string, string, unknown?]> = [
            ['POST', '/auth/logout', {}],
            ['DELETE', '/devices/device-1'],
            ['GET', '/me'],
            ['GET', '/devices'],
            ['POST', '/bootstrap', {}],
            ['POST', '/field/qr/authorize', fixture.qr],
            ['POST', '/deep-links/authorize', fixture.deepLink],
            ['POST', '/privacy/deletion-requests', fixture.deletion],
            ['GET', `/field/requests?facilityId=${fixture.facilityId}`],
            ['GET', `/field/requests/${fixture.recordId}?facilityId=${fixture.facilityId}`],
            ['GET', `/field/my-work?facilityId=${fixture.facilityId}`],
            ['GET', `/field/assets?facilityId=${fixture.facilityId}`],
            ['GET', `/field/assets/${fixture.recordId}?facilityId=${fixture.facilityId}`],
            ['GET', `/field/work-orders/${fixture.recordId}?facilityId=${fixture.facilityId}`],
            ['GET', `/field/inbox?facilityId=${fixture.facilityId}`],
            ['GET', `/field/operations?facilityId=${fixture.facilityId}`],
            ['GET', '/sync/batches/11111111-1111-4111-8111-111111111111'],
            ['GET', '/sync/changes'],
            ['GET', '/privacy/deletion-requests/current'],
        ];

        for (const [method, routePath, body] of cases) {
            const result = await fetch(`${baseUrl}${routePath}`, {
                method,
                headers: routePath === '/sync/changes'
                    ? { ...headers, 'x-neryth-facility-id': fixture.facilityId }
                    : headers,
                ...(body === undefined ? {} : { body: JSON.stringify(body) }),
            });
            expect(result.status, `${method} ${routePath}`).toBeLessThan(300);
        }
        expect(serviceSpies[0]).toHaveBeenCalledTimes(2);
        for (const serviceSpy of serviceSpies.slice(1)) expect(serviceSpy).toHaveBeenCalledOnce();
        for (const readSpy of readSpies) expect(readSpy).toHaveBeenCalledOnce();
    });

    it('rejects a v2 read-only session before it can downgrade into the protocol-v1 drain', async () => {
        const authenticate = vi.spyOn(mobileAuthService, 'authenticate').mockResolvedValue(mobileAuth('READ_ONLY'));
        const acceptBatch = vi.spyOn(mobileSyncService, 'acceptBatch').mockResolvedValue({} as never);
        const registerDevice = vi.spyOn(mobileAuthService, 'registerCurrentDevice').mockResolvedValue({} as never);
        const baseUrl = await startMountedMobileRouter();
        const headers = authenticatedHeaders(1);

        const drainResult = await fetch(`${baseUrl}/sync/batches`, {
            method: 'POST', headers, body: JSON.stringify(syncBatchRequest(1)),
        });
        expect(drainResult.status).toBe(426);
        await expect(drainResult.json()).resolves.toEqual({
            error: {
                code: 'MOBILE_CONTRACT_UNSUPPORTED',
                message: 'Mobile contract does not match the authenticated session',
            },
        });
        expect(authenticate).toHaveBeenCalledOnce();
        expect(acceptBatch).not.toHaveBeenCalled();

        const currentOnlyResult = await fetch(`${baseUrl}/devices`, {
            method: 'POST', headers, body: '{}',
        });
        expect(currentOnlyResult.status).toBe(426);
        await expect(currentOnlyResult.json()).resolves.toMatchObject({
            error: { code: 'MOBILE_PROTOCOL_UPGRADE_REQUIRED' },
        });
        expect(authenticate).toHaveBeenCalledOnce();
        expect(registerDevice).not.toHaveBeenCalled();
    });

    it('binds every protocol-bearing request body to its header before service work over real HTTP', async () => {
        vi.spyOn(mobileAuthService, 'authenticate').mockResolvedValue(mobileAuth());
        const serviceSpies = [
            vi.spyOn(mobileAuthService, 'registerPushToken').mockResolvedValue({} as never),
            vi.spyOn(mobileFieldOperationsService, 'createRequest').mockResolvedValue({} as never),
            vi.spyOn(mobileFieldOperationsService, 'authorizeQr').mockResolvedValue({} as never),
            vi.spyOn(mobileFieldOperationsService, 'commandWorkOrder').mockResolvedValue({} as never),
            vi.spyOn(mobileFieldOperationsService, 'recoverSyncOperation').mockResolvedValue({} as never),
            vi.spyOn(mobileFieldOperationsService, 'authorizeDeepLink').mockResolvedValue({} as never),
            vi.spyOn(mobileSyncService, 'acceptBatch').mockResolvedValue({} as never),
            vi.spyOn(mobileAttachmentService, 'init').mockResolvedValue({} as never),
            vi.spyOn(mobileDeletionService, 'create').mockResolvedValue(safeDeletionCreateResponse()),
        ];
        const baseUrl = await startMountedMobileRouter();
        const fixture = protocolMutationFixtures(1);
        const headers = authenticatedHeaders(2);
        const cases: Array<[string, unknown]> = [
            [`/devices/${fixture.deviceId}/push-token`, fixture.push],
            ['/field/requests', fixture.request],
            ['/field/qr/authorize', fixture.qr],
            [`/field/work-orders/${fixture.recordId}/commands`, fixture.command],
            [`/field/sync-operations/${fixture.operationId}/recovery`, fixture.recovery],
            ['/deep-links/authorize', fixture.deepLink],
            ['/sync/batches', syncBatchRequest(1)],
            ['/attachments/init', fixture.attachment],
            ['/privacy/deletion-requests', fixture.deletion],
        ];

        for (const [path, body] of cases) {
            const result = await fetch(`${baseUrl}${path}`, {
                method: path.includes('/push-token') ? 'PUT' : 'POST',
                headers,
                body: JSON.stringify(body),
            });
            expect(result.status, path).toBe(426);
            await expect(result.json()).resolves.toMatchObject({ error: { code: 'MOBILE_PROTOCOL_UNSUPPORTED' } });
        }
        for (const serviceSpy of serviceSpies) expect(serviceSpy).not.toHaveBeenCalled();
    });

    it('adapts the facility-scoped My Work snapshot and opaque cursor to the existing durable change service', async () => {
        const auth = mobileAuth();
        const getMyWork = vi.spyOn(mobileSyncService, 'getMyWork').mockResolvedValue({
            protocolVersion: 2,
            schemaVersion: 1,
            cursor: 'opaque-cursor',
            nextCursor: 'opaque-next',
            changes: [],
        } as Awaited<ReturnType<typeof mobileSyncService.getMyWork>>);
        const res = response();
        await getHandler('get', '/field/my-work')({
            headers: { 'x-neryth-mobile-protocol-version': '2' },
            query: {
                facilityId: '00000000-0000-4000-8000-000000000005',
                cursor: 'opaque-cursor',
                limit: '50',
            },
            mobileAuth: auth,
        }, res);

        expect(res.statusCode).toBe(200);
        expect(getMyWork).toHaveBeenCalledWith(
            auth,
            '00000000-0000-4000-8000-000000000005',
            { cursor: 'opaque-cursor', limit: 50 },
            2,
        );
    });

    it('returns canonical capability denial on direct operational HTTP access', async () => {
        const denied = vi.spyOn(mobileFieldOperationsService, 'getOperationalProjection').mockRejectedValue(
            new MobileApiError(403, 'MOBILE_CAPABILITY_FORBIDDEN', 'This field operation is not enabled for the current role and facility'),
        );
        const res = response();
        const auth = mobileAuth();
        await getHandler('get', '/field/operations')({
            headers: { 'x-neryth-mobile-protocol-version': '2' },
            query: { facilityId: '00000000-0000-4000-8000-000000000005', limit: '20' },
            mobileAuth: auth,
        }, res);

        expect(denied).toHaveBeenCalledWith(auth, {
            facilityId: '00000000-0000-4000-8000-000000000005',
            limit: 20,
        });
        expect(res.statusCode).toBe(403);
        expect(res.body).toEqual({
            error: {
                code: 'MOBILE_CAPABILITY_FORBIDDEN',
                message: 'This field operation is not enabled for the current role and facility',
            },
        });
    });

    it('strictly validates recovery route identity and preserves canonical service errors', async () => {
        const operationId = '77777777-7777-4777-8777-777777777777';
        const auth = mobileAuth();
        const recover = vi.spyOn(mobileFieldOperationsService, 'recoverSyncOperation')
            .mockRejectedValue(new MobileApiError(409, 'MOBILE_RECOVERY_STALE', 'Sync operation state changed'));
        const res = response();
        await getHandler('post', '/field/sync-operations/:operationId/recovery')({
            headers: { 'x-neryth-mobile-protocol-version': '2' },
            params: { operationId },
            body: {
                protocolVersion: 2,
                schemaVersion: 1,
                facilityId: '00000000-0000-4000-8000-000000000005',
                operationId,
                action: 'RETRY',
                expectedState: 'RETRYABLE',
                expectedBaseVersion: '7',
                idempotencyKey: 'recovery-route-0001',
            },
            mobileAuth: auth,
        }, res);

        expect(recover).toHaveBeenCalledOnce();
        expect(res.statusCode).toBe(409);
        expect(errorCode(res)).toBe('MOBILE_RECOVERY_STALE');

        const mismatch = response();
        await getHandler('post', '/field/sync-operations/:operationId/recovery')({
            headers: { 'x-neryth-mobile-protocol-version': '2' },
            params: { operationId },
            body: {
                protocolVersion: 2,
                schemaVersion: 1,
                facilityId: '00000000-0000-4000-8000-000000000005',
                operationId: '88888888-8888-4888-8888-888888888888',
                action: 'RETRY',
                expectedState: 'RETRYABLE',
                expectedBaseVersion: '7',
                idempotencyKey: 'recovery-route-0002',
            },
            mobileAuth: auth,
        }, mismatch);
        expect(mismatch.statusCode).toBe(400);
        expect(errorCode(mismatch)).toBe('MOBILE_RECOVERY_COMMAND_INVALID');
        expect(recover).toHaveBeenCalledTimes(1);
    });

    it('validates submit protocol headers and rejects header/body ambiguity before the sync service', async () => {
        const auth = mobileAuth();
        const acceptBatch = vi.spyOn(mobileSyncService, 'acceptBatch').mockResolvedValue({ status: 'ACCEPTED' } as Awaited<ReturnType<typeof mobileSyncService.acceptBatch>>);
        const handler = getHandler('post', '/sync/batches');

        for (const version of [1, 2] as const) {
            const res = response();
            await handler({
                headers: { 'x-neryth-mobile-protocol-version': String(version) },
                body: syncBatchRequest(version),
                mobileAuth: auth,
            }, res);
            expect(res.statusCode).toBe(202);
            expect(acceptBatch).toHaveBeenLastCalledWith(auth, expect.objectContaining({ protocolVersion: version }), expect.any(Object));
        }

        for (const header of ['3', '1.0', ' 1']) {
            const res = response();
            await handler({
                headers: { 'x-neryth-mobile-protocol-version': header },
                body: syncBatchRequest(2),
                mobileAuth: auth,
            }, res);
            expect(res.statusCode).toBe(426);
            expect(errorCode(res)).toBe('MOBILE_PROTOCOL_UNSUPPORTED');
        }

        const mismatch = response();
        await handler({
            headers: { 'x-neryth-mobile-protocol-version': '1' },
            body: syncBatchRequest(2),
            mobileAuth: auth,
        }, mismatch);
        expect(mismatch.statusCode).toBe(426);
        expect(errorCode(mismatch)).toBe('MOBILE_PROTOCOL_UNSUPPORTED');
        expect(acceptBatch).toHaveBeenCalledTimes(2);
    });

    it('requires an exact protocol-v2 attachment header/body match before durable or provider work', async () => {
        const auth = mobileAuth();
        const init = vi.spyOn(mobileAttachmentService, 'init').mockResolvedValue({ initializationStatus: 'READY' } as Awaited<ReturnType<typeof mobileAttachmentService.init>>);
        const handler = getHandler('post', '/attachments/init');

        const accepted = response();
        await handler({
            headers: { 'x-neryth-mobile-protocol-version': '2' },
            body: attachmentInitRequest(2),
            mobileAuth: auth,
        }, accepted);
        expect(accepted.statusCode).toBe(201);
        expect(init).toHaveBeenCalledTimes(1);

        for (const { header, body, code } of [
            { header: undefined, body: attachmentInitRequest(2), code: 'MOBILE_PROTOCOL_UNSUPPORTED' },
            { header: 'invalid', body: attachmentInitRequest(2), code: 'MOBILE_PROTOCOL_UNSUPPORTED' },
            { header: '1', body: attachmentInitRequest(1), code: 'MOBILE_PROTOCOL_UPGRADE_REQUIRED' },
            { header: '3', body: attachmentInitRequest(2), code: 'MOBILE_PROTOCOL_UNSUPPORTED' },
            { header: '2', body: attachmentInitRequest(1), code: 'MOBILE_PROTOCOL_UNSUPPORTED' },
            { header: '2', body: attachmentInitRequest(3), code: 'MOBILE_PROTOCOL_UNSUPPORTED' },
            { header: ['2'], body: attachmentInitRequest(2), code: 'MOBILE_PROTOCOL_UNSUPPORTED' },
        ]) {
            const res = response();
            await handler({
                headers: header === undefined ? {} : { 'x-neryth-mobile-protocol-version': header },
                body,
                mobileAuth: auth,
            }, res);
            expect(res.statusCode).toBe(426);
            expect(errorCode(res)).toBe(code);
        }
        expect(init).toHaveBeenCalledTimes(1);
    });

    it('rejects protocol-v1 attachment completion and cancellation before provider or durable work', async () => {
        const attachmentId = '77777777-7777-4777-8777-777777777777';
        const auth = mobileAuth();
        const complete = vi.spyOn(mobileAttachmentService, 'complete')
            .mockResolvedValue({} as Awaited<ReturnType<typeof mobileAttachmentService.complete>>);
        const cancel = vi.spyOn(mobileAttachmentService, 'cancel')
            .mockResolvedValue({} as Awaited<ReturnType<typeof mobileAttachmentService.cancel>>);

        const completeResponse = response();
        await getHandler('post', '/attachments/:attachmentId/complete')({
            headers: { 'x-neryth-mobile-protocol-version': '1' },
            params: { attachmentId },
            body: { attachmentId, uploadId: 'upload-1', parts: [{ partNumber: 1, etag: 'etag-1' }] },
            mobileAuth: auth,
        }, completeResponse);
        expect(completeResponse.statusCode).toBe(426);
        expect(errorCode(completeResponse)).toBe('MOBILE_PROTOCOL_UPGRADE_REQUIRED');

        const cancelResponse = response();
        await getHandler('delete', '/attachments/:attachmentId')({
            headers: { 'x-neryth-mobile-protocol-version': '1' },
            params: { attachmentId },
            mobileAuth: auth,
        }, cancelResponse);
        expect(cancelResponse.statusCode).toBe(426);
        expect(errorCode(cancelResponse)).toBe('MOBILE_PROTOCOL_UPGRADE_REQUIRED');
        expect(complete).not.toHaveBeenCalled();
        expect(cancel).not.toHaveBeenCalled();

        const completeV2 = response();
        await getHandler('post', '/attachments/:attachmentId/complete')({
            headers: { 'x-neryth-mobile-protocol-version': '2' },
            params: { attachmentId },
            body: { attachmentId, uploadId: 'upload-1', parts: [{ partNumber: 1, etag: 'etag-1' }] },
            mobileAuth: auth,
        }, completeV2);
        expect(completeV2.statusCode).toBe(200);

        const cancelV2 = response();
        await getHandler('delete', '/attachments/:attachmentId')({
            headers: { 'x-neryth-mobile-protocol-version': '2' },
            params: { attachmentId },
            mobileAuth: auth,
        }, cancelV2);
        expect(cancelV2.statusCode).toBe(200);
        expect(complete).toHaveBeenCalledTimes(1);
        expect(cancel).toHaveBeenCalledTimes(1);
    });

    it('strictly validates poll protocol headers and passes the expected version to the ownership-scoped service read', async () => {
        const auth = mobileAuth();
        const getBatch = vi.spyOn(mobileSyncService, 'getBatch').mockResolvedValue({ status: 'ACCEPTED' } as Awaited<ReturnType<typeof mobileSyncService.getBatch>>);
        const handler = getHandler('get', '/sync/batches/:batchId');
        const batchId = '11111111-1111-4111-8111-111111111111';

        for (const version of [1, 2] as const) {
            const res = response();
            await handler({
                headers: { 'x-neryth-mobile-protocol-version': String(version) },
                params: { batchId },
                mobileAuth: auth,
            }, res);
            expect(res.statusCode).toBe(200);
            expect(getBatch).toHaveBeenLastCalledWith(auth, batchId, version);
        }

        for (const header of ['3', '1.0', ' 1']) {
            const res = response();
            await handler({
                headers: { 'x-neryth-mobile-protocol-version': header },
                params: { batchId },
                mobileAuth: auth,
            }, res);
            expect(res.statusCode).toBe(426);
            expect(errorCode(res)).toBe('MOBILE_PROTOCOL_UNSUPPORTED');
        }
        expect(getBatch).toHaveBeenCalledTimes(2);
    });

    it('enforces the dedicated limiter with a canonical error shape', async () => {
        for (const max of [5, 12]) {
            const app = express();
            app.set('trust proxy', 1);
            app.post('/login', createMobilePublicLimiter(max), (_req, res) => res.json({ ok: true }));
            const server = app.listen(0);
            servers.push(server);
            await new Promise<void>((resolve) => server.once('listening', resolve));
            const address = server.address();
            if (!address || typeof address === 'string') throw new Error('test server failed');
            const url = `http://127.0.0.1:${address.port}/login`;

            for (let attempt = 0; attempt < max; attempt += 1) {
                expect((await fetch(url, { method: 'POST' })).status).toBe(200);
            }
            const limited = await fetch(url, { method: 'POST' });
            expect(limited.status).toBe(429);
            expect(await limited.json()).toEqual({
                error: {
                    code: 'MOBILE_AUTH_RATE_LIMITED',
                    message: 'Mobile authentication is temporarily unavailable',
                },
            });
        }
    });

    it('counts only failed mobile logins so shared egress IPs are not locked out by successful sign-ins', async () => {
        const app = express();
        app.set('trust proxy', 1);
        // 401 on a wrong password, 200 otherwise, mirroring the login route's status codes.
        app.post('/login', mobileLoginLimiter, (req, res) => {
            res.status(req.header('x-test-outcome') === 'fail' ? 401 : 200).json({});
        });
        const server = app.listen(0);
        servers.push(server);
        await new Promise<void>((resolve) => server.once('listening', resolve));
        const address = server.address();
        if (!address || typeof address === 'string') throw new Error('test server failed');
        const url = `http://127.0.0.1:${address.port}/login`;
        const post = (outcome: 'ok' | 'fail') => fetch(url, { method: 'POST', headers: { 'x-test-outcome': outcome } });
        const { loginMax } = mobileLoginLimiterPolicy;

        for (let attempt = 0; attempt < loginMax * 3; attempt += 1) expect((await post('ok')).status).toBe(200);
        for (let attempt = 0; attempt < loginMax; attempt += 1) expect((await post('fail')).status).toBe(401);
        expect((await post('fail')).status).toBe(429);
        expect((await post('ok')).status).toBe(429);
    });
});
