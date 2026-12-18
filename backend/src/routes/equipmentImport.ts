import { createHash } from 'crypto';
import { NextFunction, Request, Response, Router } from 'express';
import multer from 'multer';
import rateLimit from 'express-rate-limit';
import { getTenantPrisma } from '../config/tenantPrisma';
import { authenticate, requireRole } from '../middleware';
import { createRateLimitStore } from '../middleware/redisRateLimitStore';
import logger from '../config/logger';
import { FacilityScopeError, assertEntityFacilityAccess } from '../services/facilityScopeService';
import { buildErrorResponse } from '../utils/errors';
import { ACTIVE_EQUIPMENT_WHERE, planService } from '../services/planService';
import { EQUIPMENT_CSV_MAX_BYTES, EQUIPMENT_CSV_MAX_ROWS, EquipmentCsvError, parseEquipmentCsv } from '../services/equipmentCsv';
import {
    copyFacilityEquipment,
    importEquipmentRows,
    isPartDueNow,
    loadCopyCandidates,
    loadFacilityEquipment,
    planEquipmentRows,
    summarizePlan,
    validateEquipmentRows,
    type DuplicateMode,
    type EquipmentWriteOutcome,
    type PlannedRow,
} from '../services/equipmentImportService';

/**
 * Bulk entry of equipment into one facility: CSV import (preview, then import) and copy from
 * another facility of the tenant. Admin only. The file stays in memory and is never stored.
 */
const router = Router();

const importLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 30,
    keyGenerator: (req) => req.user!.id,
    store: createRateLimitStore('equipment-import'),
    standardHeaders: true,
    legacyHeaders: false,
    message: buildErrorResponse('RATE_LIMIT_EXCEEDED', 'Too many import requests. Please try again later.'),
});

class CsvUploadError extends Error {}

const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: EQUIPMENT_CSV_MAX_BYTES, files: 1, fields: 4, fieldSize: 200, parts: 5 },
    fileFilter: (_req, file, cb) => {
        if (/\.csv$/i.test(file.originalname)) cb(null, true);
        else cb(new CsvUploadError('Upload a .csv file'));
    },
});

function uploadErrors(error: unknown, _req: Request, res: Response, next: NextFunction): void {
    if (!error) {
        next();
        return;
    }
    if (error instanceof multer.MulterError && error.code === 'LIMIT_FILE_SIZE') {
        res.status(413).json(buildErrorResponse('FILE_TOO_LARGE', 'The file must be 1 MB or smaller', { maxBytes: EQUIPMENT_CSV_MAX_BYTES }));
        return;
    }
    if (error instanceof CsvUploadError) {
        res.status(400).json(buildErrorResponse('FILE_NOT_CSV', error.message));
        return;
    }
    res.status(400).json(buildErrorResponse('INVALID_UPLOAD', 'Send one CSV file in the "file" field'));
}

/** Before the body is read: an unknown, foreign or inactive facility never gets a file buffered. */
async function requireTargetFacility(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
        await assertEntityFacilityAccess(getTenantPrisma(req.user!.companyId), req.user!, req.params.facilityId);
        next();
    } catch (error) {
        sendFailure(res, error, 'FACILITY_CHECK_FAILED');
    }
}

function sendFailure(res: Response, error: unknown, fallbackCode: string): void {
    if (error instanceof FacilityScopeError) {
        res.status(error.status).json(buildErrorResponse(error.code, error.message));
        return;
    }
    if (error instanceof EquipmentCsvError) {
        res.status(400).json(buildErrorResponse(error.code, error.message, error.details));
        return;
    }
    logger.error('Equipment bulk entry failed', { error: error instanceof Error ? error.message : error, code: fallbackCode });
    res.status(500).json(buildErrorResponse(fallbackCode, 'Equipment could not be processed'));
}

function sendWriteOutcome(res: Response, outcome: EquipmentWriteOutcome): void {
    if (outcome.outcome === 'facility_not_found') {
        res.status(404).json(buildErrorResponse('FACILITY_NOT_FOUND', 'Facility not found'));
    } else if (outcome.outcome === 'source_not_found') {
        res.status(404).json(buildErrorResponse('SOURCE_FACILITY_NOT_FOUND', 'Source facility not found'));
    } else if (outcome.outcome === 'operation_reused') {
        res.status(409).json(buildErrorResponse('OPERATION_REUSED', 'This confirmation was already used with a different file or choice, and that attempt may already have imported rows; check again: those rows will show as already existing'));
    } else if (outcome.outcome === 'busy') {
        res.status(409).json(buildErrorResponse('IMPORT_IN_PROGRESS', 'Another import or copy is running in this workspace; try again in a moment'));
    } else if (outcome.outcome === 'equipment_limit') {
        const { current, max, requested } = outcome;
        res.status(403).json(buildErrorResponse(
            'EQUIPMENT_LIMIT_REACHED',
            `Equipment limit reached (${max}). Please upgrade your plan.`,
            { current, max, requested },
        ));
    } else if (outcome.outcome === 'too_large') {
        res.status(400).json(buildErrorResponse('COPY_TOO_LARGE', `The source facility has more than ${EQUIPMENT_CSV_MAX_ROWS} parts`, { max: EQUIPMENT_CSV_MAX_ROWS }));
    } else {
        res.status(outcome.replayed ? 200 : 201).json({ success: true, data: { ...outcome.result, replayed: outcome.replayed } });
    }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function readWriteOptions(source: Record<string, unknown>): { duplicates: DuplicateMode; operationId: string } | null {
    const duplicates = source.duplicates;
    const operationId = source.operationId;
    if ((duplicates !== 'skip' && duplicates !== 'import') || typeof operationId !== 'string' || !UUID.test(operationId)) return null;
    return { duplicates, operationId };
}

function previewRows(rows: PlannedRow[]) {
    return rows.map((row) => ({
        rowNumber: row.rowNumber,
        systemName: row.systemName,
        name: row.name,
        partNumber: row.partNumber,
        status: row.status,
        issues: row.issues,
        duplicateOf: row.duplicateOf,
        newSystem: row.existingSystemId === null,
        nextMaintenanceDate: row.part?.nextMaintenanceDate.toISOString() ?? null,
        nextMaintenanceHours: row.part?.nextMaintenanceHours ?? null,
        dueNow: row.part ? isPartDueNow(row.part) : false,
    }));
}

/** Equipment already entered and the plan limit, so the preview can warn before the write refuses. */
async function equipmentCapacity(companyId: string) {
    const [limits, current] = await Promise.all([
        planService.getEffectiveLimits(companyId),
        getTenantPrisma(companyId).part.count({ where: ACTIVE_EQUIPMENT_WHERE }),
    ]);
    return { current, max: limits.maxEquipment };
}

async function readUpload(req: Request) {
    const parsed = parseEquipmentCsv(req.file!.buffer, {
        slashMayBeMonthFirst: typeof req.body.locale === 'string' && /^en\b/i.test(req.body.locale),
    });
    return {
        parsed,
        candidates: await validateEquipmentRows(parsed.rows),
        fileSha256: createHash('sha256').update(req.file!.buffer).digest('hex'),
    };
}

const uploadChain = [authenticate, requireRole('ADMIN'), importLimiter, requireTargetFacility, upload.single('file'), uploadErrors];

// Step 1: parse and validate; nothing is written.
router.post('/:facilityId/equipment-import/preview', ...uploadChain, async (req: Request, res: Response) => {
    try {
        if (!req.file) {
            res.status(400).json(buildErrorResponse('FILE_NOT_CSV', 'Choose a CSV file'));
            return;
        }
        const { parsed, candidates, fileSha256 } = await readUpload(req);
        const planned = planEquipmentRows(candidates, await loadFacilityEquipment(getTenantPrisma(req.user!.companyId), req.params.facilityId));
        res.json({
            success: true,
            data: {
                fileSha256,
                encoding: parsed.encoding,
                separator: parsed.separator,
                ignoredColumns: parsed.ignoredColumns,
                summary: summarizePlan(planned),
                equipmentLimit: await equipmentCapacity(req.user!.companyId),
                rows: previewRows(planned),
            },
        });
    } catch (error) {
        sendFailure(res, error, 'EQUIPMENT_IMPORT_PREVIEW_FAILED');
    }
});

// Step 2: the same file again with the user's duplicate choice; re-validated, written in one transaction.
router.post('/:facilityId/equipment-import', ...uploadChain, async (req: Request, res: Response) => {
    try {
        const options = readWriteOptions(req.body ?? {});
        if (!req.file || !options || typeof req.body.fileSha256 !== 'string') {
            res.status(400).json(buildErrorResponse('VALIDATION_ERROR', 'file, fileSha256, duplicates (skip or import) and operationId (UUID) are required'));
            return;
        }
        const { parsed, candidates, fileSha256 } = await readUpload(req);
        if (fileSha256 !== req.body.fileSha256) {
            res.status(409).json(buildErrorResponse('FILE_CHANGED', 'The file changed after the preview; check it again'));
            return;
        }
        const user = req.user!;
        const outcome = await importEquipmentRows(getTenantPrisma(user.companyId), {
            companyId: user.companyId,
            facilityId: req.params.facilityId,
            actor: { id: user.id, name: user.name },
            ...options,
            candidates,
            fileSha256,
            encoding: parsed.encoding,
        });
        sendWriteOutcome(res, outcome);
    } catch (error) {
        sendFailure(res, error, 'EQUIPMENT_IMPORT_FAILED');
    }
});

function readSourceFacilityId(req: Request, value: unknown, res: Response): string | null {
    if (typeof value !== 'string' || !value) {
        res.status(400).json(buildErrorResponse('VALIDATION_ERROR', 'sourceFacilityId is required'));
        return null;
    }
    if (value === req.params.facilityId) {
        res.status(400).json(buildErrorResponse('SAME_FACILITY', 'Choose another facility to copy from'));
        return null;
    }
    return value;
}

const copyChain = [authenticate, requireRole('ADMIN'), importLimiter, requireTargetFacility];

router.get('/:facilityId/equipment-copy/preview', ...copyChain, async (req: Request, res: Response) => {
    try {
        const sourceFacilityId = readSourceFacilityId(req, req.query.sourceFacilityId, res);
        if (!sourceFacilityId) return;
        const db = getTenantPrisma(req.user!.companyId);
        await assertEntityFacilityAccess(db, req.user!, sourceFacilityId);
        const candidates = await loadCopyCandidates(db, sourceFacilityId);
        if (typeof candidates === 'string') {
            sendWriteOutcome(res, { outcome: candidates });
            return;
        }
        const planned = planEquipmentRows(candidates, await loadFacilityEquipment(db, req.params.facilityId));
        res.json({ success: true, data: { summary: summarizePlan(planned), equipmentLimit: await equipmentCapacity(req.user!.companyId) } });
    } catch (error) {
        sendFailure(res, error, 'EQUIPMENT_COPY_PREVIEW_FAILED');
    }
});

router.post('/:facilityId/equipment-copy', ...copyChain, async (req: Request, res: Response) => {
    try {
        const options = readWriteOptions(req.body ?? {});
        if (!options) {
            res.status(400).json(buildErrorResponse('VALIDATION_ERROR', 'duplicates (skip or import) and operationId (UUID) are required'));
            return;
        }
        const sourceFacilityId = readSourceFacilityId(req, req.body.sourceFacilityId, res);
        if (!sourceFacilityId) return;
        const user = req.user!;
        const db = getTenantPrisma(user.companyId);
        await assertEntityFacilityAccess(db, user, sourceFacilityId);
        const outcome = await copyFacilityEquipment(db, {
            companyId: user.companyId,
            facilityId: req.params.facilityId,
            actor: { id: user.id, name: user.name },
            ...options,
            sourceFacilityId,
        });
        sendWriteOutcome(res, outcome);
    } catch (error) {
        sendFailure(res, error, 'EQUIPMENT_COPY_FAILED');
    }
});

export default router;
