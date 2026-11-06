import { Router, Request, Response } from 'express';
import bcrypt from 'bcryptjs';
import {authenticate, requireRole} from '../middleware';
import { seedDemoData, clearDemoData, DemoSector } from '../services/demoSeedService';
import logger from '../config/logger';
import { getTenantPrisma } from '../config/tenantPrisma';
import { invalidateUserCache } from '../middleware/auth';
import { disconnectPersonnelSockets } from '../socket/socketServer';
import { authService } from '../services/authService';
import { isBcryptCompatiblePassword } from '../utils/passwordPolicy';
import { buildErrorResponse } from '../utils/errors';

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
        if ((error as { code?: string })?.code === 'DEMO_ALREADY_SEEDED') {
            res.status(409).json({
                success: false,
                error: 'Demo data already loaded. Clear existing data first.'});
            return;
        }
        logger.error('Demo seed error', { error, companyId: req.user?.companyId });
        res.status(500).json({ success: false, error: 'Failed to load demo data.' });
    }
});

// ============================================
// CLEAR DEMO DATA
// ============================================
// Irreversible bulk delete: requires a fresh password re-authentication in the
// request body (`{ currentPassword }`), not just a live session. Wrong
// passwords count as failed logins for the caller's network so the endpoint
// cannot be used as an unthrottled password oracle by a stolen session.
router.delete('/clear', async (req: Request, res: Response) => {
    try {
        const companyId = req.user!.companyId;
        const db = getTenantPrisma(companyId);

        const currentPassword: unknown = req.body?.currentPassword;
        if (!isBcryptCompatiblePassword(currentPassword) || currentPassword.length === 0) {
            res.status(400).json(buildErrorResponse(
                'CURRENT_PASSWORD_REQUIRED',
                'Confirm your current password to clear demo data',
            ));
            return;
        }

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

        const ipAddress = req.ip || req.socket?.remoteAddress || 'unknown';
        const userAgent = req.headers['user-agent'] || '';
        const actor = await db.user.findFirst({
            where: { id: req.user!.id },
            select: { id: true, email: true, name: true, passwordHash: true },
        });
        if (!actor) {
            res.status(403).json(buildErrorResponse('REAUTHENTICATION_FAILED', 'Re-authentication failed'));
            return;
        }
        const lock = await authService.checkAccountLock(actor.email, companyId, ipAddress);
        if (lock.locked) {
            res.status(429).json(buildErrorResponse(
                'ACCOUNT_LOCKED',
                'Too many failed password attempts. Try again later.',
            ));
            return;
        }
        // 403 (not 401): a wrong re-auth password must not look like an
        // expired session to the client's refresh-and-retry interceptor.
        if (!actor.passwordHash || !(await bcrypt.compare(currentPassword, actor.passwordHash))) {
            await authService.recordLoginAttempt(actor.email, ipAddress, false, companyId, userAgent);
            res.status(403).json(buildErrorResponse(
                'CURRENT_PASSWORD_INVALID',
                'Current password is incorrect',
            ));
            return;
        }

        const { affectedUserIds } = await clearDemoData(companyId, {
            userId: actor.id,
            userNameSnapshot: actor.name,
            ipAddress,
            isGodSession: req.isGodSession === true,
        });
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
