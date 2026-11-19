import { Request, Response, NextFunction } from 'express';
import { planService, PLAN_DEFINITIONS } from '../services/planService';
import { buildErrorResponse, ErrorCode } from '../utils/errors';

/**
 * Plan definitions — re-exported from service for backward compatibility.
 */
export const PLAN_LIMITS = PLAN_DEFINITIONS;

/**
 * Check if tenant has reached the user limit for their plan.
 * Use on user creation routes.
 */
export const checkUserLimit = async (
    req: Request,
    res: Response,
    next: NextFunction
): Promise<void> => {
    try {
        if (!req.user) {
            res.status(401).json(buildErrorResponse(ErrorCode.UNAUTHORIZED, 'Not authenticated'));
            return;
        }

        const result = await planService.canCreateUser(req.user.companyId);

        if (!result.allowed) {
            res.status(403).json(buildErrorResponse('USER_LIMIT_REACHED', result.reason ?? 'User limit reached'));
            return;
        }

        next();
    } catch {
        res.status(500).json(buildErrorResponse(ErrorCode.INTERNAL_ERROR, 'Plan check failed'));
    }
};

/**
 * Check if tenant has reached the facility limit for their plan.
 * Use on facility creation routes.
 */
export const checkFacilityLimit = async (
    req: Request,
    res: Response,
    next: NextFunction
): Promise<void> => {
    try {
        if (!req.user) {
            res.status(401).json(buildErrorResponse(ErrorCode.UNAUTHORIZED, 'Not authenticated'));
            return;
        }

        const result = await planService.canCreateFacility(req.user.companyId);

        if (!result.allowed) {
            res.status(403).json(buildErrorResponse('FACILITY_LIMIT_REACHED', result.reason ?? 'Facility limit reached'));
            return;
        }

        next();
    } catch {
        res.status(500).json(buildErrorResponse(ErrorCode.INTERNAL_ERROR, 'Plan check failed'));
    }
};

/**
 * Check if a specific feature is available for the tenant's plan.
 * Usage: checkFeature('customDomain')
 */
export const checkFeature = (feature: string) => {
    return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
        try {
            if (!req.user) {
                res.status(401).json(buildErrorResponse(ErrorCode.UNAUTHORIZED, 'Not authenticated'));
                return;
            }

            const featureEnabled = await planService.canUseFeature(req.user.companyId, feature);

            if (!featureEnabled) {
                res.status(403).json(buildErrorResponse(
                    ErrorCode.FEATURE_NOT_AVAILABLE,
                    `Feature "${feature}" is not available in your plan. Contact Neryth support.`
                ));
                return;
            }

            next();
        } catch {
            res.status(500).json(buildErrorResponse(ErrorCode.INTERNAL_ERROR, 'Feature check failed'));
        }
    };
};
