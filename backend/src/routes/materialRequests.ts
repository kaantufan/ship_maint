import { Router, Request, Response } from 'express';
import { authenticate } from '../middleware/auth';
import { requireRole } from '../middleware/requireRole';
import { getTenantPrisma } from '../config/tenantPrisma';
import { MaterialRequestStatus, UserRole } from '@prisma/client';
import {
    getMaterialRequest,
    listMaterialRequests,
    MaterialRequestError,
} from '../services/materialRequestService';
import logger from '../config/logger';
import {
    approveMaterialRequestDurable,
    cancelMaterialRequestDurable,
    convertMaterialRequestDurable,
    createMaterialRequestDurable,
    rejectMaterialRequestDurable,
    reopenMaterialRequestDurable,
    submitMaterialRequestDurable,
} from '../services/procurementWorkflowService';
import { resolveMaterialRequestAllowedActions } from '../services/procurementAuthorizationService';

const router = Router();

function actor(req: Request) {
    const user = req.user!;
    return { id: user.id, companyId: user.companyId, name: user.name, role: user.role };
}

function idempotencyKey(req: Request): string | null {
    const key = req.header('Idempotency-Key');
    return key && key.trim() ? key.trim() : null;
}

function requireIdempotency(req: Request, res: Response): string | null {
    const key = idempotencyKey(req);
    if (!key) {
        res.status(400).json({ error: { code: 'PROCUREMENT_IDEMPOTENCY_REQUIRED', message: 'Idempotency-Key header is required' } });
        return null;
    }
    return key;
}

function sendError(res: Response, error: unknown): void {
    if (error instanceof MaterialRequestError) {
        res.status(error.status).json({ error: { code: error.code, message: error.message } });
        return;
    }
    if (error && typeof error === 'object' && 'statusCode' in error && 'code' in error && 'message' in error) {
        const typed = error as { statusCode: number; code: string; message: string };
        if (Number.isInteger(typed.statusCode) && typed.statusCode >= 400 && typed.statusCode < 600) {
            res.status(typed.statusCode).json({ error: { code: typed.code, message: typed.message } });
            return;
        }
    }
    logger.error('Material request operation failed', { error });
    res.status(500).json({ error: { code: 'MATERIAL_REQUEST_FAILED', message: 'Material request operation failed' } });
}

router.get('/', authenticate, async (req: Request, res: Response) => {
    try {
        const currentActor = actor(req);
        const status = typeof req.query.status === 'string' && Object.values(MaterialRequestStatus).includes(req.query.status as MaterialRequestStatus)
            ? req.query.status as MaterialRequestStatus
            : undefined;
        if (req.query.status && !status) {
            res.status(400).json({ error: { code: 'INVALID_MATERIAL_REQUEST', message: 'Invalid material request status' } });
            return;
        }
        const facilityId = typeof req.query.facilityId === 'string' ? req.query.facilityId.trim() : undefined;
        const data = await listMaterialRequests(getTenantPrisma(currentActor.companyId), currentActor, { facilityId, status });
        res.json({ success: true, data });
    } catch (error) {
        sendError(res, error);
    }
});

router.post('/', authenticate, requireRole(UserRole.TECHNICIAN), async (req: Request, res: Response) => {
    try {
        const currentActor = actor(req);
        const key = requireIdempotency(req, res);
        if (!key) return;
        const command = await createMaterialRequestDurable(getTenantPrisma(currentActor.companyId), currentActor, req.body, key);
        res.status(201).json({ success: true, data: command.result, replayed: command.replayed, commandId: command.commandId });
    } catch (error) {
        sendError(res, error);
    }
});

router.get('/:id', authenticate, async (req: Request, res: Response) => {
    try {
        const currentActor = actor(req);
        const db = getTenantPrisma(currentActor.companyId);
        const data = await getMaterialRequest(db, req.params.id, currentActor);
        const allowedActions = await resolveMaterialRequestAllowedActions(db, currentActor, data);
        res.json({ success: true, data: { ...data, allowedActions } });
    } catch (error) {
        sendError(res, error);
    }
});

router.post('/:id/submit', authenticate, requireRole(UserRole.TECHNICIAN), async (req: Request, res: Response) => {
    try {
        const currentActor = actor(req);
        const key = requireIdempotency(req, res);
        if (!key) return;
        const command = await submitMaterialRequestDurable(getTenantPrisma(currentActor.companyId), currentActor, req.params.id, req.body?.expectedVersion, key);
        res.json({ success: true, data: command.result, replayed: command.replayed, commandId: command.commandId });
    } catch (error) {
        sendError(res, error);
    }
});

router.post('/:id/approve', authenticate, async (req: Request, res: Response) => {
    try {
        const currentActor = actor(req);
        const key = requireIdempotency(req, res);
        if (!key) return;
        const command = await approveMaterialRequestDurable(getTenantPrisma(currentActor.companyId), currentActor, req.params.id, req.body?.expectedVersion, key);
        res.json({ success: true, data: command.result, replayed: command.replayed, commandId: command.commandId });
    } catch (error) {
        sendError(res, error);
    }
});

router.post('/:id/reject', authenticate, async (req: Request, res: Response) => {
    try {
        const currentActor = actor(req);
        const key = requireIdempotency(req, res);
        if (!key) return;
        const command = await rejectMaterialRequestDurable(getTenantPrisma(currentActor.companyId), currentActor, req.params.id, req.body?.expectedVersion, req.body?.reason, key);
        res.json({ success: true, data: command.result, replayed: command.replayed, commandId: command.commandId });
    } catch (error) {
        sendError(res, error);
    }
});

router.post('/:id/reopen', authenticate, requireRole(UserRole.TECHNICIAN), async (req: Request, res: Response) => {
    try {
        const currentActor = actor(req);
        const key = requireIdempotency(req, res);
        if (!key) return;
        const command = await reopenMaterialRequestDurable(
            getTenantPrisma(currentActor.companyId),
            currentActor,
            req.params.id,
            req.body?.expectedVersion,
            key,
        );
        res.json({ success: true, data: command.result, replayed: command.replayed, commandId: command.commandId });
    } catch (error) {
        sendError(res, error);
    }
});

router.post('/:id/cancel', authenticate, requireRole(UserRole.TECHNICIAN), async (req: Request, res: Response) => {
    try {
        const currentActor = actor(req);
        const key = requireIdempotency(req, res);
        if (!key) return;
        const command = await cancelMaterialRequestDurable(
            getTenantPrisma(currentActor.companyId),
            currentActor,
            req.params.id,
            req.body?.expectedVersion,
            key,
        );
        res.json({ success: true, data: command.result, replayed: command.replayed, commandId: command.commandId });
    } catch (error) {
        sendError(res, error);
    }
});

router.post('/:id/convert-to-purchase-order', authenticate, async (req: Request, res: Response) => {
    try {
        const currentActor = actor(req);
        const key = requireIdempotency(req, res);
        if (!key) return;
        const command = await convertMaterialRequestDurable(getTenantPrisma(currentActor.companyId), currentActor, req.params.id, req.body?.expectedVersion, req.body, key);
        res.status(201).json({ success: true, data: command.result, replayed: command.replayed, commandId: command.commandId });
    } catch (error) {
        sendError(res, error);
    }
});

export default router;
