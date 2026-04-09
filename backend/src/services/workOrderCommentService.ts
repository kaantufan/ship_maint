import { prisma } from '../config/database';
import logger from '../config/logger';

export interface CreateCommentInput {
    companyId: string;
    workOrderId: string;
    userId: string;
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

// Create a new comment
export const createComment = async (input: CreateCommentInput): Promise<CommentWithUser> => {
    const { companyId, workOrderId, userId, content, attachments } = input;

    // Verify work order exists and belongs to company
    const workOrder = await prisma.workOrder.findFirst({
        where: {
            id: workOrderId,
            companyId
        }
    });

    if (!workOrder) {
        throw new Error('Work order not found');
    }

    // Create comment
    const comment = await prisma.workOrderComment.create({
        data: {
            companyId,
            workOrderId,
            userId,
            content,
            attachments: attachments || []
        },
        include: {
            user: {
                select: {
                    id: true,
                    name: true,
                    email: true
                }
            }
        }
    });

    logger.info(`Comment created: ${comment.id} on work order ${workOrderId}`);
    return comment;
};

// Get comments for a work order with pagination
export const getCommentsByWorkOrder = async (
    companyId: string,
    workOrderId: string,
    options: {
        limit?: number;
        offset?: number;
    } = {}
): Promise<{ comments: CommentWithUser[]; total: number }> => {
    const { limit = 50, offset = 0 } = options;

    // Verify work order exists and belongs to company
    const workOrder = await prisma.workOrder.findFirst({
        where: {
            id: workOrderId,
            companyId
        }
    });

    if (!workOrder) {
        throw new Error('Work order not found');
    }

    // Get total count
    const total = await prisma.workOrderComment.count({
        where: {
            workOrderId,
            companyId
        }
    });

    // Get comments with user info
    const comments = await prisma.workOrderComment.findMany({
        where: {
            workOrderId,
            companyId
        },
        include: {
            user: {
                select: {
                    id: true,
                    name: true,
                    email: true
                }
            }
        },
        orderBy: {
            createdAt: 'asc'
        },
        take: limit,
        skip: offset
    });

    return { comments, total };
};

// Get a single comment by ID
export const getCommentById = async (
    companyId: string,
    commentId: string
): Promise<CommentWithUser | null> => {
    const comment = await prisma.workOrderComment.findFirst({
        where: {
            id: commentId,
            companyId
        },
        include: {
            user: {
                select: {
                    id: true,
                    name: true,
                    email: true
                }
            }
        }
    });

    return comment;
};

// Delete a comment
export const deleteComment = async (
    companyId: string,
    commentId: string,
    userId: string,
    isAdmin: boolean
): Promise<boolean> => {
    // Find the comment
    const comment = await prisma.workOrderComment.findFirst({
        where: {
            id: commentId,
            companyId
        }
    });

    if (!comment) {
        throw new Error('Comment not found');
    }

    // Check ownership (only owner or admin can delete)
    if (comment.userId !== userId && !isAdmin) {
        throw new Error('Not authorized to delete this comment');
    }

    // Delete the comment
    await prisma.workOrderComment.delete({
        where: {
            id: commentId
        }
    });

    logger.info(`Comment deleted: ${commentId} by user ${userId}`);
    return true;
};

// Update a comment
export const updateComment = async (
    companyId: string,
    commentId: string,
    userId: string,
    isAdmin: boolean,
    content: string,
    attachments?: Array<{ url: string; type: string; name: string }>
): Promise<CommentWithUser> => {
    // Find the comment
    const existingComment = await prisma.workOrderComment.findFirst({
        where: {
            id: commentId,
            companyId
        }
    });

    if (!existingComment) {
        throw new Error('Comment not found');
    }

    // Check ownership (only owner or admin can edit)
    if (existingComment.userId !== userId && !isAdmin) {
        throw new Error('Not authorized to edit this comment');
    }

    // Prepare attachments data
    const attachmentsData = attachments !== undefined
        ? attachments as any
        : existingComment.attachments ?? [];

    // Update the comment
    const comment = await prisma.workOrderComment.update({
        where: {
            id: commentId
        },
        data: {
            content: content.trim(),
            attachments: attachmentsData
        },
        include: {
            user: {
                select: {
                    id: true,
                    name: true,
                    email: true
                }
            }
        }
    });

    logger.info(`Comment updated: ${commentId} by user ${userId}`);
    return comment;
};
