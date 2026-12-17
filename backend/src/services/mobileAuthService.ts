import bcrypt from 'bcryptjs';
import crypto from 'crypto';
import { LogAction, Prisma, UserRole } from '@prisma/client';
import {
    MOBILE_CURRENT_CONTRACT_VERSION,
    MOBILE_CURRENT_PROTOCOL_VERSION,
    MOBILE_MINIMUM_CONTRACT_VERSION,
    MOBILE_SCHEMA_VERSION,
    type MobileAccountAccess,
    type MobileLoginResponse,
    type MobileLoginV2Response,
    type MobilePrivacyLoginResponse,
    type MobilePushRegistration,
} from '@neryth/shared/mobile';
import { prisma } from '../config/database';
import { config } from '../config';
import { getTenantPrisma, type TenantPrismaClient } from '../config/tenantPrisma';
import {
    authService,
    countLiveMobileDevices,
    countLiveWebSessions,
    MAX_ACTIVE_DEVICES_PER_USER,
} from './authService';
import {
    buildUserAuthorizationVersion,
    COMPANY_AUTHENTICATION_STATE_SELECT,
    isUserAuthenticationEligible,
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
import { MobileApiError } from './mobileApiError';
import {
    assertMobileDomainMutationAllowed,
    lockMobileAccountAuthority,
    MOBILE_ACCOUNT_AUTHORITY_PRINCIPAL_SELECT,
    readMobileAccountAuthority,
    type MobileAccountAuthorityTransactionDb,
    type MobileAccountAuthorityPrincipal,
} from './mobileAccountAuthorityService';

export type { MobileChallengeRecord, MobileChallengeStore } from './mobileChallengeStore';
export { MobileApiError } from './mobileApiError';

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
type RequestContext = { ipAddress: string; userAgent: string; requestId?: string };
type MobileDataClient = TenantPrismaClient;
type MobileRank = {
    id: string;
    name: string;
    level: number;
    maxManageableLevel: number | null;
    canManagePersonnel: boolean;
    permissions: string[];
    canApprove: boolean;
    canAssignPermissions: boolean;
    canCreateRanks: boolean;
    updatedAt: Date;
    department: string;
} | null;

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
    contractVersion: 1 | 2;
    accountAccess: MobileAccountAccess;
    accountAccessRevision: string;
    device: { id: string; sessionId: string; userId: string; companyId: string; platform: string };
    user: { id: string; companyId: string; email: string; name: string; role: UserRole; rank: MobileRank };
};

function digest(value: string): string {
    return crypto.createHash('sha256').update(value).digest('hex');
}

function safeEqual(left: string, right: string): boolean {
    const leftBuffer = Buffer.from(left);
    const rightBuffer = Buffer.from(right);
    return leftBuffer.length === rightBuffer.length && crypto.timingSafeEqual(leftBuffer, rightBuffer);
}

function hasPrismaErrorCode(error: unknown, code: string): boolean {
    return Boolean(error && typeof error === 'object' && (error as { code?: unknown }).code === code);
}

function normalizeIdentifier(value: string): string {
    return value.trim().toLowerCase();
}

function assertUuid(value: string, label: string): void {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)) {
        throw new MobileApiError(400, 'MOBILE_AUTH_REQUEST_INVALID', `${label} must be a UUID`);
    }
}

function assertOptionalBoundedString(value: string | undefined, maximum: number, label: string): void {
    if (value !== undefined && (value.length === 0 || value.length > maximum)) {
        throw new MobileApiError(400, 'MOBILE_AUTH_REQUEST_INVALID', `${label} is invalid`);
    }
}

function assertOptionalMobilePublicKey(value: string | undefined): void {
    if (value !== undefined && !isValidMobileChallengePublicKey(value)) {
        throw new MobileApiError(400, 'MOBILE_AUTH_REQUEST_INVALID', 'publicKey is invalid');
    }
}

function featureEnabled(user: { company?: { features?: unknown } } | null, key: string): boolean {
    const features = user?.company?.features;
    return Boolean(features && typeof features === 'object' && !Array.isArray(features) && (features as Record<string, unknown>)[key] === true);
}

function assertIntegritySignals(value: unknown): asserts value is MobileIntegritySignals {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
        throw new MobileApiError(401, 'MOBILE_AUTH_FAILED', GENERIC_AUTH_MESSAGE);
    }
    const record = value as Record<string, unknown>;
    if (
        Object.keys(record).some((key) => !['provider', 'verdict', 'keyId', 'generatedAt'].includes(key))
        || !['APP_ATTEST', 'PLAY_INTEGRITY', 'UNAVAILABLE'].includes(String(record.provider))
        || typeof record.verdict !== 'string' || record.verdict.length < 1 || record.verdict.length > 128
        || typeof record.generatedAt !== 'string' || !Number.isFinite(Date.parse(record.generatedAt))
        || (record.keyId !== undefined && (typeof record.keyId !== 'string' || record.keyId.length > 256))
        || Buffer.byteLength(JSON.stringify(value), 'utf8') > 4_096
    ) throw new MobileApiError(401, 'MOBILE_AUTH_FAILED', GENERIC_AUTH_MESSAGE);
}

const userAuthenticationSelect = MOBILE_ACCOUNT_AUTHORITY_PRINCIPAL_SELECT;
type MobileUser = MobileAccountAuthorityPrincipal;

type MobileAuthDependencies = {
    /**
     * Pre-auth discovery only: this narrow delegate may resolve a company
     * domain, but it cannot query user, device, refresh, or facility data.
     */
    workspaceDiscoveryDb: {
        company: {
            findFirst(args: unknown): Promise<{
                id: string;
                isActive: boolean;
                status: string;
                subscriptionEndDate: Date | null;
                trialEndsAt: Date | null;
            } | null>;
        };
    };
    tenantDb: (companyId: string) => TenantPrismaClient;
    tokenSecret: string;
    challengeStore?: MobileChallengeStore;
    minimumPublicLatencyMs?: number;
    monotonicNowMs?: () => number;
    delay?: (milliseconds: number) => Promise<void>;
    now?: () => Date;
    checkAccountLock: typeof authService.checkAccountLock;
    recordLoginAttempt: typeof authService.recordLoginAttempt;
};

export function createMobileAuthService(dependencies: MobileAuthDependencies) {
    const tokenService = createMobileTokenService(dependencies.tokenSecret);
    const challenges = dependencies.challengeStore ?? mobileChallengeStore;
    const now = dependencies.now ?? (() => new Date());
    const minimumPublicLatencyMs = dependencies.minimumPublicLatencyMs ?? PUBLIC_MIN_LATENCY_MS;
    const monotonicNowMs = dependencies.monotonicNowMs ?? (() => {
        const [seconds, nanoseconds] = process.hrtime();
        return (seconds * 1_000) + (nanoseconds / 1_000_000);
    });
    const delay = dependencies.delay ?? ((milliseconds: number) => new Promise<void>((resolve) => {
        setTimeout(resolve, milliseconds);
    }));
    const pushEncryptionKey = crypto.createHash('sha256').update(`neryth-mobile-push-token:${dependencies.tokenSecret}`).digest();

    async function padPublicResponse(startedAt: number): Promise<void> {
        const remaining = minimumPublicLatencyMs - (monotonicNowMs() - startedAt);
        if (remaining > 0) await delay(remaining);
    }

    function encryptPushToken(value: string): string {
        const iv = crypto.randomBytes(12);
        const cipher = crypto.createCipheriv('aes-256-gcm', pushEncryptionKey, iv);
        const ciphertext = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
        return ['v1', iv.toString('base64url'), ciphertext.toString('base64url'), cipher.getAuthTag().toString('base64url')].join('.');
    }

    async function writeAudit(db: MobileDataClient, user: { id: string; name: string; companyId: string }, action: LogAction, eventCode: string, entityId: string | null, context: RequestContext, metadata: Record<string, unknown> = {}, entityType = 'MobileDevice'): Promise<void> {
        await db.activityLog.create({
            data: {
                userId: user.id, userNameSnapshot: user.name, action, entityType, entityId,
                description: eventCode, eventCode, category: 'USER_SESSION', metadata: metadata as Prisma.InputJsonValue,
                companyId: user.companyId, ipAddress: context.ipAddress, requestId: context.requestId, outcome: 'SUCCESS',
            },
        });
    }

    async function currentUser(db: MobileDataClient, userId: string): Promise<MobileUser | null> {
        return db.user.findFirst({ where: { id: userId }, select: userAuthenticationSelect });
    }

    function assertLoginContractVersion(contractVersion: number): asserts contractVersion is 1 | 2 {
        if (contractVersion !== MOBILE_MINIMUM_CONTRACT_VERSION
            && contractVersion !== MOBILE_CURRENT_CONTRACT_VERSION) {
            throw new MobileApiError(
                426,
                'MOBILE_CONTRACT_UNSUPPORTED',
                `Mobile contract is unsupported; use version ${MOBILE_MINIMUM_CONTRACT_VERSION} or ${MOBILE_CURRENT_CONTRACT_VERSION}`,
            );
        }
    }

    async function recordLoginAttemptSafely(
        lockKey: string,
        context: RequestContext,
        succeeded: boolean,
        companyId: string,
    ): Promise<void> {
        try {
            await dependencies.recordLoginAttempt(lockKey, context.ipAddress, succeeded, companyId, context.userAgent);
        } catch {
            // Login result shape must not become an account or infrastructure oracle.
        }
    }

    function assertIdentityEligible(
        user: MobileUser | null,
        allowDeletionPending = false,
    ): asserts user is MobileUser {
        if (!user
            || !user.company
            || !isUserAuthenticationEligible(user, { allowMobileDeletionPending: allowDeletionPending })) {
            throw new MobileApiError(401, 'MOBILE_AUTH_FAILED', GENERIC_AUTH_MESSAGE);
        }
    }

    async function lockMobilePrincipal(db: MobileDataClient, companyId: string, userId: string): Promise<void> {
        await db.$queryRaw(Prisma.sql`
            SELECT "id"
            FROM "users"
            WHERE "companyId" = ${companyId}
              AND "id" = ${userId}
            FOR UPDATE
        `);
    }

    function assertMobileAccessEnabled(user: Pick<MobileUser, 'company'> | null): void {
        if (featureEnabled(user, 'mobileAccessDisabled')) throw new MobileApiError(403, 'MOBILE_ACCESS_DISABLED', 'Mobile access is disabled');
    }

    async function revokeRefreshSecurityState(db: MobileDataClient, claims: { companyId: string; userId: string }, deviceId: string, reason: RefreshRevocationReason, context: RequestContext): Promise<boolean> {
        const revokedAt = now();
        const revoked = await db.mobileDevice.updateMany({
            where: { id: deviceId, companyId: claims.companyId, userId: claims.userId, isActive: true, revokedAt: null },
            data: { isActive: false, revokedAt, revokeReason: reason, refreshTokenHash: null, previousRefreshTokenHash: null, refreshExpiresAt: null },
        });
        if (revoked.count !== 1) return false;
        await db.mobilePushToken.updateMany({ where: { deviceId, companyId: claims.companyId, userId: claims.userId, revokedAt: null }, data: { revokedAt } });
        await db.activityLog.create({
            data: {
                action: LogAction.UPDATE, entityType: 'MobileDevice', entityId: deviceId, description: REFRESH_REVOCATION_EVENTS[reason],
                eventCode: REFRESH_REVOCATION_EVENTS[reason], category: 'USER_SESSION', metadata: { reason } as Prisma.InputJsonValue,
                companyId: claims.companyId, requestId: context.requestId, outcome: 'REVOKED',
            },
        });
        return true;
    }

    async function discoverWorkspace(workspace: string) {
        const startedAt = monotonicNowMs();
        const normalized = workspace.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/+$/, '');
        if (normalized.length < 2 || normalized.length > 255 || !/^[a-z0-9.-]+$/.test(normalized)) {
            await padPublicResponse(startedAt);
            throw new MobileApiError(400, 'MOBILE_AUTH_REQUEST_INVALID', 'Workspace is invalid');
        }
        let company: {
            id: string;
            isActive: boolean;
            status: string;
            subscriptionEndDate: Date | null;
            trialEndsAt: Date | null;
        } | null = null;
        try {
            company = await dependencies.workspaceDiscoveryDb.company.findFirst({
                where: { OR: [{ subdomain: normalized }, { customDomain: normalized }] },
                select: { id: true, ...COMPANY_AUTHENTICATION_STATE_SELECT },
            });
        } catch { /* return a padded decoy response rather than an infrastructure oracle */ }
        // Existence is sealed inside an opaque token. Lifecycle eligibility is
        // deliberately evaluated only after credential and integrity proof.
        const eligible = Boolean(company);
        const workspaceToken = tokenService.issueWorkspaceToken(company?.id ?? crypto.randomUUID(), eligible, Math.floor(now().getTime() / 1_000));
        await padPublicResponse(startedAt);
        return { workspaceToken, expiresInSeconds: 300, next: 'CHALLENGE' as const };
    }

    async function issueChallenge(input: { workspaceToken: string; identifier: string; installationId: string; deviceName: string; platform: 'IOS' | 'ANDROID'; osVersion?: string; appVersion?: string; publicKey?: string }) {
        const startedAt = monotonicNowMs();
        assertUuid(input.installationId, 'installationId');
        const identifier = normalizeIdentifier(input.identifier);
        if (identifier.length < 2 || identifier.length > 320 || input.deviceName.length < 1 || input.deviceName.length > 160) throw new MobileApiError(400, 'MOBILE_AUTH_REQUEST_INVALID', 'Mobile challenge request is invalid');
        assertOptionalBoundedString(input.osVersion, 80, 'osVersion');
        assertOptionalBoundedString(input.appVersion, 80, 'appVersion');
        assertOptionalMobilePublicKey(input.publicKey);
        let workspace;
        try {
            workspace = tokenService.verifyWorkspaceToken(input.workspaceToken, Math.floor(now().getTime() / 1_000));
        } catch {
            await padPublicResponse(startedAt);
            throw new MobileApiError(401, 'MOBILE_AUTH_FAILED', GENERIC_AUTH_MESSAGE);
        }
        const challenge = crypto.randomBytes(32).toString('base64url');
        const challengeDigest = digest(challenge);
        const deviceId = crypto.randomUUID();
        let userId: string = crypto.randomUUID();
        let eligible = false;
        if (workspace.eligible) {
            try {
                const user = await dependencies.tenantDb(workspace.companyId).user.findFirst({
                    where: { OR: [{ email: identifier }, { username: identifier }] }, select: { id: true },
                });
                if (user) {
                    userId = user.id;
                    eligible = true;
                }
            } catch { /* unknown identifiers and lookup failures share the same decoy shape */ }
        }
        let challengeToken: string;
        try {
            challengeToken = tokenService.issueChallengeToken({
                companyId: workspace.companyId, userId, deviceId, identifierHash: digest(identifier), challengeDigest, eligible,
                installationId: input.installationId, deviceName: input.deviceName, platform: input.platform,
                osVersion: input.osVersion ?? null, appVersion: input.appVersion ?? null, publicKey: input.publicKey ?? null,
            }, Math.floor(now().getTime() / 1_000));
        } catch (error) {
            await padPublicResponse(startedAt);
            if (!(error instanceof MobileTokenError)) throw error;
            throw new MobileApiError(400, 'MOBILE_AUTH_REQUEST_INVALID', 'Mobile challenge request is invalid');
        }
        try {
            await challenges.store(deviceId, { deviceId, challengeDigest });
        } catch {
            await padPublicResponse(startedAt);
            throw new MobileApiError(503, 'MOBILE_AUTH_UNAVAILABLE', 'Mobile authentication is unavailable');
        }
        await padPublicResponse(startedAt);
        return { challenge, challengeToken, expiresInSeconds: 120, integrityVerification: 'METADATA_ONLY' as const };
    }

    async function login(
        input: { challengeToken: string; identifier: string; password: string; integritySignals: unknown },
        context: RequestContext,
        contractVersion = MOBILE_MINIMUM_CONTRACT_VERSION,
    ): Promise<MobileLoginResponse | MobilePrivacyLoginResponse | MobileLoginV2Response> {
        assertLoginContractVersion(contractVersion);
        const startedAt = monotonicNowMs();
        const identifier = normalizeIdentifier(input.identifier);
        let challenge: ReturnType<typeof tokenService.verifyChallengeToken> | null = null;
        try { challenge = tokenService.verifyChallengeToken(input.challengeToken, Math.floor(now().getTime() / 1_000)); } catch { /* dummy bcrypt below */ }
        const lockKey = digest(`mobile:${challenge?.companyId ?? 'decoy'}:${identifier}`);
        if (challenge?.eligible) {
            let lock: Awaited<ReturnType<typeof dependencies.checkAccountLock>>;
            try {
                lock = await dependencies.checkAccountLock(lockKey, challenge.companyId, context.ipAddress);
            } catch {
                await bcrypt.compare(input.password, DUMMY_BCRYPT_HASH);
                await padPublicResponse(startedAt);
                throw new MobileApiError(401, 'MOBILE_AUTH_FAILED', GENERIC_AUTH_MESSAGE);
            }
            if (lock.locked) {
                await bcrypt.compare(input.password, DUMMY_BCRYPT_HASH);
                await padPublicResponse(startedAt);
                throw new MobileApiError(401, 'MOBILE_AUTH_FAILED', GENERIC_AUTH_MESSAGE);
            }
        }
        let record: MobileChallengeRecord | null = null;
        if (challenge) {
            try { record = await challenges.consume(challenge.deviceId); } catch {
                await bcrypt.compare(input.password, DUMMY_BCRYPT_HASH);
                await padPublicResponse(startedAt);
                throw new MobileApiError(503, 'MOBILE_AUTH_UNAVAILABLE', 'Mobile authentication is unavailable');
            }
        }
        let db: TenantPrismaClient | null = null;
        let user: MobileUser | null = null;
        if (challenge?.eligible && record && record.deviceId === challenge.deviceId && safeEqual(record.challengeDigest, challenge.challengeDigest) && safeEqual(challenge.identifierHash, digest(identifier))) {
            try {
                db = dependencies.tenantDb(challenge.companyId);
                user = await currentUser(db, challenge.userId);
            } catch { db = null; user = null; }
        }
        const passwordMatches = await bcrypt.compare(input.password, user?.passwordHash ?? DUMMY_BCRYPT_HASH);
        let integritySignalsValid = true;
        try { assertIntegritySignals(input.integritySignals); } catch { integritySignalsValid = false; }
        if (!challenge || !record || !db || !user || !passwordMatches || !integritySignalsValid) {
            if (challenge?.eligible) await recordLoginAttemptSafely(lockKey, context, false, challenge.companyId);
            await padPublicResponse(startedAt);
            throw new MobileApiError(401, 'MOBILE_AUTH_FAILED', GENERIC_AUTH_MESSAGE);
        }
        if (user.mobileDeletionRequestedAt) {
            const privacyStatusToken = await db.$transaction(async (tx) => {
                const tenantTx = tx as unknown as MobileDataClient;
                await lockMobilePrincipal(tenantTx, user.companyId, user.id);
                const current = await currentUser(tenantTx, user.id);
                if (!current
                    || !safeEqual(current.passwordHash, user.passwordHash)
                    || !current.mobileDeletionRequestedAt) {
                    throw new MobileApiError(401, 'MOBILE_AUTH_FAILED', GENERIC_AUTH_MESSAGE);
                }
                const deletionRequest = await tx.mobileDeletionRequest.findFirst({
                    where: { companyId: current.companyId, userId: current.id },
                    select: { id: true },
                });
                if (!deletionRequest) throw new MobileApiError(401, 'MOBILE_AUTH_FAILED', GENERIC_AUTH_MESSAGE);
                const token = tokenService.issuePrivacyStatusToken({
                    companyId: current.companyId,
                    userId: current.id,
                    deletionRequestId: deletionRequest.id,
                }, Math.floor(now().getTime() / 1_000));
                await writeAudit(
                    tenantTx,
                    current,
                    LogAction.LOGIN,
                    'MOBILE_PRIVACY_STATUS_AUTHENTICATED',
                    deletionRequest.id,
                    context,
                    { restricted: true },
                    'MobileDeletionRequest',
                );
                return token;
            }).catch(async (error: unknown) => {
                await recordLoginAttemptSafely(lockKey, context, false, user.companyId);
                await padPublicResponse(startedAt);
                throw error;
            });
            await recordLoginAttemptSafely(lockKey, context, true, user.companyId);
            await padPublicResponse(startedAt);
            const privacyResponse: MobilePrivacyLoginResponse = {
                privacyStatusToken,
                tokenType: 'Bearer' as const,
                expiresInSeconds: 900,
                access: 'PRIVACY_STATUS_ONLY' as const,
            };
            return contractVersion === MOBILE_CURRENT_CONTRACT_VERSION
                ? { outcome: 'PRIVACY_ONLY', ...privacyResponse }
                : privacyResponse;
        }
        let accountAccess: MobileAccountAccess;
        let accountAccessRevision: string;
        try {
            const authority = await readMobileAccountAuthority(db, {
                companyId: user.companyId,
                principalId: user.id,
            });
            accountAccess = authority.accountAccess;
            accountAccessRevision = authority.accountAccessRevision;
            if (authority.graphStatus !== 'SCOPED'
                || !authority.principal
                || !safeEqual(authority.principal.passwordHash, user.passwordHash)) {
                throw new MobileApiError(401, 'MOBILE_AUTH_FAILED', GENERIC_AUTH_MESSAGE);
            }
        } catch (error) {
            await recordLoginAttemptSafely(lockKey, context, false, user.companyId);
            await padPublicResponse(startedAt);
            throw error;
        }
        if (accountAccess.mode === 'BLOCKED') {
            await recordLoginAttemptSafely(lockKey, context, true, user.companyId);
            await padPublicResponse(startedAt);
            if (contractVersion === MOBILE_CURRENT_CONTRACT_VERSION) {
                return { outcome: 'RESTRICTED', accountAccess, accountAccessRevision };
            }
            throw new MobileApiError(401, 'MOBILE_AUTH_FAILED', GENERIC_AUTH_MESSAGE);
        }
        if (accountAccess.mode === 'READ_ONLY' && contractVersion !== MOBILE_CURRENT_CONTRACT_VERSION) {
            await recordLoginAttemptSafely(lockKey, context, true, user.companyId);
            await padPublicResponse(startedAt);
            throw new MobileApiError(401, 'MOBILE_AUTH_FAILED', GENERIC_AUTH_MESSAGE);
        }
        try { assertMobileAccessEnabled(user); } catch (error) {
            await recordLoginAttemptSafely(lockKey, context, true, user.companyId);
            await padPublicResponse(startedAt);
            throw error;
        }
        const sessionId = crypto.randomUUID();
        const refreshGeneration = 1;
        const activated = await db.$transaction(async (tx) => {
            const tenantTx = tx as unknown as TenantPrismaClient;
            let authority;
            try {
                authority = await lockMobileAccountAuthority(tx, {
                    companyId: user.companyId,
                    principalId: user.id,
                });
            } catch (error) {
                if (error instanceof MobileApiError
                    && error.code === 'MOBILE_ACCOUNT_ACCESS_RESTRICTED') {
                    throw new MobileApiError(401, 'MOBILE_AUTH_FAILED', GENERIC_AUTH_MESSAGE);
                }
                throw error;
            }
            const transactionUser = authority.principal;
            if (authority.graphStatus !== 'SCOPED'
                || !transactionUser
                || !safeEqual(transactionUser.passwordHash, user.passwordHash)) {
                throw new MobileApiError(401, 'MOBILE_AUTH_FAILED', GENERIC_AUTH_MESSAGE);
            }
            const transactionAccountAccess = authority.accountAccess;
            const transactionAccountAccessRevision = authority.accountAccessRevision;
            if (transactionAccountAccess.mode === 'BLOCKED') {
                return {
                    kind: 'RESTRICTED' as const,
                    accountAccess: transactionAccountAccess,
                    accountAccessRevision: transactionAccountAccessRevision,
                };
            }
            if (transactionAccountAccess.mode === 'READ_ONLY'
                && contractVersion !== MOBILE_CURRENT_CONTRACT_VERSION) {
                throw new MobileApiError(401, 'MOBILE_AUTH_FAILED', GENERIC_AUTH_MESSAGE);
            }
            assertIdentityEligible(transactionUser);
            assertMobileAccessEnabled(transactionUser);
            const authzFingerprint = buildUserAuthorizationVersion(transactionUser);
            const transactionNow = authority.databaseNow;
            const transactionNowSeconds = Math.floor(transactionNow.getTime() / 1_000);
            const existingDevice = await tx.mobileDevice.findUnique({
                where: {
                    companyId_userId_installationId: {
                        companyId: transactionUser.companyId,
                        userId: transactionUser.id,
                        installationId: challenge!.installationId,
                    },
                },
                select: { id: true, publicKey: true, isActive: true, revokedAt: true, refreshExpiresAt: true, authzFingerprint: true },
            });
            // Signing in again on an installation that is still signed in is not a new device.
            // A stale fingerprint can never refresh, so that row is not live and must pass the limit check.
            const alreadyLive = existingDevice?.isActive === true
                && existingDevice.revokedAt === null
                && existingDevice.refreshExpiresAt !== null
                && existingDevice.refreshExpiresAt > transactionNow
                && existingDevice.authzFingerprint === authzFingerprint;
            if (!alreadyLive) {
                const liveDevices = await countLiveWebSessions(tx, transactionUser.companyId, transactionUser.id, transactionNow)
                    + await countLiveMobileDevices(
                        tx, transactionUser.companyId, transactionUser.id, transactionNow, authzFingerprint, challenge!.installationId,
                    );
                if (liveDevices >= MAX_ACTIVE_DEVICES_PER_USER) {
                    throw new MobileApiError(
                        409,
                        'MOBILE_DEVICE_LIMIT_REACHED',
                        `Active device limit reached (${MAX_ACTIVE_DEVICES_PER_USER}). Sign out on another device and try again.`,
                    );
                }
            }
            const existingPublicKey = existingDevice?.publicKey ?? null;
            const submittedPublicKey = challenge!.publicKey;
            if (existingDevice
                && existingPublicKey !== null
                && submittedPublicKey !== null
                && !safeEqual(existingPublicKey, submittedPublicKey)) {
                throw new MobileApiError(
                    409,
                    'MOBILE_DEVICE_KEY_ROTATION_REQUIRES_REENROLLMENT',
                    'Device signing key changes require re-enrollment',
                );
            }
            const device = await tx.mobileDevice.upsert({
                where: { companyId_userId_installationId: { companyId: transactionUser.companyId, userId: transactionUser.id, installationId: challenge!.installationId } },
                create: {
                    id: challenge!.deviceId, companyId: transactionUser.companyId, userId: transactionUser.id, installationId: challenge!.installationId,
                    deviceName: challenge!.deviceName, platform: challenge!.platform, osVersion: challenge!.osVersion, appVersion: challenge!.appVersion,
                    publicKey: challenge!.publicKey, sessionId, refreshTokenHash: null, previousRefreshTokenHash: null, refreshGeneration,
                    refreshExpiresAt: new Date(transactionNow.getTime() + REFRESH_TTL_MS), authzFingerprint, integritySignals: input.integritySignals as Prisma.InputJsonValue,
                    integrityVerified: false, riskLevel: 'UNVERIFIED_METADATA', isActive: true, revokedAt: null, revokeReason: null, lastSeenAt: transactionNow,
                },
                update: {
                    deviceName: challenge!.deviceName, platform: challenge!.platform, osVersion: challenge!.osVersion, appVersion: challenge!.appVersion,
                    ...(existingDevice && existingPublicKey === null && submittedPublicKey !== null
                        ? { publicKey: submittedPublicKey }
                        : {}),
                    sessionId, refreshTokenHash: null, previousRefreshTokenHash: null, refreshGeneration,
                    refreshExpiresAt: new Date(transactionNow.getTime() + REFRESH_TTL_MS), authzFingerprint, integritySignals: input.integritySignals as Prisma.InputJsonValue,
                    integrityVerified: false, riskLevel: 'UNVERIFIED_METADATA', isActive: true, revokedAt: null, revokeReason: null, lastSeenAt: transactionNow,
                },
                select: { id: true },
            });
            const sessionContractClaims = contractVersion === MOBILE_CURRENT_CONTRACT_VERSION
                ? {
                    contractVersion: 2 as const,
                    accountAccess: transactionAccountAccess.mode,
                    accountAccessRevision: transactionAccountAccessRevision,
                }
                : {};
            const accessToken = tokenService.issueAccessToken({
                companyId: transactionUser.companyId, userId: transactionUser.id, email: transactionUser.email,
                role: transactionUser.role, deviceId: device.id, deviceSessionId: sessionId,
                authzVersion: authzFingerprint, ...sessionContractClaims,
            }, transactionNowSeconds);
            const refreshToken = tokenService.issueRefreshToken({
                companyId: transactionUser.companyId, userId: transactionUser.id, deviceId: device.id,
                deviceSessionId: sessionId, authzVersion: authzFingerprint, refreshGeneration,
                ...sessionContractClaims,
            }, transactionNowSeconds);
            const stored = await tx.mobileDevice.updateMany({
                where: { id: device.id, companyId: transactionUser.companyId, userId: transactionUser.id, sessionId, isActive: true, revokedAt: null },
                data: { refreshTokenHash: digest(refreshToken) },
            });
            if (stored.count !== 1) throw new MobileApiError(401, 'MOBILE_AUTH_FAILED', GENERIC_AUTH_MESSAGE);
            await writeAudit(tenantTx, transactionUser, LogAction.LOGIN, 'MOBILE_LOGIN', device.id, context, { integrityVerification: 'METADATA_ONLY' });
            return {
                kind: 'SESSION' as const, deviceId: device.id, accessToken, refreshToken,
                accountAccess: transactionAccountAccess,
                accountAccessRevision: transactionAccountAccessRevision,
            };
        }).catch(async (error: unknown) => {
            // The password was right: like web login, a device-limit refusal is not a failed attempt.
            if (!(error instanceof MobileApiError && error.code === 'MOBILE_DEVICE_LIMIT_REACHED')) {
                await recordLoginAttemptSafely(lockKey, context, false, user.companyId);
            }
            await padPublicResponse(startedAt);
            throw error;
        });
        await recordLoginAttemptSafely(lockKey, context, true, user.companyId);
        await padPublicResponse(startedAt);
        if (activated.kind === 'RESTRICTED') {
            if (contractVersion === MOBILE_CURRENT_CONTRACT_VERSION) {
                return {
                    outcome: 'RESTRICTED',
                    accountAccess: activated.accountAccess,
                    accountAccessRevision: activated.accountAccessRevision,
                };
            }
            throw new MobileApiError(401, 'MOBILE_AUTH_FAILED', GENERIC_AUTH_MESSAGE);
        }
        const sessionResponse: MobileLoginResponse = {
            deviceId: activated.deviceId,
            accessToken: activated.accessToken,
            refreshToken: activated.refreshToken,
            tokenType: 'Bearer',
            expiresInSeconds: 900,
            deviceSessionId: sessionId,
            integrityVerification: 'METADATA_ONLY',
        };
        return contractVersion === MOBILE_CURRENT_CONTRACT_VERSION
            ? {
                outcome: 'SESSION',
                accountAccess: activated.accountAccess,
                accountAccessRevision: activated.accountAccessRevision,
                ...sessionResponse,
            }
            : sessionResponse;
    }

    async function authenticateWithPolicy(
        accessToken: string,
        policy: 'STANDARD' | 'DEVICE_RECOVERY',
    ): Promise<MobileAuthContext> {
        let claims: MobileAccessClaims;
        try { claims = tokenService.verifyAccessToken(accessToken, Math.floor(now().getTime() / 1_000)); } catch { throw new MobileApiError(401, 'MOBILE_TOKEN_INVALID', 'Mobile access token is invalid or expired'); }
        const db = dependencies.tenantDb(claims.companyId);
        const authority = await readMobileAccountAuthority(db, {
            companyId: claims.companyId,
            principalId: claims.userId,
        });
        if (!authority.principal) {
            if (authority.graphStatus === 'MISSING') {
                throw new MobileApiError(401, 'MOBILE_AUTH_FAILED', GENERIC_AUTH_MESSAGE);
            }
            throw new MobileApiError(403, 'MOBILE_ACCOUNT_ACCESS_RESTRICTED', 'Mobile account access is restricted');
        }
        const user = authority.principal;
        const contractVersion = claims.contractVersion ?? 1;
        if (authority.accountAccess.mode === 'BLOCKED') {
            throw new MobileApiError(403, 'MOBILE_ACCOUNT_ACCESS_RESTRICTED', 'Mobile account access is restricted');
        }
        if (authority.accountAccess.mode === 'READ_ONLY'
            && contractVersion !== 2
            && policy === 'STANDARD') {
            throw new MobileApiError(401, 'MOBILE_AUTH_FAILED', GENERIC_AUTH_MESSAGE);
        }
        assertIdentityEligible(user);
        const accountAccess = authority.accountAccess;
        if (policy === 'STANDARD') assertMobileAccessEnabled(user);
        const authzFingerprint = buildUserAuthorizationVersion(user);
        if (!safeEqual(claims.authzVersion, authzFingerprint)) throw new MobileApiError(401, 'MOBILE_AUTHORIZATION_CHANGED', 'Authorization changed; sign in again');
        const device = await db.mobileDevice.findFirst({
            where: { id: claims.deviceId, companyId: claims.companyId, userId: claims.userId, sessionId: claims.deviceSessionId, isActive: true, revokedAt: null, refreshExpiresAt: { gt: authority.databaseNow } },
            select: { id: true, sessionId: true, userId: true, companyId: true, platform: true, authzFingerprint: true },
        });
        if (!device) {
            // The mobile client maps this exact code to its REVOKED lease state and to an idempotent logout retry.
            const revoked = await db.mobileDevice.findFirst({
                where: { id: claims.deviceId, companyId: claims.companyId, userId: claims.userId, sessionId: claims.deviceSessionId, revokedAt: { not: null } },
                select: { id: true },
            });
            if (revoked) throw new MobileApiError(401, 'MOBILE_DEVICE_REVOKED', 'Mobile device has been revoked');
        }
        if (!device?.sessionId || !device.authzFingerprint || !safeEqual(device.authzFingerprint, authzFingerprint)) throw new MobileApiError(401, 'MOBILE_DEVICE_NOT_AUTHORIZED', 'Mobile device session is not authorized');
        return {
            claims, accessToken, authzFingerprint, contractVersion,
            accountAccess, accountAccessRevision: authority.accountAccessRevision,
            device: { id: device.id, sessionId: device.sessionId, userId: device.userId, companyId: device.companyId, platform: device.platform },
            user: { id: user.id, companyId: user.companyId, email: user.email, name: user.name, role: user.role, rank: user.rank },
        };
    }

    async function authenticate(accessToken: string): Promise<MobileAuthContext> {
        return authenticateWithPolicy(accessToken, 'STANDARD');
    }

    async function authenticateDeviceRecovery(accessToken: string): Promise<MobileAuthContext> {
        return authenticateWithPolicy(accessToken, 'DEVICE_RECOVERY');
    }

    async function refresh(refreshToken: string, context: RequestContext, requestedContractVersion: 1 | 2) {
        let claims: ReturnType<typeof tokenService.verifyRefreshToken>;
        try { claims = tokenService.verifyRefreshToken(refreshToken, Math.floor(now().getTime() / 1_000)); } catch { throw new MobileApiError(401, 'MOBILE_REFRESH_INVALID', 'Mobile refresh token is invalid or expired'); }
        const verifiedContractVersion = claims.contractVersion ?? 1;
        if (verifiedContractVersion !== requestedContractVersion) {
            throw new MobileApiError(
                426,
                'MOBILE_CONTRACT_UNSUPPORTED',
                'Mobile contract does not match the authenticated session',
            );
        }
        const db = dependencies.tenantDb(claims.companyId);
        const outcome = await db.$transaction(async (tx) => {
            const tenantTx = tx as unknown as TenantPrismaClient;
            const authority = await lockMobileAccountAuthority(tx, {
                companyId: claims.companyId,
                principalId: claims.userId,
            });
            const device = await tx.mobileDevice.findFirst({
                where: {
                    id: claims.deviceId,
                    companyId: claims.companyId,
                    userId: claims.userId,
                    sessionId: claims.deviceSessionId,
                    isActive: true,
                    revokedAt: null,
                    refreshExpiresAt: { gt: authority.databaseNow },
                },
            });
            const presentedHash = digest(refreshToken);
            if (!device || !device.refreshTokenHash || !safeEqual(device.refreshTokenHash, presentedHash) || device.refreshGeneration !== claims.refreshGeneration) {
                if (device) await revokeRefreshSecurityState(tenantTx, claims, device.id, 'REFRESH_REPLAY', context);
                return { error: 'MOBILE_REFRESH_INVALID' as const };
            }
            const user = authority.principal;
            const contractVersion = verifiedContractVersion;
            const identityEligible = Boolean(
                authority.graphStatus === 'SCOPED'
                && user
                && user.company
                && isUserAuthenticationEligible(user),
            );
            const lifecycleEligible = authority.accountAccess.mode !== 'BLOCKED'
                && (contractVersion === 2 || authority.accountAccess.mode === 'FULL');
            if (!user || !identityEligible || !lifecycleEligible) {
                await revokeRefreshSecurityState(tenantTx, claims, device.id, 'ACCOUNT_NOT_ELIGIBLE', context);
                return { error: 'MOBILE_REFRESH_INVALID' as const };
            }
            const sessionAccountAccess = authority.accountAccess.mode === 'FULL' ? 'FULL' as const : 'READ_ONLY' as const;
            if (featureEnabled(user, 'mobileAccessDisabled')) return { error: 'MOBILE_ACCESS_DISABLED' as const };
            const authzFingerprint = buildUserAuthorizationVersion(user);
            if (!safeEqual(claims.authzVersion, authzFingerprint) || !safeEqual(device.authzFingerprint ?? '', authzFingerprint)) {
                await revokeRefreshSecurityState(tenantTx, claims, device.id, 'AUTHORIZATION_CHANGED', context);
                return { error: 'MOBILE_AUTHORIZATION_CHANGED' as const };
            }
            const nextGeneration = claims.refreshGeneration + 1;
            const transactionNow = authority.databaseNow;
            const nowSeconds = Math.floor(transactionNow.getTime() / 1_000);
            const sessionContractClaims = contractVersion === 2
                ? {
                    contractVersion: 2 as const,
                    accountAccess: sessionAccountAccess,
                    accountAccessRevision: authority.accountAccessRevision,
                }
                : {};
            // Do not spread verified JWT claims back into a new payload: they
            // include registered `aud`/`iss` fields, which conflict with the
            // signing options and can turn a valid refresh into a 500.
            const nextRefreshToken = tokenService.issueRefreshToken({
                companyId: claims.companyId,
                userId: claims.userId,
                deviceId: claims.deviceId,
                deviceSessionId: claims.deviceSessionId,
                authzVersion: authzFingerprint,
                refreshGeneration: nextGeneration,
                ...sessionContractClaims,
            }, nowSeconds);
            const accessToken = tokenService.issueAccessToken({
                companyId: user.companyId, userId: user.id, email: user.email, role: user.role,
                deviceId: device.id, deviceSessionId: claims.deviceSessionId,
                authzVersion: authzFingerprint, ...sessionContractClaims,
            }, nowSeconds);
            const rotated = await tx.mobileDevice.updateMany({
                where: {
                    id: device.id,
                    companyId: claims.companyId,
                    userId: user.id,
                    refreshTokenHash: presentedHash,
                    refreshGeneration: claims.refreshGeneration,
                    isActive: true,
                    revokedAt: null,
                    refreshExpiresAt: { gt: authority.databaseNow },
                },
                data: { previousRefreshTokenHash: presentedHash, refreshTokenHash: digest(nextRefreshToken), refreshGeneration: nextGeneration, refreshExpiresAt: new Date(transactionNow.getTime() + REFRESH_TTL_MS), lastSeenAt: transactionNow },
            });
            if (rotated.count !== 1) { await revokeRefreshSecurityState(tenantTx, claims, device.id, 'REFRESH_CAS_LOSS', context); return { error: 'MOBILE_REFRESH_INVALID' as const }; }
            await writeAudit(tenantTx, user, LogAction.UPDATE, 'MOBILE_REFRESH_ROTATED', device.id, context, { refreshGeneration: nextGeneration });
            const tokenResponse = { accessToken, refreshToken: nextRefreshToken, tokenType: 'Bearer' as const, expiresInSeconds: 900 };
            return contractVersion === 2
                ? {
                    ...tokenResponse,
                    accountAccess: authority.accountAccess,
                    accountAccessRevision: authority.accountAccessRevision,
                }
                : tokenResponse;
        });
        if ('error' in outcome) {
            if (outcome.error === 'MOBILE_ACCESS_DISABLED') throw new MobileApiError(403, outcome.error, 'Mobile access is disabled');
            if (outcome.error === 'MOBILE_AUTHORIZATION_CHANGED') throw new MobileApiError(401, outcome.error, 'Authorization changed; sign in again');
            throw new MobileApiError(401, outcome.error ?? 'MOBILE_REFRESH_INVALID', 'Mobile refresh token is invalid or expired');
        }
        return outcome;
    }

    async function lockLiveMobilePrincipal(
        db: MobileDataClient,
        auth: MobileAuthContext,
    ): Promise<{ principal: MobileUser; databaseNow: Date }> {
        const authority = await lockMobileAccountAuthority(
            db as unknown as MobileAccountAuthorityTransactionDb,
            { companyId: auth.user.companyId, principalId: auth.user.id },
        );
        if (authority.graphStatus !== 'SCOPED'
            || authority.accountAccess.mode === 'BLOCKED'
            || !authority.principal) {
            throw new MobileApiError(
                403,
                'MOBILE_ACCOUNT_ACCESS_RESTRICTED',
                'Mobile account access is restricted',
            );
        }
        const principal = authority.principal;
        const liveFingerprint = buildUserAuthorizationVersion(principal);
        const claims = auth.claims;
        const exactIdentity = claims.type === 'mobile_access'
            && claims.clientType === 'MOBILE'
            && claims.companyId === principal.companyId
            && claims.userId === principal.id
            && claims.email === principal.email
            && claims.role === principal.role
            && claims.deviceId === auth.device.id
            && claims.deviceSessionId === auth.device.sessionId
            && auth.user.companyId === principal.companyId
            && auth.user.id === principal.id
            && auth.user.email === principal.email
            && auth.user.role === principal.role
            && auth.device.companyId === principal.companyId
            && auth.device.userId === principal.id;
        if (!exactIdentity
            || !safeEqual(claims.authzVersion, liveFingerprint)
            || !safeEqual(auth.authzFingerprint, liveFingerprint)) {
            throw new MobileApiError(
                401,
                'MOBILE_AUTHORIZATION_CHANGED',
                'Authorization changed; sign in again',
            );
        }
        const expiresAtMs = claims.exp * 1_000;
        if (!Number.isSafeInteger(claims.exp)
            || !Number.isSafeInteger(expiresAtMs)
            || expiresAtMs <= authority.databaseNow.getTime()) {
            throw new MobileApiError(
                401,
                'MOBILE_TOKEN_INVALID',
                'Mobile access token is invalid or expired',
            );
        }
        return { principal, databaseNow: authority.databaseNow };
    }

    async function lockExactCurrentDevice(
        db: MobileDataClient,
        auth: MobileAuthContext,
        databaseNow: Date,
    ): Promise<boolean> {
        const rows = await db.$queryRaw<Array<{ id: string }>>(Prisma.sql`
            SELECT "id"
            FROM "mobile_devices"
            WHERE "companyId" = ${auth.user.companyId}
              AND "userId" = ${auth.user.id}
              AND "id" = ${auth.device.id}
              AND "sessionId" = ${auth.device.sessionId}
              AND "authzFingerprint" = ${auth.authzFingerprint}
              AND "refreshExpiresAt" > ${databaseNow}
              AND "isActive" = true
              AND "revokedAt" IS NULL
            FOR UPDATE
        `);
        return rows.length === 1 && rows[0]?.id === auth.device.id;
    }

    async function lockOwnedActiveDevice(
        db: MobileDataClient,
        auth: MobileAuthContext,
        deviceId: string,
    ): Promise<boolean> {
        if (deviceId === auth.device.id) return true;
        const rows = await db.$queryRaw<Array<{ id: string }>>(Prisma.sql`
            SELECT "id"
            FROM "mobile_devices"
            WHERE "companyId" = ${auth.user.companyId}
              AND "userId" = ${auth.user.id}
              AND "id" = ${deviceId}
              AND "isActive" = true
              AND "revokedAt" IS NULL
            FOR UPDATE
        `);
        return rows.length === 1 && rows[0]?.id === deviceId;
    }

    async function listDevices(auth: MobileAuthContext) {
        const db = dependencies.tenantDb(auth.user.companyId);
        return db.$transaction(async (tx) => {
            const tenantTx = tx as unknown as TenantPrismaClient;
            const { principal, databaseNow } = await lockLiveMobilePrincipal(tenantTx, auth);
            if (!await lockExactCurrentDevice(tenantTx, auth, databaseNow)) {
                throw new MobileApiError(404, 'MOBILE_DEVICE_NOT_FOUND', 'Mobile device not found');
            }
            const select = {
                id: true,
                deviceName: true,
                platform: true,
                osVersion: true,
                appVersion: true,
                createdAt: true,
                lastSeenAt: true,
            } as const;
            const current = await tx.mobileDevice.findFirst({
                where: {
                    id: auth.device.id,
                    companyId: principal.companyId,
                    userId: principal.id,
                    sessionId: auth.device.sessionId,
                    authzFingerprint: auth.authzFingerprint,
                    refreshExpiresAt: { gt: databaseNow },
                    isActive: true,
                    revokedAt: null,
                    platform: { in: ['IOS', 'ANDROID'] },
                },
                select,
            });
            if (!current) throw new MobileApiError(404, 'MOBILE_DEVICE_NOT_FOUND', 'Mobile device not found');
            const others = await tx.mobileDevice.findMany({
                where: {
                    companyId: principal.companyId,
                    userId: principal.id,
                    id: { not: auth.device.id },
                    isActive: true,
                    revokedAt: null,
                    platform: { in: ['IOS', 'ANDROID'] },
                },
                orderBy: [{ lastSeenAt: 'desc' }, { id: 'asc' }],
                select,
                take: 49,
            });
            return {
                devices: [current, ...others].map((device, index) => ({
                    deviceId: device.id,
                    deviceName: device.deviceName,
                    platform: device.platform as 'IOS' | 'ANDROID',
                    osVersion: device.osVersion,
                    appVersion: device.appVersion,
                    registeredAt: device.createdAt.toISOString(),
                    lastSeenAt: device.lastSeenAt?.toISOString() ?? null,
                    isCurrent: index === 0,
                    status: 'ACTIVE' as const,
                })),
            };
        });
    }

    async function revokeDevice(auth: MobileAuthContext, deviceId: string, context: RequestContext, reason = 'USER_REVOKED') {
        assertUuid(deviceId, 'deviceId');
        const db = dependencies.tenantDb(auth.user.companyId);
        const revoked = await db.$transaction(async (tx) => {
            const tenantTx = tx as unknown as TenantPrismaClient;
            const { principal, databaseNow } = await lockLiveMobilePrincipal(tenantTx, auth);
            if (!await lockExactCurrentDevice(tenantTx, auth, databaseNow)
                || !await lockOwnedActiveDevice(tenantTx, auth, deviceId)) return false;
            const result = await tx.mobileDevice.updateMany({
                where: {
                    id: deviceId,
                    companyId: principal.companyId,
                    userId: principal.id,
                    ...(deviceId === auth.device.id ? { sessionId: auth.device.sessionId } : {}),
                    isActive: true,
                    revokedAt: null,
                },
                data: { isActive: false, revokedAt: databaseNow, revokeReason: reason, refreshTokenHash: null, previousRefreshTokenHash: null, refreshExpiresAt: null },
            });
            if (result.count !== 1) return false;
            await tx.mobilePushToken.updateMany({
                where: { deviceId, companyId: principal.companyId, userId: principal.id, revokedAt: null },
                data: { revokedAt: databaseNow },
            });
            await writeAudit(tenantTx, principal, reason === 'LOGOUT' ? LogAction.LOGOUT : LogAction.DELETE, reason === 'LOGOUT' ? 'MOBILE_LOGOUT' : 'MOBILE_DEVICE_REVOKED', deviceId, context);
            return true;
        });
        if (!revoked) throw new MobileApiError(404, 'MOBILE_DEVICE_NOT_FOUND', 'Mobile device not found');
        return { revoked: true };
    }

    async function registerCurrentDevice(auth: MobileAuthContext, input: { deviceId: string; deviceName: string; osVersion?: string; appVersion?: string; publicKey?: string }, context: RequestContext) {
        if (input.deviceId !== auth.device.id) throw new MobileApiError(404, 'MOBILE_DEVICE_NOT_FOUND', 'Mobile device not found');
        assertOptionalBoundedString(input.osVersion, 80, 'osVersion');
        assertOptionalBoundedString(input.appVersion, 80, 'appVersion');
        assertOptionalMobilePublicKey(input.publicKey);
        const db = dependencies.tenantDb(auth.user.companyId);
        const updated = await db.$transaction(async (tx) => {
            const tenantTx = tx as unknown as TenantPrismaClient;
            const authority = await assertMobileDomainMutationAllowed(
                tenantTx as unknown as MobileAccountAuthorityTransactionDb,
                { companyId: auth.user.companyId, principalId: auth.user.id },
            );
            const currentPrincipal = authority.principal;
            if (!currentPrincipal) {
                throw new MobileApiError(403, 'MOBILE_ACCOUNT_ACCESS_RESTRICTED', 'Mobile account access is restricted');
            }
            assertMobileAccessEnabled(currentPrincipal);
            const currentDevice = await tx.mobileDevice.findFirst({
                where: {
                    id: auth.device.id,
                    companyId: currentPrincipal.companyId,
                    userId: currentPrincipal.id,
                    sessionId: auth.device.sessionId,
                    isActive: true,
                    revokedAt: null,
                },
                select: { id: true, publicKey: true },
            });
            if (!currentDevice) return false;
            if (input.publicKey !== undefined && input.publicKey !== currentDevice.publicKey) {
                throw new MobileApiError(409, 'MOBILE_DEVICE_KEY_ROTATION_REQUIRES_REENROLLMENT', 'Device signing key changes require re-enrollment');
            }
            const result = await tx.mobileDevice.updateMany({
                where: { id: auth.device.id, companyId: currentPrincipal.companyId, userId: currentPrincipal.id, sessionId: auth.device.sessionId, isActive: true, revokedAt: null },
                data: { deviceName: input.deviceName, osVersion: input.osVersion ?? null, appVersion: input.appVersion ?? null, lastSeenAt: now() },
            });
            if (result.count !== 1) return false;
            await writeAudit(tenantTx, currentPrincipal, LogAction.UPDATE, 'MOBILE_DEVICE_REGISTERED', auth.device.id, context);
            return true;
        });
        if (!updated) throw new MobileApiError(404, 'MOBILE_DEVICE_NOT_FOUND', 'Mobile device not found');
        return { deviceId: auth.device.id, status: 'ACTIVE' as const };
    }

    async function registerPushToken(auth: MobileAuthContext, registration: MobilePushRegistration, context: RequestContext) {
        if (registration.protocolVersion !== MOBILE_CURRENT_PROTOCOL_VERSION) {
            throw new MobileApiError(426, 'MOBILE_PROTOCOL_UPGRADE_REQUIRED', `Mobile mutation requires protocol version ${MOBILE_CURRENT_PROTOCOL_VERSION}`);
        }
        if (registration.schemaVersion !== MOBILE_SCHEMA_VERSION) {
            throw new MobileApiError(426, 'MOBILE_SCHEMA_UNSUPPORTED', 'Mobile schema version is unsupported');
        }
        if (registration.deviceId !== auth.device.id) throw new MobileApiError(404, 'MOBILE_DEVICE_NOT_FOUND', 'Mobile device not found');
        // APNs tokens are variable-length hex (Apple: do not hard-code the size).
        if ((registration.platform === 'APNS' && !/^(?:[a-fA-F0-9]{2}){32,100}$/.test(registration.token))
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
            return await db.$transaction(async (tx) => {
                const tenantTx = tx as unknown as TenantPrismaClient;
                const authority = await assertMobileDomainMutationAllowed(
                    tenantTx as unknown as MobileAccountAuthorityTransactionDb,
                    { companyId: auth.user.companyId, principalId: auth.user.id },
                );
                const currentPrincipal = authority.principal;
                if (!currentPrincipal) {
                    throw new MobileApiError(403, 'MOBILE_ACCOUNT_ACCESS_RESTRICTED', 'Mobile account access is restricted');
                }
                assertMobileAccessEnabled(currentPrincipal);
                if (featureEnabled(currentPrincipal, 'mobilePushRegistrationDisabled')) throw new MobileApiError(403, 'MOBILE_PUSH_DISABLED', 'Mobile push registration is disabled');
                const activeDevice = await tx.mobileDevice.updateMany({
                    where: { id: auth.device.id, companyId: currentPrincipal.companyId, userId: currentPrincipal.id, sessionId: auth.device.sessionId, isActive: true, revokedAt: null },
                    data: { lastSeenAt: now() },
                });
                if (activeDevice.count !== 1) throw new MobileApiError(404, 'MOBILE_DEVICE_NOT_FOUND', 'Mobile device not found');
                const owned = await tx.mobileDevice.findFirst({
                    where: { id: auth.device.id, companyId: currentPrincipal.companyId, userId: currentPrincipal.id, sessionId: auth.device.sessionId, isActive: true, revokedAt: null },
                    select: { id: true, platform: true },
                });
                if (!owned) throw new MobileApiError(404, 'MOBILE_DEVICE_NOT_FOUND', 'Mobile device not found');
                const expectedPlatform = owned.platform === 'IOS' ? 'APNS'
                    : owned.platform === 'ANDROID' ? 'FCM'
                        : null;
                if (registration.platform !== expectedPlatform) {
                    throw new MobileApiError(400, 'MOBILE_PUSH_REGISTRATION_INVALID', 'Push provider does not match the enrolled device platform');
                }
                const tokenHash = digest(registration.token);
                const conflict = await tx.mobilePushToken.findFirst({ where: { tokenHash }, select: { id: true, deviceId: true, userId: true } });
                if (conflict && (conflict.deviceId !== auth.device.id || conflict.userId !== currentPrincipal.id)) throw new MobileApiError(404, 'MOBILE_DEVICE_NOT_FOUND', 'Mobile device not found');
                const existing = await tx.mobilePushToken.findFirst({ where: { deviceId: auth.device.id, platform: registration.platform }, select: { id: true } });
                const data = { tokenCiphertext: encryptPushToken(registration.token), tokenHash, registeredAt, lastSeenAt: now(), revokedAt: null };
                if (existing) await tx.mobilePushToken.update({ where: { id: existing.id }, data });
                else await tx.mobilePushToken.create({ data: { ...data, companyId: currentPrincipal.companyId, userId: currentPrincipal.id, deviceId: auth.device.id, platform: registration.platform } });
                await writeAudit(tenantTx, currentPrincipal, LogAction.UPDATE, 'MOBILE_PUSH_TOKEN_REGISTERED', auth.device.id, context, { platform: registration.platform });
                return { deviceId: auth.device.id, platform: registration.platform, status: 'REGISTERED' as const };
            });
        } catch (error) {
            if (error instanceof MobileApiError) throw error;
            // A simultaneous global-token registration must not disclose which
            // tenant/device won the unique hash race.
            if (hasPrismaErrorCode(error, 'P2002')) throw new MobileApiError(404, 'MOBILE_DEVICE_NOT_FOUND', 'Mobile device not found');
            throw error;
        }
    }

    return {
        tokenService,
        discoverWorkspace,
        issueChallenge,
        login,
        authenticate,
        authenticateDeviceRecovery,
        refresh,
        listDevices,
        revokeDevice,
        registerCurrentDevice,
        registerPushToken,
    };
}

export const mobileAuthService = createMobileAuthService({
    workspaceDiscoveryDb: { company: prisma.company },
    tenantDb: getTenantPrisma,
    // validateConfig rejects an empty JWT secret before production traffic;
    // the sentinel is only to keep isolated import-time unit tests deterministic.
    tokenSecret: config.jwtSecret || 'unconfigured-mobile-token-secret-do-not-use',
    checkAccountLock: authService.checkAccountLock.bind(authService),
    recordLoginAttempt: authService.recordLoginAttempt.bind(authService),
});
