import { LogAction, Prisma, type MobileDeletionRequest } from '@prisma/client';
import { MobileDeletionRequestCreateSchema } from '@neryth/shared/mobile';
import { getTenantPrisma } from '../config/tenantPrisma';
import { mobileAuthService, MobileApiError, type MobileAuthContext } from './mobileAuthService';
import type { MobileTokenService } from './mobileTokenService';
import {
    MOBILE_SCHEMA_VERSION,
    assertSupportedMobileProtocol,
} from './mobileSyncProtocol';

type RequestContext = { ipAddress: string; requestId?: string };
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
    user: {
        findFirst(args: Prisma.UserFindFirstArgs): Promise<{ updatedAt: Date } | null>;
        updateMany(args: Prisma.UserUpdateManyArgs): Promise<{ count: number }>;
    };
    activityLog: { create(args: Prisma.ActivityLogCreateArgs): Promise<unknown> };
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

export function createMobileDeletionService(dependencies: {
    tenantDb: (companyId: string) => MobileDeletionDataClient;
    tokenService?: MobileTokenService;
    now?: () => Date;
}) {
    const now = dependencies.now ?? (() => new Date());

    async function create(auth: MobileAuthContext, input: unknown, context: RequestContext) {
        const parsed = MobileDeletionRequestCreateSchema.safeParse(input);
        if (!parsed.success) throw new MobileApiError(400, 'MOBILE_DELETION_REQUEST_INVALID', 'Deletion request is invalid');
        assertSupportedMobileProtocol(parsed.data.protocolVersion);
        if (parsed.data.schemaVersion !== MOBILE_SCHEMA_VERSION) {
            throw new MobileApiError(426, 'MOBILE_SCHEMA_UNSUPPORTED', 'Deletion request schema is unsupported');
        }
        const db = dependencies.tenantDb(auth.user.companyId);
        const result = await db.$transaction(async (tx) => {
            await tx.$queryRaw(Prisma.sql`
                SELECT "id"
                FROM "users"
                WHERE "companyId" = ${auth.user.companyId}
                  AND "id" = ${auth.user.id}
                FOR UPDATE
            `);
            const existing = await tx.mobileDeletionRequest.findFirst({ where: { userId: auth.user.id } });
            const requestedAt = now();
            const row = existing ?? await tx.mobileDeletionRequest.create({
                data: {
                    companyId: auth.user.companyId,
                    userId: auth.user.id,
                    deviceId: auth.device.id,
                    status: 'PSEUDONYMIZATION_PENDING',
                    reason: parsed.data.reason,
                    requestedAt,
                },
            });
            await tx.refreshToken.updateMany({
                where: { userId: auth.user.id, revokedAt: null },
                data: { revokedAt: requestedAt },
            });
            await tx.deviceSession.updateMany({
                where: { userId: auth.user.id, isActive: true },
                data: { isActive: false, deleteConfirmToken: null, deleteConfirmExpires: null },
            });
            await tx.mobileDevice.updateMany({
                where: { userId: auth.user.id, revokedAt: null },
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
                where: { userId: auth.user.id, revokedAt: null },
                data: { revokedAt: requestedAt },
            });
            const userState = await tx.user.findFirst({ where: { id: auth.user.id }, select: { updatedAt: true } });
            if (!userState) throw new MobileApiError(404, 'MOBILE_DELETION_REQUEST_NOT_FOUND', 'Deletion request principal not found');
            const authorizationRevokedAt = new Date(Math.max(requestedAt.getTime(), userState.updatedAt.getTime() + 1));
            const userRevoked = await tx.user.updateMany({
                where: { id: auth.user.id, updatedAt: userState.updatedAt },
                data: { updatedAt: authorizationRevokedAt, mobileDeletionRequestedAt: row.requestedAt },
            });
            if (userRevoked.count !== 1) {
                throw new MobileApiError(409, 'MOBILE_DELETION_REQUEST_RETRY', 'Authorization changed while the deletion request was being recorded; retry the request');
            }
            await tx.activityLog.create({
                data: {
                    userId: auth.user.id,
                    userNameSnapshot: auth.user.name,
                    action: LogAction.DELETE,
                    entityType: 'MobileDeletionRequest',
                    entityId: row.id,
                    description: 'MOBILE_ACCOUNT_DELETION_REQUESTED',
                    eventCode: 'MOBILE_ACCOUNT_DELETION_REQUESTED',
                    category: 'PRIVACY',
                    companyId: auth.user.companyId,
                    requestId: context.requestId,
                    ipAddress: context.ipAddress,
                    outcome: 'PSEUDONYMIZATION_PENDING',
                    metadata: { reasonProvided: Boolean(parsed.data.reason), sessionsRevoked: true, replayed: Boolean(existing) },
                },
            });
            return { row, replayed: Boolean(existing) };
        });
        const privacyStatusToken = dependencies.tokenService?.issuePrivacyStatusToken({
            companyId: auth.user.companyId,
            userId: auth.user.id,
            deletionRequestId: result.row.id,
        }, Math.floor(now().getTime() / 1_000));
        return {
            ...response(result.row),
            replayed: result.replayed,
            ...(privacyStatusToken ? {
                privacyStatusToken,
                tokenType: 'Bearer' as const,
                expiresInSeconds: 900,
                access: 'PRIVACY_STATUS_ONLY' as const,
            } : {}),
        };
    }

    async function current(auth: MobileAuthContext) {
        const db = dependencies.tenantDb(auth.user.companyId);
        const row = await db.mobileDeletionRequest.findFirst({ where: { userId: auth.user.id } });
        return row ? response(row) : null;
    }

    async function currentWithPrivacyToken(token: string) {
        if (!dependencies.tokenService) {
            throw new MobileApiError(401, 'MOBILE_TOKEN_INVALID', 'Mobile privacy status token is invalid or expired');
        }
        let claims;
        try {
            claims = dependencies.tokenService.verifyPrivacyStatusToken(token, Math.floor(now().getTime() / 1_000));
        } catch {
            throw new MobileApiError(401, 'MOBILE_TOKEN_INVALID', 'Mobile privacy status token is invalid or expired');
        }
        const db = dependencies.tenantDb(claims.companyId);
        const row = await db.mobileDeletionRequest.findFirst({
            where: { id: claims.deletionRequestId, userId: claims.userId },
        });
        const user = await db.user.findFirst({
            where: { id: claims.userId, mobileDeletionRequestedAt: { not: null } },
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
