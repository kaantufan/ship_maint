// A-04: Tenant-scoped Prisma migration. Önceki versiyon global `prisma` kullanıyordu
// → manuel companyId filter'ı unutan her geliştirici cross-tenant leak açabiliyordu.
// Şimdi `getTenantPrisma(companyId)` ile auto-scoped Prisma extension kullanılıyor.

import { getTenantPrisma } from '../config/tenantPrisma';
import logger from '../config/logger';
import { NotFoundError, ForbiddenError } from '../utils/errors';

export interface CreateCommentInput {
    companyId: string;
    workOrderId: string;
    userId: string;
    userNameSnapshot?: string;
    content: string;
    attachments?: Array<{ url: string; type: string; name: string }>;
}

export interface CommentWithUser {
    id: string;
    companyId: string;
    workOrderId: string;
    userId: string;
    content: string;
    attachments: any;
    createdAt: Date;
    updatedAt: Date;
    user: {
        id: string;
        name: string;
        email: string;
    };
}

/** Create a new comment on a work order. */
export const createComment = async (input: CreateCommentInput): Promise<CommentWithUser> => {
    const { companyId, workOrderId, userId, content, attachments } = input;
    const db = getTenantPrisma(companyId);

    // Verify work order exists (tenant-scoped automatically by extension)
    const workOrder = await db.workOrder.findFirst({
        where: { id: workOrderId },
    });

    if (!workOrder) {
        throw new NotFoundError('Work order not found');
    }

    // Snapshot user name for history survival
    const authorUser = await db.user.findFirst({ where: { id: userId }, select: { name: true } });

    const comment = await db.workOrderComment.create({
        data: {
            companyId,
            workOrderId,
            userId,
            userNameSnapshot: authorUser?.name ?? input.userNameSnapshot ?? null,
            content,
            attachments: attachments || [],
        },
        include: {
            user: {
                select: { id: true, name: true, email: true },
            },
        },
    });

    logger.info(`Comment created: ${comment.id} on work order ${workOrderId}`);
    return comment as unknown as CommentWithUser;
};

/** Get paginated comments for a work order. */
export const getCommentsByWorkOrder = async (
    companyId: string,
    workOrderId: string,
    options: { limit?: number; offset?: number } = {}
): Promise<{ comments: CommentWithUser[]; total: number }> => {
    const { limit = 50, offset = 0 } = options;
    const db = getTenantPrisma(companyId);

    const workOrder = await db.workOrder.findFirst({ where: { id: workOrderId } });
    if (!workOrder) {
        throw new NotFoundError('Work order not found');
    }

    const total = await db.workOrderComment.count({ where: { workOrderId } });

    const comments = await db.workOrderComment.findMany({
        where: { workOrderId },
        include: {
            user: {
                select: { id: true, name: true, email: true },
            },
        },
        orderBy: { createdAt: 'asc' },
        take: limit,
        skip: offset,
    });

    return { comments: comments as unknown as CommentWithUser[], total };
};

/** Get a single comment by ID (tenant-scoped). */
export const getCommentById = async (
    companyId: string,
    commentId: string
): Promise<CommentWithUser | null> => {
    const db = getTenantPrisma(companyId);

    const comment = await db.workOrderComment.findFirst({
        where: { id: commentId },
        include: {
            user: {
                select: { id: true, name: true, email: true },
            },
        },
    });

    return comment as unknown as CommentWithUser | null;
};

/** Delete a comment. Only owner or ADMIN+ can delete. */
export const deleteComment = async (
    companyId: string,
    workOrderId: string,
    commentId: string,
    userId: string,
    isAdmin: boolean
): Promise<boolean> => {
    const db = getTenantPrisma(companyId);

    const comment = await db.workOrderComment.findFirst({
        where: { id: commentId, workOrderId },
    });

    if (!comment) {
        throw new NotFoundError('Comment not found');
    }

    if (comment.userId !== userId && !isAdmin) {
        throw new ForbiddenError('Not authorized to delete this comment');
    }

    await db.workOrderComment.delete({ where: { id: commentId } });

    logger.info(`Comment deleted: ${commentId} by user ${userId}`);
    return true;
};

/** Update a comment. Only owner or ADMIN+ can edit. */
export const updateComment = async (
    companyId: string,
    workOrderId: string,
    commentId: string,
    userId: string,
    isAdmin: boolean,
    content: string,
    attachments?: Array<{ url: string; type: string; name: string }>
): Promise<CommentWithUser> => {
    const db = getTenantPrisma(companyId);

    const existingComment = await db.workOrderComment.findFirst({
        where: { id: commentId, workOrderId },
    });

    if (!existingComment) {
        throw new NotFoundError('Comment not found');
    }

    if (existingComment.userId !== userId && !isAdmin) {
        throw new ForbiddenError('Not authorized to edit this comment');
    }

    const attachmentsData = attachments !== undefined
        ? (attachments as any)
        : (existingComment.attachments ?? []);

    const comment = await db.workOrderComment.update({
        where: { id: commentId },
        data: {
            content: content.trim(),
            attachments: attachmentsData,
        },
        include: {
            user: {
                select: { id: true, name: true, email: true },
            },
        },
    });

    logger.info(`Comment updated: ${commentId} by user ${userId}`);
    return comment as unknown as CommentWithUser;
};
