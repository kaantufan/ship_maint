import { Router, Request, Response } from 'express';
import { validationResult } from 'express-validator';
import { getTenantPrisma } from '../config/tenantPrisma';
import { authenticate, authorize, validateRankCreate, validateRankUpdate } from '../middleware';
import { UserRole } from '@prisma/client';

const router = Router();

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

// Create rank (admin only)
router.post('/', authenticate, authorize(UserRole.SYSTEM_ADMIN), validateRankCreate,
    async (req: Request, res: Response) => {
        try {
            const errors = validationResult(req);
            if (!errors.isEmpty()) {
                res.status(400).json({ success: false, error: 'Validation failed', details: errors.array() });
                return;
            }
            const db = getTenantPrisma(req.user!.companyId);
            const { name, level, canApprove } = req.body;
            const rank = await db.rank.create({
                data: {
                    name,
                    level: level || 0,
                    canApprove: canApprove || false,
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

// Update rank (admin only)
router.put('/:id', authenticate, authorize(UserRole.SYSTEM_ADMIN), validateRankUpdate,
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
            const { name, level, canApprove } = req.body;
            const rank = await db.rank.update({
                where: { id: req.params.id },
                data: { name, level, canApprove }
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

// Delete rank (admin only)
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
