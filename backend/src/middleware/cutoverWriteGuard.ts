import { NextFunction, Request, Response } from 'express';
import { CutoverWriteMode, resolveCutoverWriteMode } from '../config/cutover';

const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

export function createCutoverWriteGuard(
    mode: () => CutoverWriteMode = () => resolveCutoverWriteMode(),
) {
    return (req: Request, res: Response, next: NextFunction): void => {
        if (mode() !== 'blocked' || !MUTATING_METHODS.has(req.method.toUpperCase())) {
            next();
            return;
        }

        // Provider callbacks deliberately receive the same retryable response as
        // every other write. This prevents acknowledgement while the control
        // plane is frozen and lets standards-compliant providers retry later.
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
