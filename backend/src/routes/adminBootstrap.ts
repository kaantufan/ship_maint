import { NextFunction, Request, Response, Router } from 'express';
import { prisma } from '../config/database';
import { ADMIN_RECOVERY_CODE_COUNT } from '../services/adminTotpService';

const router = Router();

export function getAdminBootstrapPolicy(_req: Request, res: Response): void {
    // Deliberately static: this pre-auth endpoint must never disclose whether
    // the platform has an administrator or which enrollment step is complete.
    res.json({
        success: true,
        data: {
            authenticatorEnrollmentRequired: true,
            recoveryCodeEnrollmentRequired: true,
            recoveryCodeCount: ADMIN_RECOVERY_CODE_COUNT,
        },
    });
}

type EnrollmentDatabase = Pick<typeof prisma, 'adminUser' | 'adminRecoveryCode'>;

export function createAdminBootstrapEnrollmentGuard(_db: EnrollmentDatabase = prisma) {
    return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
        if (!req.adminUser) {
            res.status(401).json({ error: { code: 'ADMIN_AUTH_REQUIRED', message: 'Admin authentication is required.' } });
            return;
        }
        if (req.adminAuthLevel !== 'PASSWORD_TOTP' && req.adminAuthLevel !== 'PASSWORD_WEBAUTHN') {
            res.status(403).json({
                error: {
                    code: 'ADMIN_MFA_ENROLLMENT_REQUIRED',
                    message: 'Set up an authenticator app and recovery codes before using the admin control plane.',
                },
            });
            return;
        }
        const [admin, activeRecoveryCodes] = await Promise.all([
            _db.adminUser.findFirst({
                where: { id: req.adminUser.id, isActive: true },
                select: { totpEnabled: true, totpSecret: true },
            }),
            _db.adminRecoveryCode.count({
                where: { adminUserId: req.adminUser.id, usedAt: null },
            }),
        ]);
        if (!admin?.totpEnabled || !admin.totpSecret || activeRecoveryCodes !== ADMIN_RECOVERY_CODE_COUNT) {
            res.status(403).json({
                error: {
                    code: 'ADMIN_MFA_ENROLLMENT_REQUIRED',
                    message: 'Set up an authenticator app and save all recovery codes before using the admin control plane.',
                },
            });
            return;
        }
        next();
    };
}

export const requireAdminBootstrapEnrollment = createAdminBootstrapEnrollmentGuard();

router.get('/admin/bootstrap-policy', getAdminBootstrapPolicy);

export default router;
