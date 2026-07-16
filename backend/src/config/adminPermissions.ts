import { AdminRole } from '@prisma/client';

export type AdminPermission =
    | 'tenant.read'
    | 'tenant.manage'
    | 'tenant.impersonate'
    | 'activity.read'
    | 'usage.read'
    | 'threshold.manage'
    | 'aiUsage.read'
    | 'aiQuota.manage'
    | 'support.read'
    | 'support.reply'
    | 'support.message'
    | 'adminUser.read'
    | 'adminUser.manage'
    | 'security.read'
    | 'security.manage';

export const ADMIN_ROLE_PERMISSIONS = {
    [AdminRole.SUPER_ADMIN]: [
        'tenant.read',
        'tenant.manage',
        'tenant.impersonate',
        'activity.read',
        'usage.read',
        'threshold.manage',
        'aiUsage.read',
        'aiQuota.manage',
        'support.read',
        'support.reply',
        'support.message',
        'adminUser.read',
        'adminUser.manage',
        'security.read',
        'security.manage',
    ],
    [AdminRole.PLATFORM_ADMIN]: [
        'tenant.read',
        'tenant.manage',
        'tenant.impersonate',
        'activity.read',
        'usage.read',
        'threshold.manage',
        'aiUsage.read',
        'aiQuota.manage',
        'support.read',
        'support.reply',
        'support.message',
        'adminUser.read',
        'security.read',
    ],
    [AdminRole.PLATFORM_SUPPORT]: [
        'tenant.read',
        'activity.read',
        'usage.read',
        'aiUsage.read',
        'support.read',
        'support.reply',
        'adminUser.read',
    ],
} satisfies Record<AdminRole, readonly AdminPermission[]>;

const ADMIN_ROLE_PERMISSION_SETS: Record<AdminRole, ReadonlySet<AdminPermission>> = {
    [AdminRole.SUPER_ADMIN]: new Set(ADMIN_ROLE_PERMISSIONS[AdminRole.SUPER_ADMIN]),
    [AdminRole.PLATFORM_ADMIN]: new Set(ADMIN_ROLE_PERMISSIONS[AdminRole.PLATFORM_ADMIN]),
    [AdminRole.PLATFORM_SUPPORT]: new Set(ADMIN_ROLE_PERMISSIONS[AdminRole.PLATFORM_SUPPORT]),
};

const ADMIN_ROLES = new Set<AdminRole>(Object.values(AdminRole));

function isAdminRole(role: AdminRole | string | null | undefined): role is AdminRole {
    return typeof role === 'string' && ADMIN_ROLES.has(role as AdminRole);
}

export function hasAdminPermission(
    role: AdminRole | string | null | undefined,
    permission: AdminPermission
): boolean {
    if (!isAdminRole(role)) {
        return false;
    }

    return ADMIN_ROLE_PERMISSION_SETS[role].has(permission);
}
