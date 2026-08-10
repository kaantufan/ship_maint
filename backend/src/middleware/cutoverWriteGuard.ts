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
const TENANT_COMMISSIONING_REQUESTS = new Set([
    'POST /api/auth/login', 'POST /api/v1/auth/login',
    'POST /api/tenant-access', 'POST /api/v1/tenant-access',
    'POST /api/auth/forgot-password', 'POST /api/v1/auth/forgot-password',
    'POST /api/auth/verify-email', 'POST /api/v1/auth/verify-email',
    'POST /api/auth/set-password', 'POST /api/v1/auth/set-password',
    'POST /api/auth/change-password', 'POST /api/v1/auth/change-password',
    'POST /api/auth/reset-password', 'POST /api/v1/auth/reset-password',
    // Provisioning probes intentionally exercise these disabled/moved routes;
    // allow only their exact POSTs so the route-level 403/400 contract, rather
    // than the cutover guard, proves that registration/personnel writes remain off.
    'POST /api/register', 'POST /api/v1/register',
    'POST /api/personnel', 'POST /api/v1/personnel',
]);

function isControlPlaneCommissioningRequest(req: Request): boolean {
    const path = req.path || req.originalUrl?.split('?', 1)[0] || '';
    return CONTROL_PLANE_COMMISSIONING_PATHS.has(path);
}

function isTenantCommissioningRequest(req: Request): boolean {
    const path = req.path || req.originalUrl?.split('?', 1)[0] || '';
    return TENANT_COMMISSIONING_REQUESTS.has(`${req.method.toUpperCase()} ${path}`);
}

export function createCutoverWriteGuard(
    mode: () => CutoverWriteMode = () => resolveCutoverWriteMode(),
    controlPlaneCommissioning: () => boolean = () => resolveCutoverControlPlaneCommissioning(),
) {
    return (req: Request, res: Response, next: NextFunction): void => {
        if (
            mode() !== 'blocked'
            || !MUTATING_METHODS.has(req.method.toUpperCase())
            || (controlPlaneCommissioning()
                && (isControlPlaneCommissioningRequest(req) || isTenantCommissioningRequest(req)))
        ) {
            next();
            return;
        }

        // Only the exact admin and commissioning authentication paths above may
        // pass while blocked. The two provisioning probes remain route-rejected;
        // all other tenant writes and provider callbacks remain unavailable.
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
