import { Router, Request, Response } from 'express';
import bcrypt from 'bcryptjs';
import crypto from 'crypto';
import { validationResult, body } from 'express-validator';
import { getTenantPrisma } from '../config/tenantPrisma';
import { prisma as rawPrisma } from '../config/database';
import { authenticate, canManagePersonnelMiddleware, checkUserLimit } from '../middleware';
import { UserRole, UserStatus } from '@prisma/client';
import { generateSecurePassword } from '../utils/password';
import { generateUsername } from '../utils/usernameGenerator';
import { validateEmailComplete } from '../utils/emailValidation';
import { sendVerificationEmail, sendPasswordEmail } from '../services/emailService';
import { canManageTargetUser, validatePermissionCascade } from '../utils/permissionCascade';
import { invalidateUserCache } from '../middleware/auth';
import logger from '../config/logger';


// SPRINT-A5: RBAC role accept on personnel create with self-elevation guard
const ROLE_RANK: Record<string, number> = {
    SUPER_ADMIN: 100,
    ADMIN: 90,
    MANAGER: 70,
    TECHNICIAN: 50,
    VIEWER: 30,
    REQUESTER: 10};
function resolveCreateRole(currentUserRole: string, requested?: string): UserRole {
    const allowed: UserRole[] = [UserRole.ADMIN, UserRole.MANAGER, UserRole.TECHNICIAN, UserRole.VIEWER, UserRole.REQUESTER];
    const fallback: UserRole = UserRole.TECHNICIAN;
    if (!requested) return fallback;
    const requestedUpper = String(requested).toUpperCase();
    if (!allowed.map(String).includes(requestedUpper)) return fallback;
    const currentRank = ROLE_RANK[currentUserRole] ?? 0;
    const requestedRank = ROLE_RANK[requestedUpper] ?? 999;
    if (requestedRank > currentRank) return fallback; // self-elevation block
    return (UserRole as any)[requestedUpper] as UserRole ?? fallback;
}

const router = Router();

// List all personnel in company
// ADMIN sees all; personnel with canManagePersonnel sees only manageable ranks
router.get('/', authenticate, canManagePersonnelMiddleware, async (req: Request, res: Response) => {
    try {
        const db = getTenantPrisma(req.user!.companyId);

        // Build rank-level filter for non-admin managers
        const whereClause: any = { role: UserRole.TECHNICIAN };
        if (req.user!.role !== UserRole.ADMIN && req.user!.rank) {
            // Show only personnel within manageable rank levels
            whereClause.rank = {
                level: {
                    gt: req.user!.rank.level,
                    ...(req.user!.rank.maxManageableLevel !== null
                        ? { lte: req.user!.rank.maxManageableLevel }
                        : {})
                }
            };
        }

        const users = await db.user.findMany({
            where: whereClause,
            select: {
                id: true,
                email: true,
                username: true,
                name: true,
                role: true,
                rankId: true,
                rank: { select: { id: true, name: true, level: true, canApprove: true } },
                isActive: true,
                emailVerified: true,
                createdAt: true,
                facilityAssignments: {
                    include: {
                        facility: { select: { id: true, name: true } }
                    }
                },
                partAssignments: {
                    include: {
                        part: { select: { id: true, name: true } }
                    }
                }
            },
            orderBy: { name: 'asc' }
        });

        res.json({ success: true, data: users });
    } catch (error) {
        logger.error('Error fetching personnel', { error });
        res.status(500).json({ success: false, error: 'Failed to fetch personnel' });
    }
});

// Get single personnel detail
router.get('/:id', authenticate, canManagePersonnelMiddleware, async (req: Request, res: Response) => {
    try {
        const db = getTenantPrisma(req.user!.companyId);
        const user = await db.user.findFirst({
            where: {
                id: req.params.id,
                role: UserRole.TECHNICIAN
            },
            select: {
                id: true,
                email: true,
                username: true,
                name: true,
                role: true,
                rankId: true,
                rank: { select: { id: true, name: true, level: true, canApprove: true } },
                isActive: true,
                status: true,
                emailVerified: true,
                createdAt: true,
                facilityAssignments: {
                    include: {
                        facility: { select: { id: true, name: true, identifier: true } }
                    }
                },
                partAssignments: {
                    include: {
                        part: { select: { id: true, name: true } }
                    }
                },
                maintenanceRecords: {
                    take: 10,
                    orderBy: { createdAt: 'desc' },
                    include: {
                        part: { select: { id: true, name: true } }
                    }
                }
            }
        });

        if (!user) {
            res.status(404).json({ error: { code: 'PERSONNEL_NOT_FOUND', message: 'Personnel not found' } });
            return;
        }

        // Hierarchical check: non-admin managers can only view manageable ranks
        if (req.user!.role !== UserRole.ADMIN && user.rank) {
            if (!canManageTargetUser(req.user!, user.rank.level)) {
                res.status(403).json({ error: { code: 'PERSONNEL_RANK_FORBIDDEN', message: 'Cannot manage this personnel rank' } });
                return;
            }
        }

        res.json({ success: true, data: user });
    } catch (error) {
        res.status(500).json({ error: { code: 'PERSONNEL_FETCH_FAILED', message: 'Failed to fetch personnel' } });
    }
});

// Create new personnel
router.post('/',
    authenticate,
    canManagePersonnelMiddleware,
    checkUserLimit,
    body('name').trim().isLength({ min: 2, max: 100 }),
    body('email').isEmail().normalizeEmail(),
    body('rankId').optional().isUUID(),
    body('facilityIds').optional().isArray(),
    body('partIds').optional().isArray(),
    async (req: Request, res: Response) => {
        try {
            const errors = validationResult(req);
            if (!errors.isEmpty()) {
                res.status(400).json({ success: false, error: 'Validation failed', details: errors.array() });
                return;
            }

            const db = getTenantPrisma(req.user!.companyId);
            const { name, email, rankId, facilityIds = [], partIds = [] } = req.body;

            // Validate email (syntax, disposable, MX)
            const emailValidation = await validateEmailComplete(email);
            if (!emailValidation.valid) {
                // Generic error so an attacker can't tell "syntax invalid",
                // "disposable domain", "MX missing", or "already in use" apart.
                logger.info('Personnel create — email validation failed', {
                    companyId: req.user!.companyId,
                    reason: emailValidation.reason});
                res.status(400).json({ success: false, error: 'Validation failed' });
                return;
            }

            // Check email uniqueness within company (include soft-deleted to detect reusable records)
            const existing = await db.user.findFirst({
                where: { email, companyId: req.user!.companyId, _includeDeleted: true } as any
            });
            // If user exists and is NOT soft-deleted → truly active, block creation.
            // Use the same generic 400 we use for syntactic-invalid email so an
            // ADMIN/MANAGER cannot enumerate which emails already belong to the
            // tenant by trying to add them.
            if (existing && !existing.deletedAt && existing.isActive !== false) {
                logger.info('Personnel create — duplicate email blocked', {
                    companyId: req.user!.companyId});
                res.status(400).json({ success: false, error: 'Validation failed' });
                return;
            }
            // If a deactivated/soft-deleted user exists with same email, we'll restore & overwrite
            const softDeletedUser = existing ? existing : null;

            // Verify rank belongs to company (extension scopes)
            if (rankId) {
                const rank = await db.rank.findFirst({
                    where: { id: rankId }
                });
                if (!rank) {
                    res.status(400).json({ success: false, error: 'Invalid rank' });
                    return;
                }

                // Non-admin managers can only assign ranks within their manageable level
                if (req.user!.role !== UserRole.ADMIN) {
                    if (!canManageTargetUser(req.user!, rank.level)) {
                        res.status(403).json({ success: false, error: 'Cannot assign a rank at or above your management level' });
                        return;
                    }
                }
            }

            // Verify facilities belong to company (extension scopes)
            if (facilityIds.length > 0) {
                const facilityCount = await db.facility.count({
                    where: { id: { in: facilityIds }, deletedAt: null }
                });
                if (facilityCount !== facilityIds.length) {
                    res.status(400).json({ success: false, error: 'Invalid facility assignments' });
                    return;
                }
            }

            // Verify parts belong to company (extension scopes)
            if (partIds.length > 0) {
                const partCount = await db.part.count({
                    where: { id: { in: partIds }, deletedAt: null }
                });
                if (partCount !== partIds.length) {
                    res.status(400).json({ success: false, error: 'Invalid part assignments' });
                    return;
                }
            }

            // Generate unique username
            const username = await generateUsername(name, req.user!.companyId, db);

            // Generate email verification token
            const verificationToken = crypto.randomBytes(32).toString('hex');
            const verificationExpires = new Date(Date.now() + 24 * 60 * 60 * 1000); // 24 hours

            const user = await db.$transaction(async (tx: any) => {
                let newUser;

                if (softDeletedUser) {
                    // Restore soft-deleted user with fresh data
                    // Use raw prisma to bypass tenant extension's deletedAt guard on update
                    await rawPrisma.facilityAssignment.deleteMany({ where: { userId: softDeletedUser.id } });
                    await rawPrisma.partAssignment.deleteMany({ where: { userId: softDeletedUser.id } });

                    newUser = await rawPrisma.user.update({
                        where: { id: softDeletedUser.id },
                        data: {
                            name,
                            username,
                            passwordHash: '', // Empty until verification
                            role: resolveCreateRole(req.user!.role, (req.body as any)?.role),
                            status: UserStatus.PENDING,
                            rankId: rankId || null,
                            invitedById: req.user!.id,
                            emailVerified: false,
                            emailVerificationToken: verificationToken,
                            emailVerificationExpires: verificationExpires,
                            isActive: true,
                            deletedAt: null}
                    });
                } else {
                    newUser = await tx.user.create({
                        data: {
                            name,
                            email,
                            username,
                            passwordHash: '', // Empty until verification
                            role: resolveCreateRole(req.user!.role, (req.body as any)?.role),
                            status: UserStatus.PENDING,
                            rankId: rankId || null,
                            companyId: req.user!.companyId,
                            invitedById: req.user!.id, // Track who invited this user
                            emailVerified: false,
                            emailVerificationToken: verificationToken,
                            emailVerificationExpires: verificationExpires
                        }
                    });
                }

                if (facilityIds.length > 0) {
                    await tx.facilityAssignment.createMany({
                        data: facilityIds.map((facilityId: string) => ({
                            userId: newUser.id,
                            facilityId,
                            companyId: req.user!.companyId
                        }))
                    });
                }

                if (partIds.length > 0) {
                    await tx.partAssignment.createMany({
                        data: partIds.map((partId: string) => ({
                            userId: newUser.id,
                            partId,
                            companyId: req.user!.companyId
                        }))
                    });
                }

                return newUser;
            });

            // Send verification email (non-blocking)
            sendVerificationEmail(email, verificationToken, name).catch((err) => {
                logger.error('Failed to send verification email', { email, error: err });
            });

            res.status(201).json({
                success: true,
                data: {
                    id: user.id,
                    name: user.name,
                    email: user.email,
                    username,
                    rankId: user.rankId,
                    status: UserStatus.PENDING,
                    emailVerified: false,
                    message: 'Verification email sent. Credentials will be provided after email verification.'
                }
            });
        } catch (error) {
            logger.error('Error creating personnel', { error });
            res.status(500).json({ success: false, error: 'Failed to create personnel' });
        }
    }
);

// Update personnel
router.put('/:id',
    authenticate,
    canManagePersonnelMiddleware,
    body('name').optional().trim().isLength({ min: 2, max: 100 }),
    body('rankId').optional().isUUID(),
    body('facilityIds').optional().isArray(),
    body('partIds').optional().isArray(),
    body('isActive').optional().isBoolean(),
    async (req: Request, res: Response) => {
        try {
            const errors = validationResult(req);
            if (!errors.isEmpty()) {
                res.status(400).json({ success: false, error: 'Validation failed', details: errors.array() });
                return;
            }

            const db = getTenantPrisma(req.user!.companyId);

            const existingUser = await db.user.findFirst({
                where: {
                    id: req.params.id,
                    deletedAt: null
                },
                include: { rank: { select: { level: true } } }
            });

            if (!existingUser) {
                res.status(404).json({ success: false, error: 'Personnel not found' });
                return;
            }

            // Hierarchical check: non-admin managers can only update manageable ranks
            if (req.user!.role !== UserRole.ADMIN && existingUser.rank) {
                if (!canManageTargetUser(req.user!, existingUser.rank.level)) {
                    res.status(403).json({ success: false, error: 'Cannot manage this personnel rank' });
                    return;
                }
            }

            const { name, rankId, facilityIds, partIds, isActive } = req.body;

            // If changing rank, validate the new rank is within manageable level
            if (rankId !== undefined && req.user!.role !== UserRole.ADMIN) {
                const newRank = await db.rank.findFirst({ where: { id: rankId } });
                if (newRank && !canManageTargetUser(req.user!, newRank.level)) {
                    res.status(403).json({ success: false, error: 'Cannot assign a rank at or above your management level' });
                    return;
                }
            }

            await db.$transaction(async (tx) => {
                const updateData: any = {};
                if (name !== undefined) updateData.name = name;
                if (rankId !== undefined) updateData.rankId = rankId;
                if (isActive !== undefined) updateData.isActive = isActive;

                await tx.user.update({
                    where: { id: req.params.id },
                    data: updateData
                });

                if (facilityIds !== undefined) {
                    await tx.facilityAssignment.deleteMany({ where: { userId: req.params.id } });
                    if (facilityIds.length > 0) {
                        await tx.facilityAssignment.createMany({
                            data: facilityIds.map((facilityId: string) => ({
                                userId: req.params.id,
                                facilityId,
                                companyId: req.user!.companyId
                            }))
                        });
                    }
                }

                if (partIds !== undefined) {
                    await tx.partAssignment.deleteMany({ where: { userId: req.params.id } });
                    if (partIds.length > 0) {
                        await tx.partAssignment.createMany({
                            data: partIds.map((partId: string) => ({
                                userId: req.params.id,
                                partId,
                                companyId: req.user!.companyId
                            }))
                        });
                    }
                }
            });

            // Invalidate the user's cache entry immediately so the role/rank/status
            // change is visible on the next request without waiting for TTL expiry.
            // Also publishes to Redis so other backend instances clear their copy (R3).
            invalidateUserCache(req.params.id);

            const updatedUser = await db.user.findFirst({
                where: { id: req.params.id },
                select: {
                    id: true,
                    name: true,
                    email: true,
                    username: true,
                    rankId: true,
                    rank: { select: { id: true, name: true, level: true, canApprove: true } },
                    isActive: true,
                    status: true,
                    emailVerified: true,
                    facilityAssignments: {
                        include: { facility: { select: { id: true, name: true } } }
                    },
                    partAssignments: {
                        include: { part: { select: { id: true, name: true } } }
                    }
                }
            });

            res.json({ success: true, data: updatedUser });
        } catch (error) {
            logger.error('Error updating personnel', { error });
            res.status(500).json({ success: false, error: 'Failed to update personnel' });
        }
    }
);

// Approve/activate pending personnel (admin or manager with canManagePersonnel)
router.patch('/:id/approve', authenticate, canManagePersonnelMiddleware, async (req: Request, res: Response) => {
    try {
        const db = getTenantPrisma(req.user!.companyId);
        const existingUser = await db.user.findFirst({
            where: {
                id: req.params.id,
                role: UserRole.TECHNICIAN,
                companyId: req.user!.companyId
            },
            include: { rank: { select: { level: true } } }
        });

        if (!existingUser) {
            res.status(404).json({ success: false, error: 'Personnel not found' });
            return;
        }

        // Only allow approval of PENDING users
        if (existingUser.status !== UserStatus.PENDING) {
            res.status(400).json({ success: false, error: 'Can only approve personnel with PENDING status' });
            return;
        }

        // Hierarchical check
        if (req.user!.role !== UserRole.ADMIN && existingUser.rank) {
            if (!canManageTargetUser(req.user!, existingUser.rank.level)) {
                res.status(403).json({ success: false, error: 'Cannot manage this personnel rank' });
                return;
            }
        }

        // Generate a password for the approved user
        const generatedPassword = generateSecurePassword(12);
        const passwordHash = await bcrypt.hash(generatedPassword, 10);

        await db.user.update({
            where: { id: req.params.id },
            data: {
                status: UserStatus.APPROVED,
                emailVerified: true,
                passwordHash,
                isActive: true
            }
        });

        // Send password via email (non-blocking)
        sendPasswordEmail(
            existingUser.email,
            existingUser.username || existingUser.email,
            generatedPassword,
            existingUser.name
        ).catch((err) => {
            logger.error('Failed to send approved password email', { error: err });
        });

        logger.info('Personnel approved', { userId: req.params.id, approvedBy: req.user!.id });

        res.json({
            success: true,
            data: {
                password: generatedPassword
            },
            message: 'Personnel approved and password generated. Credentials sent to email.'
        });
    } catch (error) {
        logger.error('Error approving personnel', { error });
        res.status(500).json({ success: false, error: 'Failed to approve personnel' });
    }
});

// Bulk approve pending personnel
router.post('/bulk-approve', authenticate, canManagePersonnelMiddleware,
    body('ids').isArray({ min: 1 }),
    body('ids.*').isString(),
    async (req: Request, res: Response) => {
        try {
            const errors = validationResult(req);
            if (!errors.isEmpty()) {
                res.status(400).json({ success: false, error: 'Validation failed', details: errors.array() });
                return;
            }

            const db = getTenantPrisma(req.user!.companyId);
            const { ids } = req.body;

            // Fetch all pending users
            const pendingUsers = await db.user.findMany({
                where: {
                    id: { in: ids },
                    companyId: req.user!.companyId,
                    status: UserStatus.PENDING,
                    role: UserRole.TECHNICIAN
                },
                select: { id: true, email: true, name: true, username: true }
            });

            if (pendingUsers.length === 0) {
                res.status(400).json({ success: false, error: 'No pending personnel found' });
                return;
            }

            const results: Array<{ id: string; name: string; password: string }> = [];

            for (const user of pendingUsers) {
                const generatedPassword = generateSecurePassword(12);
                const passwordHash = await bcrypt.hash(generatedPassword, 10);

                await db.user.update({
                    where: { id: user.id },
                    data: {
                        status: UserStatus.APPROVED,
                        emailVerified: true,
                        passwordHash,
                        isActive: true
                    }
                });

                // Send password via email (non-blocking)
                sendPasswordEmail(
                    user.email,
                    user.username || user.email,
                    generatedPassword,
                    user.name
                ).catch((err) => {
                    logger.error('Failed to send approved password email', { email: user.email, error: err });
                });

                results.push({ id: user.id, name: user.name, password: generatedPassword });
            }

            logger.info('Bulk personnel approved', { count: results.length, approvedBy: req.user!.id });

            res.json({
                success: true,
                message: `${results.length} personnel approved`,
                data: results
            });
        } catch (error) {
            logger.error('Bulk approve error', { error });
            res.status(500).json({ success: false, error: 'Failed to approve personnel' });
        }
    }
);

// Deactivate personnel (soft delete)
router.delete('/:id', authenticate, canManagePersonnelMiddleware, async (req: Request, res: Response) => {
    try {
        const db = getTenantPrisma(req.user!.companyId);
        const existingUser = await db.user.findFirst({
            where: {
                id: req.params.id,
                deletedAt: null
            },
            include: { rank: { select: { level: true } } }
        });

        if (!existingUser) {
            res.status(404).json({ success: false, error: 'Personnel not found' });
            return;
        }

        // Cannot delete yourself
        if (existingUser.id === req.user!.id) {
            res.status(400).json({ success: false, error: 'Cannot deactivate your own account' });
            return;
        }

        // DELETE restricted to ADMIN or Chief rank only
        const isSystemAdmin = req.user!.role === UserRole.ADMIN;
        const isChief = req.user!.rank?.name?.toLowerCase() === 'chief';
        if (!isSystemAdmin && !isChief) {
            res.status(403).json({ success: false, error: 'Only System Admin or Chief can delete personnel' });
            return;
        }

        // Hierarchical check — non-admins need rank permission
        if (!isSystemAdmin && existingUser.rank) {
            if (!canManageTargetUser(req.user!, existingUser.rank.level)) {
                res.status(403).json({ success: false, error: 'Cannot manage this personnel rank' });
                return;
            }
        }

        await db.user.update({
            where: { id: req.params.id },
            data: { isActive: false, deletedAt: new Date() }
        });

        // Invalidate the deactivated user's cache so the change is visible
        // immediately on all backend instances (R3 hardening, V7.2).
        invalidateUserCache(req.params.id);

        res.json({ success: true, message: 'Personnel deactivated' });
    } catch (error) {
        res.status(500).json({ success: false, error: 'Failed to deactivate personnel' });
    }
});

// Reset password
router.post('/:id/reset-password', authenticate, canManagePersonnelMiddleware, async (req: Request, res: Response) => {
    try {
        const db = getTenantPrisma(req.user!.companyId);
        const existingUser = await db.user.findFirst({
            where: {
                id: req.params.id
            },
            include: { rank: { select: { level: true } } }
        });

        if (!existingUser) {
            res.status(404).json({ success: false, error: 'User not found' });
            return;
        }

        // Hierarchical check
        if (req.user!.role !== UserRole.ADMIN && existingUser.rank) {
            if (!canManageTargetUser(req.user!, existingUser.rank.level)) {
                res.status(403).json({ success: false, error: 'Cannot manage this personnel rank' });
                return;
            }
        }

        const generatedPassword = generateSecurePassword(12);
        const passwordHash = await bcrypt.hash(generatedPassword, 10);

        await db.user.update({
            where: { id: req.params.id },
            data: { passwordHash }
        });

        // Send new password via email (non-blocking)
        sendPasswordEmail(
            existingUser.email,
            existingUser.username || existingUser.email,
            generatedPassword,
            existingUser.name
        ).catch((err) => {
            logger.error('Failed to send reset password email', { error: err });
        });

        res.json({
            success: true,
            data: {
                password: generatedPassword
            },
            message: 'Password has been reset and sent to the user\'s email.'
        });
    } catch (error) {
        res.status(500).json({ success: false, error: 'Failed to reset password' });
    }
});

// Resend confirmation email
router.post('/:id/resend-confirmation', authenticate, canManagePersonnelMiddleware, async (req: Request, res: Response) => {
    try {
        const db = getTenantPrisma(req.user!.companyId);
        const user = await db.user.findFirst({
            where: {
                id: req.params.id,
                role: UserRole.TECHNICIAN,
                companyId: req.user!.companyId
            },
            include: { rank: { select: { level: true } } }
        });

        if (!user) {
            res.status(404).json({ success: false, error: 'Personnel not found' });
            return;
        }

        // Hierarchical check
        if (req.user!.role !== UserRole.ADMIN && user.rank) {
            if (!canManageTargetUser(req.user!, user.rank.level)) {
                res.status(403).json({ success: false, error: 'Cannot manage this personnel rank' });
                return;
            }
        }

        // Only allow resend for PENDING users
        if (user.status !== UserStatus.PENDING) {
            res.status(400).json({ success: false, error: 'Can only resend confirmation for pending users' });
            return;
        }

        // Generate new verification token
        const verificationToken = crypto.randomBytes(32).toString('hex');
        const verificationExpires = new Date(Date.now() + 24 * 60 * 60 * 1000); // 24 hours

        await db.user.update({
            where: { id: user.id },
            data: {
                emailVerificationToken: verificationToken,
                emailVerificationExpires: verificationExpires
            }
        });

        // Send verification email (non-blocking)
        sendVerificationEmail(user.email, verificationToken, user.name).catch((err) => {
            logger.error('Failed to send verification email', { email: user.email, error: err });
        });

        res.json({
            success: true,
            message: 'Verification email resent successfully'
        });
    } catch (error) {
        logger.error('Error resending confirmation', { error });
        res.status(500).json({ success: false, error: 'Failed to resend confirmation email' });
    }
});

// Inline edit endpoint - quick field updates
router.patch('/:id/inline', authenticate, canManagePersonnelMiddleware,
    body('field').isIn(['name', 'email']),
    body('value').isString().trim(),
    async (req: Request, res: Response) => {
        try {
            const errors = validationResult(req);
            if (!errors.isEmpty()) {
                res.status(400).json({ success: false, error: 'Validation failed', details: errors.array() });
                return;
            }

            const db = getTenantPrisma(req.user!.companyId);
            const { id } = req.params;
            const { field, value } = req.body;

            const user = await db.user.findFirst({
                where: { id, role: UserRole.TECHNICIAN, companyId: req.user!.companyId }
            });

            if (!user) {
                res.status(404).json({ success: false, error: 'Personnel not found' });
                return;
            }

            // Check email uniqueness if editing email
            if (field === 'email') {
                const existing = await db.user.findFirst({
                    where: { email: value, companyId: req.user!.companyId, id: { not: id } }
                });
                if (existing) {
                    res.status(409).json({ success: false, error: 'Email already in use' });
                    return;
                }
            }

            const updated = await db.user.update({
                where: { id },
                data: { [field]: value },
                select: { id: true, name: true, email: true, updatedAt: true }
            });

            logger.info('Personnel inline updated', { userId: id, field, updater: req.user!.id });
            res.json({ success: true, data: updated });
        } catch (error) {
            logger.error('Inline edit error', { error });
            res.status(500).json({ success: false, error: 'Failed to update' });
        }
    }
);

// Bulk delete personnel
router.post('/bulk-delete', authenticate, canManagePersonnelMiddleware,
    body('ids').isArray({ min: 1 }),
    body('ids.*').isString(),
    async (req: Request, res: Response) => {
        try {
            const errors = validationResult(req);
            if (!errors.isEmpty()) {
                res.status(400).json({ success: false, error: 'Validation failed', details: errors.array() });
                return;
            }

            const db = getTenantPrisma(req.user!.companyId);
            const { ids } = req.body;

            // Bulk delete restricted to ADMIN or Chief rank only
            const isSysAdmin = req.user!.role === UserRole.ADMIN;
            const isChiefRank = req.user!.rank?.name?.toLowerCase() === 'chief';
            if (!isSysAdmin && !isChiefRank) {
                res.status(403).json({ success: false, error: 'Only System Admin or Chief can delete personnel' });
                return;
            }

            // Verify all users exist and belong to this company
            const users = await db.user.findMany({
                where: {
                    id: { in: ids },
                    companyId: req.user!.companyId,
                    deletedAt: null
                },
                select: { id: true, name: true }
            });

            // Filter out self — cannot delete yourself
            const selfIndex = users.findIndex(u => u.id === req.user!.id);
            if (selfIndex !== -1) {
                res.status(400).json({ success: false, error: 'Cannot delete your own account' });
                return;
            }

            if (users.length !== ids.length) {
                res.status(400).json({ success: false, error: 'Some personnel not found' });
                return;
            }

            // Soft delete all (deactivate)
            const result = await db.user.updateMany({
                where: { id: { in: ids } },
                data: { isActive: false, deletedAt: new Date() }
            });

            logger.info('Bulk delete personnel', {
                count: result.count,
                ids,
                deletedBy: req.user!.id
            });

            res.json({
                success: true,
                message: `${result.count} personnel deleted`,
                count: result.count
            });
        } catch (error) {
            logger.error('Bulk delete error', { error });
            res.status(500).json({ success: false, error: 'Failed to delete' });
        }
    }
);

// Restore soft-deleted personnel
router.post('/restore', authenticate, canManagePersonnelMiddleware,
    body('ids').isArray({ min: 1 }),
    body('ids.*').isString(),
    async (req: Request, res: Response) => {
        try {
            const errors = validationResult(req);
            if (!errors.isEmpty()) {
                res.status(400).json({ success: false, error: 'Validation failed' });
                return;
            }

            const db = getTenantPrisma(req.user!.companyId);
            const { ids } = req.body;

            const result = await db.user.updateMany({
                where: {
                    id: { in: ids },
                    companyId: req.user!.companyId,
                    role: UserRole.TECHNICIAN
                },
                data: { isActive: true, deletedAt: null }
            });

            logger.info('Personnel restored', { count: result.count, ids });
            res.json({ success: true, message: `${result.count} personnel restored` });
        } catch (error) {
            logger.error('Restore error', { error });
            res.status(500).json({ success: false, error: 'Failed to restore' });
        }
    }
);

export default router;
