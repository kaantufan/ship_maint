import { Router, Request, Response } from 'express';
import { authenticate, requireRole } from '../middleware';
import { getTenantPrisma } from '../config/tenantPrisma';
import { errorResponse, ErrorCode, successResponse } from '../utils/errors';
import {
    acknowledgeHandover,
    createHandover,
    createShift,
    listShifts,
    transitionShift,
} from '../services/shiftHandoverService';
import type {
    AcknowledgeHandoverInput,
    CreateHandoverInput,
    CreateShiftInput,
    ShiftStatusInput,
} from '../services/shiftHandoverService';

const router = Router();

function text(value: unknown): string | undefined {
    return typeof value === 'string' ? value : undefined;
}

function serviceError(res: Response, error: unknown): Response {
    if (error && typeof error === 'object' && 'statusCode' in error && 'code' in error) {
        const typed = error as { statusCode: number; code: string; message: string };
        return errorResponse(res, typed.statusCode, typed.message, typed.code);
    }
    return errorResponse(res, 500, 'Failed to process shift handover', ErrorCode.INTERNAL_ERROR);
}

router.get('/', authenticate, async (req: Request, res: Response) => {
    try {
        const actor = req.user!;
        const db = getTenantPrisma(actor.companyId);
        const filters = {
            ...(text(req.query.facilityId) ? { facilityId: text(req.query.facilityId) } : {}),
            ...(text(req.query.from) ? { from: text(req.query.from) } : {}),
            ...(text(req.query.to) ? { to: text(req.query.to) } : {}),
        };
        const data = await listShifts(db, actor, filters);
        return successResponse(res, data);
    } catch (error) {
        return serviceError(res, error);
    }
});

router.post('/', authenticate, requireRole('MANAGER'), async (req: Request, res: Response) => {
    try {
        const actor = req.user!;
        const db = getTenantPrisma(actor.companyId);
        const input: CreateShiftInput = {
            facilityId: req.body?.facilityId,
            startsAt: req.body?.startsAt,
            endsAt: req.body?.endsAt,
            timezone: req.body?.timezone,
        };
        const data = await createShift(db, input, actor);
        return res.status(201).json({ success: true, data });
    } catch (error) {
        return serviceError(res, error);
    }
});

router.patch('/:id/status', authenticate, requireRole('MANAGER'), async (req: Request, res: Response) => {
    try {
        const actor = req.user!;
        const db = getTenantPrisma(actor.companyId);
        const input: ShiftStatusInput = {
            status: req.body?.status,
            expectedVersion: req.body?.expectedVersion,
        };
        const data = await transitionShift(db, req.params.id, input, actor);
        return successResponse(res, data);
    } catch (error) {
        return serviceError(res, error);
    }
});

router.post('/:id/handover', authenticate, requireRole('TECHNICIAN'), async (req: Request, res: Response) => {
    try {
        const actor = req.user!;
        const db = getTenantPrisma(actor.companyId);
        const input: CreateHandoverInput = {
            incomingUserId: text(req.body?.incomingUserId),
            criticalNote: text(req.body?.criticalNote),
            expectedVersion: req.body?.expectedVersion,
            idempotencyKey: req.body?.idempotencyKey,
        };
        const data = await createHandover(db, req.params.id, input, actor);
        return res.status(201).json({ success: true, data });
    } catch (error) {
        return serviceError(res, error);
    }
});

router.post('/handovers/:handoverId/acknowledge', authenticate, requireRole('TECHNICIAN'), async (req: Request, res: Response) => {
    try {
        const actor = req.user!;
        const db = getTenantPrisma(actor.companyId);
        const input: AcknowledgeHandoverInput = {
            expectedVersion: req.body?.expectedVersion,
            idempotencyKey: req.body?.idempotencyKey,
        };
        const data = await acknowledgeHandover(db, req.params.handoverId, input, actor);
        return successResponse(res, data);
    } catch (error) {
        return serviceError(res, error);
    }
});

export default router;
