import { Router, Request, Response } from 'express';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { body, validationResult } from 'express-validator';
import { prisma } from '../config/database';
import { config } from '../config';
import { authenticate } from '../middleware';

const router = Router();

// Login (tenant-scoped)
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
                            select: { id: true, name: true, isActive: true, logoUrl: true }
                        },
                        rank: {
                            select: { id: true, name: true, level: true, canApprove: true }
                        }
                    }
                });
            } else {
                // No tenant context (dev mode / direct access)
                // In dev mode, find first match — but ONLY in development
                if (config.nodeEnv === 'development') {
                    user = await prisma.user.findFirst({
                        where: { email },
                        include: {
                            company: {
                                select: { id: true, name: true, isActive: true, logoUrl: true }
                            },
                            rank: {
                                select: { id: true, name: true, level: true, canApprove: true }
                            }
                        }
                    });
                } else {
                    // In production, tenant context is required
                    res.status(400).json({ success: false, error: 'Tenant context required for login' });
                    return;
                }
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

            // Include companyId and type in JWT token
            const token = jwt.sign(
                { 
                    userId: user.id, 
                    email: user.email, 
                    role: user.role,
                    companyId: user.companyId,
                    type: 'user'
                },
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

// Platform Admin Login — only allowed from admin subdomain
router.post('/admin/login',
    body('email').isEmail().normalizeEmail(),
    body('password').isLength({ min: 6 }),
    async (req: Request, res: Response) => {
        try {
            const errors = validationResult(req);
            if (!errors.isEmpty()) {
                res.status(400).json({ success: false, error: 'Invalid input', details: errors.array() });
                return;
            }

            // In production, only allow admin login from admin subdomain
            if (config.nodeEnv === 'production' && !req.isAdminDomain) {
                res.status(403).json({ success: false, error: 'Admin login only allowed from admin domain' });
                return;
            }

            const { email, password } = req.body;

            const adminUser = await prisma.adminUser.findUnique({
                where: { email }
            });

            if (!adminUser || !adminUser.isActive) {
                res.status(401).json({ success: false, error: 'Invalid credentials' });
                return;
            }

            const isPasswordValid = await bcrypt.compare(password, adminUser.passwordHash);
            if (!isPasswordValid) {
                res.status(401).json({ success: false, error: 'Invalid credentials' });
                return;
            }

            // Update last login
            await prisma.adminUser.update({
                where: { id: adminUser.id },
                data: { lastLoginAt: new Date() }
            });

            const token = jwt.sign(
                { 
                    adminId: adminUser.id, 
                    email: adminUser.email, 
                    role: adminUser.role,
                    type: 'admin'
                },
                config.jwtSecret,
                { expiresIn: '12h' }
            );

            // Audit log
            await prisma.adminAuditLog.create({
                data: {
                    adminUserId: adminUser.id,
                    action: 'ADMIN_LOGIN',
                    description: `Platform admin logged in: ${adminUser.email}`,
                    ipAddress: req.ip || req.socket.remoteAddress || 'unknown'
                }
            });

            res.json({
                success: true,
                data: {
                    token,
                    user: {
                        id: adminUser.id,
                        email: adminUser.email,
                        name: adminUser.name,
                        role: adminUser.role,
                        type: 'admin'
                    }
                }
            });
        } catch (error) {
            console.error('Admin login error:', error);
            res.status(500).json({ success: false, error: 'Admin login failed' });
        }
    }
);

// Tenant branding (public — resolves from subdomain)
router.get('/branding', async (req: Request, res: Response) => {
    try {
        if (!req.tenantId) {
            res.json({ success: true, data: null });
            return;
        }

        const company = await prisma.company.findUnique({
            where: { id: req.tenantId },
            select: {
                name: true,
                logoUrl: true,
                subdomain: true
            }
        });

        res.json({ success: true, data: company });
    } catch (error) {
        res.status(500).json({ success: false, error: 'Failed to get branding' });
    }
});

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
