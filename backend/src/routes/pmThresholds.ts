import { Router, Request, Response, NextFunction } from 'express';
import { UserRole } from '@prisma/client';
import { authenticate, requireRole } from '../middleware';
import logger from '../config/logger';
import * as pmTriggerService from '../services/pmTriggerService';

const router = Router();

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MAX_READING = 1_000_000_000_000;

function sendError(
    res: Response,
    status: number,
    code: string,
    message: string,
    details?: string[],
): void {
    res.status(status).json({
        error: { code, message },
        ...(details && details.length > 0 ? { details } : {}),
    });
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
    return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function unknownFields(body: Record<string, unknown>, allowed: readonly string[]): string[] {
    return Object.keys(body).filter((field) => !allowed.includes(field));
}

function isUuid(value: unknown): value is string {
    return typeof value === 'string' && UUID_PATTERN.test(value);
}

function isBoundedNumber(value: unknown, minimum: number, exclusiveMinimum = false): value is number {
    return typeof value === 'number'
        && Number.isFinite(value)
        && (exclusiveMinimum ? value > minimum : value >= minimum)
        && value <= MAX_READING;
}

function isBoundedString(value: unknown, maximum: number): value is string {
    return typeof value === 'string'
        && value.trim().length > 0
        && value.trim().length <= maximum;
}

function validateCreateBody(body: unknown): { value?: pmTriggerService.CreatePMThresholdInput; errors: string[] } {
    if (!isPlainObject(body)) return { errors: ['body must be a JSON object'] };

    const errors = unknownFields(body, ['partId', 'facilityId', 'name', 'triggerValue', 'unit']);
    if (!isUuid(body.partId)) errors.push('partId must be a valid UUID');
    if (body.facilityId !== undefined && !isUuid(body.facilityId)) {
        errors.push('facilityId must be a valid UUID');
    }
    if (!isBoundedString(body.name, 255)) errors.push('name must be a non-empty string up to 255 characters');
    if (!isBoundedNumber(body.triggerValue, 0, true)) {
        errors.push(`triggerValue must be a finite number greater than 0 and at most ${MAX_READING}`);
    }
    if (body.unit !== undefined && !isBoundedString(body.unit, 32)) {
        errors.push('unit must be a non-empty string up to 32 characters');
    }
    if (errors.length > 0) return { errors };

    return {
        errors: [],
        value: {
            partId: body.partId as string,
            ...(body.facilityId !== undefined ? { facilityId: body.facilityId as string } : {}),
            name: (body.name as string).trim(),
            triggerValue: body.triggerValue as number,
            ...(body.unit !== undefined ? { unit: (body.unit as string).trim() } : {}),
        },
    };
}

function validateUpdateBody(body: unknown): { value?: pmTriggerService.UpdatePMThresholdInput; errors: string[] } {
    if (!isPlainObject(body)) return { errors: ['body must be a JSON object'] };

    const allowed = ['facilityId', 'name', 'triggerValue', 'unit'] as const;
    const errors = unknownFields(body, allowed);
    if (Object.keys(body).length === 0) errors.push('at least one update field is required');
    if (body.facilityId !== undefined && !isUuid(body.facilityId)) {
        errors.push('facilityId must be a valid UUID');
    }
    if (body.name !== undefined && !isBoundedString(body.name, 255)) {
        errors.push('name must be a non-empty string up to 255 characters');
    }
    if (body.triggerValue !== undefined && !isBoundedNumber(body.triggerValue, 0, true)) {
        errors.push(`triggerValue must be a finite number greater than 0 and at most ${MAX_READING}`);
    }
    if (body.unit !== undefined && !isBoundedString(body.unit, 32)) {
        errors.push('unit must be a non-empty string up to 32 characters');
    }
    if (errors.length > 0) return { errors };

    return {
        errors: [],
        value: {
            ...(body.facilityId !== undefined ? { facilityId: body.facilityId as string } : {}),
            ...(body.name !== undefined ? { name: (body.name as string).trim() } : {}),
            ...(body.triggerValue !== undefined ? { triggerValue: body.triggerValue as number } : {}),
            ...(body.unit !== undefined ? { unit: (body.unit as string).trim() } : {}),
        },
    };
}

function validateCheckBody(body: unknown): { partId?: string; currentReading?: number; errors: string[] } {
    if (!isPlainObject(body)) return { errors: ['body must be a JSON object'] };

    const errors = unknownFields(body, ['partId', 'currentReading']);
    if (!isUuid(body.partId)) errors.push('partId must be a valid UUID');
    if (!isBoundedNumber(body.currentReading, 0)) {
        errors.push(`currentReading must be a finite non-negative number at most ${MAX_READING}`);
    }

    return errors.length > 0
        ? { errors }
        : { partId: body.partId as string, currentReading: body.currentReading as number, errors: [] };
}

function handleRouteError(res: Response, error: unknown, fallbackCode: string, fallbackMessage: string): void {
    if (error instanceof pmTriggerService.PMThresholdError) {
        sendError(res, error.status, error.code, error.message);
        return;
    }

    logger.error(fallbackMessage, { error });
    sendError(res, 500, fallbackCode, fallbackMessage);
}

/** Match WorkOrder creation policy while preserving the canonical error contract. */
function requireWorkOrderCreatePermission(req: Request, res: Response, next: NextFunction): void {
    const user = req.user;
    if (!user) {
        sendError(res, 401, 'NOT_AUTHENTICATED', 'Authentication required');
        return;
    }

    if (user.role === UserRole.ADMIN || user.role === UserRole.SUPER_ADMIN) {
        next();
        return;
    }

    if (!user.rank?.permissions?.includes('WORK_ORDER_CREATE')) {
        sendError(res, 403, 'INSUFFICIENT_PERMISSION', 'WORK_ORDER_CREATE permission is required');
        return;
    }

    next();
}

// List thresholds. Non-admin scope is derived from active facility assignments.
router.get('/', authenticate, async (req: Request, res: Response) => {
    const partId = req.query.partId;
    if (partId !== undefined && !isUuid(partId)) {
        sendError(res, 400, 'VALIDATION_ERROR', 'Invalid PM threshold query', ['partId must be a valid UUID']);
        return;
    }

    try {
        const thresholds = await pmTriggerService.listPMThresholds(req.user!, partId as string | undefined);
        res.json({ success: true, data: thresholds });
    } catch (error) {
        handleRouteError(res, error, 'PM_THRESHOLD_LIST_FAILED', 'Failed to fetch PM thresholds');
    }
});

// Create threshold (MANAGER+). The service derives facilityId from the Part parent.
router.post(
    '/',
    authenticate,
    requireRole('MANAGER'),
    async (req: Request, res: Response) => {
        const parsed = validateCreateBody(req.body);
        if (!parsed.value) {
            sendError(res, 400, 'VALIDATION_ERROR', 'Invalid PM threshold payload', parsed.errors);
            return;
        }

        try {
            const threshold = await pmTriggerService.createPMThreshold(req.user!, parsed.value);
            res.status(201).json({ success: true, data: threshold });
        } catch (error) {
            handleRouteError(res, error, 'PM_THRESHOLD_CREATE_FAILED', 'Failed to create PM threshold');
        }
    },
);

// Update threshold (MANAGER+) without permitting parent/facility reassignment.
router.put(
    '/:id',
    authenticate,
    requireRole('MANAGER'),
    async (req: Request, res: Response) => {
        if (!isUuid(req.params.id)) {
            sendError(res, 400, 'VALIDATION_ERROR', 'Invalid PM threshold id');
            return;
        }
        const parsed = validateUpdateBody(req.body);
        if (!parsed.value) {
            sendError(res, 400, 'VALIDATION_ERROR', 'Invalid PM threshold payload', parsed.errors);
            return;
        }

        try {
            const threshold = await pmTriggerService.updatePMThreshold(req.user!, req.params.id, parsed.value);
            res.json({ success: true, data: threshold });
        } catch (error) {
            handleRouteError(res, error, 'PM_THRESHOLD_UPDATE_FAILED', 'Failed to update PM threshold');
        }
    },
);

// Soft-disable threshold (MANAGER+) with an atomic scoped predicate.
router.delete(
    '/:id',
    authenticate,
    requireRole('MANAGER'),
    async (req: Request, res: Response) => {
        if (!isUuid(req.params.id)) {
            sendError(res, 400, 'VALIDATION_ERROR', 'Invalid PM threshold id');
            return;
        }

        try {
            const threshold = await pmTriggerService.deletePMThreshold(req.user!, req.params.id);
            res.json({ success: true, data: threshold });
        } catch (error) {
            handleRouteError(res, error, 'PM_THRESHOLD_DELETE_FAILED', 'Failed to disable PM threshold');
        }
    },
);

// A manual PM check creates operational state, so it mirrors WorkOrder create policy.
router.post(
    '/check',
    authenticate,
    requireRole('TECHNICIAN'),
    requireWorkOrderCreatePermission,
    async (req: Request, res: Response) => {
        const parsed = validateCheckBody(req.body);
        if (parsed.partId === undefined || parsed.currentReading === undefined) {
            sendError(res, 400, 'VALIDATION_ERROR', 'Invalid PM threshold check', parsed.errors);
            return;
        }

        try {
            const result = await pmTriggerService.checkAndTriggerPM(
                req.user!,
                parsed.partId,
                parsed.currentReading,
            );
            res.json({ success: true, data: result });
        } catch (error) {
            handleRouteError(res, error, 'PM_THRESHOLD_CHECK_FAILED', 'Failed to check PM thresholds');
        }
    },
);

export default router;
