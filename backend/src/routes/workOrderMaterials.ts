import { Router, Request, Response } from 'express';
import { param, validationResult } from 'express-validator';
import { authenticate } from '../middleware/auth';
import { getTenantPrisma } from '../config/tenantPrisma';
import {
    applyBomToWorkOrder,
    consumeWorkOrderMaterials,
    getWorkOrderMaterials,
    returnWorkOrderMaterial,
    WorkOrderMaterialError,
} from '../services/workOrderMaterialService';
import { InventoryServiceError } from '../services/inventoryService';
import logger from '../config/logger';

const router = Router();
const idValidator = [param('id').isUUID().withMessage('Valid work-order id is required')];

function validateParams(req: Request, res: Response): boolean {
    const errors = validationResult(req);
    if (errors.isEmpty()) return true;
    res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'Invalid work-order id' } });
    return false;
}

function sendMaterialError(res: Response, error: unknown): void {
    if (error instanceof WorkOrderMaterialError || error instanceof InventoryServiceError) {
        res.status(error.status).json({ error: { code: error.code, message: error.message } });
        return;
    }
    logger.error('Work-order material operation failed', { error });
    res.status(500).json({ error: { code: 'WORK_ORDER_MATERIAL_FAILED', message: 'Work-order material operation failed' } });
}

function actorFromRequest(req: Request) {
    const user = req.user!;
    return { id: user.id, companyId: user.companyId, name: user.name, role: user.role };
}

router.get('/:id/materials', authenticate, idValidator, async (req: Request, res: Response) => {
    if (!validateParams(req, res)) return;
    try {
        const actor = actorFromRequest(req);
        const data = await getWorkOrderMaterials(getTenantPrisma(actor.companyId), req.params.id, actor);
        res.json({ success: true, data });
    } catch (error) {
        sendMaterialError(res, error);
    }
});

router.post('/:id/materials/apply-bom', authenticate, idValidator, async (req: Request, res: Response) => {
    if (!validateParams(req, res)) return;
    try {
        const actor = actorFromRequest(req);
        const data = await applyBomToWorkOrder(getTenantPrisma(actor.companyId), req.params.id, req.body, actor);
        res.status(200).json({ success: true, data });
    } catch (error) {
        sendMaterialError(res, error);
    }
});

router.post('/:id/materials/consume', authenticate, idValidator, async (req: Request, res: Response) => {
    if (!validateParams(req, res)) return;
    try {
        const actor = actorFromRequest(req);
        const data = await consumeWorkOrderMaterials(getTenantPrisma(actor.companyId), req.params.id, req.body, actor);
        res.status(200).json({ success: true, data });
    } catch (error) {
        sendMaterialError(res, error);
    }
});

router.post('/:id/materials/return', authenticate, idValidator, async (req: Request, res: Response) => {
    if (!validateParams(req, res)) return;
    try {
        const actor = actorFromRequest(req);
        const data = await returnWorkOrderMaterial(getTenantPrisma(actor.companyId), req.params.id, req.body, actor);
        res.status(200).json({ success: true, data });
    } catch (error) {
        sendMaterialError(res, error);
    }
});

export default router;
