import { Router, Request, Response } from 'express';
import { body, validationResult } from 'express-validator';
import {authenticate, requireRole} from '../middleware';
import { seedDemoData, clearDemoData, DemoSector } from '../services/demoSeedService';
import logger from '../config/logger';
import { getTenantPrisma } from '../config/tenantPrisma';
import { invalidateUserCacheAcrossInstances } from '../middleware/auth';
import { disconnectPersonnelSocketsAcrossInstances } from '../socket/socketServer';
import { HttpError } from '../utils/errors';

const DEMO_SECTORS: DemoSector[] = ['MARITIME', 'MANUFACTURING'];
const DEMO_CLEAR_PROPAGATION_CONCURRENCY = 16;

const router = Router();

async function propagateDemoClearAuthorization(
    companyId: string,
    affectedUserIds: string[],
): Promise<void> {
    const userIds = [...new Set(affectedUserIds)].sort();
    const outcomes: PromiseSettledResult<void>[] = new Array(userIds.length);
    let nextIndex = 0;
    const worker = async () => {
        while (true) {
            const index = nextIndex;
            nextIndex += 1;
            if (index >= userIds.length) return;
            const userId = userIds[index];
            const effects = await Promise.allSettled([
                invalidateUserCacheAcrossInstances(userId),
                disconnectPersonnelSocketsAcrossInstances(
                    companyId,
                    [userId],
                    'demo-assignments-cleared',
                ),
            ]);
            outcomes[index] = effects.every((effect) => effect.status === 'fulfilled')
                ? { status: 'fulfilled', value: undefined }
                : { status: 'rejected', reason: new Error('Authorization propagation failed') };
        }
    };
    await Promise.all(Array.from(
        { length: Math.min(DEMO_CLEAR_PROPAGATION_CONCURRENCY, userIds.length) },
        () => worker(),
    ));
    if (outcomes.some((outcome) => outcome.status === 'rejected')) {
        throw new HttpError(
            503,
            'DEMO_CLEAR_AUTHORIZATION_PROPAGATION_FAILED',
            'Demo data was cleared but authorization propagation is incomplete',
        );
    }
}

// All demo routes require authentication + ADMIN role
router.use(authenticate, requireRole('ADMIN'));

// ============================================
// SEED DEMO DATA
// ============================================
router.post('/seed', async (req: Request, res: Response) => {
    try {
        const companyId = req.user!.companyId;
        const userId = req.user!.id;
        const db = getTenantPrisma(companyId);

        const sector = req.body?.sector ?? 'MARITIME';
        if (!DEMO_SECTORS.includes(sector)) {
            res.status(400).json({ success: false, error: 'Invalid sector' });
            return;
        }

        // Check if company already has facilities (prevent double-seeding)
        const existingFacilities = await db.facility.count({ where: { companyId } });
        if (existingFacilities > 0) {
            res.status(409).json({
                success: false,
                error: 'Demo data already loaded. Clear existing data first.'});
            return;
        }

        const stats = await seedDemoData(companyId, userId, sector);

        res.json({
            success: true,
            message: 'Demo data loaded successfully!',
            data: stats});
    } catch (error) {
        logger.error('Demo seed error', { error, companyId: req.user?.companyId });
        res.status(500).json({ success: false, error: 'Failed to load demo data.' });
    }
});

// ============================================
// CLEAR DEMO DATA
// ============================================
router.delete(
    '/clear',
    body().custom((payload) => {
        if (
            payload !== undefined
            && (
                payload === null
                || typeof payload !== 'object'
                || Array.isArray(payload)
                || Object.keys(payload).length > 0
            )
        ) {
            throw new Error('Demo clear does not accept request fields');
        }
        return true;
    }),
    async (req: Request, res: Response) => {
        try {
            const errors = validationResult(req);
            if (!errors.isEmpty()) {
                res.status(400).json({
                    error: {
                        code: 'INVALID_DEMO_CLEAR_REQUEST',
                        message: 'Demo clear does not accept request fields',
                    },
                });
                return;
            }
            const companyId = req.user!.companyId;
            const { affectedUserIds } = await clearDemoData(companyId, {
                actorId: req.user!.id,
                actorAuthorizationVersion: req.user!.authzVersion,
                ipAddress: req.ip || null,
                requestId: req.requestId ?? null,
                allowNonTrialTenant: process.env.ALLOW_DEMO_CLEAR === 'true',
            });
            await propagateDemoClearAuthorization(companyId, affectedUserIds);

            res.json({
                success: true,
                message: 'All demo data cleared.'});
        } catch (error: unknown) {
            logger.error('Demo clear error', { error, companyId: req.user?.companyId });
            const isTrustedHttpError = error instanceof HttpError
                && Number.isInteger(error.statusCode)
                && error.statusCode >= 400
                && error.statusCode <= 599;
            const statusCode = isTrustedHttpError ? error.statusCode : 500;
            const code = isTrustedHttpError ? error.code : 'DEMO_CLEAR_FAILED';
            const message = isTrustedHttpError
                ? error.message
                : 'Failed to clear demo data.';
            res.status(statusCode).json({ error: { code, message } });
        }
    },
);

// ============================================
// ONBOARDING COMPLETE
// ============================================
router.post('/onboarding-complete', async (req: Request, res: Response) => {
    try {
        const userId = req.user!.id;
        const db = getTenantPrisma(req.user!.companyId);
        const current = await db.user.findFirst({
            where: { id: userId },
            select: { updatedAt: true },
        });
        if (!current) {
            res.status(404).json({ success: false, error: 'User not found' });
            return;
        }
        const completed = await db.user.updateMany({
            where: { id: userId, updatedAt: current.updatedAt },
            data: {
                onboardingCompleted: true,
                // Onboarding UI metadata is not an authorization change.
                updatedAt: current.updatedAt,
            },
        });
        if (completed.count !== 1) {
            res.status(409).json({ success: false, error: 'User changed; retry onboarding completion' });
            return;
        }

        res.json({
            success: true,
            message: 'Onboarding completed!'});
    } catch (error) {
        logger.error('Onboarding complete error', { error, userId: req.user?.id });
        res.status(500).json({ success: false, error: 'Could not complete onboarding.' });
    }
});

export default router;
