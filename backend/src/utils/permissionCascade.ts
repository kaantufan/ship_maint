import { UserRole } from '@prisma/client';

/**
 * Permissions that are restricted even for ADMIN.
 * These are platform-level operations that no tenant admin should grant.
 */
const PLATFORM_RESTRICTED_PERMISSIONS = [
    'PLATFORM_ADMIN',
    'GOD_MODE',
    'IMPERSONATE',
    'TENANT_MANAGE',
    'SUPER_ADMIN',
];

/**
 * Validates that a manager can assign the given permissions to a target.
 * Rule: A user can NEVER assign a permission they don't have themselves.
 * ADMIN/SUPER_ADMIN can assign all tenant-level permissions but NOT platform-level ones.
 */
export function validatePermissionCascade(
    managerPermissions: string[],
    targetPermissions: string[],
    managerRole: UserRole
): { valid: boolean; invalidPermissions: string[] } {
    // Even ADMIN cannot assign platform-restricted permissions
    const platformViolations = targetPermissions.filter(
        p => PLATFORM_RESTRICTED_PERMISSIONS.includes(p)
    );
    if (platformViolations.length > 0) {
        return { valid: false, invalidPermissions: platformViolations };
    }

    // ADMIN and SUPER_ADMIN can assign all valid tenant-level permissions
    if (managerRole === UserRole.SUPER_ADMIN || managerRole === UserRole.ADMIN) {
        return { valid: true, invalidPermissions: [] };
    }

    const invalidPermissions = targetPermissions.filter(
        p => !managerPermissions.includes(p)
    );

    return {
        valid: invalidPermissions.length === 0,
        invalidPermissions
    };
}

/**
 * Validates that a manager can manage a target at the given rank level.
 * Rules:
 * - Target level must be GREATER than manager's own level (lower in hierarchy)
 * - Target level must be <= manager's maxManageableLevel
 * - Manager cannot manage their own level or above
 */
export function validateRankLevelCascade(
    managerLevel: number,
    managerMaxManageable: number | null,
    targetLevel: number
): boolean {
    if (managerMaxManageable === null) return false;
    return targetLevel > managerLevel && targetLevel <= managerMaxManageable;
}

/**
 * Checks if a manager (user) can manage a target user based on role and rank hierarchy.
 * ADMIN/SUPER_ADMIN can manage everyone.
 * TECHNICIAN/MANAGER with canManagePersonnel can manage users below their rank level.
 */
export function canManageTargetUser(
    manager: {
        role: UserRole;
        rank?: {
            level: number;
            maxManageableLevel?: number | null;
            canManagePersonnel?: boolean;
        } | null;
    },
    targetRankLevel: number
): boolean {
    // ADMIN and SUPER_ADMIN can manage everyone
    if (manager.role === UserRole.SUPER_ADMIN || manager.role === UserRole.ADMIN) return true;

    // Users without canManagePersonnel cannot manage anyone
    if (!manager.rank?.canManagePersonnel) return false;

    // Check rank level cascade
    return validateRankLevelCascade(
        manager.rank.level,
        manager.rank.maxManageableLevel ?? null,
        targetRankLevel
    );
}
