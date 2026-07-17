import { AdminAuthLevel, AdminRole, Prisma } from '@prisma/client';
import { prisma } from '../config/database';
import { writeAdminAudit, type AdminAuditAction } from './adminAuditService';
import {
    preflightAdminMutationActor,
    revalidateLockedAdminMutationActor,
    type AdminMutationAuthorizationContext,
} from './adminMutationAuthorizationService';
import { HttpError } from '../utils/errors';

const ADMIN_USER_RESPONSE_SELECT = {
    id: true,
    email: true,
    name: true,
    role: true,
    isActive: true,
    lastLoginAt: true,
    createdAt: true,
} as const;

const ADMIN_USER_MUTATION_SELECT = {
    ...ADMIN_USER_RESPONSE_SELECT,
    securityVersion: true,
    updatedAt: true,
} as const;

const ADMIN_SESSION_REVOKE_REASONS = {
    authorityChanged: 'admin_authority_changed',
    passwordReset: 'admin_password_reset',
    deactivated: 'admin_deactivated',
} as const;

type AdminUserResponse = Prisma.AdminUserGetPayload<{ select: typeof ADMIN_USER_RESPONSE_SELECT }>;
type AdminUserMutationRecord = Prisma.AdminUserGetPayload<{ select: typeof ADMIN_USER_MUTATION_SELECT }>;

export interface AdminUserManagementContext extends AdminMutationAuthorizationContext {
    requestId?: string;
    ipAddress?: string;
    method: 'DELETE' | 'PATCH' | 'POST';
}

export interface CreateAdminUserInput {
    email: string;
    name: string;
    passwordHash: string;
    role: AdminRole;
}

export interface UpdateAdminUserInput {
    name?: string;
    role?: AdminRole;
    isActive?: boolean;
}

type AdminUserTransaction = Prisma.TransactionClient;

async function lockAdminUserRealm(tx: AdminUserTransaction): Promise<void> {
    // The platform control plane is intentionally low-cardinality. Locking the
    // complete session realm first aligns this writer with session rotation and
    // audit-FK paths. The subsequent user locks serialize peer-demotion and
    // last-admin checks. A concurrent new-session insert either commits before
    // these user locks (and is captured by updateMany) or waits on its user FK.
    await tx.$queryRaw(Prisma.sql`
        SELECT "id"
        FROM "admin_sessions"
        ORDER BY "id"
        FOR UPDATE
    `);
    await tx.$queryRaw(Prisma.sql`
        SELECT "id"
        FROM "admin_users"
        ORDER BY "id"
        FOR UPDATE
    `);
}

async function authorize(
    tx: AdminUserTransaction,
    context: AdminUserManagementContext,
) {
    await lockAdminUserRealm(tx);
    return revalidateLockedAdminMutationActor(tx, context, 'adminUser.manage');
}

function auditInput(
    action: AdminAuditAction,
    actor: { id: string; role: AdminRole; authLevel: AdminAuthLevel },
    context: AdminUserManagementContext,
    targetId: string,
    metadata?: Record<string, unknown>,
) {
    return {
        actor: {
            id: actor.id,
            role: actor.role,
            authLevel: actor.authLevel,
            ipAddress: context.ipAddress,
        },
        sessionId: context.sessionId,
        requestId: context.requestId,
        action,
        request: {
            method: context.method,
            ipAddress: context.ipAddress,
        },
        target: {
            userId: targetId,
            metadata,
        },
        result: { status: 'committed' },
    } as const;
}

function notFound(): HttpError {
    return new HttpError(404, 'ADMIN_USER_NOT_FOUND', 'Platform administrator not found');
}

function conflict(code: string, message: string): HttpError {
    return new HttpError(409, code, message);
}

function selfMutationDenied(): HttpError {
    return new HttpError(400, 'ADMIN_SELF_MUTATION_FORBIDDEN', 'This change cannot be applied to your own administrator account');
}

async function findTarget(tx: AdminUserTransaction, id: string): Promise<AdminUserMutationRecord> {
    const target = await tx.adminUser.findUnique({
        where: { id },
        select: ADMIN_USER_MUTATION_SELECT,
    });
    if (!target) throw notFound();
    return target;
}

async function ensureAnotherActiveSuperAdmin(
    tx: AdminUserTransaction,
    target: AdminUserMutationRecord,
    nextRole: AdminRole,
    nextIsActive: boolean,
): Promise<void> {
    if (
        target.role !== AdminRole.SUPER_ADMIN
        || !target.isActive
        || (nextRole === AdminRole.SUPER_ADMIN && nextIsActive)
    ) return;

    const activeSuperAdminCount = await tx.adminUser.count({
        where: { role: AdminRole.SUPER_ADMIN, isActive: true },
    });
    if (activeSuperAdminCount <= 1) {
        throw conflict('LAST_ACTIVE_SUPER_ADMIN', 'At least one active SUPER_ADMIN must remain');
    }
}

async function revokeAdminSessions(
    tx: AdminUserTransaction,
    adminUserId: string,
    reason: typeof ADMIN_SESSION_REVOKE_REASONS[keyof typeof ADMIN_SESSION_REVOKE_REASONS],
    now: Date,
): Promise<void> {
    await tx.adminSession.updateMany({
        where: { adminUserId, revokedAt: null },
        data: { revokedAt: now, revokeReason: reason },
    });
}

async function casAdminUserUpdate(
    tx: AdminUserTransaction,
    target: AdminUserMutationRecord,
    data: Prisma.AdminUserUpdateManyMutationInput,
): Promise<AdminUserMutationRecord> {
    const updated = await tx.adminUser.updateMany({
        where: {
            id: target.id,
            updatedAt: target.updatedAt,
            securityVersion: target.securityVersion,
        },
        data,
    });
    if (updated.count !== 1) {
        throw conflict('ADMIN_USER_CHANGED', 'Platform administrator changed during the request');
    }
    return findTarget(tx, target.id);
}

function safeResponse(record: AdminUserMutationRecord): AdminUserResponse {
    return {
        id: record.id,
        email: record.email,
        name: record.name,
        role: record.role,
        isActive: record.isActive,
        lastLoginAt: record.lastLoginAt,
        createdAt: record.createdAt,
    };
}

export const adminUserManagementService = {
    async preflight(context: AdminUserManagementContext): Promise<void> {
        await preflightAdminMutationActor(prisma, context, 'adminUser.manage');
    },

    async create(input: CreateAdminUserInput, context: AdminUserManagementContext): Promise<AdminUserResponse> {
        return prisma.$transaction(async (tx) => {
            const actor = await authorize(tx, context);
            const existing = await tx.adminUser.findUnique({
                where: { email: input.email },
                select: { id: true },
            });
            if (existing) {
                throw conflict('ADMIN_EMAIL_EXISTS', 'A platform administrator already uses this email address');
            }

            const created = await tx.adminUser.create({
                data: input,
                select: ADMIN_USER_MUTATION_SELECT,
            });
            await writeAdminAudit(auditInput(
                'ADMIN_USER_CREATE',
                actor,
                context,
                created.id,
                { role: created.role, status: created.isActive ? 'active' : 'inactive' },
            ), tx);
            return safeResponse(created);
        });
    },

    async update(id: string, input: UpdateAdminUserInput, context: AdminUserManagementContext): Promise<AdminUserResponse> {
        return prisma.$transaction(async (tx) => {
            const actor = await authorize(tx, context);
            const target = await findTarget(tx, id);
            const changedFields = (['isActive', 'name', 'role'] as const)
                .filter((field) => input[field] !== undefined && input[field] !== target[field]);

            if (changedFields.length === 0) return safeResponse(target);

            const authorityChanged = changedFields.includes('role') || changedFields.includes('isActive');
            if (target.id === actor.id && authorityChanged) throw selfMutationDenied();

            const nextRole = input.role ?? target.role;
            const nextIsActive = input.isActive ?? target.isActive;
            await ensureAnotherActiveSuperAdmin(tx, target, nextRole, nextIsActive);

            const now = new Date();
            const updated = await casAdminUserUpdate(tx, target, {
                ...(input.name !== undefined ? { name: input.name } : {}),
                ...(input.role !== undefined ? { role: input.role } : {}),
                ...(input.isActive !== undefined ? { isActive: input.isActive } : {}),
                ...(authorityChanged ? { securityVersion: { increment: 1 } } : {}),
            });
            if (authorityChanged) {
                await revokeAdminSessions(tx, target.id, ADMIN_SESSION_REVOKE_REASONS.authorityChanged, now);
            }
            await writeAdminAudit(auditInput(
                'ADMIN_USER_UPDATE',
                actor,
                context,
                target.id,
                { changedFields },
            ), tx);
            return safeResponse(updated);
        });
    },

    async resetPassword(
        id: string,
        passwordHash: string,
        context: AdminUserManagementContext,
    ): Promise<void> {
        await prisma.$transaction(async (tx) => {
            const actor = await authorize(tx, context);
            const target = await findTarget(tx, id);
            const now = new Date();
            await casAdminUserUpdate(tx, target, {
                passwordHash,
                passwordChangedAt: now,
                securityVersion: { increment: 1 },
            });
            await revokeAdminSessions(tx, target.id, ADMIN_SESSION_REVOKE_REASONS.passwordReset, now);
            await writeAdminAudit(auditInput(
                'ADMIN_USER_PASSWORD_RESET',
                actor,
                context,
                target.id,
                { status: 'password-replaced' },
            ), tx);
        });
    },

    async deactivate(id: string, context: AdminUserManagementContext): Promise<AdminUserResponse> {
        return prisma.$transaction(async (tx) => {
            const actor = await authorize(tx, context);
            const target = await findTarget(tx, id);
            if (target.id === actor.id) throw selfMutationDenied();
            if (!target.isActive) return safeResponse(target);

            await ensureAnotherActiveSuperAdmin(tx, target, target.role, false);
            const now = new Date();
            const updated = await casAdminUserUpdate(tx, target, {
                isActive: false,
                securityVersion: { increment: 1 },
            });
            await revokeAdminSessions(tx, target.id, ADMIN_SESSION_REVOKE_REASONS.deactivated, now);
            await writeAdminAudit(auditInput(
                'ADMIN_USER_DELETE',
                actor,
                context,
                target.id,
                { status: 'inactive' },
            ), tx);
            return safeResponse(updated);
        });
    },
};
