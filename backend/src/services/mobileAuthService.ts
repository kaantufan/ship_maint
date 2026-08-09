import bcrypt from 'bcryptjs';
import crypto from 'crypto';
import { LogAction, Prisma, UserRole } from '@prisma/client';
import { prisma } from '../config/database';
import { config } from '../config';
import { getTenantPrisma } from '../config/tenantPrisma';
import { authService } from './authService';
import {
    buildUserAuthorizationVersion,
    COMPANY_AUTHENTICATION_STATE_SELECT,
    isCompanyAuthenticationEligible,
    isUserAuthenticationEligible,
    USER_AUTHORIZATION_STATE_SELECT,
} from '../utils/userAuthorizationVersion';
import {
    createMobileTokenService,
    isValidMobileChallengePublicKey,
    MobileAccessClaims,
    MobileTokenError,
} from './mobileTokenService';
import {
    mobileChallengeStore,
    type MobileChallengeRecord,
    type MobileChallengeStore,
} from './mobileChallengeStore';

export type { MobileChallengeRecord, MobileChallengeStore } from './mobileChallengeStore';

const DUMMY_BCRYPT_HASH = '$2a$12$hiTnEPRq8F9zp0gIwMLFR.VtWRIIbd.MZ/6U0A4CPs4y3plPC7hi6';
const PUBLIC_MIN_LATENCY_MS = 200;
const REFRESH_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const GENERIC_AUTH_MESSAGE = 'Unable to complete mobile authentication';
const REFRESH_REVOCATION_EVENTS = {
    REFRESH_REPLAY: 'MOBILE_REFRESH_REVOKED_REPLAY',
    ACCOUNT_NOT_ELIGIBLE: 'MOBILE_REFRESH_REVOKED_ACCOUNT_INELIGIBLE',
    AUTHORIZATION_CHANGED: 'MOBILE_REFRESH_REVOKED_AUTHORIZATION_CHANGED',
    REFRESH_CAS_LOSS: 'MOBILE_REFRESH_REVOKED_CAS_LOSS',
} as const;

type RefreshRevocationReason = keyof typeof REFRESH_REVOCATION_EVENTS;

type RequestContext = {
    ipAddress: string;
    userAgent: string;
    requestId?: string;
};

export type MobileIntegritySignals = {
    provider: 'APP_ATTEST' | 'PLAY_INTEGRITY' | 'UNAVAILABLE';
    verdict: string;
    keyId?: string;
    generatedAt: string;
};

export type MobileAuthContext = {
    claims: MobileAccessClaims;
    accessToken: string;
    authzFingerprint: string;
    device: {
        id: string;
        sessionId: string;
        userId: string;
        companyId: string;
        platform: string;
    };
    user: {
        id: string;
        companyId: string;
        email: string;
        name: string;
        role: UserRole;
        rank: Record<string, unknown> | null;
    };
};

export class MobileApiError extends Error {
    constructor(
        readonly statusCode: number,
        readonly code: string,
        message: string,
    ) {
        super(message);
        this.name = 'MobileApiError';
        Object.setPrototypeOf(this, new.target.prototype);
    }
}

function digest(value: string): string {
    return crypto.createHash('sha256').update(value).digest('hex');
}

function normalizeIdentifier(value: string): string {
    return value.trim().toLowerCase();
}

function safeEqual(left: string, right: string): boolean {
    const leftBuffer = Buffer.from(left);
    const rightBuffer = Buffer.from(right);
    return leftBuffer.length === rightBuffer.length && crypto.timingSafeEqual(leftBuffer, rightBuffer);
}

async function padPublicResponse(startedAt: number, minimumMs: number): Promise<void> {
    const remaining = minimumMs - (Date.now() - startedAt);
    if (remaining > 0) await new Promise((resolve) => setTimeout(resolve, remaining));
}

function assertUuid(value: string, label: string): void {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)) {
        throw new MobileApiError(400, 'MOBILE_AUTH_REQUEST_INVALID', `${label} must be a UUID`);
    }
}

function assertOptionalBoundedString(value: string | undefined, maximum: number, label: string): void {
    if (value !== undefined && value.length > maximum) {
        throw new MobileApiError(400, 'MOBILE_AUTH_REQUEST_INVALID', `${label} is invalid`);
    }
}

function assertOptionalMobilePublicKey(value: string | undefined): void {
    if (value !== undefined && !isValidMobileChallengePublicKey(value)) {
        throw new MobileApiError(400, 'MOBILE_AUTH_REQUEST_INVALID', 'publicKey is invalid');
    }
}

function featureEnabled(user: any, key: string): boolean {
    const features = user?.company?.features;
    return Boolean(features && typeof features === 'object' && !Array.isArray(features) && features[key] === true);
}

function assertIntegritySignals(value: unknown): asserts value is MobileIntegritySignals {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
        throw new MobileApiError(401, 'MOBILE_AUTH_FAILED', GENERIC_AUTH_MESSAGE);
    }
    const record = value as Record<string, unknown>;
    if (
        Object.keys(record).some((key) => !['provider', 'verdict', 'keyId', 'generatedAt'].includes(key))
        ||
        !['APP_ATTEST', 'PLAY_INTEGRITY', 'UNAVAILABLE'].includes(String(record.provider))
        || typeof record.verdict !== 'string'
        || record.verdict.length < 1
        || record.verdict.length > 128
        || typeof record.generatedAt !== 'string'
        || !Number.isFinite(Date.parse(record.generatedAt))
        || (record.keyId !== undefined && (typeof record.keyId !== 'string' || record.keyId.length > 256))
        || JSON.stringify(value).length > 4_096
    ) {
        throw new MobileApiError(401, 'MOBILE_AUTH_FAILED', GENERIC_AUTH_MESSAGE);
    }
}

const userAuthenticationSelect = {
    ...USER_AUTHORIZATION_STATE_SELECT,
    name: true,
    rank: {
        select: {
            ...USER_AUTHORIZATION_STATE_SELECT.rank.select,
            name: true,
            department: true,
        },
    },
    company: {
        select: {
            ...COMPANY_AUTHENTICATION_STATE_SELECT,
            features: true,
        },
    },
} as const;

type MobileAuthDependencies = {
    globalDb: any;
    tenantDb: (companyId: string) => any;
    challengeStore?: MobileChallengeStore;
    tokenSecret: string;
    minimumPublicLatencyMs?: number;
    now?: () => Date;
    checkAccountLock: typeof authService.checkAccountLock;
    recordLoginAttempt: typeof authService.recordLoginAttempt;
};

export function createMobileAuthService(dependencies: MobileAuthDependencies) {
    const tokenService = createMobileTokenService(dependencies.tokenSecret);
    const challenges = dependencies.challengeStore ?? mobileChallengeStore;
    const minimumPublicLatencyMs = dependencies.minimumPublicLatencyMs ?? PUBLIC_MIN_LATENCY_MS;
    const now = dependencies.now ?? (() => new Date());
    const pushEncryptionKey = crypto.createHash('sha256')
        .update(`neryth-mobile-push-token:${dependencies.tokenSecret}`)
        .digest();

    function encryptPushToken(value: string): string {
        const iv = crypto.randomBytes(12);
        const cipher = crypto.createCipheriv('aes-256-gcm', pushEncryptionKey, iv);
        const ciphertext = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
        return ['v1', iv.toString('base64url'), ciphertext.toString('base64url'), cipher.getAuthTag().toString('base64url')].join('.');
    }

    async function writeAudit(
        db: any,
        user: { id: string; name: string; companyId: string },
        action: LogAction,
        eventCode: string,
        entityType: string,
        entityId: string | null,
        context: RequestContext,
        metadata: Record<string, unknown> = {},
    ): Promise<void> {
        await db.activityLog.create({
            data: {
                userId: user.id,
                userNameSnapshot: user.name,
                action,
                entityType,
                entityId,
                description: eventCode,
                eventCode,
                category: 'USER_SESSION',
                metadata: metadata as Prisma.InputJsonValue,
                companyId: user.companyId,
                ipAddress: context.ipAddress,
                requestId: context.requestId,
                outcome: 'SUCCESS',
            },
        });
    }

    async function revokeRefreshSecurityState(
        db: any,
        claims: { companyId: string; userId: string },
        deviceId: string,
        reason: RefreshRevocationReason,
        context: RequestContext,
    ): Promise<boolean> {
        const revokedAt = now();
        const revoked = await db.mobileDevice.updateMany({
            where: { id: deviceId, userId: claims.userId, isActive: true, revokedAt: null },
            data: {
                isActive: false,
                revokedAt,
                revokeReason: reason,
                refreshTokenHash: null,
                previousRefreshTokenHash: null,
                refreshExpiresAt: null,
            },
        });
        if (revoked.count !== 1) return false;
        await db.mobilePushToken.updateMany({
            where: { deviceId, userId: claims.userId, revokedAt: null },
            data: { revokedAt },
        });
        const eventCode = REFRESH_REVOCATION_EVENTS[reason];
        await db.activityLog.create({
            data: {
                action: LogAction.UPDATE,
                entityType: 'MobileDevice',
                entityId: deviceId,
                description: eventCode,
                eventCode,
                category: 'USER_SESSION',
                metadata: { reason } as Prisma.InputJsonValue,
                companyId: claims.companyId,
                requestId: context.requestId,
                outcome: 'REVOKED',
            },
        });
        return true;
    }

    async function currentUser(db: any, userId: string) {
        return db.user.findFirst({
            where: { id: userId },
            select: userAuthenticationSelect,
        });
    }

    function assertEligibleUser(user: any, allowDeletionPending = false): void {
        if (
            !user
            || !isUserAuthenticationEligible(user, { allowMobileDeletionPending: allowDeletionPending })
            || !user.company
            || !isCompanyAuthenticationEligible(user.company, now())
        ) {
            throw new MobileApiError(401, 'MOBILE_AUTH_FAILED', GENERIC_AUTH_MESSAGE);
        }
    }

    async function lockMobilePrincipal(tx: any, companyId: string, userId: string): Promise<void> {
        await tx.$queryRaw(Prisma.sql`
            SELECT "id"
            FROM "users"
            WHERE "companyId" = ${companyId}
              AND "id" = ${userId}
            FOR UPDATE
        `);
    }

    function assertMobileAccessEnabled(user: any): void {
        if (featureEnabled(user, 'mobileAccessDisabled')) {
            throw new MobileApiError(403, 'MOBILE_ACCESS_DISABLED', 'Mobile access is disabled');
        }
    }

    async function discoverWorkspace(workspace: string) {
        const startedAt = Date.now();
        const normalized = workspace.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/+$/, '');
        if (normalized.length < 2 || normalized.length > 255 || !/^[a-z0-9.-]+$/.test(normalized)) {
            await padPublicResponse(startedAt, minimumPublicLatencyMs);
            throw new MobileApiError(400, 'MOBILE_AUTH_REQUEST_INVALID', 'Workspace is invalid');
        }

        let company: any = null;
        try {
            company = await dependencies.globalDb.company.findFirst({
                where: {
                    OR: [
                        { subdomain: normalized },
                        { customDomain: normalized },
                    ],
                },
                select: {
                    id: true,
                    ...COMPANY_AUTHENTICATION_STATE_SELECT,
                },
            });
        } catch {
            // Preserve the same decoy response when workspace storage is unavailable.
        }
        const eligible = Boolean(company && isCompanyAuthenticationEligible(company, now()));
        const companyId = eligible ? company.id : crypto.randomUUID();
        const workspaceToken = tokenService.issueWorkspaceToken(companyId, eligible, Math.floor(now().getTime() / 1_000));
        await padPublicResponse(startedAt, minimumPublicLatencyMs);
        return {
            workspaceToken,
            expiresInSeconds: 300,
            next: 'CHALLENGE' as const,
        };
    }

    async function issueChallenge(input: {
        workspaceToken: string;
        identifier: string;
        installationId: string;
        deviceName: string;
        platform: 'IOS' | 'ANDROID';
        osVersion?: string;
        appVersion?: string;
        publicKey?: string;
    }) {
        const startedAt = Date.now();
        assertUuid(input.installationId, 'installationId');
        const identifier = normalizeIdentifier(input.identifier);
        if (identifier.length < 2 || identifier.length > 320 || input.deviceName.length < 1 || input.deviceName.length > 160) {
            throw new MobileApiError(400, 'MOBILE_AUTH_REQUEST_INVALID', 'Mobile challenge request is invalid');
        }
        assertOptionalBoundedString(input.osVersion, 80, 'osVersion');
        assertOptionalBoundedString(input.appVersion, 80, 'appVersion');
        assertOptionalMobilePublicKey(input.publicKey);
        let workspace;
        try {
            workspace = tokenService.verifyWorkspaceToken(input.workspaceToken, Math.floor(now().getTime() / 1_000));
        } catch {
            await padPublicResponse(startedAt, minimumPublicLatencyMs);
            throw new MobileApiError(401, 'MOBILE_AUTH_FAILED', GENERIC_AUTH_MESSAGE);
        }

        const challenge = crypto.randomBytes(32).toString('base64url');
        const challengeDigest = digest(challenge);
        let userId = crypto.randomUUID();
        const deviceId = crypto.randomUUID();
        let eligible = false;

        if (workspace.eligible) {
            try {
                const db = dependencies.tenantDb(workspace.companyId);
                const user = await db.user.findFirst({
                    where: {
                        OR: [
                            { email: identifier },
                            { username: identifier },
                        ],
                    },
                    select: userAuthenticationSelect,
                });
                if (user) {
                    assertEligibleUser(user, true);
                    userId = user.id;
                    eligible = true;
                }
            } catch {
                // User eligibility and tenant storage failures use the same
                // decoy record and public timing as an unknown identifier.
                userId = crypto.randomUUID();
                eligible = false;
            }
        }

        let challengeToken: string;
        try {
            challengeToken = tokenService.issueChallengeToken({
                companyId: workspace.companyId,
                userId,
                deviceId,
                identifierHash: digest(identifier),
                challengeDigest,
                eligible,
                installationId: input.installationId,
                deviceName: input.deviceName,
                platform: input.platform,
                osVersion: input.osVersion || null,
                appVersion: input.appVersion || null,
                publicKey: input.publicKey || null,
            }, Math.floor(now().getTime() / 1_000));
        } catch (error) {
            await padPublicResponse(startedAt, minimumPublicLatencyMs);
            if (error instanceof MobileTokenError) {
                throw new MobileApiError(400, 'MOBILE_AUTH_REQUEST_INVALID', 'Mobile challenge request is invalid');
            }
            throw error;
        }

        const record: MobileChallengeRecord = {
            deviceId,
            challengeDigest,
        };
        try {
            await challenges.store(deviceId, record);
        } catch {
            await padPublicResponse(startedAt, minimumPublicLatencyMs);
            throw new MobileApiError(503, 'MOBILE_AUTH_UNAVAILABLE', 'Mobile authentication is unavailable');
        }
        await padPublicResponse(startedAt, minimumPublicLatencyMs);
        return {
            challenge,
            challengeToken,
            expiresInSeconds: 120,
            integrityVerification: 'METADATA_ONLY' as const,
        };
    }

    async function login(input: {
        challengeToken: string;
        identifier: string;
        password: string;
        integritySignals: unknown;
    }, context: RequestContext) {
        const startedAt = Date.now();
        const identifier = normalizeIdentifier(input.identifier);
        let challenge: ReturnType<typeof tokenService.verifyChallengeToken> | null = null;
        try {
            challenge = tokenService.verifyChallengeToken(input.challengeToken, Math.floor(now().getTime() / 1_000));
        } catch {
            // Keep the public failure path on the same bcrypt cost.
        }
        const lockKey = digest(`mobile:${challenge?.companyId ?? 'decoy'}:${identifier}`);
        const lock = await dependencies.checkAccountLock(lockKey, context.ipAddress);
        if (lock.locked) {
            await bcrypt.compare(input.password, DUMMY_BCRYPT_HASH);
            await padPublicResponse(startedAt, minimumPublicLatencyMs);
            throw new MobileApiError(429, 'MOBILE_AUTH_FAILED', GENERIC_AUTH_MESSAGE);
        }

        let user: any = null;
        let db: any = null;
        let challengeConsumed = false;
        let challengeRecord: MobileChallengeRecord | null = null;
        if (challenge) {
            try {
                challengeRecord = await challenges.consume(challenge.deviceId);
            } catch {
                await bcrypt.compare(input.password, DUMMY_BCRYPT_HASH);
                await padPublicResponse(startedAt, minimumPublicLatencyMs);
                throw new MobileApiError(503, 'MOBILE_AUTH_UNAVAILABLE', 'Mobile authentication is unavailable');
            }
        }
        if (
            challenge?.eligible
            && challengeRecord
            && challengeRecord.deviceId === challenge.deviceId
            && safeEqual(challenge.identifierHash, digest(identifier))
            && safeEqual(challengeRecord.challengeDigest, challenge.challengeDigest)
        ) {
            try {
                db = dependencies.tenantDb(challenge.companyId);
                user = await currentUser(db, challenge.userId);
                challengeConsumed = true;
            } catch {
                db = null;
                user = null;
            }
        }

        const passwordMatches = await bcrypt.compare(input.password, user?.passwordHash || DUMMY_BCRYPT_HASH);
        let integrityValid = true;
        try {
            assertIntegritySignals(input.integritySignals);
        } catch {
            integrityValid = false;
        }
        try {
            assertEligibleUser(user, true);
        } catch {
            user = null;
        }

        if (!challenge || !challengeConsumed || !user || !passwordMatches || !integrityValid || !db) {
            await dependencies.recordLoginAttempt(lockKey, context.ipAddress, false, challenge?.eligible ? challenge.companyId : undefined, context.userAgent);
            await padPublicResponse(startedAt, minimumPublicLatencyMs);
            throw new MobileApiError(401, 'MOBILE_AUTH_FAILED', GENERIC_AUTH_MESSAGE);
        }

        if (user.mobileDeletionRequestedAt) {
            const privacy = await db.$transaction(async (tx: any) => {
                await lockMobilePrincipal(tx, user.companyId, user.id);
                const current = await currentUser(tx, user.id);
                assertEligibleUser(current, true);
                if (!current.mobileDeletionRequestedAt) {
                    throw new MobileApiError(401, 'MOBILE_AUTH_FAILED', GENERIC_AUTH_MESSAGE);
                }
                const deletionRequest = await tx.mobileDeletionRequest.findFirst({
                    where: { userId: current.id },
                    select: { id: true, status: true },
                });
                if (!deletionRequest) throw new MobileApiError(401, 'MOBILE_AUTH_FAILED', GENERIC_AUTH_MESSAGE);
                const privacyStatusToken = tokenService.issuePrivacyStatusToken({
                    companyId: current.companyId,
                    userId: current.id,
                    deletionRequestId: deletionRequest.id,
                }, Math.floor(now().getTime() / 1_000));
                await writeAudit(tx, current, LogAction.LOGIN, 'MOBILE_PRIVACY_STATUS_AUTHENTICATED', 'MobileDeletionRequest', deletionRequest.id, context, {
                    restricted: true,
                });
                return privacyStatusToken;
            });
            await dependencies.recordLoginAttempt(lockKey, context.ipAddress, true, user.companyId, context.userAgent);
            await padPublicResponse(startedAt, minimumPublicLatencyMs);
            return {
                privacyStatusToken: privacy,
                tokenType: 'Bearer' as const,
                expiresInSeconds: 900,
                access: 'PRIVACY_STATUS_ONLY' as const,
            };
        }

        try {
            assertMobileAccessEnabled(user);
        } catch (error) {
            await dependencies.recordLoginAttempt(lockKey, context.ipAddress, true, user.companyId, context.userAgent);
            await padPublicResponse(startedAt, minimumPublicLatencyMs);
            throw error;
        }

        const sessionId = crypto.randomUUID();
        const refreshGeneration = 1;
        const nowSeconds = Math.floor(now().getTime() / 1_000);
        let activated: { deviceId: string; accessToken: string; refreshToken: string };
        try {
            activated = await db.$transaction(async (tx: any) => {
            await lockMobilePrincipal(tx, user.companyId, user.id);
            const transactionUser = await currentUser(tx, user.id);
            assertEligibleUser(transactionUser);
            assertMobileAccessEnabled(transactionUser);
            const transactionAuthzFingerprint = buildUserAuthorizationVersion(transactionUser);
            const device = await tx.mobileDevice.upsert({
                where: {
                    companyId_userId_installationId: {
                        companyId: user.companyId,
                        userId: user.id,
                        installationId: challenge!.installationId,
                    },
                },
                create: {
                    id: challenge!.deviceId,
                    companyId: transactionUser.companyId,
                    userId: transactionUser.id,
                    installationId: challenge!.installationId,
                    deviceName: challenge!.deviceName,
                    platform: challenge!.platform,
                    osVersion: challenge!.osVersion,
                    appVersion: challenge!.appVersion,
                    publicKey: challenge!.publicKey,
                    sessionId,
                    refreshTokenHash: null,
                    previousRefreshTokenHash: null,
                    refreshGeneration,
                    refreshExpiresAt: new Date(now().getTime() + REFRESH_TTL_MS),
                    authzFingerprint: transactionAuthzFingerprint,
                    integritySignals: input.integritySignals as Prisma.InputJsonValue,
                    integrityVerified: false,
                    riskLevel: 'UNVERIFIED_METADATA',
                    isActive: true,
                    revokedAt: null,
                    revokeReason: null,
                    lastSeenAt: now(),
                },
                update: {
                    deviceName: challenge!.deviceName,
                    platform: challenge!.platform,
                    osVersion: challenge!.osVersion,
                    appVersion: challenge!.appVersion,
                    publicKey: challenge!.publicKey,
                    sessionId,
                    refreshTokenHash: null,
                    previousRefreshTokenHash: null,
                    refreshGeneration,
                    refreshExpiresAt: new Date(now().getTime() + REFRESH_TTL_MS),
                    authzFingerprint: transactionAuthzFingerprint,
                    integritySignals: input.integritySignals as Prisma.InputJsonValue,
                    integrityVerified: false,
                    riskLevel: 'UNVERIFIED_METADATA',
                    isActive: true,
                    revokedAt: null,
                    revokeReason: null,
                    lastSeenAt: now(),
                },
                select: { id: true },
            });
            const accessToken = tokenService.issueAccessToken({
                companyId: transactionUser.companyId,
                userId: transactionUser.id,
                email: transactionUser.email,
                role: transactionUser.role,
                deviceId: device.id,
                deviceSessionId: sessionId,
                authzVersion: transactionAuthzFingerprint,
            }, nowSeconds);
            const refreshToken = tokenService.issueRefreshToken({
                companyId: transactionUser.companyId,
                userId: transactionUser.id,
                deviceId: device.id,
                deviceSessionId: sessionId,
                authzVersion: transactionAuthzFingerprint,
                refreshGeneration,
            }, nowSeconds);
            const storedRefresh = await tx.mobileDevice.updateMany({
                where: { id: device.id, userId: transactionUser.id, sessionId, isActive: true, revokedAt: null },
                data: { refreshTokenHash: digest(refreshToken) },
            });
            if (storedRefresh.count !== 1) throw new MobileApiError(401, 'MOBILE_AUTH_FAILED', GENERIC_AUTH_MESSAGE);
            await writeAudit(tx, transactionUser, LogAction.LOGIN, 'MOBILE_LOGIN', 'MobileDevice', device.id, context, {
                platform: (input.integritySignals as MobileIntegritySignals).provider,
                integrityVerification: 'METADATA_ONLY',
            });
                return { deviceId: device.id, accessToken, refreshToken };
            });
        } catch (error) {
            if ((error as { code?: string })?.code === 'P2002') {
                await dependencies.recordLoginAttempt(lockKey, context.ipAddress, true, user.companyId, context.userAgent);
                await padPublicResponse(startedAt, minimumPublicLatencyMs);
                throw new MobileApiError(401, 'MOBILE_AUTH_FAILED', GENERIC_AUTH_MESSAGE);
            }
            throw error;
        }
        await dependencies.recordLoginAttempt(lockKey, context.ipAddress, true, user.companyId, context.userAgent);
        await padPublicResponse(startedAt, minimumPublicLatencyMs);
        return {
            accessToken: activated.accessToken,
            refreshToken: activated.refreshToken,
            tokenType: 'Bearer' as const,
            expiresInSeconds: 900,
            deviceId: activated.deviceId,
            deviceSessionId: sessionId,
            integrityVerification: 'METADATA_ONLY' as const,
        };
    }

    async function authenticate(accessToken: string): Promise<MobileAuthContext> {
        let claims: MobileAccessClaims;
        try {
            claims = tokenService.verifyAccessToken(accessToken, Math.floor(now().getTime() / 1_000));
        } catch (error) {
            if (error instanceof MobileTokenError) {
                throw new MobileApiError(401, 'MOBILE_TOKEN_INVALID', 'Mobile access token is invalid or expired');
            }
            throw error;
        }
        const db = dependencies.tenantDb(claims.companyId);
        const user = await currentUser(db, claims.userId);
        assertEligibleUser(user);
        assertMobileAccessEnabled(user);
        const authzFingerprint = buildUserAuthorizationVersion(user);
        if (!safeEqual(claims.authzVersion, authzFingerprint)) {
            throw new MobileApiError(401, 'MOBILE_AUTHORIZATION_CHANGED', 'Authorization changed; sign in again');
        }
        const device = await db.mobileDevice.findFirst({
            where: {
                id: claims.deviceId,
                userId: claims.userId,
                sessionId: claims.deviceSessionId,
                isActive: true,
                revokedAt: null,
                refreshExpiresAt: { gt: now() },
            },
            select: {
                id: true,
                sessionId: true,
                userId: true,
                companyId: true,
                platform: true,
                authzFingerprint: true,
            },
        });
        if (!device?.sessionId || !device.authzFingerprint || !safeEqual(device.authzFingerprint, authzFingerprint)) {
            throw new MobileApiError(401, 'MOBILE_DEVICE_NOT_AUTHORIZED', 'Mobile device session is not authorized');
        }
        return {
            claims,
            accessToken,
            authzFingerprint,
            device: {
                id: device.id,
                sessionId: device.sessionId,
                userId: device.userId,
                companyId: device.companyId,
                platform: device.platform,
            },
            user: {
                id: user.id,
                companyId: user.companyId,
                email: user.email,
                name: user.name,
                role: user.role,
                rank: user.rank,
            },
        };
    }

    async function refresh(refreshToken: string, context: RequestContext) {
        let claims;
        try {
            claims = tokenService.verifyRefreshToken(refreshToken, Math.floor(now().getTime() / 1_000));
        } catch {
            throw new MobileApiError(401, 'MOBILE_REFRESH_INVALID', 'Mobile refresh token is invalid or expired');
        }
        const db = dependencies.tenantDb(claims.companyId);
        const outcome = await db.$transaction(async (tx: any) => {
            const device = await tx.mobileDevice.findFirst({
                where: {
                    id: claims.deviceId,
                    userId: claims.userId,
                    sessionId: claims.deviceSessionId,
                    isActive: true,
                    revokedAt: null,
                },
            });
            const presentedHash = digest(refreshToken);
            if (
                !device
                || !device.refreshTokenHash
                || !safeEqual(device.refreshTokenHash, presentedHash)
                || device.refreshGeneration !== claims.refreshGeneration
            ) {
                if (device) {
                    await revokeRefreshSecurityState(tx, claims, device.id, 'REFRESH_REPLAY', context);
                }
                return { error: 'MOBILE_REFRESH_INVALID' as const };
            }
            const user = await tx.user.findFirst({ where: { id: claims.userId }, select: userAuthenticationSelect });
            try {
                assertEligibleUser(user);
            } catch {
                await revokeRefreshSecurityState(tx, claims, device.id, 'ACCOUNT_NOT_ELIGIBLE', context);
                return { error: 'MOBILE_REFRESH_INVALID' as const };
            }
            if (featureEnabled(user, 'mobileAccessDisabled')) {
                return { error: 'MOBILE_ACCESS_DISABLED' as const };
            }
            const authzFingerprint = buildUserAuthorizationVersion(user);
            if (!safeEqual(claims.authzVersion, authzFingerprint) || !safeEqual(device.authzFingerprint || '', authzFingerprint)) {
                await revokeRefreshSecurityState(tx, claims, device.id, 'AUTHORIZATION_CHANGED', context);
                return { error: 'MOBILE_AUTHORIZATION_CHANGED' as const };
            }
            const nextGeneration = claims.refreshGeneration + 1;
            const nowSeconds = Math.floor(now().getTime() / 1_000);
            const nextRefreshToken = tokenService.issueRefreshToken({
                companyId: claims.companyId,
                userId: claims.userId,
                deviceId: claims.deviceId,
                deviceSessionId: claims.deviceSessionId,
                authzVersion: authzFingerprint,
                refreshGeneration: nextGeneration,
            }, nowSeconds);
            const accessToken = tokenService.issueAccessToken({
                companyId: user.companyId,
                userId: user.id,
                email: user.email,
                role: user.role,
                deviceId: device.id,
                deviceSessionId: device.sessionId,
                authzVersion: authzFingerprint,
            }, nowSeconds);
            const rotated = await tx.mobileDevice.updateMany({
                where: { id: device.id, userId: user.id, refreshTokenHash: presentedHash, refreshGeneration: claims.refreshGeneration },
                data: {
                    previousRefreshTokenHash: presentedHash,
                    refreshTokenHash: digest(nextRefreshToken),
                    refreshGeneration: nextGeneration,
                    refreshExpiresAt: new Date(now().getTime() + REFRESH_TTL_MS),
                    lastSeenAt: now(),
                },
            });
            if (rotated.count !== 1) {
                // A second request may have passed the valid read before the
                // winner committed its CAS. Revoke after the failed CAS in the
                // same transaction so no token issued by either request remains
                // usable once the loser commits.
                await revokeRefreshSecurityState(tx, claims, device.id, 'REFRESH_CAS_LOSS', context);
                return { error: 'MOBILE_REFRESH_INVALID' as const };
            }
            await writeAudit(tx, user, LogAction.UPDATE, 'MOBILE_REFRESH_ROTATED', 'MobileDevice', device.id, context, {
                refreshGeneration: nextGeneration,
            });
            return { accessToken, refreshToken: nextRefreshToken, tokenType: 'Bearer' as const, expiresInSeconds: 900 };
        });
        if ('error' in outcome) {
            if (outcome.error === 'MOBILE_ACCESS_DISABLED') {
                throw new MobileApiError(403, outcome.error, 'Mobile access is disabled');
            }
            if (outcome.error === 'MOBILE_AUTHORIZATION_CHANGED') {
                throw new MobileApiError(401, outcome.error, 'Authorization changed; sign in again');
            }
            throw new MobileApiError(401, outcome.error, 'Mobile refresh token is invalid or expired');
        }
        return outcome;
    }

    async function registerCurrentDevice(auth: MobileAuthContext, input: {
        deviceId: string;
        deviceName: string;
        osVersion?: string;
        appVersion?: string;
        publicKey?: string;
    }, context: RequestContext) {
        if (input.deviceId !== auth.device.id) throw new MobileApiError(404, 'MOBILE_DEVICE_NOT_FOUND', 'Mobile device not found');
        const db = dependencies.tenantDb(auth.user.companyId);
        assertOptionalBoundedString(input.osVersion, 80, 'osVersion');
        assertOptionalBoundedString(input.appVersion, 80, 'appVersion');
        assertOptionalMobilePublicKey(input.publicKey);
        const updated = await db.$transaction(async (tx: any) => {
            const currentDevice = await tx.mobileDevice.findFirst({
                where: {
                    id: auth.device.id,
                    userId: auth.user.id,
                    sessionId: auth.device.sessionId,
                    isActive: true,
                    revokedAt: null,
                },
                select: { id: true, publicKey: true },
            });
            if (!currentDevice) return false;
            if (input.publicKey !== undefined && input.publicKey !== currentDevice.publicKey) {
                throw new MobileApiError(
                    409,
                    'MOBILE_DEVICE_KEY_ROTATION_REQUIRES_REENROLLMENT',
                    'Device signing key changes require re-enrollment',
                );
            }
            const result = await tx.mobileDevice.updateMany({
                where: { id: auth.device.id, userId: auth.user.id, sessionId: auth.device.sessionId, isActive: true, revokedAt: null },
                data: {
                    deviceName: input.deviceName,
                    osVersion: input.osVersion || null,
                    appVersion: input.appVersion || null,
                    lastSeenAt: now(),
                },
            });
            if (result.count !== 1) return false;
            await writeAudit(tx, auth.user, LogAction.UPDATE, 'MOBILE_DEVICE_REGISTERED', 'MobileDevice', auth.device.id, context);
            return true;
        });
        if (!updated) throw new MobileApiError(404, 'MOBILE_DEVICE_NOT_FOUND', 'Mobile device not found');
        return { deviceId: auth.device.id, status: 'ACTIVE' as const };
    }

    async function revokeDevice(auth: MobileAuthContext, deviceId: string, context: RequestContext, reason = 'USER_REVOKED') {
        assertUuid(deviceId, 'deviceId');
        const db = dependencies.tenantDb(auth.user.companyId);
        const revoked = await db.$transaction(async (tx: any) => {
            const result = await tx.mobileDevice.updateMany({
                where: {
                    id: deviceId,
                    userId: auth.user.id,
                    ...(deviceId === auth.device.id ? { sessionId: auth.device.sessionId } : {}),
                    isActive: true,
                    revokedAt: null,
                },
                data: {
                    isActive: false,
                    revokedAt: now(),
                    revokeReason: reason,
                    refreshTokenHash: null,
                    previousRefreshTokenHash: null,
                    refreshExpiresAt: null,
                },
            });
            if (result.count !== 1) return false;
            await tx.mobilePushToken.updateMany({
                where: { deviceId, userId: auth.user.id, revokedAt: null },
                data: { revokedAt: now() },
            });
            await writeAudit(tx, auth.user, reason === 'LOGOUT' ? LogAction.LOGOUT : LogAction.DELETE, reason === 'LOGOUT' ? 'MOBILE_LOGOUT' : 'MOBILE_DEVICE_REVOKED', 'MobileDevice', deviceId, context);
            return true;
        });
        if (!revoked) throw new MobileApiError(404, 'MOBILE_DEVICE_NOT_FOUND', 'Mobile device not found');
        return { revoked: true };
    }

    async function registerPushToken(auth: MobileAuthContext, registration: {
        deviceId: string;
        platform: 'APNS' | 'FCM';
        token: string;
        registeredAt: string;
    }, context: RequestContext) {
        if (registration.deviceId !== auth.device.id) throw new MobileApiError(404, 'MOBILE_DEVICE_NOT_FOUND', 'Mobile device not found');
        if ((registration.platform === 'APNS' && !/^[a-fA-F0-9]{64}$/.test(registration.token))
            || (registration.platform === 'FCM'
                && (registration.token.length < 32 || !/^[A-Za-z0-9_:.-]+$/.test(registration.token)))) {
            throw new MobileApiError(400, 'MOBILE_PUSH_REGISTRATION_INVALID', 'Push registration is invalid');
        }
        const registeredAt = new Date(registration.registeredAt);
        if (!Number.isFinite(registeredAt.getTime())
            || registeredAt.getTime() > now().getTime() + 5 * 60_000
            || registeredAt.getTime() < now().getTime() - 30 * 24 * 60 * 60_000) {
            throw new MobileApiError(400, 'MOBILE_PUSH_REGISTRATION_INVALID', 'Push registration timestamp is invalid');
        }
        const db = dependencies.tenantDb(auth.user.companyId);
        try {
            return await db.$transaction(async (tx: any) => {
                const current = await currentUser(tx, auth.user.id);
                assertEligibleUser(current);
                assertMobileAccessEnabled(current);
                if (featureEnabled(current, 'mobilePushRegistrationDisabled')) {
                    throw new MobileApiError(403, 'MOBILE_PUSH_DISABLED', 'Mobile push registration is disabled');
                }
                // A conditional write acquires the same PostgreSQL row lock as
                // revokeDevice(). Registration first means revoke waits and
                // revokes the committed token; revocation first makes this CAS
                // return zero. A revoked device can therefore never be reopened
                // by a late token registration transaction.
                const activeDevice = await tx.mobileDevice.updateMany({
                    where: { id: auth.device.id, userId: auth.user.id, sessionId: auth.device.sessionId, isActive: true, revokedAt: null },
                    data: { lastSeenAt: now() },
                });
                if (activeDevice.count !== 1) throw new MobileApiError(404, 'MOBILE_DEVICE_NOT_FOUND', 'Mobile device not found');
                const ownedDevice = await tx.mobileDevice.findFirst({
                    where: { id: auth.device.id, userId: auth.user.id, sessionId: auth.device.sessionId, isActive: true, revokedAt: null },
                    select: { id: true, platform: true },
                });
                if (!ownedDevice) throw new MobileApiError(404, 'MOBILE_DEVICE_NOT_FOUND', 'Mobile device not found');
                const expectedPlatform = ownedDevice.platform === 'IOS' ? 'APNS'
                    : ownedDevice.platform === 'ANDROID' ? 'FCM'
                        : null;
                if (registration.platform !== expectedPlatform) {
                    throw new MobileApiError(400, 'MOBILE_PUSH_REGISTRATION_INVALID', 'Push provider does not match the enrolled device platform');
                }
                const tokenHash = digest(registration.token);
                const conflicting = await tx.mobilePushToken.findFirst({
                    where: { tokenHash },
                    select: { id: true, deviceId: true, userId: true },
                });
                if (conflicting && (conflicting.deviceId !== auth.device.id || conflicting.userId !== auth.user.id)) {
                    throw new MobileApiError(404, 'MOBILE_DEVICE_NOT_FOUND', 'Mobile device not found');
                }
                const existing = await tx.mobilePushToken.findFirst({
                    where: { deviceId: auth.device.id, platform: registration.platform },
                    select: { id: true },
                });
                const data = {
                    tokenCiphertext: encryptPushToken(registration.token),
                    tokenHash,
                    registeredAt,
                    lastSeenAt: now(),
                    revokedAt: null,
                };
                if (existing) {
                    await tx.mobilePushToken.update({ where: { id: existing.id }, data });
                } else {
                    await tx.mobilePushToken.create({
                        data: {
                            ...data,
                            companyId: auth.user.companyId,
                            userId: auth.user.id,
                            deviceId: auth.device.id,
                            platform: registration.platform,
                        },
                    });
                }
                await writeAudit(tx, auth.user, LogAction.UPDATE, 'MOBILE_PUSH_TOKEN_REGISTERED', 'MobileDevice', auth.device.id, context, {
                    platform: registration.platform,
                });
                return { deviceId: auth.device.id, platform: registration.platform, status: 'REGISTERED' as const };
            });
        } catch (error) {
            if (error instanceof MobileApiError) throw error;
            if ((error as { code?: string })?.code === 'P2002') {
                throw new MobileApiError(404, 'MOBILE_DEVICE_NOT_FOUND', 'Mobile device not found');
            }
            throw error;
        }
    }

    return {
        tokenService,
        discoverWorkspace,
        issueChallenge,
        login,
        authenticate,
        refresh,
        registerCurrentDevice,
        revokeDevice,
        registerPushToken,
    };
}

export const mobileAuthService = createMobileAuthService({
    globalDb: prisma,
    tenantDb: getTenantPrisma,
    // index.ts calls validateConfig() before accepting traffic. The sentinel
    // avoids import-time crashes in isolated unit tests; it is never a valid
    // production configuration.
    tokenSecret: config.jwtSecret || 'unconfigured-mobile-token-secret-do-not-use',
    checkAccountLock: authService.checkAccountLock.bind(authService),
    recordLoginAttempt: authService.recordLoginAttempt.bind(authService),
});
