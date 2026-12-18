import { UserRole, UserStatus } from '@prisma/client';

// Role hierarchy — higher index = higher authority
// SUPER_ADMIN > ADMIN > MANAGER > TECHNICIAN > VIEWER > REQUESTER
export const ROLE_HIERARCHY: UserRole[] = [
  UserRole.REQUESTER,
  UserRole.VIEWER,
  UserRole.TECHNICIAN,
  UserRole.MANAGER,
  UserRole.ADMIN,
  UserRole.SUPER_ADMIN,
];

// Get numeric level for a role (higher = more authority)
export function getRoleLevel(role: UserRole): number {
  const idx = ROLE_HIERARCHY.indexOf(role);
  return idx >= 0 ? idx : -1;
}

// Check if roleA has equal or higher authority than roleB
export function isRoleAtLeast(userRole: UserRole, minimumRole: UserRole): boolean {
  return getRoleLevel(userRole) >= getRoleLevel(minimumRole);
}

// Check if user can assign/change target role (must be same level or higher)
export function canAssignRole(assignerRole: UserRole, targetRole: UserRole): boolean {
  return getRoleLevel(assignerRole) >= getRoleLevel(targetRole);
}

// Check if this is an admin-level role (ADMIN or SUPER_ADMIN)
export function isAdminRole(role: UserRole): boolean {
  return role === UserRole.SUPER_ADMIN || role === UserRole.ADMIN;
}

/**
 * Who a work order can be assigned to in a facility: active, approved ADMIN, MANAGER and
 * TECHNICIAN users (an invited user who has not accepted yet is PENDING and cannot sign in).
 * ADMIN reaches every facility without an assignment row (RBAC rule 9 only restricts
 * non-admins), so a single-admin tenant can still assign work to itself.
 */
export function assignableUserWhere(facilityId: string, companyId: string) {
  return {
    role: { in: [UserRole.ADMIN, UserRole.MANAGER, UserRole.TECHNICIAN] },
    deletedAt: null,
    isActive: true,
    status: UserStatus.APPROVED,
    OR: [
      { role: UserRole.ADMIN },
      { facilityAssignments: { some: { facilityId, companyId } } },
    ],
  };
}

// Deny-by-default permission matrix per role
// These are broad capability categories — fine-grained permissions still use the Rank model
export interface RoleCapabilities {
  canWrite: boolean;
  canSeeCosts: boolean;
  canSeeAssignments: boolean;
  canModifyPMSchedules: boolean;
  canApproveWorkOrders: boolean;
  canChangeCompanySettings: boolean;
  canManageBilling: boolean;
  canManageSectors: boolean;
  canManageFeatureFlags: boolean;
  canCreateFacilities: boolean;
  canAccessAllFacilities: boolean;
}

export const ROLE_CAPABILITIES: Record<UserRole, RoleCapabilities> = {
  [UserRole.REQUESTER]: {
    canWrite: true,  // can create requests only
    canSeeCosts: false,
    canSeeAssignments: false,
    canModifyPMSchedules: false,
    canApproveWorkOrders: false,
    canChangeCompanySettings: false,
    canManageBilling: false,
    canManageSectors: false,
    canManageFeatureFlags: false,
    canCreateFacilities: false,
    canAccessAllFacilities: false,
  },
  [UserRole.VIEWER]: {
    canWrite: false,
    canSeeCosts: true,
    canSeeAssignments: true,
    canModifyPMSchedules: false,
    canApproveWorkOrders: false,
    canChangeCompanySettings: false,
    canManageBilling: false,
    canManageSectors: false,
    canManageFeatureFlags: false,
    canCreateFacilities: false,
    canAccessAllFacilities: false,
  },
  [UserRole.TECHNICIAN]: {
    canWrite: true,
    canSeeCosts: true,
    canSeeAssignments: true,
    canModifyPMSchedules: false,
    canApproveWorkOrders: false,
    canChangeCompanySettings: false,
    canManageBilling: false,
    canManageSectors: false,
    canManageFeatureFlags: false,
    canCreateFacilities: false,
    canAccessAllFacilities: false,
  },
  [UserRole.MANAGER]: {
    canWrite: true,
    canSeeCosts: true,
    canSeeAssignments: true,
    canModifyPMSchedules: true,
    canApproveWorkOrders: true,
    canChangeCompanySettings: false,
    canManageBilling: false,
    canManageSectors: false,
    canManageFeatureFlags: false,
    canCreateFacilities: false,
    canAccessAllFacilities: false,
  },
  [UserRole.ADMIN]: {
    canWrite: true,
    canSeeCosts: true,
    canSeeAssignments: true,
    canModifyPMSchedules: true,
    canApproveWorkOrders: true,
    canChangeCompanySettings: true,
    canManageBilling: true,
    canManageSectors: false,
    canManageFeatureFlags: false,
    canCreateFacilities: true,
    canAccessAllFacilities: true,
  },
  [UserRole.SUPER_ADMIN]: {
    canWrite: true,
    canSeeCosts: true,
    canSeeAssignments: true,
    canModifyPMSchedules: true,
    canApproveWorkOrders: true,
    canChangeCompanySettings: true,
    canManageBilling: true,
    canManageSectors: true,
    canManageFeatureFlags: true,
    canCreateFacilities: true,
    canAccessAllFacilities: true,
  },
};

// Get capabilities for a role
export function getRoleCapabilities(role: UserRole): RoleCapabilities {
  return ROLE_CAPABILITIES[role];
}

// Self-role-elevation check — blocks users from assigning themselves a higher role
export function isSelfRoleElevation(
  userId: string,
  targetUserId: string,
  currentRole: UserRole,
  newRole: UserRole
): boolean {
  if (userId !== targetUserId) return false;
  return getRoleLevel(newRole) > getRoleLevel(currentRole);
}
