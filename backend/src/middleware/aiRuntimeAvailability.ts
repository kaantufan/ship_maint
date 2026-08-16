import type { RequestHandler } from 'express';
import { isAIRuntimeEnabled } from '../config/aiConfig';

export const requireAIRuntimeEnabled: RequestHandler = (_req, res, next) => {
    try {
        if (isAIRuntimeEnabled()) {
            next();
            return;
        }
        res.status(503).json({
            error: {
                code: 'AI_RUNTIME_DISABLED',
                message: 'AI services are not enabled for this deployment',
            },
        });
    } catch (error) {
        next(error);
    }
};
