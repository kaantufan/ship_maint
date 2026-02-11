import { Request, Response, NextFunction } from 'express';
import { prisma } from '../config/database';

/**
 * Plan definitions — feature limits per plan tier
 */
export const PLAN_LIMITS: Record<string, {
    maxUsers: number;
    maxFacilities: number;
    customDomain: boolean;
    apiAccess: boolean;
}> = {
    basic: {
        maxUsers: 10,
        maxFacilities: 5,
        customDomain: false,
        apiAccess: false
    },
    pro: {
        maxUsers: 50,
        maxFacilities: 20,
        customDomain: true,
        apiAccess: true
    },
    enterprise: {
        maxUsers: 999,
        maxFacilities: 999,
        customDomain: true,
        apiAccess: true
    }
};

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

        const company = await prisma.company.findUnique({
            where: { id: req.user.companyId },
            select: { maxUsers: true, plan: true }
        });

        if (!company) {
            res.status(404).json({ success: false, error: 'Company not found' });
            return;
        }

        const currentUserCount = await prisma.user.count({
            where: { companyId: req.user.companyId, isActive: true }
        });

        if (currentUserCount >= company.maxUsers) {
            res.status(403).json({
                success: false,
                error: `User limit reached (${company.maxUsers}). Please upgrade your plan.`,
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

        const company = await prisma.company.findUnique({
            where: { id: req.user.companyId },
            select: { maxFacilities: true, plan: true }
        });

        if (!company) {
            res.status(404).json({ success: false, error: 'Company not found' });
            return;
        }

        const currentFacilityCount = await prisma.facility.count({
            where: { companyId: req.user.companyId }
        });

        if (currentFacilityCount >= company.maxFacilities) {
            res.status(403).json({
                success: false,
                error: `Facility limit reached (${company.maxFacilities}). Please upgrade your plan.`,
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

            const company = await prisma.company.findUnique({
                where: { id: req.user.companyId },
                select: { plan: true, features: true }
            });

            if (!company) {
                res.status(404).json({ success: false, error: 'Company not found' });
                return;
            }

            // Check plan defaults
            const planLimits = PLAN_LIMITS[company.plan] || PLAN_LIMITS.basic;
            const planFeatureEnabled = (planLimits as any)[feature];

            // Check company-specific feature overrides
            const companyFeatures = (company.features as Record<string, any>) || {};
            const featureEnabled = companyFeatures[feature] !== undefined ? companyFeatures[feature] : planFeatureEnabled;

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
