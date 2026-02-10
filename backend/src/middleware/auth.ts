import { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import { config } from '../config';
import { prisma } from '../config/database';
import { UserRole } from '@prisma/client';

// Extend Express Request type to include user
declare global {
    namespace Express {
        interface Request {
            user?: {
                id: string;
                email: string;
                name: string;
                role: UserRole;
                rankId?: string | null;
                rank?: {
                    id: string;
                    name: string;
                    level: number;
                    canApprove: boolean;
                    department: string;
                    permissions: string[];
                } | null;
                companyId: string;
            };
        }
    }
}

interface JwtPayload {
    userId: string;
    email: string;
    role: UserRole;
}

// Authentication middleware
export const authenticate = async (
    req: Request,
    res: Response,
    next: NextFunction
): Promise<void> => {
    try {
        const authHeader = req.headers.authorization;

        if (!authHeader || !authHeader.startsWith('Bearer ')) {
            res.status(401).json({ success: false, error: 'No token provided' });
            return;
        }

        const token = authHeader.substring(7);

        const decoded = jwt.verify(token, config.jwtSecret) as JwtPayload;

        const user = await prisma.user.findUnique({
            where: { id: decoded.userId },
            select: {
                id: true,
                email: true,
                name: true,
                role: true,
                rankId: true,
                rank: {
                    select: {
                        id: true,
                        name: true,
                        level: true,
                        canApprove: true,
                        department: true,
                        permissions: true
                    }
                },
                companyId: true,
                isActive: true
            }
        });

        if (!user || !user.isActive) {
            res.status(401).json({ success: false, error: 'User not found or inactive' });
            return;
        }

        req.user = user;
        next();
    } catch (error) {
        if (error instanceof jwt.TokenExpiredError) {
            res.status(401).json({ success: false, error: 'Token expired' });
            return;
        }
        if (error instanceof jwt.JsonWebTokenError) {
            res.status(401).json({ success: false, error: 'Invalid token' });
            return;
        }
        res.status(500).json({ success: false, error: 'Authentication failed' });
    }
};

// Authorization middleware factory
export const authorize = (...allowedRoles: UserRole[]) => {
    return (req: Request, res: Response, next: NextFunction): void => {
        if (!req.user) {
            res.status(401).json({ success: false, error: 'Not authenticated' });
            return;
        }

        if (!allowedRoles.includes(req.user.role)) {
            res.status(403).json({ success: false, error: 'Insufficient permissions' });
            return;
        }

        next();
    };
};

// Check if user is admin
export const isAdmin = (req: Request): boolean => {
    return req.user?.role === UserRole.SYSTEM_ADMIN;
};

// Check if user has approval rights (dynamic rank canApprove or Admin)
export const canApprove = (req: Request): boolean => {
    if (!req.user) return false;
    if (req.user.role === UserRole.SYSTEM_ADMIN) return true;
    if (req.user.role === UserRole.PERSONNEL && req.user.rank?.canApprove) return true;
    return false;
};

// Permission-based authorization middleware
export const hasPermission = (...requiredPermissions: string[]) => {
    return (req: Request, res: Response, next: NextFunction): void => {
        if (!req.user) {
            res.status(401).json({ success: false, error: 'Not authenticated' });
            return;
        }

        // SYSTEM_ADMIN has all permissions
        if (req.user.role === UserRole.SYSTEM_ADMIN) {
            next();
            return;
        }

        // Check if user's rank has any of the required permissions
        const userPermissions = req.user.rank?.permissions || [];
        const hasAny = requiredPermissions.some(p => userPermissions.includes(p));

        if (!hasAny) {
            res.status(403).json({ success: false, error: 'Insufficient permissions' });
            return;
        }

        next();
    };
};

// Check facility access middleware
export const checkFacilityAccess = async (
    req: Request,
    res: Response,
    next: NextFunction
): Promise<void> => {
    try {
        if (!req.user) {
            res.status(401).json({ success: false, error: 'Not authenticated' });
            return;
        }

        const facilityId = req.params.facilityId || req.body.facilityId;

        if (!facilityId) {
            next();
            return;
        }

        // Admin has access to all facilities
        if (req.user.role === UserRole.SYSTEM_ADMIN) {
            const facility = await prisma.facility.findFirst({
                where: {
                    id: facilityId,
                    companyId: req.user.companyId
                }
            });

            if (!facility) {
                res.status(403).json({ success: false, error: 'Facility not in your company' });
                return;
            }

            next();
            return;
        }

        // Personnel need explicit facility assignment
        const access = await prisma.facilityAssignment.findUnique({
            where: {
                userId_facilityId: {
                    userId: req.user.id,
                    facilityId: facilityId
                }
            }
        });

        if (!access) {
            res.status(403).json({ success: false, error: 'No access to this facility' });
            return;
        }

        next();
    } catch (error) {
        res.status(500).json({ success: false, error: 'Access check failed' });
    }
};

// Check part access middleware
export const checkPartAccess = async (
    req: Request,
    res: Response,
    next: NextFunction
): Promise<void> => {
    try {
        if (!req.user) {
            res.status(401).json({ success: false, error: 'Not authenticated' });
            return;
        }

        const partId = req.params.partId || req.body.partId;

        if (!partId) {
            next();
            return;
        }

        // Admin has access to all parts
        if (req.user.role === UserRole.SYSTEM_ADMIN) {
            next();
            return;
        }

        // Personnel need explicit part assignment
        const access = await prisma.partAssignment.findUnique({
            where: {
                userId_partId: {
                    userId: req.user.id,
                    partId: partId
                }
            }
        });

        if (!access) {
            res.status(403).json({ success: false, error: 'No access to this part' });
            return;
        }

        next();
    } catch (error) {
        res.status(500).json({ success: false, error: 'Access check failed' });
    }
};
