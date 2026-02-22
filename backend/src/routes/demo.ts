import { Router, Request, Response } from 'express';
import { authenticate, authorize } from '../middleware';
import { UserRole } from '@prisma/client';
import { prisma } from '../config/database';
import { seedDemoData, clearDemoData } from '../services/demoSeedService';
import logger from '../config/logger';

const router = Router();

// All demo routes require authentication + SYSTEM_ADMIN role
router.use(authenticate, authorize(UserRole.SYSTEM_ADMIN));

// ============================================
// SEED DEMO DATA
// ============================================
router.post('/seed', async (req: Request, res: Response) => {
    try {
        const companyId = req.user!.companyId;
        const userId = req.user!.id;

        // Check if company already has facilities (prevent double-seeding)
        const existingFacilities = await prisma.facility.count({ where: { companyId } });
        if (existingFacilities > 0) {
            res.status(409).json({
                success: false,
                error: 'Demo data already loaded. Clear existing data first.',
            });
            return;
        }

        const stats = await seedDemoData(companyId, userId);

        res.json({
            success: true,
            message: 'Demo data loaded successfully!',
            data: stats,
        });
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

        await clearDemoData(companyId);

        res.json({
            success: true,
            message: 'All demo data cleared.',
        });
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

        await prisma.user.update({
            where: { id: userId },
            data: { onboardingCompleted: true },
        });

        res.json({
            success: true,
            message: 'Onboarding completed!',
        });
    } catch (error) {
        logger.error('Onboarding complete error', { error, userId: req.user?.id });
        res.status(500).json({ success: false, error: 'Could not complete onboarding.' });
    }
});

export default router;
