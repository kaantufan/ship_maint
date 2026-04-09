import { Router, Request, Response } from 'express';
import { authenticate, authorize } from '../middleware';
import { UserRole } from '@prisma/client';
import * as pmTriggerService from '../services/pmTriggerService';

const router = Router();

// ─── GET / — List thresholds (optional ?partId= filter) ──────────────

router.get('/', authenticate, async (req: Request, res: Response) => {
    try {
        const companyId = req.user!.companyId;
        const partId = req.query.partId as string | undefined;

        const thresholds = await pmTriggerService.listPMThresholds(companyId, partId);
        res.json({ success: true, data: thresholds });
    } catch (err) {
        res.status(500).json({ success: false, error: 'Failed to fetch PM thresholds' });
    }
});

// ─── POST / — Create threshold (MANAGER+) ────────────────────────────

router.post(
    '/',
    authenticate,
    authorize(UserRole.MANAGER),
    async (req: Request, res: Response) => {
        try {
            const companyId = req.user!.companyId;
            const threshold = await pmTriggerService.createPMThreshold(companyId, req.body);
            res.status(201).json({ success: true, data: threshold });
        } catch (err) {
            res.status(500).json({ success: false, error: 'Failed to create PM threshold' });
        }
    }
);

// ─── PUT /:id — Update threshold (MANAGER+) ──────────────────────────

router.put(
    '/:id',
    authenticate,
    authorize(UserRole.MANAGER),
    async (req: Request, res: Response) => {
        try {
            const companyId = req.user!.companyId;
            const threshold = await pmTriggerService.updatePMThreshold(companyId, req.params.id, req.body);

            if (!threshold) {
                return res.status(404).json({ success: false, error: 'PM threshold not found' });
            }

            res.json({ success: true, data: threshold });
        } catch (err) {
            res.status(500).json({ success: false, error: 'Failed to update PM threshold' });
        }
    }
);

// ─── DELETE /:id — Disable threshold (MANAGER+) ──────────────────────

router.delete(
    '/:id',
    authenticate,
    authorize(UserRole.MANAGER),
    async (req: Request, res: Response) => {
        try {
            const companyId = req.user!.companyId;
            const result = await pmTriggerService.deletePMThreshold(companyId, req.params.id);

            if (!result) {
                return res.status(404).json({ success: false, error: 'PM threshold not found' });
            }

            res.json({ success: true, data: result });
        } catch (err) {
            res.status(500).json({ success: false, error: 'Failed to disable PM threshold' });
        }
    }
);

// ─── POST /check — Check thresholds for a part ───────────────────────

router.post('/check', authenticate, async (req: Request, res: Response) => {
    try {
        const companyId = req.user!.companyId;
        const userId = req.user!.id;
        const { partId, currentReading } = req.body;

        if (!partId || currentReading === undefined) {
            return res.status(400).json({ success: false, error: 'partId and currentReading are required' });
        }

        const breached = await pmTriggerService.checkThresholds(companyId, partId, currentReading);

        // Trigger PM for each breached threshold
        const triggered = [];
        for (const threshold of breached) {
            const pm = await pmTriggerService.triggerPM(companyId, threshold, currentReading, userId);
            triggered.push(pm);
        }

        res.json({ success: true, data: { breached: breached.length, triggered } });
    } catch (err) {
        res.status(500).json({ success: false, error: 'Failed to check PM thresholds' });
    }
});

export default router;
