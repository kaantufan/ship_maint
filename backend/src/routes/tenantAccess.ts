import { Router, Request, Response } from 'express';
import { body, param, validationResult } from 'express-validator';
import { authenticate } from '../middleware/auth';
import { getTenantPrisma } from '../config/tenantPrisma';
import { BadRequestError, buildErrorResponse, HttpError } from '../utils/errors';
import logger from '../config/logger';
import {
    changeTenantAccessFacilities,
    changeTenantAccessRole,
    changeTenantAccessState,
    changeTenantOperationalRank,
    createTenantAccess,
    findLegacyTenantAccessFields,
    getTenantAccessUser,
    listTenantAccess,
    requireExactTenantAdmin,
    resetTenantAccessPassword,
    resendTenantAccessConfirmation,
    TENANT_ASSIGNABLE_ROLES,
    TenantAccessActor,
    TenantAccessStateInput,
} from '../services/tenantAccessService';

const router = Router();

router.use(authenticate, requireExactTenantAdmin);

function actorFromRequest(req: Request): TenantAccessActor {
    const user = req.user!;
    return {
        id: user.id,
        companyId: user.companyId,
        name: user.name,
        role: user.role,
        requestId: req.requestId,
    };
}

function routeError(
    res: Response,
    error: unknown,
    fallbackCode: string,
    fallbackMessage: string,
): void {
    if (error instanceof HttpError) {
        res.status(error.statusCode).json(buildErrorResponse(error.code, error.message, error.details));
        return;
    }
    logger.error(fallbackMessage, { error });
    res.status(500).json(buildErrorResponse(fallbackCode, fallbackMessage));
}

function bodyObject(req: Request): Record<string, unknown> {
    if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
        throw new BadRequestError('Request body must be an object', 'INVALID_ACCESS_PAYLOAD');
    }
    return req.body as Record<string, unknown>;
}

function rejectDisallowedBodyFields(
    payload: Record<string, unknown>,
    allowed: readonly string[],
): void {
    const unknown = Object.keys(payload).filter((field) => !allowed.includes(field));
    if (unknown.length === 0) return;
    const moved = findLegacyTenantAccessFields(payload).filter((field) => !allowed.includes(field));
    if (moved.length > 0 || unknown.some((field) => ['role', 'rankId', 'password', 'passwordHash', 'delete', 'restore', 'resetPassword'].includes(field))) {
        throw new BadRequestError(
            'Tenant access fields must use the tenant access API',
            'FIELD_MOVED_TO_TENANT_ACCESS',
        );
    }
    throw new BadRequestError(
        `Unsupported tenant access fields: ${unknown.join(', ')}`,
        'INVALID_ACCESS_PAYLOAD',
    );
}

function requiredTargetId(req: Request): string {
    const id = req.params.id;
    if (!id || typeof id !== 'string') {
        throw new BadRequestError('A target user id is required', 'INVALID_TARGET_ID');
    }
    return id;
}

function expectedVersion(payload: Record<string, unknown>): string {
    if (typeof payload.expectedVersion !== 'string' || payload.expectedVersion.trim().length === 0) {
        throw new BadRequestError('expectedVersion is required', 'EXPECTED_VERSION_REQUIRED');
    }
    return payload.expectedVersion;
}

function exactBodyFields(allowed: readonly string[]) {
    return body().custom((value) => {
        if (!value || typeof value !== 'object' || Array.isArray(value)) {
            throw new Error('Request body must be an object');
        }
        const unknown = Object.keys(value).filter((field) => !allowed.includes(field));
        if (unknown.length > 0) throw new Error('Request body contains unsupported fields');
        return true;
    });
}

function rejectInvalidTenantAccessRequest(req: Request, res: Response): boolean {
    const errors = validationResult(req);
    if (errors.isEmpty()) return false;
    res.status(400).json({
        success: false,
        error: {
            code: 'VALIDATION_ERROR',
            message: 'Request validation failed',
        },
    });
    return true;
}

router.get('/', async (req: Request, res: Response) => {
    try {
        const actor = actorFromRequest(req);
        const db = getTenantPrisma(actor.companyId) as any;
        const data = await listTenantAccess(db, actor);
        res.json({ success: true, data });
    } catch (error) {
        routeError(res, error, 'TENANT_ACCESS_LIST_FAILED', 'Failed to list tenant access');
    }
});

router.get('/:id', async (req: Request, res: Response) => {
    try {
        const actor = actorFromRequest(req);
        const db = getTenantPrisma(actor.companyId) as any;
        const data = await getTenantAccessUser(db, actor, requiredTargetId(req));
        res.json({ success: true, data });
    } catch (error) {
        routeError(res, error, 'TENANT_ACCESS_FETCH_FAILED', 'Failed to fetch tenant access');
    }
});

router.post('/',
    exactBodyFields(['name', 'email', 'accessRole', 'operationalRankId', 'facilityIds', 'partIds']),
    body('name').isString().bail().trim().isLength({ min: 2, max: 100 }),
    body('email').isString().bail().isLength({ max: 320 }).bail().isEmail().normalizeEmail(),
    body('accessRole').optional().isIn(TENANT_ASSIGNABLE_ROLES),
    body('operationalRankId').optional({ nullable: true }).isUUID(),
    body('facilityIds').optional().isArray({ max: 100 }).bail()
        .custom((ids: unknown[]) => new Set(ids).size === ids.length),
    body('facilityIds.*').optional().isUUID(),
    body('partIds').optional().isArray({ max: 500 }).bail()
        .custom((ids: unknown[]) => new Set(ids).size === ids.length),
    body('partIds.*').optional().isUUID(),
    async (req: Request, res: Response) => {
    if (rejectInvalidTenantAccessRequest(req, res)) return;
    try {
        const payload = bodyObject(req);
        rejectDisallowedBodyFields(payload, [
            'name', 'email', 'accessRole', 'operationalRankId', 'facilityIds', 'partIds',
        ]);
        const actor = actorFromRequest(req);
        const db = getTenantPrisma(actor.companyId) as any;
        const data = await createTenantAccess(db, actor, {
            name: payload.name as string,
            email: payload.email as string,
            accessRole: payload.accessRole,
            operationalRankId: payload.operationalRankId as string | null | undefined,
            facilityIds: payload.facilityIds as string[] | undefined,
            partIds: payload.partIds as string[] | undefined,
        });
        res.status(201).json({ success: true, data });
    } catch (error) {
        routeError(res, error, 'TENANT_ACCESS_CREATE_FAILED', 'Failed to create tenant access');
    }
});

router.patch('/:id/role',
    param('id').isUUID(),
    exactBodyFields(['expectedVersion', 'accessRole']),
    body('expectedVersion').isISO8601({ strict: true, strictSeparator: true }),
    body('accessRole').isIn(TENANT_ASSIGNABLE_ROLES),
    async (req: Request, res: Response) => {
    if (rejectInvalidTenantAccessRequest(req, res)) return;
    try {
        const payload = bodyObject(req);
        rejectDisallowedBodyFields(payload, ['expectedVersion', 'accessRole']);
        const actor = actorFromRequest(req);
        const db = getTenantPrisma(actor.companyId) as any;
        const data = await changeTenantAccessRole(
            db,
            actor,
            requiredTargetId(req),
            expectedVersion(payload),
            payload.accessRole,
        );
        res.json({ success: true, data });
    } catch (error) {
        routeError(res, error, 'TENANT_ACCESS_ROLE_UPDATE_FAILED', 'Failed to update tenant access role');
    }
});

router.patch('/:id/state',
    param('id').isUUID(),
    exactBodyFields(['expectedVersion', 'action']),
    body('expectedVersion').isISO8601({ strict: true, strictSeparator: true }),
    body('action').isIn(['ACTIVATE', 'DEACTIVATE', 'APPROVE', 'RESTORE']),
    async (req: Request, res: Response) => {
    if (rejectInvalidTenantAccessRequest(req, res)) return;
    try {
        const payload = bodyObject(req);
        rejectDisallowedBodyFields(payload, ['expectedVersion', 'action']);
        const actor = actorFromRequest(req);
        const db = getTenantPrisma(actor.companyId) as any;
        const input: TenantAccessStateInput = {
            action: payload.action as TenantAccessStateInput['action'],
        };
        const data = await changeTenantAccessState(
            db,
            actor,
            requiredTargetId(req),
            expectedVersion(payload),
            input,
        );
        res.json({ success: true, data });
    } catch (error) {
        routeError(res, error, 'TENANT_ACCESS_STATE_UPDATE_FAILED', 'Failed to update tenant access state');
    }
});

router.patch('/:id/facilities',
    param('id').isUUID(),
    exactBodyFields(['expectedVersion', 'facilityIds']),
    body('expectedVersion').isISO8601({ strict: true, strictSeparator: true }),
    body('facilityIds').isArray({ max: 100 }).bail()
        .custom((ids: unknown[]) => new Set(ids).size === ids.length),
    body('facilityIds.*').isUUID(),
    async (req: Request, res: Response) => {
    if (rejectInvalidTenantAccessRequest(req, res)) return;
    try {
        const payload = bodyObject(req);
        rejectDisallowedBodyFields(payload, ['expectedVersion', 'facilityIds']);
        const actor = actorFromRequest(req);
        const db = getTenantPrisma(actor.companyId) as any;
        const data = await changeTenantAccessFacilities(
            db,
            actor,
            requiredTargetId(req),
            expectedVersion(payload),
            payload.facilityIds,
        );
        res.json({ success: true, data });
    } catch (error) {
        routeError(res, error, 'TENANT_ACCESS_FACILITIES_UPDATE_FAILED', 'Failed to update facility scope');
    }
});

router.patch('/:id/operational-rank',
    param('id').isUUID(),
    exactBodyFields(['expectedVersion', 'operationalRankId']),
    body('expectedVersion').isISO8601({ strict: true, strictSeparator: true }),
    body('operationalRankId').exists({ values: 'undefined' }).bail().custom((value) => value === null || (
        typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)
    )),
    async (req: Request, res: Response) => {
    if (rejectInvalidTenantAccessRequest(req, res)) return;
    try {
        const payload = bodyObject(req);
        rejectDisallowedBodyFields(payload, ['expectedVersion', 'operationalRankId']);
        if (payload.operationalRankId !== null && typeof payload.operationalRankId !== 'string') {
            throw new BadRequestError(
                'operationalRankId must be a string or null',
                'INVALID_OPERATIONAL_RANK',
            );
        }
        const actor = actorFromRequest(req);
        const db = getTenantPrisma(actor.companyId) as any;
        const data = await changeTenantOperationalRank(
            db,
            actor,
            requiredTargetId(req),
            expectedVersion(payload),
            payload.operationalRankId as string | null,
        );
        res.json({ success: true, data });
    } catch (error) {
        routeError(res, error, 'TENANT_OPERATIONAL_RANK_UPDATE_FAILED', 'Failed to update operational rank');
    }
});

router.post('/:id/reset-password',
    param('id').isUUID(),
    exactBodyFields(['expectedVersion']),
    body('expectedVersion').isISO8601({ strict: true, strictSeparator: true }),
    async (req: Request, res: Response) => {
    if (rejectInvalidTenantAccessRequest(req, res)) return;
    try {
        const payload = bodyObject(req);
        rejectDisallowedBodyFields(payload, ['expectedVersion']);
        const actor = actorFromRequest(req);
        const db = getTenantPrisma(actor.companyId) as any;
        const data = await resetTenantAccessPassword(db, actor, requiredTargetId(req), expectedVersion(payload));
        res.json({ success: true, data });
    } catch (error) {
        routeError(res, error, 'TENANT_ACCESS_PASSWORD_RESET_FAILED', 'Failed to initiate password reset');
    }
});

router.post('/:id/resend-confirmation',
    param('id').isUUID(),
    exactBodyFields(['expectedVersion']),
    body('expectedVersion').isISO8601({ strict: true, strictSeparator: true }),
    async (req: Request, res: Response) => {
    if (rejectInvalidTenantAccessRequest(req, res)) return;
    try {
        const payload = bodyObject(req);
        rejectDisallowedBodyFields(payload, ['expectedVersion']);
        const actor = actorFromRequest(req);
        const db = getTenantPrisma(actor.companyId) as any;
        const data = await resendTenantAccessConfirmation(db, actor, requiredTargetId(req), expectedVersion(payload));
        res.json({ success: true, data });
    } catch (error) {
        routeError(res, error, 'TENANT_ACCESS_CONFIRMATION_FAILED', 'Failed to resend confirmation email');
    }
});

export default router;
