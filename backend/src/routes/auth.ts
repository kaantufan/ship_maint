import { Router, Request, Response } from 'express';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { body, validationResult } from 'express-validator';
import { prisma } from '../config/database';
import { config } from '../config';
import { authenticate } from '../middleware';

const router = Router();

// Login
router.post('/login',
    body('email').isEmail().normalizeEmail(),
    body('password').isLength({ min: 6 }),
    async (req: Request, res: Response) => {
        try {
            const errors = validationResult(req);
            if (!errors.isEmpty()) {
                res.status(400).json({ success: false, error: 'Invalid input', details: errors.array() });
                return;
            }

            const { email, password } = req.body;

            // If tenant is resolved from subdomain, scope login to that company
            let user;
            if (req.tenantId) {
                user = await prisma.user.findUnique({
                    where: {
                        email_companyId: { email, companyId: req.tenantId }
                    },
                    include: {
                        company: {
                            select: { id: true, name: true, isActive: true }
                        },
                        rank: {
                            select: { id: true, name: true, level: true, canApprove: true }
                        }
                    }
                });
            } else {
                // No tenant context (dev mode / direct access) — find first match
                user = await prisma.user.findFirst({
                    where: { email },
                    include: {
                        company: {
                            select: { id: true, name: true, isActive: true }
                        },
                        rank: {
                            select: { id: true, name: true, level: true, canApprove: true }
                        }
                    }
                });
            }

            if (!user || !user.isActive) {
                res.status(401).json({ success: false, error: 'Invalid credentials' });
                return;
            }

            if (!user.company.isActive) {
                res.status(401).json({ success: false, error: 'Company account is inactive' });
                return;
            }

            const isPasswordValid = await bcrypt.compare(password, user.passwordHash);
            if (!isPasswordValid) {
                res.status(401).json({ success: false, error: 'Invalid credentials' });
                return;
            }

            const token = jwt.sign(
                { userId: user.id, email: user.email, role: user.role },
                config.jwtSecret,
                { expiresIn: config.jwtExpiresIn as any }
            );

            res.json({
                success: true,
                data: {
                    token,
                    user: {
                        id: user.id,
                        email: user.email,
                        name: user.name,
                        role: user.role,
                        rankId: user.rankId,
                        rank: user.rank,
                        companyId: user.companyId,
                        companyName: user.company.name
                    }
                }
            });
        } catch (error) {
            console.error('Login error:', error);
            res.status(500).json({ success: false, error: 'Login failed' });
        }
    }
);

// Get current user
router.get('/me', authenticate, async (req: Request, res: Response) => {
    try {
        const user = await prisma.user.findUnique({
            where: { id: req.user!.id },
            select: {
                id: true,
                email: true,
                name: true,
                role: true,
                rankId: true,
                rank: { select: { id: true, name: true, level: true, canApprove: true } },
                companyId: true,
                company: {
                    select: { name: true }
                },
                facilityAssignments: {
                    include: {
                        facility: {
                            select: { id: true, name: true, identifier: true }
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
            }
        });

        res.json({ success: true, data: user });
    } catch (error) {
        res.status(500).json({ success: false, error: 'Failed to get user info' });
    }
});

// Change password
router.post('/change-password',
    authenticate,
    body('currentPassword').isLength({ min: 6 }),
    body('newPassword').isLength({ min: 6 }),
    async (req: Request, res: Response) => {
        try {
            const errors = validationResult(req);
            if (!errors.isEmpty()) {
                res.status(400).json({ success: false, error: 'Invalid input' });
                return;
            }

            const { currentPassword, newPassword } = req.body;

            const user = await prisma.user.findUnique({
                where: { id: req.user!.id }
            });

            if (!user) {
                res.status(404).json({ success: false, error: 'User not found' });
                return;
            }

            const isPasswordValid = await bcrypt.compare(currentPassword, user.passwordHash);
            if (!isPasswordValid) {
                res.status(401).json({ success: false, error: 'Current password is incorrect' });
                return;
            }

            const newPasswordHash = await bcrypt.hash(newPassword, 10);

            await prisma.user.update({
                where: { id: user.id },
                data: { passwordHash: newPasswordHash }
            });

            res.json({ success: true, message: 'Password changed successfully' });
        } catch (error) {
            res.status(500).json({ success: false, error: 'Failed to change password' });
        }
    }
);

export default router;
