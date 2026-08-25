import { NextFunction, Request, Response, Router } from 'express';
import { prisma } from '../config/database';

const router = Router();

export function getAdminBootstrapPolicy(_req: Request, res: Response): void {
    // Deliberately static: this pre-auth endpoint must never disclose whether
    // the platform has an administrator or which enrollment step is complete.
    res.json({
        success: true,
        data: {
            passkeyEnrollmentRequired: false,
            recoveryCodeEnrollmentRequired: false,
            minimumPasskeys: 0,
            recoveryCodeCount: 0,
        },
    });
}

type EnrollmentDatabase = Pick<typeof prisma, 'adminWebAuthnCredential' | 'adminRecoveryCode'>;

export function createAdminBootstrapEnrollmentGuard(_db: EnrollmentDatabase = prisma) {
    return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
        if (!req.adminUser) {
            res.status(401).json({ error: { code: 'ADMIN_AUTH_REQUIRED', message: 'Admin authentication is required.' } });
            return;
        }
        next();
    };
}

export const requireAdminBootstrapEnrollment = createAdminBootstrapEnrollmentGuard();

router.get('/admin/bootstrap-policy', getAdminBootstrapPolicy);

export default router;
