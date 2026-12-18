import { Router, Request, Response } from 'express';
import { authenticate, requireRole } from '../middleware';
import * as checklistService from '../services/checklistService';
import { FacilityScopeError } from '../services/facilityScopeService';

const router = Router();

function sendChecklistError(res: Response, error: unknown, fallback: string): void {
    // A scope refusal (e.g. a work order outside the actor's facilities) keeps its own status and code.
    if (error instanceof checklistService.ChecklistContractError || error instanceof FacilityScopeError) {
        res.status(error.status).json({ error: { code: error.code, message: error.message } });
        return;
    }
    res.status(500).json({ error: { code: 'CHECKLIST_OPERATION_FAILED', message: fallback } });
}

// ─── GET / — List checklist templates ─────────────────────────────────

router.get('/', authenticate, async (req: Request, res: Response) => {
    try {
        const actor = req.user!;
        const facilityId = req.query.facilityId as string | undefined;

        const templates = await checklistService.listTemplates(actor, facilityId);
        res.json({ success: true, data: templates });
    } catch (error) {
        sendChecklistError(res, error, 'Failed to fetch checklist templates');
    }
});

// ─── GET /:id — Get single template ──────────────────────────────────

router.get('/:id', authenticate, async (req: Request, res: Response) => {
    try {
        const template = await checklistService.getTemplate(req.user!, req.params.id);

        if (!template) {
            return res.status(404).json({ success: false, error: 'Template not found' });
        }

        res.json({ success: true, data: template });
    } catch (error) {
        sendChecklistError(res, error, 'Failed to fetch checklist template');
    }
});

// ─── POST / — Create template (MANAGER+) ─────────────────────────────

router.post(
    '/',
    authenticate,
    requireRole('MANAGER'),
    async (req: Request, res: Response) => {
        try {
            const template = await checklistService.createTemplate(req.user!, req.body);
            res.status(201).json({ success: true, data: template });
        } catch (error) {
            sendChecklistError(res, error, 'Failed to create checklist template');
        }
    }
);

// ─── PUT /:id — Update template (MANAGER+) ───────────────────────────

router.put(
    '/:id',
    authenticate,
    requireRole('MANAGER'),
    async (req: Request, res: Response) => {
        try {
            const template = await checklistService.updateTemplate(req.user!, req.params.id, req.body);

            if (!template) {
                return res.status(404).json({ success: false, error: 'Template not found' });
            }

            res.json({ success: true, data: template });
        } catch (error) {
            sendChecklistError(res, error, 'Failed to update checklist template');
        }
    }
);

// ─── POST /:id/clone — Clone template (MANAGER+) ─────────────────────

router.post(
    '/:id/clone',
    authenticate,
    requireRole('MANAGER'),
    async (req: Request, res: Response) => {
        try {
            const cloned = await checklistService.cloneTemplate(req.user!, req.params.id, req.body.name || 'Copy');

            if (!cloned) {
                return res.status(404).json({ success: false, error: 'Template not found' });
            }

            res.status(201).json({ success: true, data: cloned });
        } catch (error) {
            sendChecklistError(res, error, 'Failed to clone checklist template');
        }
    }
);

// ─── POST /:id/responses — Submit checklist response (TECHNICIAN+) ───

router.post(
    '/:id/responses',
    authenticate,
    requireRole('TECHNICIAN'),
    async (req: Request, res: Response) => {
        try {
            const actor = req.user!;
            const response = await checklistService.submitResponse(actor, {
                ...req.body,
                templateId: req.params.id,
                submittedById: actor.id,
            });
            res.status(201).json({ success: true, data: response });
        } catch (error) {
            sendChecklistError(res, error, 'Failed to submit checklist response');
        }
    }
);

// ─── GET /work-orders/:woId/responses — Get responses for a work order

router.get(
    '/work-orders/:woId/responses',
    authenticate,
    async (req: Request, res: Response) => {
        try {
            const responses = await checklistService.getResponses(req.user!, req.params.woId);
            res.json({ success: true, data: responses });
        } catch (error) {
            sendChecklistError(res, error, 'Failed to fetch checklist responses');
        }
    }
);

export default router;
