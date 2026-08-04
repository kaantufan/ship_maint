import { NextFunction, Request, Response, Router } from 'express';
import rateLimit from 'express-rate-limit';
import { MobilePushRegistrationSchema } from '@neryth/shared/mobile';
import { authenticateMobile, mobileErrorBody } from '../middleware/mobileAuth';
import { mobileAuthService, MobileApiError } from '../services/mobileAuthService';
import { mobileAuthorizationService } from '../services/mobileAuthorizationService';
import { MOBILE_CHALLENGE_TOKEN_MAX_LENGTH } from '../services/mobileTokenService';
import logger from '../config/logger';

const router = Router();

function requestContext(req: Request) {
    return {
        ipAddress: req.ip || req.socket?.remoteAddress || 'unknown',
        userAgent: req.headers['user-agent'] || '',
        requestId: req.requestId,
    };
}

function exactObject(value: unknown, keys: readonly string[]): Record<string, unknown> {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
        throw new MobileApiError(400, 'MOBILE_AUTH_REQUEST_INVALID', 'Request body must be an object');
    }
    const record = value as Record<string, unknown>;
    if (Object.keys(record).some((key) => !keys.includes(key))) {
        throw new MobileApiError(400, 'MOBILE_AUTH_REQUEST_INVALID', 'Request contains unknown fields');
    }
    return record;
}

function requiredString(record: Record<string, unknown>, key: string, max = 4_096): string {
    const value = record[key];
    if (typeof value !== 'string' || value.trim().length === 0 || value.length > max) {
        throw new MobileApiError(400, 'MOBILE_AUTH_REQUEST_INVALID', `${key} is invalid`);
    }
    return value.trim();
}

export function createMobilePublicLimiter(max: number) {
    return rateLimit({
        windowMs: 15 * 60 * 1000,
        max,
        standardHeaders: true,
        legacyHeaders: false,
        validate: false,
        handler: (_req, res) => {
            res.status(429).json(mobileErrorBody('MOBILE_AUTH_RATE_LIMITED', 'Mobile authentication is temporarily unavailable'));
        },
    });
}

export const mobileWorkspaceLimiter = createMobilePublicLimiter(20);
export const mobileChallengeLimiter = createMobilePublicLimiter(20);
export const mobileLoginLimiter = createMobilePublicLimiter(5);
export const mobileRefreshLimiter = createMobilePublicLimiter(20);

function route(handler: (req: Request, res: Response) => Promise<void>) {
    return async (req: Request, res: Response, _next: NextFunction): Promise<void> => {
        try {
            await handler(req, res);
        } catch (error) {
            if (error instanceof MobileApiError) {
                res.status(error.statusCode).json(mobileErrorBody(error.code, error.message));
                return;
            }
            logger.error('Mobile API request failed', {
                path: req.path,
                method: req.method,
                requestId: req.requestId,
                error,
            });
            res.status(500).json(mobileErrorBody('MOBILE_INTERNAL_ERROR', 'Mobile request could not be completed'));
        }
    };
}

router.post('/auth/workspace', mobileWorkspaceLimiter, route(async (req, res) => {
    const body = exactObject(req.body, ['workspace']);
    const result = await mobileAuthService.discoverWorkspace(requiredString(body, 'workspace', 255));
    res.json(result);
}));

router.post('/auth/challenge', mobileChallengeLimiter, route(async (req, res) => {
    const body = exactObject(req.body, [
        'workspaceToken', 'identifier', 'installationId', 'deviceName',
        'platform', 'osVersion', 'appVersion', 'publicKey',
    ]);
    const platform = requiredString(body, 'platform', 16);
    if (platform !== 'IOS' && platform !== 'ANDROID') {
        throw new MobileApiError(400, 'MOBILE_AUTH_REQUEST_INVALID', 'platform is invalid');
    }
    const result = await mobileAuthService.issueChallenge({
        workspaceToken: requiredString(body, 'workspaceToken'),
        identifier: requiredString(body, 'identifier', 320),
        installationId: requiredString(body, 'installationId', 64),
        deviceName: requiredString(body, 'deviceName', 160),
        platform,
        osVersion: typeof body.osVersion === 'string' ? body.osVersion : undefined,
        appVersion: typeof body.appVersion === 'string' ? body.appVersion : undefined,
        publicKey: typeof body.publicKey === 'string' ? body.publicKey : undefined,
    });
    res.json(result);
}));

router.post('/auth/login', mobileLoginLimiter, route(async (req, res) => {
    const body = exactObject(req.body, ['challengeToken', 'identifier', 'password', 'integritySignals']);
    const result = await mobileAuthService.login({
        challengeToken: requiredString(body, 'challengeToken', MOBILE_CHALLENGE_TOKEN_MAX_LENGTH),
        identifier: requiredString(body, 'identifier', 320),
        password: requiredString(body, 'password', 1_024),
        integritySignals: body.integritySignals,
    }, requestContext(req));
    res.json(result);
}));

router.post('/auth/refresh', mobileRefreshLimiter, route(async (req, res) => {
    const body = exactObject(req.body, ['refreshToken']);
    const result = await mobileAuthService.refresh(requiredString(body, 'refreshToken', 16_384), requestContext(req));
    res.json(result);
}));

router.post('/auth/logout', authenticateMobile, route(async (req, res) => {
    const result = await mobileAuthService.revokeDevice(req.mobileAuth!, req.mobileAuth!.device.id, requestContext(req), 'LOGOUT');
    res.json(result);
}));

router.get('/me', authenticateMobile, route(async (req, res) => {
    res.json(await mobileAuthorizationService.getSnapshot(req.mobileAuth!));
}));

router.post('/devices', authenticateMobile, route(async (req, res) => {
    const body = exactObject(req.body, ['deviceId', 'deviceName', 'osVersion', 'appVersion', 'publicKey']);
    const result = await mobileAuthService.registerCurrentDevice(req.mobileAuth!, {
        deviceId: requiredString(body, 'deviceId', 64),
        deviceName: requiredString(body, 'deviceName', 160),
        osVersion: typeof body.osVersion === 'string' ? body.osVersion : undefined,
        appVersion: typeof body.appVersion === 'string' ? body.appVersion : undefined,
        publicKey: typeof body.publicKey === 'string' ? body.publicKey : undefined,
    }, requestContext(req));
    res.json(result);
}));

router.delete('/devices/:deviceId', authenticateMobile, route(async (req, res) => {
    res.json(await mobileAuthService.revokeDevice(req.mobileAuth!, req.params.deviceId, requestContext(req)));
}));

router.put('/devices/:deviceId/push-token', authenticateMobile, route(async (req, res) => {
    const parsed = MobilePushRegistrationSchema.safeParse(req.body);
    if (!parsed.success || parsed.data.deviceId !== req.params.deviceId) {
        throw new MobileApiError(400, 'MOBILE_PUSH_REGISTRATION_INVALID', 'Push registration is invalid');
    }
    res.json(await mobileAuthService.registerPushToken(req.mobileAuth!, parsed.data, requestContext(req)));
}));

router.post('/bootstrap', authenticateMobile, route(async (req, res) => {
    exactObject(req.body ?? {}, []);
    res.json(await mobileAuthorizationService.bootstrap(req.mobileAuth!, requestContext(req)));
}));

router.post('/offline-lease/refresh', authenticateMobile, route(async (req, res) => {
    const body = exactObject(req.body, ['facilityId', 'requestedDays']);
    const requestedDays = body.requestedDays;
    if (requestedDays !== undefined && (typeof requestedDays !== 'number' || !Number.isInteger(requestedDays))) {
        throw new MobileApiError(400, 'MOBILE_LEASE_DURATION_INVALID', 'requestedDays must be an integer');
    }
    res.json(await mobileAuthorizationService.issueLease(
        req.mobileAuth!,
        requiredString(body, 'facilityId', 64),
        requestedDays as number | undefined,
        requestContext(req),
    ));
}));

export default router;
