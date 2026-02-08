import { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import { config } from '../config';
import { prisma } from '../config/database';
import { UserRole, PersonnelRank } from '@prisma/client';

// Extend Express Request type to include user
declare global {
    namespace Express {
        interface Request {
            user?: {
                id: string;
                email: string;
                name: string;
                role: UserRole;
                rank?: PersonnelRank | null;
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
                rank: true,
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

// Check if user has approval rights (Chief Engineer or Admin)
export const canApprove = (req: Request): boolean => {
    if (!req.user) return false;
    if (req.user.role === UserRole.SYSTEM_ADMIN) return true;
    if (req.user.role === UserRole.PERSONNEL && req.user.rank === PersonnelRank.CHIEF_ENGINEER) return true;
    return false;
};

// Check vessel access middleware
export const checkVesselAccess = async (
    req: Request,
    res: Response,
    next: NextFunction
): Promise<void> => {
    try {
        if (!req.user) {
            res.status(401).json({ success: false, error: 'Not authenticated' });
            return;
        }

        const vesselId = req.params.vesselId || req.body.vesselId;

        if (!vesselId) {
            next();
            return;
        }

        // Admin has access to all vessels
        if (req.user.role === UserRole.SYSTEM_ADMIN) {
            const vessel = await prisma.vessel.findFirst({
                where: {
                    id: vesselId,
                    companyId: req.user.companyId
                }
            });

            if (!vessel) {
                res.status(403).json({ success: false, error: 'Vessel not in your company' });
                return;
            }

            next();
            return;
        }

        // Personnel need explicit vessel assignment
        const access = await prisma.vesselAssignment.findUnique({
            where: {
                userId_vesselId: {
                    userId: req.user.id,
                    vesselId: vesselId
                }
            }
        });

        if (!access) {
            res.status(403).json({ success: false, error: 'No access to this vessel' });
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
