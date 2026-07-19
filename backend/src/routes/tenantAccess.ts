import { Router, Request, Response } from 'express';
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
    reconcileTenantAccessInvitation,
    resendTenantAccessConfirmation,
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
    logger.error(fallbackMessage, {
        errorType: error instanceof Error ? error.name : typeof error,
    });
    res.status(500).json(buildErrorResponse(fallbackCode, fallbackMessage));
}

function bodyObject(req: Request): Record<string, unknown> {
    if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
        throw new BadRequestError('Request body must be an object', 'INVALID_ACCESS_PAYLOAD');
    }
    return req.body as Record<string, unknown>;
}

function rejectDisallowedBodyFields(
    body: Record<string, unknown>,
    allowed: readonly string[],
): void {
    const unknown = Object.keys(body).filter((field) => !allowed.includes(field));
    if (unknown.length === 0) return;
    const moved = findLegacyTenantAccessFields(body).filter((field) => !allowed.includes(field));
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

function expectedVersion(body: Record<string, unknown>): string {
    if (typeof body.expectedVersion !== 'string' || body.expectedVersion.trim().length === 0) {
        throw new BadRequestError('expectedVersion is required', 'EXPECTED_VERSION_REQUIRED');
    }
    return body.expectedVersion;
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

router.post('/', async (req: Request, res: Response) => {
    try {
        const body = bodyObject(req);
        rejectDisallowedBodyFields(body, [
            'name', 'email', 'accessRole', 'operationalRankId', 'facilityIds', 'partIds',
        ]);
        const actor = actorFromRequest(req);
        const db = getTenantPrisma(actor.companyId) as any;
        const data = await createTenantAccess(db, actor, {
            name: body.name as string,
            email: body.email as string,
            accessRole: body.accessRole,
            operationalRankId: body.operationalRankId as string | null | undefined,
            facilityIds: body.facilityIds as string[] | undefined,
            partIds: body.partIds as string[] | undefined,
        });
        res.status(201).json({ success: true, message: 'Invitation queued', data });
    } catch (error) {
        routeError(res, error, 'TENANT_ACCESS_CREATE_FAILED', 'Failed to create tenant access');
    }
});

router.patch('/:id/role', async (req: Request, res: Response) => {
    try {
        const body = bodyObject(req);
        rejectDisallowedBodyFields(body, ['expectedVersion', 'accessRole']);
        const actor = actorFromRequest(req);
        const db = getTenantPrisma(actor.companyId) as any;
        const data = await changeTenantAccessRole(
            db,
            actor,
            requiredTargetId(req),
            expectedVersion(body),
            body.accessRole,
        );
        res.json({ success: true, data });
    } catch (error) {
        routeError(res, error, 'TENANT_ACCESS_ROLE_UPDATE_FAILED', 'Failed to update tenant access role');
    }
});

router.patch('/:id/state', async (req: Request, res: Response) => {
    try {
        const body = bodyObject(req);
        rejectDisallowedBodyFields(body, ['expectedVersion', 'action']);
        const actor = actorFromRequest(req);
        const db = getTenantPrisma(actor.companyId) as any;
        const input: TenantAccessStateInput = {
            action: body.action as TenantAccessStateInput['action'],
        };
        const result = await changeTenantAccessState(
            db,
            actor,
            requiredTargetId(req),
            expectedVersion(body),
            input,
        );
        res.json({
            success: true,
            ...(result.invitationQueued ? { message: 'Invitation queued' } : {}),
            data: result.data,
        });
    } catch (error) {
        routeError(res, error, 'TENANT_ACCESS_STATE_UPDATE_FAILED', 'Failed to update tenant access state');
    }
});

router.patch('/:id/facilities', async (req: Request, res: Response) => {
    try {
        const body = bodyObject(req);
        rejectDisallowedBodyFields(body, ['expectedVersion', 'facilityIds']);
        const actor = actorFromRequest(req);
        const db = getTenantPrisma(actor.companyId) as any;
        const data = await changeTenantAccessFacilities(
            db,
            actor,
            requiredTargetId(req),
            expectedVersion(body),
            body.facilityIds,
        );
        res.json({ success: true, data });
    } catch (error) {
        routeError(res, error, 'TENANT_ACCESS_FACILITIES_UPDATE_FAILED', 'Failed to update facility scope');
    }
});

router.patch('/:id/operational-rank', async (req: Request, res: Response) => {
    try {
        const body = bodyObject(req);
        rejectDisallowedBodyFields(body, ['expectedVersion', 'operationalRankId']);
        if (body.operationalRankId !== null && typeof body.operationalRankId !== 'string') {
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
            expectedVersion(body),
            body.operationalRankId as string | null,
        );
        res.json({ success: true, data });
    } catch (error) {
        routeError(res, error, 'TENANT_OPERATIONAL_RANK_UPDATE_FAILED', 'Failed to update operational rank');
    }
});

router.post('/:id/reset-password', async (req: Request, res: Response) => {
    try {
        const body = bodyObject(req);
        rejectDisallowedBodyFields(body, ['expectedVersion']);
        const actor = actorFromRequest(req);
        const db = getTenantPrisma(actor.companyId) as any;
        const data = await resetTenantAccessPassword(db, actor, requiredTargetId(req), expectedVersion(body));
        res.json({ success: true, data });
    } catch (error) {
        routeError(res, error, 'TENANT_ACCESS_PASSWORD_RESET_FAILED', 'Failed to initiate password reset');
    }
});

router.post('/:id/resend-confirmation', async (req: Request, res: Response) => {
    try {
        const body = bodyObject(req);
        rejectDisallowedBodyFields(body, ['expectedVersion']);
        const actor = actorFromRequest(req);
        const db = getTenantPrisma(actor.companyId) as any;
        const data = await resendTenantAccessConfirmation(db, actor, requiredTargetId(req), expectedVersion(body));
        res.json({ success: true, message: 'Invitation queued', data });
    } catch (error) {
        routeError(res, error, 'TENANT_ACCESS_CONFIRMATION_FAILED', 'Failed to queue confirmation invitation');
    }
});

router.post('/:id/invitation-reconciliation', async (req: Request, res: Response) => {
    try {
        const body = bodyObject(req);
        rejectDisallowedBodyFields(body, [
            'outboxId',
            'expectedVersion',
            'expectedOutboxVersion',
            'decision',
            'reasonCode',
        ]);
        const actor = actorFromRequest(req);
        const db = getTenantPrisma(actor.companyId) as any;
        const data = await reconcileTenantAccessInvitation(db, actor, requiredTargetId(req), {
            outboxId: body.outboxId,
            expectedVersion: body.expectedVersion,
            expectedOutboxVersion: body.expectedOutboxVersion,
            decision: body.decision,
            reasonCode: body.reasonCode,
        });
        res.json({ success: true, data });
    } catch (error) {
        routeError(
            res,
            error,
            'INVITATION_RECONCILIATION_FAILED',
            'Failed to reconcile invitation submission',
        );
    }
});

export default router;
