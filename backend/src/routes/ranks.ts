import { Router, Request, Response } from 'express';
import { validationResult } from 'express-validator';
import { getTenantPrisma } from '../config/tenantPrisma';
import { authenticate, authorize, validateRankCreate, validateRankUpdate } from '../middleware';
import { UserRole } from '@prisma/client';
import { validateRankLevelCascade, validatePermissionCascade } from '../utils/permissionCascade';

const router = Router();

// Middleware: SYSTEM_ADMIN or rank with canCreateRanks
const canManageRanksMiddleware = (req: any, res: any, next: any): void => {
    if (!req.user) { res.status(401).json({ success: false, error: 'Not authenticated' }); return; }
    if (req.user.role === UserRole.SYSTEM_ADMIN) { next(); return; }
    if (req.user.role === UserRole.PERSONNEL && req.user.rank?.canCreateRanks) { next(); return; }
    res.status(403).json({ success: false, error: 'Insufficient permissions' });
};

// List ranks (company-scoped)
router.get('/', authenticate, async (req: Request, res: Response) => {
    try {
        const db = getTenantPrisma(req.user!.companyId);
        const ranks = await db.rank.findMany({
            where: {},
            include: {
                _count: { select: { users: true } }
            },
            orderBy: { level: 'asc' }
        });
        res.json({ success: true, data: ranks });
    } catch (error) {
        res.status(500).json({ success: false, error: 'Failed to fetch ranks' });
    }
});

// Create rank (admin or personnel with canCreateRanks)
router.post('/', authenticate, canManageRanksMiddleware, validateRankCreate,
    async (req: Request, res: Response) => {
        try {
            const errors = validationResult(req);
            if (!errors.isEmpty()) {
                res.status(400).json({ success: false, error: 'Validation failed', details: errors.array() });
                return;
            }
            const db = getTenantPrisma(req.user!.companyId);
            const { name, level, canApprove, permissions, department } = req.body;

            // Non-admin: validate cascade rules
            if (req.user!.role !== UserRole.SYSTEM_ADMIN && req.user!.rank) {
                // New rank level must be below the creator's level
                if (!validateRankLevelCascade(req.user!.rank.level, req.user!.rank.maxManageableLevel, level || 0)) {
                    res.status(403).json({ success: false, error: 'Cannot create a rank at or above your level' });
                    return;
                }
                // Cannot grant permissions the creator doesn't have
                if (permissions && permissions.length > 0) {
                    const cascade = validatePermissionCascade(req.user!.rank.permissions, permissions, req.user!.role);
                    if (!cascade.valid) {
                        res.status(403).json({
                            success: false,
                            error: `Cannot assign permissions you don't have: ${cascade.invalidPermissions.join(', ')}`
                        });
                        return;
                    }
                }
                // Non-admin cannot grant canApprove
                if (canApprove === true) {
                    res.status(403).json({ success: false, error: 'Only SYSTEM_ADMIN can grant approval rights' });
                    return;
                }
            }

            const rank = await db.rank.create({
                data: {
                    name,
                    level: level || 0,
                    canApprove: canApprove || false,
                    department: department || undefined,
                    permissions: permissions || [],
                    companyId: req.user!.companyId
                }
            });
            res.status(201).json({ success: true, data: rank });
        } catch (error: any) {
            if (error.code === 'P2002') {
                res.status(400).json({ success: false, error: 'Rank name already exists' });
                return;
            }
            res.status(500).json({ success: false, error: 'Failed to create rank' });
        }
    }
);

// Update rank (admin or personnel with canCreateRanks)
router.put('/:id', authenticate, canManageRanksMiddleware, validateRankUpdate,
    async (req: Request, res: Response) => {
        try {
            const errors = validationResult(req);
            if (!errors.isEmpty()) {
                res.status(400).json({ success: false, error: 'Validation failed', details: errors.array() });
                return;
            }

            const db = getTenantPrisma(req.user!.companyId);
            const existing = await db.rank.findFirst({
                where: { id: req.params.id }
            });
            if (!existing) {
                res.status(404).json({ success: false, error: 'Rank not found' });
                return;
            }

            const { name, level, canApprove, permissions } = req.body;

            // Non-admin: validate cascade rules on the target rank
            if (req.user!.role !== UserRole.SYSTEM_ADMIN && req.user!.rank) {
                // Can only update ranks below their level
                if (!validateRankLevelCascade(req.user!.rank.level, req.user!.rank.maxManageableLevel, existing.level)) {
                    res.status(403).json({ success: false, error: 'Cannot modify a rank at or above your level' });
                    return;
                }
                if (level !== undefined && !validateRankLevelCascade(req.user!.rank.level, req.user!.rank.maxManageableLevel, level)) {
                    res.status(403).json({ success: false, error: 'Cannot set rank level at or above your level' });
                    return;
                }
                if (permissions && permissions.length > 0) {
                    const cascade = validatePermissionCascade(req.user!.rank.permissions, permissions, req.user!.role);
                    if (!cascade.valid) {
                        res.status(403).json({
                            success: false,
                            error: `Cannot assign permissions you don't have: ${cascade.invalidPermissions.join(', ')}`
                        });
                        return;
                    }
                }
                if (canApprove === true) {
                    res.status(403).json({ success: false, error: 'Only SYSTEM_ADMIN can grant approval rights' });
                    return;
                }
            }

            const rank = await db.rank.update({
                where: { id: req.params.id },
                data: {
                    ...(name !== undefined && { name }),
                    ...(level !== undefined && { level }),
                    ...(canApprove !== undefined && { canApprove }),
                    ...(permissions !== undefined && { permissions }),
                }
            });
            res.json({ success: true, data: rank });
        } catch (error: any) {
            if (error.code === 'P2002') {
                res.status(400).json({ success: false, error: 'Rank name already exists' });
                return;
            }
            res.status(500).json({ success: false, error: 'Failed to update rank' });
        }
    }
);

// Delete rank (admin only — personnel cannot delete ranks)
router.delete('/:id', authenticate, authorize(UserRole.SYSTEM_ADMIN),
    async (req: Request, res: Response) => {
        try {
            const db = getTenantPrisma(req.user!.companyId);
            const existing = await db.rank.findFirst({
                where: { id: req.params.id },
                include: { _count: { select: { users: true } } }
            });
            if (!existing) {
                res.status(404).json({ success: false, error: 'Rank not found' });
                return;
            }
            if (existing._count.users > 0) {
                res.status(400).json({ success: false, error: 'Cannot delete: rank is assigned to users' });
                return;
            }
            await db.rank.delete({ where: { id: req.params.id } });
            res.json({ success: true, message: 'Rank deleted' });
        } catch (error) {
            res.status(500).json({ success: false, error: 'Failed to delete rank' });
        }
    }
);

export default router;
