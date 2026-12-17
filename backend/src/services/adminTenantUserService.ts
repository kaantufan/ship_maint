import { Prisma, UserRole, UserStatus } from '@prisma/client';
import { lockAndCheckTenantQuota } from './tenantQuotaService';
import { isOperationRole } from './planDefinitions';
import { invalidateUserCache } from '../middleware/auth';
import { disconnectPersonnelSockets } from '../socket/socketServer';
import type { prisma } from '../config/database';
import { ACTOR_ACTIVITY_WHERE } from '../config/activityEventRegistry';

export type AdminTenantUserAccessAction = 'SUSPEND' | 'REACTIVATE';

export class AdminTenantUserError extends Error {
  constructor(public readonly code: string) {
    super(code);
    this.name = 'AdminTenantUserError';
  }
}

type AdminTenantUserListRow = {
  id: string;
  name: string;
  email: string;
  role: UserRole;
  status: UserStatus;
  isActive: boolean;
  emailVerified: boolean;
  activityLogs: { createdAt: Date }[];
};

type AdminTenantUserTarget = Pick<AdminTenantUserListRow, 'id' | 'name' | 'email' | 'role' | 'status' | 'isActive' | 'emailVerified'>
  & { companyId: string; deletedAt: Date | null };

export type AdminTenantUserAccessResult = {
  action: AdminTenantUserAccessAction;
  reason: string;
  companyId: string;
  userId: string;
  before: { isActive: boolean; status: UserStatus; role: UserRole };
  after: { isActive: boolean; status: UserStatus; role: UserRole };
  user: Omit<AdminTenantUserTarget, 'companyId' | 'deletedAt'>;
};

type AdminTenantUserDb = Pick<typeof prisma, '$queryRaw' | 'company' | 'user' | 'refreshToken' | 'deviceSession' | 'adminAuditLog'> & {
  $transaction?: <T>(callback: (tx: AdminTenantUserDb) => Promise<T>) => Promise<T>;
};

export interface ListAdminTenantUsersInput {
  companyId: string;
  page: number;
  pageSize: number;
  search?: string;
}

export interface ChangeAdminTenantUserAccessInput {
  companyId: string;
  userId: string;
  action: AdminTenantUserAccessAction;
  reason: string;
  now: Date;
}

function validateCompanyId(companyId: string): void {
  if (!companyId) throw new AdminTenantUserError('TENANT_NOT_FOUND');
}

function mapUser(user: AdminTenantUserListRow, activeAdminCount: number) {
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    role: user.role,
    status: user.status,
    isActive: user.isActive,
    emailVerified: user.emailVerified,
    lastActivityAt: user.activityLogs?.[0]?.createdAt?.toISOString?.() ?? null,
    lastActiveAdminRequired: user.role === UserRole.ADMIN
      && user.status === UserStatus.APPROVED
      && user.isActive
      && activeAdminCount <= 1,
  };
}

export async function listAdminTenantUsers(
  db: AdminTenantUserDb,
  input: ListAdminTenantUsersInput,
) {
  validateCompanyId(input.companyId);
  const page = Math.max(1, Math.min(input.page, 10_000));
  const pageSize = Math.max(1, Math.min(input.pageSize, 100));
  const search = input.search?.trim().slice(0, 200) ?? '';
  const company = await db.company.findFirst({
    where: { id: input.companyId },
    select: { id: true },
  });
  if (!company) throw new AdminTenantUserError('TENANT_NOT_FOUND');

  const where = {
    companyId: input.companyId,
    role: { not: UserRole.SUPER_ADMIN },
    deletedAt: null,
    ...(search ? {
      OR: [
        { name: { contains: search, mode: 'insensitive' as const } },
        { email: { contains: search, mode: 'insensitive' as const } },
      ],
    } : {}),
  };
  const [users, total, activeAdminCount] = await Promise.all([
    db.user.findMany({
      where,
      select: {
        id: true,
        name: true,
        email: true,
        role: true,
        status: true,
        isActive: true,
        emailVerified: true,
        activityLogs: {
          where: ACTOR_ACTIVITY_WHERE,
          select: { createdAt: true },
          orderBy: { createdAt: 'desc' },
          take: 1,
        },
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      skip: (page - 1) * pageSize,
      take: pageSize,
    }),
    db.user.count({ where }),
    db.user.count({
      where: {
        companyId: input.companyId,
        role: UserRole.ADMIN,
        status: UserStatus.APPROVED,
        isActive: true,
        deletedAt: null,
      },
    }),
  ]);
  return {
    data: users.map((user) => mapUser(user, activeAdminCount)),
    total,
    page,
    pageSize,
    totalPages: Math.max(1, Math.ceil(total / pageSize)),
  };
}

function assertAccessInput(input: ChangeAdminTenantUserAccessInput): string {
  validateCompanyId(input.companyId);
  if (!input.userId || (input.action !== 'SUSPEND' && input.action !== 'REACTIVATE')) {
    throw new AdminTenantUserError('INVALID_TENANT_USER_ACCESS_INPUT');
  }
  const reason = input.reason?.trim();
  if (!reason || reason.length < 3 || reason.length > 500) {
    throw new AdminTenantUserError('INVALID_TENANT_USER_ACCESS_REASON');
  }
  if (!(input.now instanceof Date) || !Number.isFinite(input.now.getTime())) {
    throw new AdminTenantUserError('INVALID_TENANT_USER_ACCESS_INPUT');
  }
  return reason;
}

async function lockCompanyAndTarget(
  tx: AdminTenantUserDb,
  companyId: string,
  userId: string,
): Promise<AdminTenantUserTarget> {
  await tx.$queryRaw(Prisma.sql`
    SELECT "id" FROM "companies" WHERE "id" = ${companyId} FOR UPDATE
  `);
  const company = await tx.company.findFirst({ where: { id: companyId }, select: { id: true } });
  if (!company) throw new AdminTenantUserError('TENANT_NOT_FOUND');
  await tx.$queryRaw(Prisma.sql`
    SELECT "id" FROM "users"
     WHERE "id" = ${userId} AND "companyId" = ${companyId}
     FOR UPDATE
  `);
  const target = await tx.user.findFirst({
    where: { id: userId, companyId, deletedAt: null },
    select: {
      id: true,
      companyId: true,
      name: true,
      email: true,
      role: true,
      status: true,
      isActive: true,
      emailVerified: true,
      deletedAt: true,
    },
  });
  if (!target || target.companyId !== companyId) {
    throw new AdminTenantUserError('TENANT_USER_NOT_FOUND');
  }
  if (target.role === UserRole.SUPER_ADMIN) {
    throw new AdminTenantUserError('TENANT_SUPER_ADMIN_FORBIDDEN');
  }
  return target;
}

export async function changeAdminTenantUserAccess<T = void>(
  db: AdminTenantUserDb,
  input: ChangeAdminTenantUserAccessInput,
  onChanged?: (tx: AdminTenantUserDb, result: AdminTenantUserAccessResult) => Promise<T>,
) {
  const reason = assertAccessInput(input);
  const run = async (tx: AdminTenantUserDb) => {
    const target = await lockCompanyAndTarget(tx, input.companyId, input.userId);
    if (input.action === 'SUSPEND') {
      if (!target.isActive) throw new AdminTenantUserError('TENANT_USER_ALREADY_SUSPENDED');
      if (target.role === UserRole.ADMIN && target.status === UserStatus.APPROVED) {
        const activeAdmins = await tx.user.count({
          where: {
            companyId: input.companyId,
            role: UserRole.ADMIN,
            status: UserStatus.APPROVED,
            isActive: true,
            deletedAt: null,
          },
        });
        if (activeAdmins <= 1) throw new AdminTenantUserError('LAST_ACTIVE_ADMIN_REQUIRED');
      }
      const updated = await tx.user.updateMany({
        where: {
          id: target.id,
          companyId: input.companyId,
          isActive: true,
          deletedAt: null,
          role: { not: UserRole.SUPER_ADMIN },
        },
        data: {
          isActive: false,
          securityVersion: { increment: 1 },
          passwordResetToken: null,
          passwordResetExpires: null,
          pendingEmail: null,
          pendingEmailChangeToken: null,
          pendingEmailChangeExpires: null,
          pendingEmailChangeIntentId: null,
          emailVerificationToken: null,
          emailVerificationExpires: null,
          emailVerificationInvitationId: null,
          emailVerificationResendAvailableAt: null,
        },
      });
      if (updated.count !== 1) throw new AdminTenantUserError('TENANT_USER_STATE_CONFLICT');
      await tx.refreshToken.updateMany({
        where: { userId: target.id, companyId: input.companyId, revokedAt: null },
        data: { revokedAt: input.now },
      });
      await tx.deviceSession.updateMany({
        where: { userId: target.id, companyId: input.companyId, isActive: true },
        data: { isActive: false },
      });
    } else {
      if (target.isActive) throw new AdminTenantUserError('TENANT_USER_ALREADY_ACTIVE');
      if (!target.emailVerified || target.status !== UserStatus.APPROVED) {
        throw new AdminTenantUserError('TENANT_USER_EMAIL_UNVERIFIED');
      }
      if (isOperationRole(target.role)) {
        const quota = await lockAndCheckTenantQuota(tx, input.companyId, 'user');
        if (!quota.allowed) throw new AdminTenantUserError('USER_LIMIT_REACHED');
      }
      const updated = await tx.user.updateMany({
        where: {
          id: target.id,
          companyId: input.companyId,
          isActive: false,
          emailVerified: true,
          status: UserStatus.APPROVED,
          deletedAt: null,
          role: { not: UserRole.SUPER_ADMIN },
        },
        data: { isActive: true, securityVersion: { increment: 1 } },
      });
      if (updated.count !== 1) throw new AdminTenantUserError('TENANT_USER_STATE_CONFLICT');
    }
    const result = {
      action: input.action,
      reason,
      companyId: input.companyId,
      userId: target.id,
      before: { isActive: target.isActive, status: target.status, role: target.role },
      after: { isActive: input.action === 'REACTIVATE', status: target.status, role: target.role },
      user: {
        id: target.id,
        name: target.name,
        email: target.email,
        role: target.role,
        status: target.status,
        isActive: input.action === 'REACTIVATE',
        emailVerified: target.emailVerified,
      },
    };
    if (onChanged) await onChanged(tx, result);
    return result;
  };
  const result = typeof db.$transaction === 'function'
    ? await db.$transaction((tx) => run(tx))
    : await run(db);
  invalidateUserCache(input.userId);
  disconnectPersonnelSockets(input.companyId, [input.userId], 'platform-admin-access-changed');
  return result;
}
