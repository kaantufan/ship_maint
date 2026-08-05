import { Router, Request, Response } from 'express';
import { buildErrorResponse } from '../utils/errors';

const router = Router();

router.post('/', (_req: Request, res: Response) => {
    res.status(403).json(buildErrorResponse(
        'REGISTRATION_DISABLED',
        'Registration is invite-only. Contact your administrator for access.',
    ));
});

export default router;
