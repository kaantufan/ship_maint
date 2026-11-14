import bcrypt from 'bcryptjs';
import crypto from 'crypto';
import {
    LogAction,
    NotificationDeliveryStatus,
    NotificationOutboxChannel,
    NotificationOutboxStatus,
    Prisma,
    type MobileDeletionRequest,
} from '@prisma/client';
import {
    MobileDeletionRequestCreateResponseSchema,
    MobileDeletionRequestCreateSchema,
} from '@neryth/shared/mobile';
import { getTenantPrisma } from '../config/tenantPrisma';
import { mobileAuthService, MobileApiError, type MobileAuthContext } from './mobileAuthService';
import type { MobileTokenService } from './mobileTokenService';
import {
    lockMobileAccountAuthority,
    type MobileAccountAuthority,
    type MobileAccountAuthorityTransactionDb,
} from './mobileAccountAuthorityService';
import {
    MOBILE_SCHEMA_VERSION,
    assertCurrentMobileProtocol,
} from './mobileSyncProtocol';
import {
    buildUserAuthorizationVersion,
    isUserAuthenticationEligible,
} from '../utils/userAuthorizationVersion';

import {
    EVALUATION_REVIEW_RECIPIENT,
    MOBILE_DELETION_NOTICE_EVENT,
} from './tenantAccessInvitationDelivery';

// The public privacy policy promises fulfilment within 30 days.
const DELETION_DUE_MS = 30 * 24 * 60 * 60 * 1000;

type RequestContext ={ ipAddress: string; requestId?: string };
type DeletionRequestRow = Pick<MobileDeletionRequest, 'id' | 'status' | 'requestedAt'>;

interface MobileDeletionTransactionClient {
    $queryRaw(query: Prisma.Sql): Promise<unknown>;
    mobileDeletionRequest: {
        findFirst(args: Prisma.MobileDeletionRequestFindFirstArgs): Promise<MobileDeletionRequest | null>;
        create(args: Prisma.MobileDeletionRequestCreateArgs): Promise<MobileDeletionRequest>;
    };
    refreshToken: { updateMany(args: Prisma.RefreshTokenUpdateManyArgs): Promise<{ count: number }> };
    deviceSession: { updateMany(args: Prisma.DeviceSessionUpdateManyArgs): Promise<{ count: number }> };
    mobileDevice: { updateMany(args: Prisma.MobileDeviceUpdateManyArgs): Promise<{ count: number }> };
    mobilePushToken: { updateMany(args: Prisma.MobilePushTokenUpdateManyArgs): Promise<{ count: number }> };
    user: { updateMany(args: Prisma.UserUpdateManyArgs): Promise<{ count: number }> };
    activityLog: { create(args: Prisma.ActivityLogCreateArgs): Promise<unknown> };
    company: { findFirst(args: Prisma.CompanyFindFirstArgs): Promise<{ name: string } | null> };
    notificationOutbox: { create(args: Prisma.NotificationOutboxCreateArgs): Promise<unknown> };
}

interface MobileDeletionDataClient {
    $transaction<T>(callback: (tx: MobileDeletionTransactionClient) => Promise<T>): Promise<T>;
    mobileDeletionRequest: {
        findFirst(args: Prisma.MobileDeletionRequestFindFirstArgs): Promise<MobileDeletionRequest | null>;
    };
    user: {
        findFirst(args: Prisma.UserFindFirstArgs): Promise<{ id: string } | null>;
    };
}

function response(row: DeletionRequestRow) {
    return {
        deletionRequestId: row.id,
        status: row.status,
        requestedAt: row.requestedAt.toISOString(),
        pseudonymizationComplete: row.status === 'COMPLETED',
        legalAuditReferencesPreserved: true,
    };
}

function safeEqual(left: unknown, right: unknown): boolean {
    if (typeof left !== 'string' || typeof right !== 'string') return false;
    const leftBuffer = Buffer.from(left);
    const rightBuffer = Buffer.from(right);
    return leftBuffer.length === rightBuffer.length && crypto.timingSafeEqual(leftBuffer, rightBuffer);
}

function currentSessionMode(authority: MobileAccountAuthority): 'FULL' | 'READ_ONLY' | null {
    if (authority.accountAccess.mode === 'FULL') return 'FULL';
    if (authority.accountAccess.mode === 'READ_ONLY') return 'READ_ONLY';
    return null;
}

function assertLiveDeletionAuthority(auth: MobileAuthContext, authority: MobileAccountAuthority) {
    const principal = authority.principal;
    const sessionMode = currentSessionMode(authority);
    if (authority.graphStatus !== 'SCOPED'
        || !principal
        || !sessionMode
        || !isUserAuthenticationEligible(principal, { allowMobileDeletionPending: true })) {
        throw new MobileApiError(
            403,
            'MOBILE_ACCOUNT_ACCESS_RESTRICTED',
            'Mobile account access is restricted',
        );
    }

    let liveFingerprint: string;
    try {
        liveFingerprint = buildUserAuthorizationVersion(principal);
    } catch {
        throw new MobileApiError(
            401,
            'MOBILE_AUTHORIZATION_CHANGED',
            'Authorization changed; sign in again',
        );
    }
    const claims = auth.claims;
    const exactIdentity = auth.contractVersion === 2
        && claims.type === 'mobile_access'
        && claims.clientType === 'MOBILE'
        && claims.contractVersion === 2
        && claims.companyId === principal.companyId
        && claims.userId === principal.id
        && claims.email === principal.email
        && claims.role === principal.role
        && claims.deviceId === auth.device.id
        && claims.deviceSessionId === auth.device.sessionId
        && claims.accountAccess === sessionMode
        && auth.user.companyId === principal.companyId
        && auth.user.id === principal.id
        && auth.user.email === principal.email
        && auth.user.role === principal.role
        && auth.device.companyId === principal.companyId
        && auth.device.userId === principal.id;
    if (!exactIdentity
        || auth.accountAccess.mode !== sessionMode
        || !safeEqual(claims.authzVersion, liveFingerprint)
        || !safeEqual(auth.authzFingerprint, liveFingerprint)
        || !safeEqual(claims.accountAccessRevision, authority.accountAccessRevision)
        || !safeEqual(auth.accountAccessRevision, authority.accountAccessRevision)) {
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
    return { principal, liveFingerprint };
}

async function lockExactCurrentDevice(
    tx: MobileDeletionTransactionClient,
    auth: MobileAuthContext,
    authority: MobileAccountAuthority,
    liveFingerprint: string,
): Promise<void> {
    const rows = await tx.$queryRaw(Prisma.sql`
        SELECT "id"
        FROM "mobile_devices"
        WHERE "companyId" = ${auth.user.companyId}
          AND "userId" = ${auth.user.id}
          AND "id" = ${auth.device.id}
          AND "sessionId" = ${auth.device.sessionId}
          AND "authzFingerprint" = ${liveFingerprint}
          AND "refreshExpiresAt" > ${authority.databaseNow}
          AND "isActive" = TRUE
          AND "revokedAt" IS NULL
        FOR UPDATE
    `);
    if (!Array.isArray(rows)
        || rows.length !== 1
        || !rows[0]
        || typeof rows[0] !== 'object'
        || (rows[0] as { id?: unknown }).id !== auth.device.id) {
        throw new MobileApiError(
            401,
            'MOBILE_DEVICE_NOT_AUTHORIZED',
            'Mobile device session is not authorized',
        );
    }
}

export function createMobileDeletionService(dependencies: {
    tenantDb: (companyId: string) => MobileDeletionDataClient;
    tokenService: MobileTokenService;
    lockAuthority?: (
        db: MobileAccountAuthorityTransactionDb,
        scope: { companyId: string; principalId: string },
    ) => Promise<MobileAccountAuthority>;
    now?: () => Date;
}) {
    const now = dependencies.now ?? (() => new Date());
    const lockAuthority = dependencies.lockAuthority ?? lockMobileAccountAuthority;

    async function create(auth: MobileAuthContext, input: unknown, context: RequestContext) {
        const parsed = MobileDeletionRequestCreateSchema.safeParse(input);
        if (!parsed.success) throw new MobileApiError(400, 'MOBILE_DELETION_REQUEST_INVALID', 'Deletion request is invalid');
        assertCurrentMobileProtocol(parsed.data.protocolVersion);
        if (parsed.data.schemaVersion !== MOBILE_SCHEMA_VERSION) {
            throw new MobileApiError(426, 'MOBILE_SCHEMA_UNSUPPORTED', 'Deletion request schema is unsupported');
        }
        const db = dependencies.tenantDb(auth.user.companyId);
        const result = await db.$transaction(async (tx) => {
            const authority = await lockAuthority(
                tx as unknown as MobileAccountAuthorityTransactionDb,
                { companyId: auth.user.companyId, principalId: auth.user.id },
            );
            const { principal, liveFingerprint } = assertLiveDeletionAuthority(auth, authority);
            await lockExactCurrentDevice(tx, auth, authority, liveFingerprint);
            const passwordMatches = await bcrypt
                .compare(parsed.data.currentPassword, principal.passwordHash)
                .catch(() => false);
            if (!passwordMatches) {
                throw new MobileApiError(
                    401,
                    'MOBILE_CURRENT_PASSWORD_INVALID',
                    'Current password is incorrect',
                );
            }
            const existing = await tx.mobileDeletionRequest.findFirst({
                where: { companyId: principal.companyId, userId: principal.id },
            });
            const requestedAt = authority.databaseNow;
            const row = existing ?? await tx.mobileDeletionRequest.create({
                data: {
                    companyId: principal.companyId,
                    userId: principal.id,
                    deviceId: auth.device.id,
                    status: 'PSEUDONYMIZATION_PENDING',
                    reason: parsed.data.reason,
                    requestedAt,
                },
            });
            await tx.refreshToken.updateMany({
                where: { companyId: principal.companyId, userId: principal.id, revokedAt: null },
                data: { revokedAt: requestedAt },
            });
            await tx.deviceSession.updateMany({
                where: { companyId: principal.companyId, userId: principal.id, isActive: true },
                data: { isActive: false, deleteConfirmToken: null, deleteConfirmExpires: null },
            });
            await tx.mobileDevice.updateMany({
                where: { companyId: principal.companyId, userId: principal.id, revokedAt: null },
                data: {
                    isActive: false,
                    revokedAt: requestedAt,
                    revokeReason: 'ACCOUNT_DELETION_REQUESTED',
                    refreshTokenHash: null,
                    previousRefreshTokenHash: null,
                    refreshExpiresAt: null,
                },
            });
            await tx.mobilePushToken.updateMany({
                where: { companyId: principal.companyId, userId: principal.id, revokedAt: null },
                data: { revokedAt: requestedAt },
            });
            const authorizationRevokedAt = new Date(Math.max(
                requestedAt.getTime(),
                principal.updatedAt.getTime() + 1,
            ));
            const userRevoked = await tx.user.updateMany({
                where: {
                    id: principal.id,
                    companyId: principal.companyId,
                    updatedAt: principal.updatedAt,
                },
                data: { updatedAt: authorizationRevokedAt, mobileDeletionRequestedAt: row.requestedAt },
            });
            if (userRevoked.count !== 1) {
                throw new MobileApiError(409, 'MOBILE_DELETION_REQUEST_RETRY', 'Authorization changed while the deletion request was being recorded; retry the request');
            }
            await tx.activityLog.create({
                data: {
                    userId: principal.id,
                    userNameSnapshot: principal.name,
                    action: LogAction.DELETE,
                    entityType: 'MobileDeletionRequest',
                    entityId: row.id,
                    description: 'MOBILE_ACCOUNT_DELETION_REQUESTED',
                    eventCode: 'MOBILE_ACCOUNT_DELETION_REQUESTED',
                    category: 'PRIVACY',
                    companyId: principal.companyId,
                    requestId: context.requestId,
                    ipAddress: context.ipAddress,
                    outcome: 'PSEUDONYMIZATION_PENDING',
                    metadata: { reasonProvided: Boolean(parsed.data.reason), sessionsRevoked: true, replayed: Boolean(existing) },
                },
            });
            if (!existing) {
                // Same transaction as the request, so a recorded request always has its operator notice
                // (and vice versa); replays skip this. Internal ids and times only, no device/IP data.
                const company = await tx.company.findFirst({ where: { id: principal.companyId }, select: { name: true } });
                await tx.notificationOutbox.create({
                    data: {
                        companyId: principal.companyId,
                        facilityId: null,
                        domainEventId: `mobile-deletion-request:${row.id}`,
                        eventType: MOBILE_DELETION_NOTICE_EVENT,
                        recipientId: null,
                        recipientNameSnapshot: 'Neryth Platform Review',
                        recipientEmailSnapshot: EVALUATION_REVIEW_RECIPIENT,
                        channel: NotificationOutboxChannel.EMAIL,
                        actionUrl: '/',
                        title: 'Account deletion request',
                        message: 'A mobile account deletion request is awaiting fulfilment.',
                        payload: {
                            companyName: company?.name || principal.companyId,
                            companyId: principal.companyId,
                            deletionRequestId: row.id,
                            userId: principal.id,
                            userRole: principal.role,
                            requestedAt: row.requestedAt.toISOString(),
                            dueAt: new Date(row.requestedAt.getTime() + DELETION_DUE_MS).toISOString(),
                        },
                        status: NotificationOutboxStatus.PENDING,
                        deliveryStatus: NotificationDeliveryStatus.QUEUED,
                        availableAt: requestedAt,
                    },
                });
            }
            const privacyStatusToken = dependencies.tokenService.issuePrivacyStatusToken({
                companyId: principal.companyId,
                userId: principal.id,
                deletionRequestId: row.id,
            }, Math.floor(requestedAt.getTime() / 1_000));
            return MobileDeletionRequestCreateResponseSchema.parse({
                ...response(row),
                replayed: Boolean(existing),
                privacyStatusToken,
                tokenType: 'Bearer' as const,
                expiresInSeconds: 900,
                access: 'PRIVACY_STATUS_ONLY' as const,
            });
        });
        return result;
    }

    async function current(auth: MobileAuthContext) {
        const db = dependencies.tenantDb(auth.user.companyId);
        const row = await db.mobileDeletionRequest.findFirst({
            where: { companyId: auth.user.companyId, userId: auth.user.id },
        });
        return row ? response(row) : null;
    }

    async function currentWithPrivacyToken(token: string) {
        let claims;
        try {
            claims = dependencies.tokenService.verifyPrivacyStatusToken(token, Math.floor(now().getTime() / 1_000));
        } catch {
            throw new MobileApiError(401, 'MOBILE_TOKEN_INVALID', 'Mobile privacy status token is invalid or expired');
        }
        const db = dependencies.tenantDb(claims.companyId);
        const row = await db.mobileDeletionRequest.findFirst({
            where: {
                id: claims.deletionRequestId,
                companyId: claims.companyId,
                userId: claims.userId,
            },
        });
        const user = await db.user.findFirst({
            where: {
                id: claims.userId,
                companyId: claims.companyId,
                mobileDeletionRequestedAt: { not: null },
            },
            select: { id: true },
        });
        if (!row || !user) {
            throw new MobileApiError(401, 'MOBILE_TOKEN_INVALID', 'Mobile privacy status token is invalid or expired');
        }
        return response(row);
    }

    return { create, current, currentWithPrivacyToken };
}

export const mobileDeletionService = createMobileDeletionService({
    tenantDb: getTenantPrisma,
    tokenService: mobileAuthService.tokenService,
});
