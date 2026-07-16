import { Router, Request, Response } from 'express';
import {authenticate, requireRole} from '../middleware';
import { seedDemoData, clearDemoData, DemoSector } from '../services/demoSeedService';
import logger from '../config/logger';
import { getTenantPrisma } from '../config/tenantPrisma';
import { invalidateUserCache } from '../middleware/auth';
import { disconnectPersonnelSockets } from '../socket/socketServer';

const DEMO_SECTORS: DemoSector[] = ['MARITIME', 'MANUFACTURING'];

const router = Router();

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
router.delete('/clear', async (req: Request, res: Response) => {
    try {
        const companyId = req.user!.companyId;
        const db = getTenantPrisma(companyId);

        // Guard: only allow wiping ALL company data on trial tenants (or when explicitly
        // overridden via env for controlled ops use). Prevents accidental catastrophic
        // data loss on real customer tenants.
        const company = await db.company.findFirst({
            where: { id: companyId },
            select: { status: true },
        });
        if (company?.status !== 'trial' && process.env.ALLOW_DEMO_CLEAR !== 'true') {
            res.status(403).json({
                success: false,
                error: 'Demo clear is only allowed on trial tenants'});
            return;
        }

        const { affectedUserIds } = await clearDemoData(companyId);
        for (const userId of affectedUserIds) invalidateUserCache(userId);
        disconnectPersonnelSockets(
            companyId,
            affectedUserIds,
            'demo-assignments-cleared',
        );

        res.json({
            success: true,
            message: 'All demo data cleared.'});
    } catch (error) {
        logger.error('Demo clear error', { error, companyId: req.user?.companyId });
        res.status(500).json({ success: false, error: 'Failed to clear demo data.' });
    }
});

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
