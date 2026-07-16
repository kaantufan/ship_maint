import { AdminRole } from '@prisma/client';
import { describe, expect, it } from 'vitest';
import {
    ADMIN_ROLE_PERMISSIONS,
    type AdminPermission,
    hasAdminPermission,
} from './adminPermissions';

describe('ADMIN_ROLE_PERMISSIONS', () => {
    it('matches the exact privileged access matrix', () => {
        const expected: Record<AdminRole, readonly AdminPermission[]> = {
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
        };

        expect(ADMIN_ROLE_PERMISSIONS).toEqual(expected);
    });
});

describe('hasAdminPermission', () => {
    it('allows and denies the exact matrix edge cases from the brief', () => {
        expect(hasAdminPermission(AdminRole.SUPER_ADMIN, 'security.manage')).toBe(true);
        expect(hasAdminPermission(AdminRole.PLATFORM_ADMIN, 'adminUser.manage')).toBe(false);
        expect(hasAdminPermission(AdminRole.PLATFORM_SUPPORT, 'tenant.impersonate')).toBe(false);
        expect(hasAdminPermission(AdminRole.PLATFORM_SUPPORT, 'support.reply')).toBe(true);
    });

    it('keeps unassigned capabilities deny-by-default', () => {
        expect(hasAdminPermission(AdminRole.PLATFORM_ADMIN, 'security.manage')).toBe(false);
        expect(hasAdminPermission(AdminRole.PLATFORM_SUPPORT, 'support.message')).toBe(false);
        expect(hasAdminPermission(AdminRole.PLATFORM_SUPPORT, 'threshold.manage')).toBe(false);
    });

    it('denies malformed or unknown runtime roles without throwing', () => {
        expect(hasAdminPermission('NOT_A_REAL_ROLE', 'security.read')).toBe(false);
        expect(hasAdminPermission(undefined, 'security.read')).toBe(false);
    });
});
