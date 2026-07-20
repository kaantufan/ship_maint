import { Router } from 'express';
import { param, validationResult } from 'express-validator';
import { prisma } from '../config/database';
import {
    requireAdminPermission,
    requireAuditedAdminPermission,
    requireAuditedAdminStepUp,
} from '../middleware/adminAuthorization';
import {
    acknowledgeSendGridIncidentInTransaction,
    getSendGridProviderState,
    recoverSendGridSenderInTransaction,
    type SendGridProviderMutationSnapshot,
} from '../services/sendgridDeliverabilityMonitor';
import { AdminAuditClient } from '../services/adminAuditService';
import {
    AdminAuditPersistenceError,
    auditAdminMutation,
    respondAdminAuditUnavailable as respondAuditUnavailable,
} from '../services/adminMutationAudit';
import { HttpError } from '../utils/errors';

const router = Router();

async function auditProviderMutation(
    req: any,
    action: 'SENDGRID_INCIDENT_ACKNOWLEDGE' | 'SENDGRID_SENDER_RECOVER',
    outcome: 'success' | 'failure',
    code: string,
    db?: AdminAuditClient,
    snapshot?: SendGridProviderMutationSnapshot,
): Promise<void> {
    await auditAdminMutation(req, {
        action,
        targetId: req.params.incidentId,
        metadata: { incidentId: req.params.incidentId },
        before: snapshot?.before,
        after: snapshot?.after,
        result: { outcome, code, ...(snapshot ? { changed: snapshot.changed } : {}) },
    }, db);
}

function invalid(req: any, res: any): boolean {
    if (validationResult(req).isEmpty()) return false;
    res.status(400).json({
        error: { code: 'PROVIDER_INCIDENT_REQUEST_INVALID', message: 'Provider incident request is invalid.' },
    });
    return true;
}

function respondError(res: any, error: unknown): void {
    if (error instanceof HttpError) {
        res.status(error.statusCode).json({ error: { code: error.code, message: error.message } });
        return;
    }
    res.status(500).json({
        error: { code: 'PROVIDER_INCIDENT_OPERATION_FAILED', message: 'Provider incident operation failed.' },
    });
}

router.get(
    '/sendgrid-invitation',
    requireAdminPermission('security.read'),
    async (_req, res) => {
        try {
            const state = await getSendGridProviderState();
            if (!state) {
                res.status(503).json({
                    error: { code: 'PROVIDER_STATE_UNAVAILABLE', message: 'Provider safety state is unavailable.' },
                });
                return;
            }
            res.json({ data: state });
        } catch {
            res.status(503).json({
                error: { code: 'PROVIDER_STATE_UNAVAILABLE', message: 'Provider safety state is unavailable.' },
            });
        }
    },
);

router.post(
    '/sendgrid-invitation/:incidentId/acknowledge',
    requireAuditedAdminPermission('security.manage', 'SENDGRID_INCIDENT_ACKNOWLEDGE'),
    requireAuditedAdminStepUp('SENDGRID_INCIDENT_ACKNOWLEDGE'),
    param('incidentId').isUUID(),
    async (req, res) => {
        if (invalid(req, res)) return;
        try {
            await prisma.$transaction(async (tx) => {
                const snapshot = await acknowledgeSendGridIncidentInTransaction(req.params.incidentId, req.adminUser!.id, tx);
                await auditProviderMutation(req, 'SENDGRID_INCIDENT_ACKNOWLEDGE', 'success', 'OK', tx, snapshot);
            });
            res.status(204).send();
        } catch (error) {
            if (error instanceof AdminAuditPersistenceError) {
                respondAuditUnavailable(res);
                return;
            }
            const code = error instanceof HttpError ? error.code : 'PROVIDER_INCIDENT_OPERATION_FAILED';
            try {
                await auditProviderMutation(req, 'SENDGRID_INCIDENT_ACKNOWLEDGE', 'failure', code);
            } catch {
                respondAuditUnavailable(res);
                return;
            }
            respondError(res, error);
        }
    },
);

router.post(
    '/sendgrid-invitation/:incidentId/recover',
    requireAuditedAdminPermission('security.manage', 'SENDGRID_SENDER_RECOVER'),
    requireAuditedAdminStepUp('SENDGRID_SENDER_RECOVER'),
    param('incidentId').isUUID(),
    async (req, res) => {
        if (invalid(req, res)) return;
        try {
            await prisma.$transaction(async (tx) => {
                const snapshot = await recoverSendGridSenderInTransaction(req.params.incidentId, req.adminUser!.id, tx);
                await auditProviderMutation(req, 'SENDGRID_SENDER_RECOVER', 'success', 'OK', tx, snapshot);
            });
            res.status(204).send();
        } catch (error) {
            if (error instanceof AdminAuditPersistenceError) {
                respondAuditUnavailable(res);
                return;
            }
            const code = error instanceof HttpError ? error.code : 'PROVIDER_INCIDENT_OPERATION_FAILED';
            try {
                await auditProviderMutation(req, 'SENDGRID_SENDER_RECOVER', 'failure', code);
            } catch {
                respondAuditUnavailable(res);
                return;
            }
            respondError(res, error);
        }
    },
);

export default router;
