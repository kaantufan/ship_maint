import { Request, Response, NextFunction } from 'express';
import { AdminPermission, hasAdminPermission } from '../config/adminPermissions';

export const DEFAULT_ADMIN_STEP_UP_MAX_AGE_MS = 10 * 60_000;

function respondAdminAuthError(
    res: Response,
    status: number,
    code: string,
    message: string,
): void {
    res.status(status).json({
        success: false,
        error: {
            code,
            message,
        },
    });
}

function isValidStepUpDate(value: unknown): value is Date {
    return value instanceof Date && !Number.isNaN(value.getTime());
}

export function requireAdminPermission(permission: AdminPermission) {
    return (req: Request, res: Response, next: NextFunction): void => {
        if (!req.adminUser) {
            respondAdminAuthError(res, 401, 'ADMIN_AUTH_REQUIRED', 'Admin authentication is required.');
            return;
        }

        if (!hasAdminPermission(req.adminUser.role, permission)) {
            respondAdminAuthError(res, 403, 'ADMIN_PERMISSION_DENIED', 'You do not have permission to perform this admin action.');
            return;
        }

        next();
    };
}

export function requireAdminStepUp(options: { maxAgeMs?: number } = {}) {
    const maxAgeMs = Math.max(0, options.maxAgeMs ?? DEFAULT_ADMIN_STEP_UP_MAX_AGE_MS);

    return (req: Request, res: Response, next: NextFunction): void => {
        if (!req.adminUser) {
            respondAdminAuthError(res, 401, 'ADMIN_AUTH_REQUIRED', 'Admin authentication is required.');
            return;
        }

        if (!req.adminSessionId) {
            respondAdminAuthError(res, 401, 'ADMIN_SESSION_REQUIRED', 'Admin session is required.');
            return;
        }

        if (req.adminAuthLevel === 'RECOVERY') {
            respondAdminAuthError(res, 403, 'ADMIN_RECOVERY_RESTRICTED', 'A passkey step-up is required for this admin operation.');
            return;
        }

        if (req.adminAuthLevel !== 'PASSWORD_WEBAUTHN' || !isValidStepUpDate(req.adminStepUpAt)) {
            respondAdminAuthError(res, 403, 'ADMIN_STEP_UP_REQUIRED', 'A fresh passkey step-up is required for this admin operation.');
            return;
        }

        if (Date.now() - req.adminStepUpAt.getTime() > maxAgeMs) {
            respondAdminAuthError(res, 403, 'ADMIN_STEP_UP_REQUIRED', 'A fresh passkey step-up is required for this admin operation.');
            return;
        }

        next();
    };
}

/** Recovery-code sessions may use only the explicitly safe security surface. */
export function requireNonRecoveryAdminSession(req: Request, res: Response, next: NextFunction): void {
    // The security bootstrap needs a read-only identity check before it can
    // render the passkey enrollment surface. Keep every other admin route
    // closed until the recovery session is upgraded with a passkey.
    if (req.adminAuthLevel === 'RECOVERY' && req.path !== '/me') {
        respondAdminAuthError(res, 403, 'ADMIN_RECOVERY_RESTRICTED', 'Complete passkey setup before using this admin area.');
        return;
    }
    next();
}
