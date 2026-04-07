/**
 * Admin Analytics Routes - Ultra Premium Admin Dashboard
 * Platform-level analytics API endpoints
 */

import { Router, Request, Response } from 'express';
import rateLimit from 'express-rate-limit';
import { query, param, validationResult } from 'express-validator';
import { prisma } from '../config/database';
import logger from '../config/logger';
import { authenticateAdmin } from '../middleware/auth';
import { PeriodType } from '../types/analytics';
import {
    getOverviewStats,
    getUsersAnalytics,
    getUserDetails,
    getWorksAnalytics,
    getFeedbackAnalytics,
    getActivityLogs,
    getCompanyUsersAnalytics
} from '../services/analyticsService';

const router = Router();

// ============================================
// RATE LIMITING
// ============================================

// 60 requests per 15 minutes per IP
const analyticsRateLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 60,
    message: { error: { code: 'RATE_LIMIT_EXCEEDED', message: 'Too many analytics requests, please slow down' } },
    standardHeaders: true,
    legacyHeaders: false,
    validate: false,
});

router.use(analyticsRateLimiter);

// ============================================
// AUDIT LOG HELPER
// ============================================

async function logAdminAnalyticsAccess(
    req: Request,
    action: string,
    description: string,
    metadata?: Record<string, unknown>
): Promise<void> {
    try {
        await prisma.adminAuditLog.create({
            data: {
                adminUserId: req.adminUser!.id,
                action,
                description,
                metadata: metadata ? (metadata as any) : undefined,
                ipAddress: req.ip || 'unknown'
            }
        });
    } catch (error) {
        logger.error('Failed to log admin analytics access', { error, action });
    }
}

// ============================================
// VALIDATION HELPERS
// ============================================

function handleValidationErrors(req: Request, res: Response): boolean {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
        res.status(400).json({
            error: {
                code: 'VALIDATION_ERROR',
                message: 'Validation failed',
                details: errors.array()
            }
        });
        return true;
    }
    return false;
}

function isValidPeriod(period: string): period is PeriodType {
    return ['7d', '30d', '90d'].includes(period);
}

// ============================================
// 1. GET /api/admin/analytics/overview
// ============================================

router.get('/overview',
    authenticateAdmin,
    async (req: Request, res: Response) => {
        try {
            const stats = await getOverviewStats();

            await logAdminAnalyticsAccess(
                req,
                'ANALYTICS_OVERVIEW',
                'Accessed analytics overview dashboard',
                { stats }
            );

            res.json({
                data: stats
            });
        } catch (error) {
            logger.error('Analytics overview error', { error });
            res.status(500).json({
                error: {
                    code: 'ANALYTICS_ERROR',
                    message: 'Failed to load analytics overview'
                }
            });
        }
    }
);

// ============================================
// 2. GET /api/admin/analytics/users
// ============================================

router.get('/users',
    authenticateAdmin,
    query('period')
        .optional()
        .isIn(['7d', '30d', '90d'])
        .withMessage('period must be 7d, 30d, or 90d'),
    async (req: Request, res: Response) => {
        if (handleValidationErrors(req, res)) return;

        try {
            const period = (req.query.period as PeriodType) || '30d';
            const data = await getUsersAnalytics(period);

            await logAdminAnalyticsAccess(
                req,
                'ANALYTICS_USERS',
                `Accessed user analytics with period: ${period}`,
                { period }
            );

            res.json({
                data
            });
        } catch (error) {
            logger.error('User analytics error', { error });
            res.status(500).json({
                error: {
                    code: 'ANALYTICS_ERROR',
                    message: 'Failed to load user analytics'
                }
            });
        }
    }
);

// ============================================
// 3. GET /api/admin/analytics/users/:id/details
// ============================================

router.get('/users/:id/details',
    authenticateAdmin,
    param('id')
        .isUUID()
        .withMessage('User ID must be a valid UUID'),
    async (req: Request, res: Response) => {
        if (handleValidationErrors(req, res)) return;

        try {
            const userId = req.params.id;
            const userDetails = await getUserDetails(userId);

            if (!userDetails) {
                res.status(404).json({
                    error: {
                        code: 'USER_NOT_FOUND',
                        message: 'User not found'
                    }
                });
                return;
            }

            await logAdminAnalyticsAccess(
                req,
                'ANALYTICS_USER_DETAILS',
                `Accessed detailed analytics for user: ${userDetails.user.email}`,
                { userId, userEmail: userDetails.user.email }
            );

            res.json({
                data: userDetails
            });
        } catch (error) {
            logger.error('User details analytics error', { error, userId: req.params.id });
            res.status(500).json({
                error: {
                    code: 'ANALYTICS_ERROR',
                    message: 'Failed to load user details'
                }
            });
        }
    }
);

// ============================================
// 4. GET /api/admin/analytics/works
// ============================================

router.get('/works',
    authenticateAdmin,
    query('period')
        .optional()
        .isIn(['7d', '30d', '90d'])
        .withMessage('period must be 7d, 30d, or 90d'),
    async (req: Request, res: Response) => {
        if (handleValidationErrors(req, res)) return;

        try {
            const period = (req.query.period as PeriodType) || '30d';
            const data = await getWorksAnalytics(period);

            await logAdminAnalyticsAccess(
                req,
                'ANALYTICS_WORKS',
                `Accessed work order analytics with period: ${period}`,
                { period }
            );

            res.json({
                data
            });
        } catch (error) {
            logger.error('Works analytics error', { error });
            res.status(500).json({
                error: {
                    code: 'ANALYTICS_ERROR',
                    message: 'Failed to load works analytics'
                }
            });
        }
    }
);

// ============================================
// 5. GET /api/admin/analytics/feedback
// ============================================

router.get('/feedback',
    authenticateAdmin,
    query('limit')
        .optional()
        .isInt({ min: 1, max: 100 })
        .withMessage('limit must be between 1 and 100')
        .toInt(),
    query('page')
        .optional()
        .isInt({ min: 1 })
        .withMessage('page must be a positive integer')
        .toInt(),
    async (req: Request, res: Response) => {
        if (handleValidationErrors(req, res)) return;

        try {
            const limit = Math.max(1, Math.min(100, parseInt(req.query.limit as string) || 50));
            const page = Math.max(1, Math.min(10000, parseInt(req.query.page as string) || 1));

            const data = await getFeedbackAnalytics(page, limit);

            await logAdminAnalyticsAccess(
                req,
                'ANALYTICS_FEEDBACK',
                `Accessed feedback analytics (page ${page}, limit ${limit})`,
                { page, limit, totalCount: data.totalCount }
            );

            res.json({
                data
            });
        } catch (error) {
            logger.error('Feedback analytics error', { error });
            res.status(500).json({
                error: {
                    code: 'ANALYTICS_ERROR',
                    message: 'Failed to load feedback analytics'
                }
            });
        }
    }
);

// ============================================
// 6. GET /api/admin/analytics/activity-logs
// ============================================

router.get('/activity-logs',
    authenticateAdmin,
    query('limit')
        .optional()
        .isInt({ min: 1, max: 1000 })
        .withMessage('limit must be between 1 and 1000')
        .toInt(),
    query('userId')
        .optional()
        .isUUID()
        .withMessage('userId must be a valid UUID'),
    query('action')
        .optional()
        .isString()
        .withMessage('action must be a string'),
    query('startDate')
        .optional()
        .isISO8601()
        .withMessage('startDate must be a valid ISO date'),
    query('endDate')
        .optional()
        .isISO8601()
        .withMessage('endDate must be a valid ISO date'),
    async (req: Request, res: Response) => {
        if (handleValidationErrors(req, res)) return;

        try {
            const limit = Math.max(1, Math.min(100, parseInt(req.query.limit as string) || 100));
            const userId = req.query.userId as string | undefined;
            const action = req.query.action as string | undefined;
            const startDate = req.query.startDate
                ? new Date(req.query.startDate as string)
                : undefined;
            const endDate = req.query.endDate
                ? new Date(req.query.endDate as string)
                : undefined;

            const data = await getActivityLogs(limit, userId, action, startDate, endDate);

            await logAdminAnalyticsAccess(
                req,
                'ANALYTICS_ACTIVITY_LOGS',
                `Accessed activity logs (limit ${limit})`,
                { limit, userId, action, startDate, endDate }
            );

            res.json({
                data
            });
        } catch (error) {
            logger.error('Activity logs analytics error', { error });
            res.status(500).json({
                error: {
                    code: 'ANALYTICS_ERROR',
                    message: 'Failed to load activity logs'
                }
            });
        }
    }
);

// ============================================
// 7. GET /api/admin/analytics/companies/:id/users
// ============================================

router.get('/companies/:id/users',
    authenticateAdmin,
    param('id')
        .isUUID()
        .withMessage('Company ID must be a valid UUID'),
    async (req: Request, res: Response) => {
        if (handleValidationErrors(req, res)) return;

        try {
            const companyId = req.params.id;
            const data = await getCompanyUsersAnalytics(companyId);

            if (!data) {
                res.status(404).json({
                    error: {
                        code: 'COMPANY_NOT_FOUND',
                        message: 'Company not found'
                    }
                });
                return;
            }

            await logAdminAnalyticsAccess(
                req,
                'ANALYTICS_COMPANY_USERS',
                `Accessed user analytics for company: ${data.companyName}`,
                { companyId, companyName: data.companyName, userCount: data.totalUsers }
            );

            res.json({
                data
            });
        } catch (error) {
            logger.error('Company users analytics error', { error, companyId: req.params.id });
            res.status(500).json({
                error: {
                    code: 'ANALYTICS_ERROR',
                    message: 'Failed to load company users analytics'
                }
            });
        }
    }
);

export default router;
