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
                rank: true,
                isActive: true,
                createdAt: true,
                vesselAssignments: {
                    include: {
                        vessel: {
                            select: { id: true, name: true }
                        }
                    }
                },
                partAssignments: {
                    include: {
                        part: {
                            select: { id: true, name: true }
                        }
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
                rank: true,
                isActive: true,
                createdAt: true,
                vesselAssignments: {
                    include: {
                        vessel: {
                            select: { id: true, name: true, imoNumber: true }
                        }
                    }
                },
                partAssignments: {
                    include: {
                        part: {
                            select: { id: true, name: true }
                        }
                    }
                },
                maintenanceRecords: {
                    take: 10,
                    orderBy: { createdAt: 'desc' },
                    include: {
                        part: {
                            select: { id: true, name: true }
                        }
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
    body('rank').isIn(['CHIEF_ENGINEER', 'SECOND_ENGINEER', 'THIRD_ENGINEER', 'ETO', 'JUNIOR_ENGINEER']),
    body('vesselIds').optional().isArray(),
    body('partIds').optional().isArray(),
    async (req: Request, res: Response) => {
        try {
            const errors = validationResult(req);
            if (!errors.isEmpty()) {
                res.status(400).json({ success: false, error: 'Validation failed', details: errors.array() });
                return;
            }

            const { name, email, rank, vesselIds = [], partIds = [] } = req.body;

            // Check email uniqueness
            const existing = await prisma.user.findUnique({ where: { email } });
            if (existing) {
                res.status(409).json({ success: false, error: 'Email already in use' });
                return;
            }

            // Verify vessels belong to company
            if (vesselIds.length > 0) {
                const vesselCount = await prisma.vessel.count({
                    where: { id: { in: vesselIds }, companyId: req.user!.companyId }
                });
                if (vesselCount !== vesselIds.length) {
                    res.status(400).json({ success: false, error: 'Invalid vessel assignments' });
                    return;
                }
            }

            // Verify parts belong to company
            if (partIds.length > 0) {
                const partCount = await prisma.part.count({
                    where: {
                        id: { in: partIds },
                        machine: { system: { vessel: { companyId: req.user!.companyId } } }
                    }
                });
                if (partCount !== partIds.length) {
                    res.status(400).json({ success: false, error: 'Invalid part assignments' });
                    return;
                }
            }

            // Generate password
            const generatedPassword = generateSecurePassword(12);
            const passwordHash = await bcrypt.hash(generatedPassword, 10);

            // Create user with assignments in transaction
            const user = await prisma.$transaction(async (tx) => {
                const newUser = await tx.user.create({
                    data: {
                        name,
                        email,
                        passwordHash,
                        role: UserRole.PERSONNEL,
                        rank,
                        companyId: req.user!.companyId
                    }
                });

                // Create vessel assignments
                if (vesselIds.length > 0) {
                    await tx.vesselAssignment.createMany({
                        data: vesselIds.map((vesselId: string) => ({
                            userId: newUser.id,
                            vesselId
                        }))
                    });
                }

                // Create part assignments
                if (partIds.length > 0) {
                    await tx.partAssignment.createMany({
                        data: partIds.map((partId: string) => ({
                            userId: newUser.id,
                            partId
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
                    rank: user.rank,
                    generatedPassword // One-time display only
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
    body('rank').optional().isIn(['CHIEF_ENGINEER', 'SECOND_ENGINEER', 'THIRD_ENGINEER', 'ETO', 'JUNIOR_ENGINEER']),
    body('vesselIds').optional().isArray(),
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

            const { name, rank, vesselIds, partIds, isActive } = req.body;

            await prisma.$transaction(async (tx) => {
                // Update user fields
                const updateData: any = {};
                if (name !== undefined) updateData.name = name;
                if (rank !== undefined) updateData.rank = rank;
                if (isActive !== undefined) updateData.isActive = isActive;

                await tx.user.update({
                    where: { id: req.params.id },
                    data: updateData
                });

                // Update vessel assignments if provided
                if (vesselIds !== undefined) {
                    await tx.vesselAssignment.deleteMany({ where: { userId: req.params.id } });
                    if (vesselIds.length > 0) {
                        await tx.vesselAssignment.createMany({
                            data: vesselIds.map((vesselId: string) => ({
                                userId: req.params.id,
                                vesselId
                            }))
                        });
                    }
                }

                // Update part assignments if provided
                if (partIds !== undefined) {
                    await tx.partAssignment.deleteMany({ where: { userId: req.params.id } });
                    if (partIds.length > 0) {
                        await tx.partAssignment.createMany({
                            data: partIds.map((partId: string) => ({
                                userId: req.params.id,
                                partId
                            }))
                        });
                    }
                }
            });

            // Fetch updated user
            const updatedUser = await prisma.user.findUnique({
                where: { id: req.params.id },
                select: {
                    id: true,
                    name: true,
                    email: true,
                    rank: true,
                    isActive: true,
                    vesselAssignments: {
                        include: { vessel: { select: { id: true, name: true } } }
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

// Deactivate/delete personnel (soft delete)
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
