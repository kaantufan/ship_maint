import { NextFunction, Request, Response } from 'express';
import {
    CutoverWriteMode,
    resolveCutoverControlPlaneCommissioning,
    resolveCutoverWriteMode,
} from '../config/cutover';

const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const CONTROL_PLANE_COMMISSIONING_PATHS = new Set([
    '/api/auth/admin/login',
    '/api/v1/auth/admin/login',
    '/api/auth/admin/login/passkey/verify',
    '/api/v1/auth/admin/login/passkey/verify',
    '/api/auth/admin/login/recovery',
    '/api/v1/auth/admin/login/recovery',
    '/api/auth/admin/session/refresh',
    '/api/v1/auth/admin/session/refresh',
    '/api/auth/admin/session/step-up/options',
    '/api/v1/auth/admin/session/step-up/options',
    '/api/auth/admin/session/step-up/verify',
    '/api/v1/auth/admin/session/step-up/verify',
    '/api/auth/admin/passkeys/options',
    '/api/v1/auth/admin/passkeys/options',
    '/api/auth/admin/passkeys/verify',
    '/api/v1/auth/admin/passkeys/verify',
    '/api/auth/admin/recovery-codes/regenerate',
    '/api/v1/auth/admin/recovery-codes/regenerate',
]);

function isControlPlaneCommissioningRequest(req: Request): boolean {
    const path = req.path || req.originalUrl?.split('?', 1)[0] || '';
    return CONTROL_PLANE_COMMISSIONING_PATHS.has(path);
}

export function createCutoverWriteGuard(
    mode: () => CutoverWriteMode = () => resolveCutoverWriteMode(),
    controlPlaneCommissioning: () => boolean = () => resolveCutoverControlPlaneCommissioning(),
) {
    return (req: Request, res: Response, next: NextFunction): void => {
        if (
            mode() !== 'blocked'
            || !MUTATING_METHODS.has(req.method.toUpperCase())
            || (controlPlaneCommissioning() && isControlPlaneCommissioningRequest(req))
        ) {
            next();
            return;
        }

        // Only the exact admin authentication/enrollment endpoints above may
        // mutate control-plane credential/session state while blocked. Tenant
        // writes and provider callbacks remain retryable and unacknowledged.
        res.setHeader('Retry-After', '60');
        res.status(503).json({
            error: {
                code: 'CUTOVER_WRITES_BLOCKED',
                message: 'Writes are temporarily blocked during production cutover.',
            },
        });
    };
}

export const cutoverWriteGuard = createCutoverWriteGuard();
