import { NextFunction, Request, Response, Router } from 'express';
import rateLimit from 'express-rate-limit';
import { createRateLimitStore } from '../middleware/redisRateLimitStore';
import {
    MOBILE_CURRENT_CONTRACT_VERSION,
    MOBILE_MINIMUM_CONTRACT_VERSION,
    MobileAttachmentCompleteRequestSchema,
    MobileAttachmentInitRequestSchema,
    MobileDeletionRequestCreateSchema,
    MobileDeletionRequestCreateResponseSchema,
    MobileDeletionRequestCurrentResponseSchema,
    MobileDeletionRequestQuerySchema,
    MobileAssetSearchQuerySchema,
    MobileContextualQrRequestSchema,
    MobileDeepLinkAuthorizationRequestSchema,
    MobileDeviceListResponseSchema,
    MobileDeviceRevocationResponseSchema,
    MobileFieldListQuerySchema,
    MobileFieldRequestCreateSchema,
    MobileInboxQuerySchema,
    MobileLoginResponseSchema,
    MobileLoginV2ResponseSchema,
    MobilePrivacyLoginResponseSchema,
    MobileRefreshResponseSchema,
    MobileRefreshV2ResponseSchema,
    MobileMyWorkQuerySchema,
    MobilePushRegistrationSchema,
    MobileSyncBatchRequestSchema,
    MobileSyncBatchStatusRequestSchema,
    MobileSyncChangesRequestSchema,
    MobileSyncRecoveryCommandSchema,
    MobileWorkOrderCommandSchema,
} from '@neryth/shared/mobile';
import {
    authenticateMobile,
    authenticateMobileDeviceRecovery,
    getMobileBearerToken,
    mobileErrorBody,
    requireMobileDomainWrite,
} from '../middleware/mobileAuth';
import { mobileAuthService, MobileApiError } from '../services/mobileAuthService';
import { mobileAuthorizationService } from '../services/mobileAuthorizationService';
import { MOBILE_CHALLENGE_TOKEN_MAX_LENGTH } from '../services/mobileTokenService';
import logger from '../config/logger';
import { mobileSyncService } from '../services/mobileSyncService';
import { mobileAttachmentService } from '../services/mobileAttachmentService';
import { mobileDeletionService } from '../services/mobileDeletionService';
import { mobileFieldOperationsService } from '../services/mobileFieldOperationsService';
import {
    createDisposableMobileE2eAttestation,
    mobileAuthLimiterPolicy as resolveMobileAuthLimiterPolicy,
} from '../services/mobileAttachmentRuntime';
import { invalidateUserCache } from '../middleware/auth';
import { chat } from '../services/ai/chatService';
import { ForbiddenError } from '../utils/errors';
import { SYSTEM_KB_LANGUAGES } from '../services/ai/systemKbIngestionService';
import { getTenantPrisma } from '../config/tenantPrisma';
import { resolveMobileFieldFacility } from '../services/mobileFieldAccessService';
import { requireRole } from '../middleware/requireRole';
import { requireAIRuntimeEnabled } from '../middleware/aiRuntimeAvailability';
import { aiRateLimitBurst, aiRateLimitDaily } from '../middleware/aiRateLimits';
import { disconnectPersonnelSockets } from '../socket/socketServer';
import { disconnectMobileDeviceSockets } from '../socket/mobileRealtime';
import {
    MOBILE_CURRENT_PROTOCOL_VERSION,
    assertCurrentMobileProtocol,
    assertMatchingMobileProtocol,
    assertSupportedMobileProtocol,
    mobileProtocolPolicy,
} from '../services/mobileSyncProtocol';

const router = Router();

type MobileRouteProtocolPolicy = 'SUPPORTED' | 'CURRENT_ONLY';

const DRAIN_ONLY_ROUTE_ALLOWLIST: ReadonlyArray<{ method: string; path: RegExp }> = [
    { method: 'POST', path: /^\/auth\/(?:workspace|challenge|login|refresh|logout)$/ },
    { method: 'GET', path: /^\/me$/ },
    { method: 'GET', path: /^\/devices$/ },
    { method: 'DELETE', path: /^\/devices\/[^/]+$/ },
    { method: 'POST', path: /^\/bootstrap$/ },
    { method: 'GET', path: /^\/field\/requests(?:\/[^/]+)?$/ },
    { method: 'GET', path: /^\/field\/my-work$/ },
    { method: 'GET', path: /^\/field\/assets(?:\/[^/]+)?$/ },
    { method: 'POST', path: /^\/field\/qr\/authorize$/ },
    { method: 'GET', path: /^\/field\/work-orders\/[^/]+$/ },
    { method: 'GET', path: /^\/field\/(?:inbox|operations)$/ },
    { method: 'POST', path: /^\/deep-links\/authorize$/ },
    { method: 'POST', path: /^\/sync\/batches$/ },
    { method: 'GET', path: /^\/sync\/batches\/[^/]+$/ },
    { method: 'GET', path: /^\/sync\/changes$/ },
    { method: 'GET', path: /^\/privacy\/deletion-requests\/current$/ },
];

export function mobileRouteProtocolPolicy(method: string, requestPath: string): MobileRouteProtocolPolicy {
    const normalizedMethod = method.toUpperCase();
    return DRAIN_ONLY_ROUTE_ALLOWLIST.some((routePolicy) => (
        routePolicy.method === normalizedMethod && routePolicy.path.test(requestPath)
    )) ? 'SUPPORTED' : 'CURRENT_ONLY';
}

function requestContext(req: Request) {
    return { ipAddress: req.ip || req.socket?.remoteAddress || 'unknown', userAgent: req.headers['user-agent'] || '', requestId: req.requestId };
}

function exactObject(value: unknown, keys: readonly string[]): Record<string, unknown> {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new MobileApiError(400, 'MOBILE_AUTH_REQUEST_INVALID', 'Request body must be an object');
    const record = value as Record<string, unknown>;
    if (Object.keys(record).some((key) => !keys.includes(key))) throw new MobileApiError(400, 'MOBILE_AUTH_REQUEST_INVALID', 'Request contains unknown fields');
    return record;
}

function requiredString(record: Record<string, unknown>, key: string, max = 4_096): string {
    const value = record[key];
    if (typeof value !== 'string' || value.trim().length === 0 || value.length > max) throw new MobileApiError(400, 'MOBILE_AUTH_REQUEST_INVALID', `${key} is invalid`);
    return value.trim();
}

function requiredUuid(value: unknown, code: string, message: string): string {
    if (typeof value !== 'string'
        || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)) {
        throw new MobileApiError(400, code, message);
    }
    return value;
}

function requestedMobileProtocolVersion(req: Request): number {
    const header = req.headers['x-neryth-mobile-protocol-version'];
    if (header === undefined) assertSupportedMobileProtocol(Number.NaN);
    if (typeof header !== 'string' || !/^[1-9][0-9]*$/.test(header)) assertSupportedMobileProtocol(Number.NaN);
    const version = Number(header);
    assertSupportedMobileProtocol(version);
    return version;
}

export function requestedMobileContractVersion(req: Request): 1 | 2 {
    const header = req.headers['x-neryth-mobile-contract-version'];
    if (header === undefined) return MOBILE_MINIMUM_CONTRACT_VERSION;
    const rawValues: string[] = [];
    const rawHeaders = req.rawHeaders ?? [];
    for (let index = 0; index < rawHeaders.length; index += 2) {
        if (rawHeaders[index]?.toLowerCase() === 'x-neryth-mobile-contract-version') {
            rawValues.push(rawHeaders[index + 1] ?? '');
        }
    }
    if (typeof header !== 'string'
        || rawValues.length > 1
        || (rawValues.length === 1 && rawValues[0] !== header)
        || (header !== String(MOBILE_MINIMUM_CONTRACT_VERSION)
            && header !== String(MOBILE_CURRENT_CONTRACT_VERSION))) {
        throw new MobileApiError(
            426,
            'MOBILE_CONTRACT_UNSUPPORTED',
            `Mobile contract is unsupported; use version ${MOBILE_MINIMUM_CONTRACT_VERSION} or ${MOBILE_CURRENT_CONTRACT_VERSION}`,
        );
    }
    return Number(header) as 1 | 2;
}

function requiredAttachmentProtocolVersion(req: Request): number {
    if (req.headers['x-neryth-mobile-protocol-version'] === undefined) {
        assertSupportedMobileProtocol(Number.NaN);
    }
    const version = requestedMobileProtocolVersion(req);
    if (mobileProtocolPolicy(version) !== 'CURRENT') {
        throw new MobileApiError(
            426,
            'MOBILE_PROTOCOL_UPGRADE_REQUIRED',
            `Mobile attachments require protocol version ${MOBILE_CURRENT_PROTOCOL_VERSION}`,
        );
    }
    return version;
}

export function createMobilePublicLimiter(max: number, name = 'mobile-public', skipSuccessfulRequests = false) {
    return rateLimit({
        windowMs: 15 * 60 * 1_000, max, standardHeaders: true, legacyHeaders: false, validate: false,
        store: createRateLimitStore(name), skipSuccessfulRequests,
        handler: (_req, res) => res.status(429).json(mobileErrorBody('MOBILE_AUTH_RATE_LIMITED', 'Mobile authentication is temporarily unavailable')),
    });
}

export const mobileWorkspaceLimiter = createMobilePublicLimiter(20, 'mobile-workspace');
export const mobileChallengeLimiter = createMobilePublicLimiter(20, 'mobile-challenge');
export const mobileLoginLimiterPolicy = resolveMobileAuthLimiterPolicy(createDisposableMobileE2eAttestation());
export const mobileLoginLimiter = createMobilePublicLimiter(mobileLoginLimiterPolicy.loginMax, 'mobile-login', true);
export const mobileRefreshLimiter = createMobilePublicLimiter(20, 'mobile-refresh');

function route(handler: (req: Request, res: Response) => Promise<void>) {
    return async (req: Request, res: Response, _next: NextFunction): Promise<void> => {
        try { await handler(req, res); }
        catch (error) {
            if (error instanceof MobileApiError) { res.status(error.statusCode).json(mobileErrorBody(error.code, error.message)); return; }
            logger.error('Mobile API request failed', { path: req.path, method: req.method, requestId: req.requestId, error });
            res.status(500).json(mobileErrorBody('MOBILE_INTERNAL_ERROR', 'Mobile request could not be completed'));
        }
    };
}

function contractSessionMismatch(): MobileApiError {
    return new MobileApiError(
        426,
        'MOBILE_CONTRACT_UNSUPPORTED',
        'Mobile contract does not match the authenticated session',
    );
}

function invalidMobileStatusCredential(): MobileApiError {
    return new MobileApiError(
        401,
        'MOBILE_TOKEN_INVALID',
        'Mobile status credential is invalid or expired',
    );
}

function isOpaqueMobileCredentialCandidate(token: string): boolean {
    const parts = token.split('.');
    return parts.length === 6 && parts[0] === 'v1' && parts[5] === 'm';
}

export function requireMatchingMobileContract(req: Request, res: Response, next: NextFunction): void {
    try {
        if (!req.mobileAuth
            || req.mobileAuth.contractVersion !== requestedMobileContractVersion(req)) {
            throw contractSessionMismatch();
        }
        next();
    } catch (error) {
        if (error instanceof MobileApiError) {
            res.status(error.statusCode).json(mobileErrorBody(error.code, error.message));
            return;
        }
        res.status(500).json(mobileErrorBody(
            'MOBILE_AUTH_UNAVAILABLE',
            'Mobile authentication is unavailable',
        ));
    }
}

function strictRefreshResponse(result: unknown, contractVersion: 1 | 2) {
    const legacy = MobileRefreshResponseSchema.safeParse(result);
    const current = MobileRefreshV2ResponseSchema.safeParse(result);
    if (contractVersion === 1) {
        if (legacy.success) return legacy.data;
        if (current.success) throw contractSessionMismatch();
        return MobileRefreshResponseSchema.parse(result);
    }
    if (current.success) return current.data;
    if (legacy.success) throw contractSessionMismatch();
    return MobileRefreshV2ResponseSchema.parse(result);
}

router.use((req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Pragma', 'no-cache');
    res.vary('x-neryth-mobile-contract-version');
    res.setHeader('x-neryth-mobile-contract-version', String(MOBILE_CURRENT_CONTRACT_VERSION));
    try {
        const contractVersion = requestedMobileContractVersion(req);
        res.setHeader('x-neryth-mobile-contract-version', String(contractVersion));
        next();
    } catch (error) {
        if (error instanceof MobileApiError) {
            res.status(error.statusCode).json(mobileErrorBody(error.code, error.message));
            return;
        }
        logger.error('Mobile contract validation failed', {
            path: req.path,
            method: req.method,
            requestId: req.requestId,
            error,
        });
        res.status(500).json(mobileErrorBody('MOBILE_INTERNAL_ERROR', 'Mobile request could not be completed'));
    }
});

router.use((req, res, next) => {
    try {
        const protocolVersion = requestedMobileProtocolVersion(req);
        if (mobileRouteProtocolPolicy(req.method, req.path) === 'CURRENT_ONLY') {
            assertCurrentMobileProtocol(protocolVersion);
        }
        next();
    } catch (error) {
        if (error instanceof MobileApiError) {
            res.status(error.statusCode).json(mobileErrorBody(error.code, error.message));
            return;
        }
        logger.error('Mobile protocol validation failed', {
            path: req.path,
            method: req.method,
            requestId: req.requestId,
            error,
        });
        res.status(500).json(mobileErrorBody('MOBILE_INTERNAL_ERROR', 'Mobile request could not be completed'));
    }
});

router.post('/auth/workspace', mobileWorkspaceLimiter, route(async (req, res) => {
    const body = exactObject(req.body, ['workspace']);
    res.json(await mobileAuthService.discoverWorkspace(requiredString(body, 'workspace', 255)));
}));

router.post('/auth/challenge', mobileChallengeLimiter, route(async (req, res) => {
    const body = exactObject(req.body, ['workspaceToken', 'identifier', 'installationId', 'deviceName', 'platform', 'osVersion', 'appVersion', 'publicKey']);
    const platform = requiredString(body, 'platform', 16);
    if (platform !== 'IOS' && platform !== 'ANDROID') throw new MobileApiError(400, 'MOBILE_AUTH_REQUEST_INVALID', 'platform is invalid');
    res.json(await mobileAuthService.issueChallenge({
        workspaceToken: requiredString(body, 'workspaceToken'), identifier: requiredString(body, 'identifier', 320),
        installationId: requiredString(body, 'installationId', 64), deviceName: requiredString(body, 'deviceName', 160), platform,
        osVersion: typeof body.osVersion === 'string' ? body.osVersion : undefined,
        appVersion: typeof body.appVersion === 'string' ? body.appVersion : undefined,
        publicKey: typeof body.publicKey === 'string' ? body.publicKey : undefined,
    }));
}));

router.post('/auth/login', mobileLoginLimiter, route(async (req, res) => {
    const body = exactObject(req.body, ['challengeToken', 'identifier', 'password', 'integritySignals']);
    const contractVersion = requestedMobileContractVersion(req);
    const result = await mobileAuthService.login({
        challengeToken: requiredString(body, 'challengeToken', MOBILE_CHALLENGE_TOKEN_MAX_LENGTH), identifier: requiredString(body, 'identifier', 320),
        password: requiredString(body, 'password', 1_024), integritySignals: body.integritySignals,
    }, requestContext(req), contractVersion);
    if (contractVersion === MOBILE_CURRENT_CONTRACT_VERSION) {
        res.json(MobileLoginV2ResponseSchema.parse(result));
        return;
    }
    const session = MobileLoginResponseSchema.safeParse(result);
    if (session.success) {
        res.json(session.data);
        return;
    }
    res.json(MobilePrivacyLoginResponseSchema.parse(result));
}));

router.post('/auth/refresh', mobileRefreshLimiter, route(async (req, res) => {
    const body = exactObject(req.body, ['refreshToken']);
    const contractVersion = requestedMobileContractVersion(req);
    const result = await mobileAuthService.refresh(
        requiredString(body, 'refreshToken', 16_384),
        requestContext(req),
        contractVersion,
    );
    res.json(strictRefreshResponse(result, contractVersion));
}));

router.post('/auth/logout', authenticateMobile, requireMatchingMobileContract, route(async (req, res) => {
    const auth = req.mobileAuth!;
    const result = await mobileAuthService.revokeDevice(auth, auth.device.id, requestContext(req), 'LOGOUT');
    disconnectMobileDeviceSockets(auth.user.companyId, auth.user.id, auth.device.id, 'SESSION_REVOKED');
    res.json(result);
}));

router.get('/me', authenticateMobile, requireMatchingMobileContract, route(async (req, res) => {
    res.json(await mobileAuthorizationService.getSnapshot(
        req.mobileAuth!,
        requestedMobileProtocolVersion(req),
        requestedMobileContractVersion(req),
    ));
}));

router.get('/devices', authenticateMobileDeviceRecovery, requireMatchingMobileContract, route(async (req, res) => {
    res.json(MobileDeviceListResponseSchema.parse(
        await mobileAuthService.listDevices(req.mobileAuth!),
    ));
}));

router.post('/devices', authenticateMobile, requireMatchingMobileContract, requireMobileDomainWrite, route(async (req, res) => {
    const body = exactObject(req.body, ['deviceId', 'deviceName', 'osVersion', 'appVersion', 'publicKey']);
    res.json(await mobileAuthService.registerCurrentDevice(req.mobileAuth!, {
        deviceId: requiredString(body, 'deviceId', 64), deviceName: requiredString(body, 'deviceName', 160),
        osVersion: typeof body.osVersion === 'string' ? body.osVersion : undefined,
        appVersion: typeof body.appVersion === 'string' ? body.appVersion : undefined,
        publicKey: typeof body.publicKey === 'string' ? body.publicKey : undefined,
    }, requestContext(req)));
}));

router.delete('/devices/:deviceId', authenticateMobileDeviceRecovery, requireMatchingMobileContract, route(async (req, res) => {
    const auth = req.mobileAuth!;
    const result = MobileDeviceRevocationResponseSchema.parse(
        await mobileAuthService.revokeDevice(auth, req.params.deviceId, requestContext(req)),
    );
    disconnectMobileDeviceSockets(auth.user.companyId, auth.user.id, req.params.deviceId, 'DEVICE_REVOKED');
    res.json(result);
}));

router.put('/devices/:deviceId/push-token', authenticateMobile, requireMatchingMobileContract, requireMobileDomainWrite, route(async (req, res) => {
    const parsed = MobilePushRegistrationSchema.safeParse(req.body);
    if (!parsed.success || parsed.data.deviceId !== req.params.deviceId) throw new MobileApiError(400, 'MOBILE_PUSH_REGISTRATION_INVALID', 'Push registration is invalid');
    assertMatchingMobileProtocol(requestedMobileProtocolVersion(req), parsed.data.protocolVersion);
    res.json(await mobileAuthService.registerPushToken(req.mobileAuth!, parsed.data, requestContext(req)));
}));

router.post('/bootstrap', authenticateMobile, requireMatchingMobileContract, route(async (req, res) => {
    exactObject(req.body ?? {}, []);
    res.json(await mobileAuthorizationService.bootstrap(
        req.mobileAuth!,
        requestContext(req),
        requestedMobileProtocolVersion(req),
        requestedMobileContractVersion(req),
    ));
}));

router.post('/offline-lease/refresh', authenticateMobile, requireMatchingMobileContract, requireMobileDomainWrite, route(async (req, res) => {
    const body = exactObject(req.body, ['facilityId', 'requestedDays']);
    const requestedDays = body.requestedDays;
    if (requestedDays !== undefined && (typeof requestedDays !== 'number' || !Number.isInteger(requestedDays))) throw new MobileApiError(400, 'MOBILE_LEASE_DURATION_INVALID', 'requestedDays must be an integer');
    res.json(await mobileAuthorizationService.issueLease(
        req.mobileAuth!,
        requiredString(body, 'facilityId', 64),
        requestedDays as number | undefined,
        requestContext(req),
        requestedMobileProtocolVersion(req),
        requestedMobileContractVersion(req),
    ));
}));

router.post('/field/requests', authenticateMobile, requireMatchingMobileContract, requireMobileDomainWrite, route(async (req, res) => {
    const parsed = MobileFieldRequestCreateSchema.safeParse(req.body);
    if (!parsed.success) throw new MobileApiError(400, 'MOBILE_REQUEST_INVALID', 'Field request is invalid');
    assertMatchingMobileProtocol(requestedMobileProtocolVersion(req), parsed.data.protocolVersion);
    res.status(201).json(await mobileFieldOperationsService.createRequest(req.mobileAuth!, parsed.data));
}));

router.get('/field/requests', authenticateMobile, requireMatchingMobileContract, route(async (req, res) => {
    const parsed = MobileFieldListQuerySchema.safeParse(req.query);
    if (!parsed.success) throw new MobileApiError(400, 'MOBILE_REQUEST_QUERY_INVALID', 'Field request query is invalid');
    requestedMobileProtocolVersion(req);
    res.json(await mobileFieldOperationsService.listRequests(req.mobileAuth!, parsed.data));
}));

router.get('/field/requests/:requestId', authenticateMobile, requireMatchingMobileContract, route(async (req, res) => {
    const parsed = MobileFieldListQuerySchema.safeParse(req.query);
    if (!parsed.success) throw new MobileApiError(400, 'MOBILE_REQUEST_QUERY_INVALID', 'Field request query is invalid');
    requestedMobileProtocolVersion(req);
    res.json(await mobileFieldOperationsService.getRequest(
        req.mobileAuth!,
        parsed.data.facilityId,
        requiredUuid(req.params.requestId, 'MOBILE_REQUEST_INVALID', 'Field request ID is invalid'),
    ));
}));

router.get('/field/my-work', authenticateMobile, requireMatchingMobileContract, route(async (req, res) => {
    const parsed = MobileMyWorkQuerySchema.safeParse(req.query);
    if (!parsed.success) throw new MobileApiError(400, 'MOBILE_MY_WORK_QUERY_INVALID', 'My Work query is invalid');
    const { facilityId, cursor, limit } = parsed.data;
    res.json(await mobileSyncService.getMyWork(
        req.mobileAuth!,
        facilityId,
        { ...(cursor ? { cursor } : {}), limit },
        requestedMobileProtocolVersion(req),
    ));
}));

router.get('/field/assets', authenticateMobile, requireMatchingMobileContract, route(async (req, res) => {
    const parsed = MobileAssetSearchQuerySchema.safeParse(req.query);
    if (!parsed.success) throw new MobileApiError(400, 'MOBILE_ASSET_QUERY_INVALID', 'Asset search query is invalid');
    requestedMobileProtocolVersion(req);
    res.json(await mobileFieldOperationsService.searchAssets(req.mobileAuth!, parsed.data));
}));

router.get('/field/assets/:assetId', authenticateMobile, requireMatchingMobileContract, route(async (req, res) => {
    const parsed = MobileFieldListQuerySchema.safeParse(req.query);
    if (!parsed.success) throw new MobileApiError(400, 'MOBILE_ASSET_QUERY_INVALID', 'Asset query is invalid');
    requestedMobileProtocolVersion(req);
    res.json(await mobileFieldOperationsService.getAsset(
        req.mobileAuth!,
        parsed.data.facilityId,
        requiredUuid(req.params.assetId, 'MOBILE_ASSET_INVALID', 'Asset ID is invalid'),
    ));
}));

router.post('/field/qr/authorize', authenticateMobile, requireMatchingMobileContract, route(async (req, res) => {
    const parsed = MobileContextualQrRequestSchema.safeParse(req.body);
    if (!parsed.success) throw new MobileApiError(400, 'MOBILE_QR_INVALID', 'QR authorization request is invalid');
    assertMatchingMobileProtocol(requestedMobileProtocolVersion(req), parsed.data.protocolVersion);
    res.json(await mobileFieldOperationsService.authorizeQr(req.mobileAuth!, parsed.data));
}));

router.get('/field/work-orders/:workOrderId', authenticateMobile, requireMatchingMobileContract, route(async (req, res) => {
    const parsed = MobileFieldListQuerySchema.safeParse(req.query);
    if (!parsed.success) throw new MobileApiError(400, 'MOBILE_WORK_QUERY_INVALID', 'Work-order query is invalid');
    requestedMobileProtocolVersion(req);
    res.json(await mobileFieldOperationsService.getWorkOrder(
        req.mobileAuth!,
        parsed.data.facilityId,
        requiredUuid(req.params.workOrderId, 'MOBILE_WORK_ORDER_INVALID', 'Work-order ID is invalid'),
    ));
}));

router.post('/field/work-orders/:workOrderId/commands', authenticateMobile, requireMatchingMobileContract, requireMobileDomainWrite, route(async (req, res) => {
    const parsed = MobileWorkOrderCommandSchema.safeParse(req.body);
    if (!parsed.success) throw new MobileApiError(400, 'MOBILE_WORK_COMMAND_INVALID', 'Work-order command is invalid');
    assertMatchingMobileProtocol(requestedMobileProtocolVersion(req), parsed.data.protocolVersion);
    res.json(await mobileFieldOperationsService.commandWorkOrder(
        req.mobileAuth!,
        requiredUuid(req.params.workOrderId, 'MOBILE_WORK_ORDER_INVALID', 'Work-order ID is invalid'),
        parsed.data,
    ));
}));

router.get('/field/inbox', authenticateMobile, requireMatchingMobileContract, route(async (req, res) => {
    const parsed = MobileInboxQuerySchema.safeParse(req.query);
    if (!parsed.success) throw new MobileApiError(400, 'MOBILE_INBOX_QUERY_INVALID', 'Inbox query is invalid');
    requestedMobileProtocolVersion(req);
    res.json(await mobileFieldOperationsService.getInbox(req.mobileAuth!, parsed.data));
}));

router.post('/field/sync-operations/:operationId/recovery', authenticateMobile, requireMatchingMobileContract, requireMobileDomainWrite, route(async (req, res) => {
    const parsed = MobileSyncRecoveryCommandSchema.safeParse(req.body);
    const operationId = requiredUuid(req.params.operationId, 'MOBILE_RECOVERY_COMMAND_INVALID', 'Recovery operation ID is invalid');
    if (!parsed.success || parsed.data.operationId !== operationId) {
        throw new MobileApiError(400, 'MOBILE_RECOVERY_COMMAND_INVALID', 'Recovery command is invalid');
    }
    assertMatchingMobileProtocol(requestedMobileProtocolVersion(req), parsed.data.protocolVersion);
    res.json(await mobileFieldOperationsService.recoverSyncOperation(req.mobileAuth!, parsed.data));
}));

router.get('/field/operations', authenticateMobile, requireMatchingMobileContract, route(async (req, res) => {
    const parsed = MobileFieldListQuerySchema.safeParse(req.query);
    if (!parsed.success) throw new MobileApiError(400, 'MOBILE_OPERATIONAL_QUERY_INVALID', 'Operational query is invalid');
    requestedMobileProtocolVersion(req);
    res.json(await mobileFieldOperationsService.getOperationalProjection(req.mobileAuth!, parsed.data));
}));

router.post('/deep-links/authorize', authenticateMobile, requireMatchingMobileContract, route(async (req, res) => {
    const parsed = MobileDeepLinkAuthorizationRequestSchema.safeParse(req.body);
    if (!parsed.success) throw new MobileApiError(400, 'MOBILE_DEEP_LINK_INVALID', 'Deep-link authorization request is invalid');
    assertMatchingMobileProtocol(requestedMobileProtocolVersion(req), parsed.data.protocolVersion);
    res.json(await mobileFieldOperationsService.authorizeDeepLink(req.mobileAuth!, parsed.data));
}));

router.post('/ai/chat', authenticateMobile, requireMatchingMobileContract, requireMobileDomainWrite, requireAIRuntimeEnabled, requireRole('VIEWER'), aiRateLimitBurst, aiRateLimitDaily, route(async (req, res) => {
    const invalid = (): MobileApiError => new MobileApiError(400, 'MOBILE_AI_REQUEST_INVALID', 'AI chat request is invalid');
    let body: Record<string, unknown>;
    let message: string;
    try {
        body = exactObject(req.body, ['message', 'chatbotType', 'facilityId', 'conversationId', 'language']);
        message = requiredString(body, 'message', 4_000);
    } catch { throw invalid(); }
    const { chatbotType, language } = body;
    if (chatbotType !== 'HELP' && chatbotType !== 'MANUAL') throw invalid();
    if (language !== undefined && !(typeof language === 'string' && (SYSTEM_KB_LANGUAGES as readonly string[]).includes(language))) throw invalid();
    const facilityId = requiredUuid(body.facilityId, 'MOBILE_AI_REQUEST_INVALID', 'AI chat request is invalid');
    const conversationId = body.conversationId === undefined
        ? undefined
        : requiredUuid(body.conversationId, 'MOBILE_AI_REQUEST_INVALID', 'AI chat request is invalid');
    // Same gate as the other facility-scoped mobile routes: tenant kill switches plus facility access (404 hides inaccessible facilities).
    await resolveMobileFieldFacility(getTenantPrisma(req.mobileAuth!.user.companyId), req.mobileAuth!, facilityId);
    try {
        const result = await chat(message, chatbotType, req.user!.companyId, req.user!.id, {
            facilityId,
            conversationId,
            ...(language ? { systemKbLanguage: language as string } : {}),
        });
        // Only the title and page of each citation leave the server; chunk text, confidence and token counts stay private.
        res.json({
            answer: result.content,
            code: result.code === 'INSUFFICIENT_EVIDENCE' ? 'INSUFFICIENT_EVIDENCE' : null,
            conversationId: result.conversationId,
            sources: result.sources.map((source) => ({
                title: source.sourceDocument ?? null,
                page: source.pageStart ?? source.pageNumber ?? null,
            })),
        });
    } catch (error) {
        if (error instanceof ForbiddenError) throw new MobileApiError(error.statusCode, error.code, error.message);
        if (error instanceof Error && error.message === 'AI_QUOTA_UNAVAILABLE') {
            throw new MobileApiError(503, 'AI_QUOTA_CHECK_FAILED', 'AI quota could not be checked.');
        }
        throw error;
    }
}));

router.post('/sync/batches', authenticateMobile, requireMatchingMobileContract, requireMobileDomainWrite, route(async (req, res) => {
    const parsed = MobileSyncBatchRequestSchema.safeParse(req.body);
    if (!parsed.success) throw new MobileApiError(400, 'MOBILE_BATCH_INVALID', 'Mobile sync batch is invalid');
    assertMatchingMobileProtocol(requestedMobileProtocolVersion(req), parsed.data.protocolVersion);
    res.status(202).json(await mobileSyncService.acceptBatch(req.mobileAuth!, parsed.data, requestContext(req)));
}));

router.get('/sync/batches/:batchId', authenticateMobile, requireMatchingMobileContract, route(async (req, res) => {
    const parsed = MobileSyncBatchStatusRequestSchema.safeParse({ batchId: req.params.batchId });
    if (!parsed.success) throw new MobileApiError(400, 'MOBILE_BATCH_INVALID', 'Mobile batch ID is invalid');
    res.json(await mobileSyncService.getBatch(req.mobileAuth!, parsed.data.batchId, requestedMobileProtocolVersion(req)));
}));

router.get('/sync/changes', authenticateMobile, requireMatchingMobileContract, route(async (req, res) => {
    const parsed = MobileSyncChangesRequestSchema.safeParse(req.query);
    if (!parsed.success) throw new MobileApiError(400, 'MOBILE_CHANGE_QUERY_INVALID', 'Mobile change query is invalid');
    const facilityId = req.headers['x-neryth-facility-id'];
    if (typeof facilityId !== 'string' || facilityId.length < 1 || facilityId.length > 64) {
        throw new MobileApiError(400, 'MOBILE_FACILITY_REQUIRED', 'x-neryth-facility-id header is required');
    }
    res.json(await mobileSyncService.getChanges(req.mobileAuth!, facilityId, parsed.data, requestedMobileProtocolVersion(req)));
}));

router.post('/attachments/init', authenticateMobile, requireMatchingMobileContract, requireMobileDomainWrite, route(async (req, res) => {
    const protocolVersion = requiredAttachmentProtocolVersion(req);
    const parsed = MobileAttachmentInitRequestSchema.safeParse(req.body);
    if (!parsed.success) throw new MobileApiError(400, 'MOBILE_ATTACHMENT_INVALID', 'Attachment initialization request is invalid');
    assertMatchingMobileProtocol(protocolVersion, parsed.data.protocolVersion);
    res.status(201).json(await mobileAttachmentService.init(req.mobileAuth!, parsed.data, requestContext(req)));
}));

router.post('/attachments/:attachmentId/complete', authenticateMobile, requireMatchingMobileContract, requireMobileDomainWrite, route(async (req, res) => {
    requiredAttachmentProtocolVersion(req);
    const attachmentId = requiredUuid(req.params.attachmentId, 'MOBILE_ATTACHMENT_INVALID', 'Attachment ID is invalid');
    const parsed = MobileAttachmentCompleteRequestSchema.safeParse(req.body);
    if (!parsed.success || parsed.data.attachmentId !== attachmentId) {
        throw new MobileApiError(400, 'MOBILE_ATTACHMENT_INVALID', 'Attachment completion request is invalid');
    }
    res.json(await mobileAttachmentService.complete(req.mobileAuth!, attachmentId, parsed.data, requestContext(req)));
}));

router.delete('/attachments/:attachmentId', authenticateMobile, requireMatchingMobileContract, requireMobileDomainWrite, route(async (req, res) => {
    requiredAttachmentProtocolVersion(req);
    const attachmentId = requiredUuid(req.params.attachmentId, 'MOBILE_ATTACHMENT_INVALID', 'Attachment ID is invalid');
    res.json(await mobileAttachmentService.cancel(req.mobileAuth!, attachmentId));
}));

router.post('/privacy/deletion-requests', authenticateMobile, requireMatchingMobileContract, route(async (req, res) => {
    const parsed = MobileDeletionRequestCreateSchema.safeParse(req.body);
    if (!parsed.success) throw new MobileApiError(400, 'MOBILE_DELETION_REQUEST_INVALID', 'Deletion request is invalid');
    assertMatchingMobileProtocol(requestedMobileProtocolVersion(req), parsed.data.protocolVersion);
    const auth = req.mobileAuth!;
    const result = MobileDeletionRequestCreateResponseSchema.parse(
        await mobileDeletionService.create(auth, parsed.data, requestContext(req)),
    );
    invalidateUserCache(auth.user.id);
    disconnectPersonnelSockets(auth.user.companyId, [auth.user.id], 'account-deletion-requested');
    res.status(202).json(result);
}));

router.get('/privacy/deletion-requests/current', route(async (req, res) => {
    const parsed = MobileDeletionRequestQuerySchema.safeParse(req.query);
    if (!parsed.success) throw new MobileApiError(400, 'MOBILE_DELETION_REQUEST_INVALID', 'Deletion request query is invalid');
    const token = getMobileBearerToken(req);
    if (!token) throw new MobileApiError(401, 'MOBILE_TOKEN_REQUIRED', 'Mobile access token is required');

    let deletionRequest: unknown;
    if (isOpaqueMobileCredentialCandidate(token)) {
        try {
            mobileAuthService.tokenService.verifyPrivacyStatusToken(token);
        } catch {
            throw invalidMobileStatusCredential();
        }
        deletionRequest = await mobileDeletionService.currentWithPrivacyToken(token);
    } else {
        let auth;
        try {
            auth = await mobileAuthService.authenticate(token);
        } catch (error) {
            if (!(error instanceof MobileApiError) || error.statusCode >= 500) throw error;
            throw invalidMobileStatusCredential();
        }
        if (auth.contractVersion !== requestedMobileContractVersion(req)) {
            throw contractSessionMismatch();
        }
        deletionRequest = await mobileDeletionService.current(auth);
    }
    res.json(MobileDeletionRequestCurrentResponseSchema.parse({ deletionRequest }));
}));

export default router;
