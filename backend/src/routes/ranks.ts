import { Router, Request, Response } from 'express';
import { validationResult } from 'express-validator';
import { prisma } from '../config/database';
import { authenticate, authorize, validateRankCreate } from '../middleware';
import { UserRole } from '@prisma/client';

const router = Router();

// List ranks (company-scoped)
router.get('/', authenticate, async (req: Request, res: Response) => {
    try {
        const ranks = await prisma.rank.findMany({
            where: { companyId: req.user!.companyId },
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
            const { name, level, canApprove } = req.body;
            const rank = await prisma.rank.create({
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
router.put('/:id', authenticate, authorize(UserRole.SYSTEM_ADMIN),
    async (req: Request, res: Response) => {
        try {
            const existing = await prisma.rank.findFirst({
                where: { id: req.params.id, companyId: req.user!.companyId }
            });
            if (!existing) {
                res.status(404).json({ success: false, error: 'Rank not found' });
                return;
            }
            const { name, level, canApprove } = req.body;
            const rank = await prisma.rank.update({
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
            const existing = await prisma.rank.findFirst({
                where: { id: req.params.id, companyId: req.user!.companyId },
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
            await prisma.rank.delete({ where: { id: req.params.id } });
            res.json({ success: true, message: 'Rank deleted' });
        } catch (error) {
            res.status(500).json({ success: false, error: 'Failed to delete rank' });
        }
    }
);

export default router;
