import { Router, Request, Response } from 'express';
import { config } from '../config';
import logger from '../config/logger';

const router = Router();

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SCAN_ENTITY_TYPES = new Set(['facility', 'system', 'part']);

function invalidQrCode(res: Response): void {
    res.status(400).json({ success: false, error: { code: 'INVALID_QR_CODE', message: 'Invalid QR code' } });
}

/**
 * GET /scan/:entityType/:entityId
 *
 * Legacy scan redirect handler for QR codes that point at /api/scan/...
 * (current labels encode the SPA path /scan/{entityType}/{entityId} directly,
 * see qrCodeService.buildScanUrl).
 *
 * Every entity type is redirected to the SPA scan resolver
 * (frontend pages/ScanRedirect.tsx + lib/scanResolver.ts). That page runs
 * authenticated and tenant-scoped, and looks up the parent facility of a
 * system or part before navigating to /facilities/{facilityId}. This public
 * endpoint deliberately does not query the database, so it cannot be used to
 * probe whether an entity id exists or which facility it belongs to.
 */
router.get('/:entityType/:entityId', (req: Request, res: Response) => {
    const { entityType, entityId } = req.params;

    // run-2 #22 — entityId is reflected into the redirect URL; require a UUID so it
    // cannot inject extra path segments or query parameters into the redirect.
    if (!UUID_PATTERN.test(entityId) || !SCAN_ENTITY_TYPES.has(entityType)) {
        return invalidQrCode(res);
    }

    const redirectUrl = `${config.appUrl}/scan/${entityType}/${entityId}`;

    logger.info('QR scan redirect', { entityType, entityId, redirectUrl });

    res.redirect(302, redirectUrl);
});

export default router;
