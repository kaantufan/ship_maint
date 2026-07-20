import { Router } from 'express';
import { param, validationResult } from 'express-validator';
import { requireAdminPermission, requireAdminStepUp } from '../middleware/adminAuthorization';
import {
    acknowledgeSendGridIncident,
    getSendGridProviderState,
    recoverSendGridSender,
} from '../services/sendgridDeliverabilityMonitor';
import { HttpError } from '../utils/errors';

const router = Router();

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
    requireAdminPermission('security.manage'),
    requireAdminStepUp(),
    param('incidentId').isUUID(),
    async (req, res) => {
        if (invalid(req, res)) return;
        try {
            await acknowledgeSendGridIncident(req.params.incidentId, req.adminUser!.id);
            res.status(204).send();
        } catch (error) {
            respondError(res, error);
        }
    },
);

router.post(
    '/sendgrid-invitation/:incidentId/recover',
    requireAdminPermission('security.manage'),
    requireAdminStepUp(),
    param('incidentId').isUUID(),
    async (req, res) => {
        if (invalid(req, res)) return;
        try {
            await recoverSendGridSender(req.params.incidentId, req.adminUser!.id);
            res.status(204).send();
        } catch (error) {
            respondError(res, error);
        }
    },
);

export default router;
