import { NextFunction, Request, Response, Router } from 'express';
import { prisma } from '../config/database';

const router = Router();

export function getAdminBootstrapPolicy(_req: Request, res: Response): void {
    // Deliberately static: this pre-auth endpoint must never disclose whether
    // the platform has an administrator or which enrollment step is complete.
    res.json({
        success: true,
        data: {
            passkeyEnrollmentRequired: true,
            recoveryCodeEnrollmentRequired: true,
            minimumPasskeys: 1,
            recoveryCodeCount: 10,
        },
    });
}

type EnrollmentDatabase = Pick<typeof prisma, 'adminWebAuthnCredential' | 'adminRecoveryCode'>;

export function createAdminBootstrapEnrollmentGuard(db: EnrollmentDatabase = prisma) {
    return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
        if (!req.adminUser) {
            res.status(401).json({ error: { code: 'ADMIN_AUTH_REQUIRED', message: 'Admin authentication is required.' } });
            return;
        }

        // A recovery-scoped access token may read only its own immutable
        // bootstrap identity. The frontend needs this response to preserve the
        // restricted session while rendering passkey enrollment; every other
        // control-plane route remains subject to both enrollment factors.
        if (req.adminAuthLevel === 'RECOVERY' && req.path === '/me') {
            next();
            return;
        }
        try {
            const [passkeyCount, recoveryCodeCount] = await Promise.all([
                db.adminWebAuthnCredential.count({ where: { adminUserId: req.adminUser.id } }),
                db.adminRecoveryCode.count({ where: { adminUserId: req.adminUser.id, usedAt: null } }),
            ]);
            if (passkeyCount < 1 || recoveryCodeCount < 1) {
                res.status(403).json({
                    error: {
                        code: 'ADMIN_BOOTSTRAP_ENROLLMENT_REQUIRED',
                        message: 'Complete passkey and recovery-code enrollment before using the admin control plane.',
                    },
                });
                return;
            }
            next();
        } catch (error) {
            next(error);
        }
    };
}

export const requireAdminBootstrapEnrollment = createAdminBootstrapEnrollmentGuard();

router.get('/admin/bootstrap-policy', getAdminBootstrapPolicy);

export default router;
