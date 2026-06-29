import { Router, Request, Response } from 'express';
import { config } from '../config';
import logger from '../config/logger';

const router = Router();

/**
 * GET /scan/:entityType/:entityId
 * 
 * Scan redirect handler — when a user scans a QR code, they hit this URL.
 * It redirects to the appropriate frontend entity detail page.
 * Auth is handled client-side (if not logged in, the frontend will redirect to login).
 */
router.get('/:entityType/:entityId', (req: Request, res: Response) => {
    const { entityType, entityId } = req.params;

    // run-2 #22 — entityId is reflected into the redirect URL; require a UUID so it
    // cannot inject extra path segments or query parameters into the redirect.
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(entityId)) {
        return res.status(400).send('Invalid QR code');
    }

    const routeMap: Record<string, string> = {
        facility: `/facilities/${entityId}`,
        system: `/facilities/${entityId}`, // systems are viewed via facility detail
        part: `/facilities/${entityId}`,   // parts are viewed via facility detail  
    };

    const targetPath = routeMap[entityType];
    if (!targetPath) {
        return res.status(400).send('Invalid QR code');
    }

    // Redirect to frontend with scan context
    const frontendUrl = config.appUrl;
    const redirectUrl = `${frontendUrl}${targetPath}?scan=${entityType}&scanId=${entityId}`;

    logger.info('QR scan redirect', { entityType, entityId, redirectUrl });

    res.redirect(302, redirectUrl);
});

export default router;
