import { Router, Request, Response } from 'express';
import { authenticate, authorize, requireRole } from '../middleware';
import { UserRole } from '@prisma/client';
import * as slaService from '../services/slaService';

const router = Router();

// ─── GET / — List all SLA configs ─────────────────────────────────────

router.get('/', authenticate, async (req: Request, res: Response) => {
    try {
        const companyId = req.user!.companyId;
        const configs = await slaService.listSLAConfigs(companyId);
        res.json({ success: true, data: configs });
    } catch (err) {
        res.status(500).json({ success: false, error: 'Failed to fetch SLA configs' });
    }
});

// ─── GET /breaches — Check SLA breaches ───────────────────────────────

router.get('/breaches', authenticate, async (req: Request, res: Response) => {
    try {
        const companyId = req.user!.companyId;
        const breaches = await slaService.checkSLABreaches(companyId);
        res.json({ success: true, data: breaches });
    } catch (err) {
        res.status(500).json({ success: false, error: 'Failed to check SLA breaches' });
    }
});

// ─── GET /work-orders/:woId — Get SLA tracking for a work order ──────

router.get('/work-orders/:woId', authenticate, async (req: Request, res: Response) => {
    try {
        const companyId = req.user!.companyId;
        const tracking = await slaService.getWorkOrderSLA(companyId, req.params.woId);

        if (!tracking) {
            return res.status(404).json({ success: false, error: 'SLA tracking not found for this work order' });
        }

        res.json({ success: true, data: tracking });
    } catch (err) {
        res.status(500).json({ success: false, error: 'Failed to fetch SLA tracking' });
    }
});

// ─── GET /:id — Get single SLA config ────────────────────────────────

router.get('/:id', authenticate, async (req: Request, res: Response) => {
    try {
        const companyId = req.user!.companyId;
        const config = await slaService.getSLAConfig(companyId, req.params.id);

        if (!config) {
            return res.status(404).json({ success: false, error: 'SLA config not found' });
        }

        res.json({ success: true, data: config });
    } catch (err) {
        res.status(500).json({ success: false, error: 'Failed to fetch SLA config' });
    }
});

// ─── POST / — Create SLA config (ADMIN only) ─────────────────────────

router.post(
    '/',
    authenticate,
    authorize(UserRole.ADMIN),
    async (req: Request, res: Response) => {
        try {
            const companyId = req.user!.companyId;
            const config = await slaService.createSLAConfig(companyId, req.body);
            res.status(201).json({ success: true, data: config });
        } catch (err) {
            res.status(500).json({ success: false, error: 'Failed to create SLA config' });
        }
    }
);

// ─── PUT /:id — Update SLA config (ADMIN only) ───────────────────────

router.put(
    '/:id',
    authenticate,
    authorize(UserRole.ADMIN),
    async (req: Request, res: Response) => {
        try {
            const companyId = req.user!.companyId;
            const config = await slaService.updateSLAConfig(companyId, req.params.id, req.body);

            if (!config) {
                return res.status(404).json({ success: false, error: 'SLA config not found' });
            }

            res.json({ success: true, data: config });
        } catch (err) {
            res.status(500).json({ success: false, error: 'Failed to update SLA config' });
        }
    }
);

// ─── POST /attach — Attach SLA to work order ─────────────────────────

router.post('/attach', authenticate, requireRole('MANAGER'), async (req: Request, res: Response) => {
    try {
        const companyId = req.user!.companyId;
        const { workOrderId, slaConfigId } = req.body;

        if (!workOrderId || !slaConfigId) {
            return res.status(400).json({ success: false, error: 'workOrderId and slaConfigId are required' });
        }

        const tracking = await slaService.attachSLAToWorkOrder(companyId, workOrderId, slaConfigId);
        res.status(201).json({ success: true, data: tracking });
    } catch (err) {
        res.status(500).json({ success: false, error: 'Failed to attach SLA to work order' });
    }
});

export default router;
