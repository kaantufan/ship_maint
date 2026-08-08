import { Router, Request, Response } from 'express';
import { authenticate, requireRole } from '../middleware';
import * as checklistService from '../services/checklistService';
import { getTenantPrisma } from '../config/tenantPrisma';
import {
    FacilityScopeError,
    parseOptionalFacilitySelector,
} from '../services/facilityScopeService';

const router = Router();

function sendChecklistError(
    res: Response,
    error: unknown,
    fallbackCode: string,
    fallbackMessage: string,
): void {
    if (error instanceof FacilityScopeError) {
        res.status(error.status).json({ error: { code: error.code, message: error.message } });
        return;
    }
    res.status(500).json({ error: { code: fallbackCode, message: fallbackMessage } });
}

// ─── GET / — List checklist templates ─────────────────────────────────

router.get('/', authenticate, async (req: Request, res: Response) => {
    try {
        const user = req.user!;
        const db = getTenantPrisma(user.companyId);
        const facilityId = parseOptionalFacilitySelector(req.query.facilityId);

        const templates = await checklistService.listTemplates(db, user, facilityId);
        res.json({ success: true, data: templates });
    } catch (error) {
        sendChecklistError(res, error, 'CHECKLIST_TEMPLATE_LIST_FAILED', 'Failed to fetch checklist templates');
    }
});

// ─── GET /:id — Get single template ──────────────────────────────────

router.get('/:id', authenticate, async (req: Request, res: Response) => {
    try {
        const user = req.user!;
        const db = getTenantPrisma(user.companyId);
        const template = await checklistService.getTemplate(db, user, req.params.id);

        if (!template) {
            return res.status(404).json({ error: { code: 'CHECKLIST_TEMPLATE_NOT_FOUND', message: 'Template not found' } });
        }

        res.json({ success: true, data: template });
    } catch (error) {
        sendChecklistError(res, error, 'CHECKLIST_TEMPLATE_FETCH_FAILED', 'Failed to fetch checklist template');
    }
});

// ─── POST / — Create template (MANAGER+) ─────────────────────────────

router.post(
    '/',
    authenticate,
    requireRole('MANAGER'),
    async (req: Request, res: Response) => {
        try {
            const user = req.user!;
            const db = getTenantPrisma(user.companyId);
            const template = await checklistService.createTemplate(db, user, req.body);
            res.status(201).json({ success: true, data: template });
        } catch (error) {
            sendChecklistError(res, error, 'CHECKLIST_TEMPLATE_CREATE_FAILED', 'Failed to create checklist template');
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
            const user = req.user!;
            const db = getTenantPrisma(user.companyId);
            const template = await checklistService.updateTemplate(db, user, req.params.id, req.body);

            if (!template) {
                return res.status(404).json({ error: { code: 'CHECKLIST_TEMPLATE_NOT_FOUND', message: 'Template not found' } });
            }

            res.json({ success: true, data: template });
        } catch (error) {
            sendChecklistError(res, error, 'CHECKLIST_TEMPLATE_UPDATE_FAILED', 'Failed to update checklist template');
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
            const user = req.user!;
            const db = getTenantPrisma(user.companyId);
            const cloned = await checklistService.cloneTemplate(db, user, req.params.id, req.body.name || 'Copy');

            if (!cloned) {
                return res.status(404).json({ error: { code: 'CHECKLIST_TEMPLATE_NOT_FOUND', message: 'Template not found' } });
            }

            res.status(201).json({ success: true, data: cloned });
        } catch (error) {
            sendChecklistError(res, error, 'CHECKLIST_TEMPLATE_CLONE_FAILED', 'Failed to clone checklist template');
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
            const user = req.user!;
            const db = getTenantPrisma(user.companyId);
            const response = await checklistService.submitResponse(db, user, { ...req.body, templateId: req.params.id, submittedById: user.id });
            res.status(201).json({ success: true, data: response });
        } catch (error) {
            sendChecklistError(res, error, 'CHECKLIST_RESPONSE_SUBMIT_FAILED', 'Failed to submit checklist response');
        }
    }
);

// ─── GET /work-orders/:woId/responses — Get responses for a work order

router.get(
    '/work-orders/:woId/responses',
    authenticate,
    async (req: Request, res: Response) => {
        try {
            const user = req.user!;
            const db = getTenantPrisma(user.companyId);
            const responses = await checklistService.getResponses(db, user, req.params.woId);
            res.json({ success: true, data: responses });
        } catch (error) {
            sendChecklistError(res, error, 'CHECKLIST_RESPONSE_LIST_FAILED', 'Failed to fetch checklist responses');
        }
    }
);

export default router;
