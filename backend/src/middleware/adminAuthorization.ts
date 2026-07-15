import { Request, Response, NextFunction } from 'express';
import { AdminPermission, hasAdminPermission } from '../config/adminPermissions';

export function requireAdminPermission(permission: AdminPermission) {
    return (req: Request, res: Response, next: NextFunction): void => {
        const role = req.adminUser?.role;
        if (!role || !hasAdminPermission(role as Parameters<typeof hasAdminPermission>[0], permission)) {
            res.status(403).json({ success: false, error: { code: 'ADMIN_PERMISSION_DENIED', message: 'This admin action is not permitted.' } });
            return;
        }
        next();
    };
}

export function requireAdminStepUp(options: { maxAgeMs?: number } = {}) {
    const maxAgeMs = options.maxAgeMs ?? 10 * 60_000;
    return (req: Request, res: Response, next: NextFunction): void => {
        if (!req.adminStepUpAt || Date.now() - req.adminStepUpAt.getTime() > maxAgeMs || req.adminAuthLevel === 'RECOVERY') {
            res.status(403).json({ success: false, error: { code: 'ADMIN_STEP_UP_REQUIRED', message: 'A recent WebAuthn step-up is required.' } });
            return;
        }
        next();
    };
}
