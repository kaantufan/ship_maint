import type { NextFunction, Request, Response } from 'express';
import { isProtectedStorageKey } from '../utils/protectedStorage';

export function protectedMediaHeaders(
    _req: Request,
    res: Response,
    next: NextFunction
): void {
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('Pragma', 'no-cache');
    next();
}

/** Apply private cache headers to every signed key except explicitly public
 * categories. Unknown/malformed keys fail closed; tenant branding stays public. */
export function protectedSignedFileHeaders(
    req: Request,
    res: Response,
    next: NextFunction
): void {
    if (!isProtectedStorageKey(String(req.query.key || ''))) {
        next();
        return;
    }
    protectedMediaHeaders(req, res, next);
}

/**
 * Legacy uploads were historically exposed through express.static. Protected
 * media now has tenant/facility-authorized API endpoints, so the old paths must
 * fail closed before the production SPA fallback can turn them into a 200.
 */
export function denyLegacyUploadAccess(_req: Request, res: Response): void {
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('Pragma', 'no-cache');
    res.status(404).json({
        error: {
            code: 'NOT_FOUND',
            message: 'Protected media is available only through authenticated API endpoints',
        },
    });
}
