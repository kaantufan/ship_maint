import { Request, Response, NextFunction } from 'express';
import { AdminAuthLevel } from '@prisma/client';
import { AdminPermission, hasAdminPermission } from '../config/adminPermissions';
import logger from '../config/logger';
import { writeAdminAudit } from '../services/adminAuditService';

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

function isPasswordAuthenticatedLevel(value: unknown): boolean {
    return value === 'PASSWORD' || value === 'PASSWORD_TOTP' || value === 'PASSWORD_WEBAUTHN';
}

async function writeAuthorizationDenial(
    req: Request,
    action: string,
    code: string,
    metadata?: Record<string, unknown>,
): Promise<void> {
    if (!req.adminUser) return;
    try {
        await writeAdminAudit({
            actor: {
                id: req.adminUser.id,
                email: req.adminUser.email,
                role: req.adminUser.role,
                authLevel: req.adminAuthLevel as AdminAuthLevel | undefined,
                ipAddress: req.ip,
                userAgent: req.get('user-agent'),
            },
            sessionId: req.adminSessionId,
            requestId: req.requestId,
            action,
            request: {
                method: req.method,
                path: req.originalUrl || req.path,
                ipAddress: req.ip,
                userAgent: req.get('user-agent'),
                params: req.params,
                query: req.query,
            },
            target: {
                description: `${action} denied`,
                metadata,
            },
            result: { outcome: 'denied', code },
        });
    } catch {
        logger.error('Admin authorization denial audit failed', {
            requestId: req.requestId,
            adminUserId: req.adminUser.id,
            action,
            code,
        });
    }
}

/** Audited variant for control-plane mutations. Unauthenticated requests have no valid audit actor. */
export function requireAuditedAdminPermission(permission: AdminPermission, action: string) {
    return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
        if (!req.adminUser) {
            respondAdminAuthError(res, 401, 'ADMIN_AUTH_REQUIRED', 'Admin authentication is required.');
            return;
        }

        if (!hasAdminPermission(req.adminUser.role, permission)) {
            await writeAuthorizationDenial(req, action, 'ADMIN_PERMISSION_DENIED', { permission });
            respondAdminAuthError(res, 403, 'ADMIN_PERMISSION_DENIED', 'You do not have permission to perform this admin action.');
            return;
        }

        next();
    };
}

/** Audited step-up gate for control-plane mutations. */
export function requireAuditedAdminStepUp(action: string, options: { maxAgeMs?: number } = {}) {
    const maxAgeMs = Math.max(0, options.maxAgeMs ?? DEFAULT_ADMIN_STEP_UP_MAX_AGE_MS);
    return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
        if (!req.adminUser) {
            respondAdminAuthError(res, 401, 'ADMIN_AUTH_REQUIRED', 'Admin authentication is required.');
            return;
        }

        let denial: { status: number; code: string; message: string } | undefined;
        if (!req.adminSessionId) {
            denial = { status: 401, code: 'ADMIN_SESSION_REQUIRED', message: 'Admin session is required.' };
        } else if (req.adminAuthLevel === 'RECOVERY') {
            denial = { status: 403, code: 'ADMIN_RECOVERY_RESTRICTED', message: 'Sign in again with your password before this admin operation.' };
        } else if (!isPasswordAuthenticatedLevel(req.adminAuthLevel) || !isValidStepUpDate(req.adminStepUpAt)) {
            denial = { status: 403, code: 'ADMIN_STEP_UP_REQUIRED', message: 'Sign in again before this admin operation.' };
        } else if (Date.now() - req.adminStepUpAt.getTime() > maxAgeMs) {
            denial = { status: 403, code: 'ADMIN_STEP_UP_REQUIRED', message: 'Sign in again before this admin operation.' };
        }

        if (denial) {
            await writeAuthorizationDenial(req, action, denial.code, { gate: 'step-up' });
            respondAdminAuthError(res, denial.status, denial.code, denial.message);
            return;
        }

        next();
    };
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
            respondAdminAuthError(res, 403, 'ADMIN_RECOVERY_RESTRICTED', 'Sign in again with your password before this admin operation.');
            return;
        }

        if (!isPasswordAuthenticatedLevel(req.adminAuthLevel) || !isValidStepUpDate(req.adminStepUpAt)) {
            respondAdminAuthError(res, 403, 'ADMIN_STEP_UP_REQUIRED', 'Sign in again before this admin operation.');
            return;
        }

        if (Date.now() - req.adminStepUpAt.getTime() > maxAgeMs) {
            respondAdminAuthError(res, 403, 'ADMIN_STEP_UP_REQUIRED', 'Sign in again before this admin operation.');
            return;
        }

        next();
    };
}

/** Recovery-code sessions may use only the explicitly safe identity surface. */
export function requireNonRecoveryAdminSession(req: Request, res: Response, next: NextFunction): void {
    // Keep emergency recovery sessions away from the control plane. They may
    // read only their own identity before completing a normal password login.
    if (req.adminAuthLevel === 'RECOVERY' && req.path !== '/me') {
        respondAdminAuthError(res, 403, 'ADMIN_RECOVERY_RESTRICTED', 'Sign in normally before using this admin area.');
        return;
    }
    next();
}
