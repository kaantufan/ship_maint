import { Request, Response, NextFunction } from 'express';
import { planService, PLAN_DEFINITIONS } from '../services/planService';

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
            res.status(401).json({ success: false, error: 'Not authenticated' });
            return;
        }

        const result = await planService.canCreateUser(req.user.companyId);

        if (!result.allowed) {
            res.status(403).json({
                success: false,
                error: result.reason,
                code: 'USER_LIMIT_REACHED'
            });
            return;
        }

        next();
    } catch (error) {
        res.status(500).json({ success: false, error: 'Plan check failed' });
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
            res.status(401).json({ success: false, error: 'Not authenticated' });
            return;
        }

        const result = await planService.canCreateFacility(req.user.companyId);

        if (!result.allowed) {
            res.status(403).json({
                success: false,
                error: result.reason,
                code: 'FACILITY_LIMIT_REACHED'
            });
            return;
        }

        next();
    } catch (error) {
        res.status(500).json({ success: false, error: 'Plan check failed' });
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
                res.status(401).json({ success: false, error: 'Not authenticated' });
                return;
            }

            const featureEnabled = await planService.canUseFeature(req.user.companyId, feature);

            if (!featureEnabled) {
                res.status(403).json({
                    success: false,
                    error: `Feature "${feature}" is not available in your plan. Please upgrade.`,
                    code: 'FEATURE_NOT_AVAILABLE'
                });
                return;
            }

            next();
        } catch (error) {
            res.status(500).json({ success: false, error: 'Feature check failed' });
        }
    };
};
