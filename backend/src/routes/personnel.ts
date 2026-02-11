import { Router, Request, Response } from 'express';
import bcrypt from 'bcryptjs';
import { validationResult, body } from 'express-validator';
import { prisma } from '../config/database';
import { authenticate, authorize } from '../middleware';
import { UserRole } from '@prisma/client';
import { generateSecurePassword } from '../utils/password';

const router = Router();

// List all personnel in company
router.get('/', authenticate, authorize(UserRole.SYSTEM_ADMIN), async (req: Request, res: Response) => {
    try {
        const users = await prisma.user.findMany({
            where: {
                companyId: req.user!.companyId,
                role: UserRole.PERSONNEL
            },
            select: {
                id: true,
                email: true,
                name: true,
                role: true,
                rankId: true,
                rank: { select: { id: true, name: true, level: true, canApprove: true } },
                isActive: true,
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
        console.error('Error fetching personnel:', error);
        res.status(500).json({ success: false, error: 'Failed to fetch personnel' });
    }
});

// Get single personnel detail
router.get('/:id', authenticate, authorize(UserRole.SYSTEM_ADMIN), async (req: Request, res: Response) => {
    try {
        const user = await prisma.user.findFirst({
            where: {
                id: req.params.id,
                companyId: req.user!.companyId,
                role: UserRole.PERSONNEL
            },
            select: {
                id: true,
                email: true,
                name: true,
                role: true,
                rankId: true,
                rank: { select: { id: true, name: true, level: true, canApprove: true } },
                isActive: true,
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
            res.status(404).json({ success: false, error: 'Personnel not found' });
            return;
        }

        res.json({ success: true, data: user });
    } catch (error) {
        res.status(500).json({ success: false, error: 'Failed to fetch personnel' });
    }
});

// Create new personnel
router.post('/',
    authenticate,
    authorize(UserRole.SYSTEM_ADMIN),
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

            const { name, email, rankId, facilityIds = [], partIds = [] } = req.body;

            // Check email uniqueness within company
            const existing = await prisma.user.findUnique({
                where: { email_companyId: { email, companyId: req.user!.companyId } }
            });
            if (existing) {
                res.status(409).json({ success: false, error: 'Email already in use' });
                return;
            }

            // Verify rank belongs to company
            if (rankId) {
                const rank = await prisma.rank.findFirst({
                    where: { id: rankId, companyId: req.user!.companyId }
                });
                if (!rank) {
                    res.status(400).json({ success: false, error: 'Invalid rank' });
                    return;
                }
            }

            // Verify facilities belong to company
            if (facilityIds.length > 0) {
                const facilityCount = await prisma.facility.count({
                    where: { id: { in: facilityIds }, companyId: req.user!.companyId }
                });
                if (facilityCount !== facilityIds.length) {
                    res.status(400).json({ success: false, error: 'Invalid facility assignments' });
                    return;
                }
            }

            // Verify parts belong to company
            if (partIds.length > 0) {
                const partCount = await prisma.part.count({
                    where: {
                        id: { in: partIds },
                        system: { facility: { companyId: req.user!.companyId } }
                    }
                });
                if (partCount !== partIds.length) {
                    res.status(400).json({ success: false, error: 'Invalid part assignments' });
                    return;
                }
            }

            const generatedPassword = generateSecurePassword(12);
            const passwordHash = await bcrypt.hash(generatedPassword, 10);

            const user = await prisma.$transaction(async (tx) => {
                const newUser = await tx.user.create({
                    data: {
                        name,
                        email,
                        passwordHash,
                        role: UserRole.PERSONNEL,
                        rankId: rankId || null,
                        companyId: req.user!.companyId
                    }
                });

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

            res.status(201).json({
                success: true,
                data: {
                    id: user.id,
                    name: user.name,
                    email: user.email,
                    rankId: user.rankId,
                    generatedPassword
                }
            });
        } catch (error) {
            console.error('Error creating personnel:', error);
            res.status(500).json({ success: false, error: 'Failed to create personnel' });
        }
    }
);

// Update personnel
router.put('/:id',
    authenticate,
    authorize(UserRole.SYSTEM_ADMIN),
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

            const existingUser = await prisma.user.findFirst({
                where: {
                    id: req.params.id,
                    companyId: req.user!.companyId,
                    role: UserRole.PERSONNEL
                }
            });

            if (!existingUser) {
                res.status(404).json({ success: false, error: 'Personnel not found' });
                return;
            }

            const { name, rankId, facilityIds, partIds, isActive } = req.body;

            await prisma.$transaction(async (tx) => {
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

            const updatedUser = await prisma.user.findUnique({
                where: { id: req.params.id },
                select: {
                    id: true,
                    name: true,
                    email: true,
                    rankId: true,
                    rank: { select: { id: true, name: true, level: true, canApprove: true } },
                    isActive: true,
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
            console.error('Error updating personnel:', error);
            res.status(500).json({ success: false, error: 'Failed to update personnel' });
        }
    }
);

// Deactivate personnel (soft delete)
router.delete('/:id', authenticate, authorize(UserRole.SYSTEM_ADMIN), async (req: Request, res: Response) => {
    try {
        const existingUser = await prisma.user.findFirst({
            where: {
                id: req.params.id,
                companyId: req.user!.companyId,
                role: UserRole.PERSONNEL
            }
        });

        if (!existingUser) {
            res.status(404).json({ success: false, error: 'Personnel not found' });
            return;
        }

        await prisma.user.update({
            where: { id: req.params.id },
            data: { isActive: false }
        });

        res.json({ success: true, message: 'Personnel deactivated' });
    } catch (error) {
        res.status(500).json({ success: false, error: 'Failed to deactivate personnel' });
    }
});

// Reset password
router.post('/:id/reset-password', authenticate, authorize(UserRole.SYSTEM_ADMIN), async (req: Request, res: Response) => {
    try {
        const existingUser = await prisma.user.findFirst({
            where: {
                id: req.params.id,
                companyId: req.user!.companyId
            }
        });

        if (!existingUser) {
            res.status(404).json({ success: false, error: 'User not found' });
            return;
        }

        const generatedPassword = generateSecurePassword(12);
        const passwordHash = await bcrypt.hash(generatedPassword, 10);

        await prisma.user.update({
            where: { id: req.params.id },
            data: { passwordHash }
        });

        res.json({
            success: true,
            data: { generatedPassword }
        });
    } catch (error) {
        res.status(500).json({ success: false, error: 'Failed to reset password' });
    }
});

export default router;
