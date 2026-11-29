import { useEffect, useRef, useState, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { Socket } from 'socket.io-client';
import { ChatCircle as MessageCircle } from '@phosphor-icons/react';
import { CommentItem } from './CommentItem';

interface Attachment {
    documentId?: string;
    url?: string;
    type?: string;
    name?: string;
    fileName?: string;
}

interface Comment {
    id: string;
    content: string;
    createdAt: string;
    updatedAt: string;
    userId: string;
    user: {
        id: string;
        name: string;
        avatar?: string;
    };
    attachments: Attachment[];
    isDeleted?: boolean;
    isUpdate?: boolean;
}

interface TypingUser {
    userId: string;
    userName: string;
    isTyping: boolean;
}

interface CommentPanelProps {
    workOrderId: string;
    socket: Socket | null;
    isConnected: boolean;
    comments: Comment[];
    onCommentsChange: (comments: Comment[]) => void;
    currentUserId: string;
    onEdit: (comment: Comment) => void;
    onDelete: (commentId: string) => void;
}

export function CommentPanel({
    workOrderId,
    socket,
    isConnected,
    comments,
    onCommentsChange,
    currentUserId,
    onEdit,
    onDelete,
}: CommentPanelProps) {
    const { t } = useTranslation();
    const [typingUsers, setTypingUsers] = useState<TypingUser[]>([]);
    const scrollRef = useRef<HTMLDivElement>(null);
    const commentsEndRef = useRef<HTMLDivElement>(null);

    // Auto-scroll to bottom when new comments arrive
    useEffect(() => {
        if (commentsEndRef.current) {
            commentsEndRef.current.scrollIntoView({ behavior: 'smooth' });
        }
    }, [comments.length]);

    // Join/leave room on mount/unmount
    useEffect(() => {
        if (!socket || !isConnected) return;

        // Join the work order room
        socket.emit('join:workorder', workOrderId);

        // Listen for new comments
        const handleNewComment = (comment: Comment) => {
            if (comment.isDeleted) {
                // Handle deletion
                onCommentsChange(comments.filter(c => c.id !== comment.id));
            } else if (comment.isUpdate) {
                // Handle update
                onCommentsChange(
                    comments.map(c => c.id === comment.id ? { ...c, ...comment } : c)
                );
            } else {
                // Handle new comment - avoid duplicates
                const exists = comments.some(c => c.id === comment.id);
                if (!exists) {
                    onCommentsChange([...comments, comment]);
                }
            }
        };

        // Listen for typing indicators
        const handleTyping = (data: TypingUser & { workOrderId: string }) => {
            if (data.workOrderId !== workOrderId) return;
            if (data.userId === currentUserId) return;

            setTypingUsers(prev => {
                const filtered = prev.filter(u => u.userId !== data.userId);
                if (data.isTyping) {
                    return [...filtered, { userId: data.userId, userName: data.userName, isTyping: true }];
                }
                return filtered;
            });
        };

        socket.on('comment:new', handleNewComment);
        socket.on('user:typing', handleTyping);

        return () => {
            socket.off('comment:new', handleNewComment);
            socket.off('user:typing', handleTyping);
            socket.emit('leave:workorder', workOrderId);
        };
    }, [socket, isConnected, workOrderId, comments, onCommentsChange, currentUserId]);

    const handleDelete = useCallback((commentId: string) => {
        onDelete(commentId);
    }, [onDelete]);

    if (!isConnected && comments.length === 0) {
        return (
            <div className="flex items-center justify-center py-8 text-n-muted">
                <div className="w-5 h-5 border-2 border-n-border border-t-n-accent rounded-full animate-spin mr-2" />
                {t('workOrders_comments_connecting')}
            </div>
        );
    }

    return (
        <div className="flex flex-col h-full">
            <div
                ref={scrollRef}
                className="flex-1 overflow-y-auto space-y-3 p-4 max-h-[400px] min-h-[200px]"
            >
                {comments.length === 0 ? (
                    <div className="text-center py-8 text-n-muted">
                        <MessageCircle size={32} className="mx-auto mb-2 opacity-50" />
                        <p className="text-sm">{t('workOrders_comments_empty')}</p>
                        <p className="text-xs mt-1">{t('workOrders_comments_emptyHint')}</p>
                    </div>
                ) : (
                    comments.map((comment) => (
                        <CommentItem
                            key={comment.id}
                            comment={comment}
                            isOwn={comment.userId === currentUserId}
                            onEdit={onEdit}
                            onDelete={handleDelete}
                        />
                    ))
                )}
                <div ref={commentsEndRef} />
            </div>

            {/* Typing indicator */}
            {typingUsers.length > 0 && (
                <div className="px-4 py-2 text-xs text-n-muted animate-pulse">
                    {typingUsers.length === 1
                        ? t('workOrders_comments_userTyping', { name: typingUsers[0].userName })
                        : t('workOrders_comments_peopleTyping', { count: typingUsers.length })}
                </div>
            )}
        </div>
    );
}
