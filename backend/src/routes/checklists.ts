import { Router, Request, Response } from 'express';
import { authenticate, authorize, checkFacilityFeature } from '../middleware';
import { UserRole } from '@prisma/client';
import * as checklistService from '../services/checklistService';

const router = Router();

// ─── GET / — List checklist templates ─────────────────────────────────

router.get('/', authenticate, async (req: Request, res: Response) => {
    try {
        const companyId = req.user!.companyId;
        const facilityId = req.query.facilityId as string | undefined;

        const templates = await checklistService.listTemplates(companyId, facilityId);
        res.json({ success: true, data: templates });
    } catch (err) {
        res.status(500).json({ success: false, error: 'Failed to fetch checklist templates' });
    }
});

// ─── GET /:id — Get single template ──────────────────────────────────

router.get('/:id', authenticate, async (req: Request, res: Response) => {
    try {
        const companyId = req.user!.companyId;
        const template = await checklistService.getTemplate(companyId, req.params.id);

        if (!template) {
            return res.status(404).json({ success: false, error: 'Template not found' });
        }

        res.json({ success: true, data: template });
    } catch (err) {
        res.status(500).json({ success: false, error: 'Failed to fetch checklist template' });
    }
});

// ─── POST / — Create template (MANAGER+) ─────────────────────────────

router.post(
    '/',
    authenticate,
    authorize(UserRole.SUPER_ADMIN, UserRole.ADMIN, UserRole.MANAGER),
    async (req: Request, res: Response) => {
        try {
            const companyId = req.user!.companyId;
            const template = await checklistService.createTemplate(companyId, req.body);
            res.status(201).json({ success: true, data: template });
        } catch (err) {
            res.status(500).json({ success: false, error: 'Failed to create checklist template' });
        }
    }
);

// ─── PUT /:id — Update template (MANAGER+) ───────────────────────────

router.put(
    '/:id',
    authenticate,
    authorize(UserRole.SUPER_ADMIN, UserRole.ADMIN, UserRole.MANAGER),
    async (req: Request, res: Response) => {
        try {
            const companyId = req.user!.companyId;
            const template = await checklistService.updateTemplate(companyId, req.params.id, req.body);

            if (!template) {
                return res.status(404).json({ success: false, error: 'Template not found' });
            }

            res.json({ success: true, data: template });
        } catch (err) {
            res.status(500).json({ success: false, error: 'Failed to update checklist template' });
        }
    }
);

// ─── POST /:id/clone — Clone template (MANAGER+) ─────────────────────

router.post(
    '/:id/clone',
    authenticate,
    authorize(UserRole.SUPER_ADMIN, UserRole.ADMIN, UserRole.MANAGER),
    async (req: Request, res: Response) => {
        try {
            const companyId = req.user!.companyId;
            const cloned = await checklistService.cloneTemplate(companyId, req.params.id, req.body.name || 'Copy');

            if (!cloned) {
                return res.status(404).json({ success: false, error: 'Template not found' });
            }

            res.status(201).json({ success: true, data: cloned });
        } catch (err) {
            res.status(500).json({ success: false, error: 'Failed to clone checklist template' });
        }
    }
);

// ─── POST /:id/responses — Submit checklist response (TECHNICIAN+) ───

router.post(
    '/:id/responses',
    authenticate,
    authorize(UserRole.TECHNICIAN),
    async (req: Request, res: Response) => {
        try {
            const companyId = req.user!.companyId;
            const userId = req.user!.id;
            const response = await checklistService.submitResponse(companyId, { ...req.body, templateId: req.params.id, submittedById: userId });
            res.status(201).json({ success: true, data: response });
        } catch (err) {
            res.status(500).json({ success: false, error: 'Failed to submit checklist response' });
        }
    }
);

// ─── GET /work-orders/:woId/responses — Get responses for a work order

router.get(
    '/work-orders/:woId/responses',
    authenticate,
    async (req: Request, res: Response) => {
        try {
            const companyId = req.user!.companyId;
            const responses = await checklistService.getResponses(companyId, req.params.woId);
            res.json({ success: true, data: responses });
        } catch (err) {
            res.status(500).json({ success: false, error: 'Failed to fetch checklist responses' });
        }
    }
);

export default router;
