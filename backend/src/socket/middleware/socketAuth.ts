import jwt from 'jsonwebtoken';
import { config } from '../../config';
import { prisma } from '../../config/database';
import { UserRole } from '@prisma/client';
import { assertWorkOrderAccess } from '../../middleware/facilityAccess';

interface JwtPayload {
    userId: string;
    email: string;
    role: UserRole;
    companyId: string;
    type?: 'user' | 'admin' | 'impersonation';
    godAdminId?: string;
    isGodSession?: boolean;
}

export interface SocketAuthData {
    userId: string;
    email: string;
    name: string;
    role: UserRole;
    companyId: string;
    rankId?: string | null;
    isGodSession?: boolean;
    godAdminId?: string;
}

// Verify JWT token from socket handshake
export const verifySocketToken = async (token: string): Promise<SocketAuthData | null> => {
    try {
        const decoded = jwt.verify(token, config.jwtSecret) as JwtPayload;

        // Reject admin tokens
        if (decoded.type === 'admin') {
            return null;
        }

        // Fetch user from database
        const user = await prisma.user.findUnique({
            where: { id: decoded.userId },
            select: {
                id: true,
                email: true,
                name: true,
                role: true,
                rankId: true,
                companyId: true,
                isActive: true
            }
        });

        if (!user || !user.isActive) {
            return null;
        }

        // Verify token company matches user company
        if (user.companyId !== decoded.companyId) {
            return null;
        }

        return {
            userId: user.id,
            email: user.email,
            name: user.name,
            role: user.role,
            companyId: user.companyId,
            rankId: user.rankId,
            isGodSession: decoded.type === 'impersonation' && decoded.isGodSession,
            godAdminId: decoded.godAdminId
        };
    } catch {
        return null;
    }
};

// Check if user has permission to view work order comments
export const canViewComments = (_user: SocketAuthData): boolean => {
    // All authenticated users can view comments except REQUESTER (who can also view)
    return true;
};

// Check if user can post comments
export const canPostComment = (user: SocketAuthData): boolean => {
    // VIEWER and REQUESTER cannot post comments
    return user.role !== UserRole.VIEWER && user.role !== UserRole.REQUESTER;
};

/** Tenant + facility authorization for work-order realtime rooms. */
export const canAccessWorkOrderRoom = async (
    user: SocketAuthData,
    workOrderId: string
): Promise<boolean> => assertWorkOrderAccess(
    { id: user.userId, role: user.role, companyId: user.companyId },
    workOrderId
);

// Check if user can delete a comment
export const canDeleteComment = (user: SocketAuthData, commentUserId: string): boolean => {
    // Users can only delete their own comments
    // Admins can delete any comment in their company
    if (user.role === UserRole.SUPER_ADMIN || user.role === UserRole.ADMIN) {
        return true;
    }
    return user.userId === commentUserId;
};
