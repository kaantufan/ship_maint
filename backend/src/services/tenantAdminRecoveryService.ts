import { AdminRole, Prisma, UserRole, UserStatus } from '@prisma/client';
import { compare as bcryptCompare } from 'bcryptjs';
import { invalidateUserCache } from '../middleware/auth';
import { disconnectPersonnelSockets } from '../socket/socketServer';
import { ConflictError, HttpError, NotFoundError } from '../utils/errors';
import { nextAuthorizationUpdatedAt } from '../utils/userAuthorizationVersion';
import { isBcryptCompatiblePassword } from '../utils/passwordPolicy';
import { verifyAdminTotp } from './adminTotpService';

/** A stable error type for the break-glass CLI and focused tests. */
export class TenantAdminRecoveryError extends HttpError {
    constructor(statusCode: number, code: string, message: string, details?: unknown) {
        super(statusCode, code, message, details);
        this.name = 'TenantAdminRecoveryError';
    }
}

export interface TenantAdminRecoveryInput {
    companyId: string;
    targetUserId: string;
    platformAdminId: string;
    password: string;
    totpCode?: string;
    reason: string;
    /** Injectable clock for deterministic tests; never a caller-controlled DB timestamp in the CLI. */
    now?: Date;
}

export interface TenantAdminRecoveryResult {
    status: 'RECOVERED' | 'ALREADY_ACTIVE_ADMIN';
    companyId: string;
    targetUserId: string;
    platformAdminId: string;
    targetRole: UserRole;
    previousRole?: UserRole;
    authorizationUpdatedAt?: string;
}

/**
 * The service is called with a company-bound Prisma client by the CLI. Every
 * tenant read/write below also carries an explicit company predicate because
 * the transaction includes platform audit models. The scripts are intentionally
 * the only callers; there is no HTTP recovery route.
 */
export interface TenantAdminRecoveryDb {
    adminUser: { findUnique(args: unknown): Promise<PlatformAdminRow | null> };
    user: { findFirst(args: unknown): Promise<RecoveryTargetRow | null> };
    $transaction<T>(callback: (tx: TenantAdminRecoveryTx) => Promise<T>): Promise<T>;
}

interface TenantAdminRecoveryTx {
    $queryRaw(query: Prisma.Sql): Promise<unknown>;
    adminUser: {
        findUnique(args: unknown): Promise<PlatformAdminRow | null>;
        updateMany(args: unknown): Promise<{ count: number }>;
    };
    user: {
        findFirst(args: unknown): Promise<RecoveryTargetRow | null>;
        updateMany(args: unknown): Promise<{ count: number }>;
    };
    refreshToken: {
        updateMany(args: unknown): Promise<{ count: number }>;
    };
    deviceSession: {
        updateMany(args: unknown): Promise<{ count: number }>;
    };
    adminAuditLog: {
        create(args: unknown): Promise<unknown>;
    };
    godAuditLog: {
        create(args: unknown): Promise<unknown>;
    };
}

interface PlatformAdminRow {
    id: string;
    email: string;
    name: string;
    passwordHash: string;
    role: AdminRole;
    isActive: boolean;
    totpEnabled: boolean;
    totpSecret: string | null;
    totpLastUsedStep: number | null;
    securityVersion: number;
}

interface RecoveryTargetRow {
    id: string;
    companyId: string;
    email: string;
    name: string;
    role: UserRole;
    status: UserStatus;
    isActive: boolean;
    emailVerified: boolean;
    deletedAt: Date | null;
    updatedAt: Date;
}

const PLATFORM_RECOVERY_ROLES = new Set<AdminRole>([
    AdminRole.PLATFORM_ADMIN,
    AdminRole.SUPER_ADMIN,
]);

const PLATFORM_ADMIN_SELECT = {
    id: true,
    email: true,
    name: true,
    passwordHash: true,
    role: true,
    isActive: true,
    totpEnabled: true,
    totpSecret: true,
    totpLastUsedStep: true,
    securityVersion: true,
} as const;

const RECOVERY_TARGET_SELECT = {
    id: true,
    companyId: true,
    email: true,
    name: true,
    role: true,
    status: true,
    isActive: true,
    emailVerified: true,
    deletedAt: true,
    updatedAt: true,
} as const;

function requiredString(value: unknown, code: string, label: string): string {
    if (typeof value !== 'string' || value.trim().length === 0) {
        throw new TenantAdminRecoveryError(400, code, `${label} is required`);
    }
    return value.trim();
}

function validateInput(input: TenantAdminRecoveryInput): TenantAdminRecoveryInput & { now: Date } {
    if (!input || typeof input !== 'object') {
        throw new TenantAdminRecoveryError(400, 'RECOVERY_INPUT_INVALID', 'Recovery input is required');
    }

    // Role is deliberately not an input to this operation. Rejecting it at the
    // service boundary prevents a future script/API wrapper from widening the
    // break-glass capability by accident.
    if (Object.prototype.hasOwnProperty.call(input as object, 'role')) {
        throw new TenantAdminRecoveryError(
            400,
            'RECOVERY_ROLE_INPUT_FORBIDDEN',
            'Recovery always promotes the target to ADMIN; role input is forbidden',
        );
    }

    const companyId = requiredString(input.companyId, 'RECOVERY_COMPANY_REQUIRED', 'companyId');
    const targetUserId = requiredString(input.targetUserId, 'RECOVERY_TARGET_REQUIRED', 'targetUserId');
    const platformAdminId = requiredString(input.platformAdminId, 'RECOVERY_PLATFORM_ADMIN_REQUIRED', 'platformAdminId');
    const password = requiredString(input.password, 'RECOVERY_PASSWORD_REQUIRED', 'password');
    const reason = requiredString(input.reason, 'RECOVERY_REASON_REQUIRED', 'reason');
    if (reason.length > 2_000) {
        throw new TenantAdminRecoveryError(400, 'RECOVERY_REASON_TOO_LONG', 'reason must be at most 2000 characters');
    }

    const now = input.now ?? new Date();
    if (!(now instanceof Date) || !Number.isFinite(now.getTime())) {
        throw new TenantAdminRecoveryError(400, 'RECOVERY_TIMESTAMP_INVALID', 'Recovery timestamp is invalid');
    }

    return {
        companyId,
        targetUserId,
        platformAdminId,
        password,
        totpCode: typeof input.totpCode === 'string' ? input.totpCode.trim() : input.totpCode,
        reason,
        now,
    };
}

async function authenticatePlatformAdmin(
    db: TenantAdminRecoveryDb,
    input: TenantAdminRecoveryInput & { now: Date },
): Promise<{ actor: PlatformAdminRow; verifiedTotpStep: number | null }> {
    const admin = await db.adminUser.findUnique({
        where: { id: input.platformAdminId },
        select: PLATFORM_ADMIN_SELECT,
    });

    if (!admin || !admin.isActive || !PLATFORM_RECOVERY_ROLES.has(admin.role)) {
        throw new TenantAdminRecoveryError(
            403,
            'RECOVERY_PLATFORM_ACTOR_FORBIDDEN',
            'The platform actor is not an active authorized platform administrator',
        );
    }

    let passwordValid: boolean;
    if (!isBcryptCompatiblePassword(input.password)) {
        throw new TenantAdminRecoveryError(401, 'RECOVERY_PASSWORD_INVALID', 'Platform administrator password verification failed');
    }
    try {
        passwordValid = await bcryptCompare(input.password, admin.passwordHash);
    } catch {
        passwordValid = false;
    }
    if (!passwordValid) {
        throw new TenantAdminRecoveryError(401, 'RECOVERY_PASSWORD_INVALID', 'Platform administrator password verification failed');
    }

    if (admin.totpEnabled) {
        if (!admin.totpSecret || !input.totpCode) {
            throw new TenantAdminRecoveryError(401, 'RECOVERY_TOTP_REQUIRED', 'A TOTP code is required for this platform administrator');
        }
        const verification = verifyAdminTotp({
            token: input.totpCode,
            encryptedSecret: admin.totpSecret,
            afterTimeStep: admin.totpLastUsedStep,
        });
        if (!verification.valid) {
            throw new TenantAdminRecoveryError(401, 'RECOVERY_TOTP_INVALID', 'Platform administrator TOTP verification failed');
        }
        return { actor: admin, verifiedTotpStep: verification.timeStep };
    }

    return { actor: admin, verifiedTotpStep: null };
}

function targetEligibilityError(target: RecoveryTargetRow): TenantAdminRecoveryError | null {
    if (target.role === UserRole.SUPER_ADMIN) {
        return new TenantAdminRecoveryError(
            403,
            'RECOVERY_LEGACY_SUPER_ADMIN_TARGET_FORBIDDEN',
            'Legacy tenant SUPER_ADMIN rows must be reviewed before recovery',
        );
    }
    if (
        target.isActive !== true
        || target.status !== UserStatus.APPROVED
        || target.deletedAt !== null
        || target.emailVerified !== true
    ) {
        return new TenantAdminRecoveryError(
            409,
            'RECOVERY_TARGET_INELIGIBLE',
            'The target must be active, approved, non-deleted, and email-verified',
        );
    }
    return null;
}

function targetWhere(companyId: string, targetUserId: string) {
    return { id: targetUserId, companyId };
}

function buildAuditMetadata(
    input: TenantAdminRecoveryInput & { now: Date },
    actor: PlatformAdminRow,
    before: RecoveryTargetRow,
    after: { role: UserRole; updatedAt: Date },
) {
    return {
        reason: input.reason,
        actor: { id: actor.id, role: actor.role },
        target: { id: before.id, companyId: before.companyId },
        before: {
            role: before.role,
            status: before.status,
            isActive: before.isActive,
            emailVerified: before.emailVerified,
            deletedAt: before.deletedAt?.toISOString() ?? null,
            updatedAt: before.updatedAt.toISOString(),
        },
        after: {
            role: after.role,
            status: before.status,
            isActive: before.isActive,
            emailVerified: before.emailVerified,
            deletedAt: before.deletedAt?.toISOString() ?? null,
            updatedAt: after.updatedAt.toISOString(),
        },
    };
}

function resultAlreadyActive(
    input: TenantAdminRecoveryInput & { now: Date },
): TenantAdminRecoveryResult {
    return {
        status: 'ALREADY_ACTIVE_ADMIN',
        companyId: input.companyId,
        targetUserId: input.targetUserId,
        platformAdminId: input.platformAdminId,
        targetRole: UserRole.ADMIN,
    };
}

/**
 * Promote one eligible tenant user to ADMIN using a platform break-glass
 * credential. The transaction owns the company lock, target lock, role write,
 * session revocation, and both platform audit records. Cache/socket fan-out is
 * intentionally performed only after the transaction resolves successfully.
 */
export async function recoverTenantAdmin(
    db: TenantAdminRecoveryDb,
    rawInput: TenantAdminRecoveryInput,
): Promise<TenantAdminRecoveryResult> {
    const input = validateInput(rawInput);
    const { actor, verifiedTotpStep } = await authenticatePlatformAdmin(db, input);

    const preflightTarget = await db.user.findFirst({
        where: targetWhere(input.companyId, input.targetUserId),
        select: RECOVERY_TARGET_SELECT,
    });
    if (!preflightTarget) {
        throw new NotFoundError('Tenant recovery target not found', 'RECOVERY_TARGET_NOT_FOUND');
    }
    const preflightEligibilityError = targetEligibilityError(preflightTarget);
    if (preflightEligibilityError) throw preflightEligibilityError;
    if (preflightTarget.role === UserRole.ADMIN) {
        return resultAlreadyActive(input);
    }

    const result = await db.$transaction(async (tx) => {
        // Lock order is stable across recovery and personnel mutations: tenant
        // first, then user. Both predicates include companyId explicitly.
        await tx.$queryRaw(Prisma.sql`
            SELECT "id"
            FROM "companies"
            WHERE "id" = ${input.companyId}
            FOR UPDATE
        `);
        await tx.$queryRaw(Prisma.sql`
            SELECT "id"
            FROM "admin_users"
            WHERE "id" = ${actor.id}
            FOR UPDATE
        `);
        const lockedActor = await tx.adminUser.findUnique({
            where: { id: actor.id },
            select: PLATFORM_ADMIN_SELECT,
        });
        if (
            !lockedActor
            || !lockedActor.isActive
            || !PLATFORM_RECOVERY_ROLES.has(lockedActor.role)
            || lockedActor.passwordHash !== actor.passwordHash
            || lockedActor.totpEnabled !== actor.totpEnabled
            || lockedActor.totpSecret !== actor.totpSecret
            || lockedActor.totpLastUsedStep !== actor.totpLastUsedStep
            || lockedActor.securityVersion !== actor.securityVersion
        ) {
            throw new TenantAdminRecoveryError(
                403,
                'RECOVERY_PLATFORM_ACTOR_FORBIDDEN',
                'The platform actor authorization changed before recovery committed',
            );
        }
        if (verifiedTotpStep !== null) {
            const consumedTotp = await tx.adminUser.updateMany({
                where: {
                    id: actor.id,
                    isActive: true,
                    securityVersion: actor.securityVersion,
                    totpSecret: actor.totpSecret,
                    totpLastUsedStep: actor.totpLastUsedStep,
                },
                data: { totpLastUsedStep: verifiedTotpStep },
            });
            if (consumedTotp.count !== 1) {
                throw new TenantAdminRecoveryError(
                    409,
                    'RECOVERY_TOTP_REPLAYED',
                    'The platform administrator TOTP code was already consumed',
                );
            }
        }
        await tx.$queryRaw(Prisma.sql`
            SELECT "id"
            FROM "users"
            WHERE "companyId" = ${input.companyId}
              AND "id" = ${input.targetUserId}
            FOR UPDATE
        `);

        const lockedTarget = await tx.user.findFirst({
            where: targetWhere(input.companyId, input.targetUserId),
            select: RECOVERY_TARGET_SELECT,
        });
        if (!lockedTarget) {
            throw new NotFoundError('Tenant recovery target not found', 'RECOVERY_TARGET_NOT_FOUND');
        }

        const eligibilityError = targetEligibilityError(lockedTarget);
        if (eligibilityError) throw eligibilityError;
        if (lockedTarget.role === UserRole.ADMIN) {
            return resultAlreadyActive(input);
        }

        const updatedAt = nextAuthorizationUpdatedAt(lockedTarget.updatedAt, input.now);
        const updated = await tx.user.updateMany({
            where: {
                ...targetWhere(input.companyId, input.targetUserId),
                updatedAt: lockedTarget.updatedAt,
            },
            data: {
                role: UserRole.ADMIN,
                updatedAt,
            },
        });
        if (updated.count !== 1) {
            throw new ConflictError('Tenant recovery target changed; retry the recovery', 'RECOVERY_TARGET_CHANGED');
        }

        await tx.refreshToken.updateMany({
            where: { userId: input.targetUserId, companyId: input.companyId, revokedAt: null },
            data: { revokedAt: input.now },
        });
        await tx.deviceSession.updateMany({
            where: { userId: input.targetUserId, companyId: input.companyId, isActive: true },
            data: { isActive: false },
        });

        const metadata = buildAuditMetadata(input, actor, lockedTarget, { role: UserRole.ADMIN, updatedAt });
        await tx.adminAuditLog.create({
            data: {
                adminUserId: actor.id,
                action: 'TENANT_ADMIN_RECOVERY',
                targetCompanyId: input.companyId,
                targetUserId: input.targetUserId,
                description: 'Tenant administrator recovered through controlled break-glass procedure',
                metadata,
            },
        });
        await tx.godAuditLog.create({
            data: {
                adminUserId: actor.id,
                action: 'TENANT_ADMIN_RECOVERY',
                targetCompanyId: input.companyId,
                targetUserId: input.targetUserId,
                description: 'Tenant administrator recovered through controlled break-glass procedure',
                metadata,
            },
        });

        return {
            status: 'RECOVERED' as const,
            companyId: input.companyId,
            targetUserId: input.targetUserId,
            platformAdminId: actor.id,
            targetRole: UserRole.ADMIN,
            previousRole: lockedTarget.role,
            authorizationUpdatedAt: updatedAt.toISOString(),
        } satisfies TenantAdminRecoveryResult;
    });

    if (result.status === 'RECOVERED') {
        invalidateUserCache(input.targetUserId);
        disconnectPersonnelSockets(input.companyId, [input.targetUserId], 'tenant-admin-recovery');
    }
    return result;
}
