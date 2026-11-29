import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { PencilSimple as Edit2, Trash as Trash2, Check, X, Paperclip } from '@phosphor-icons/react';
import toast from 'react-hot-toast';
import { formatDate } from '../../lib/format';
import { documentsAPI } from '../../services/api';

/**
 * Web photos are `{ documentId, name, type }`. Older web comments hold a browser-only
 * `blob:` url and mobile evidence a `fileName`; neither can be opened here.
 */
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
}

interface CommentItemProps {
    comment: Comment;
    isOwn: boolean;
    onEdit: (comment: Comment) => void;
    onDelete: (commentId: string) => void;
}

export function CommentItem({ comment, isOwn, onEdit, onDelete }: CommentItemProps) {
    const { t } = useTranslation();
    const [isEditing, setIsEditing] = useState(false);
    const [editContent, setEditContent] = useState(comment.content);
    const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);

    const formatTimestamp = (dateStr: string) => {
        const date = new Date(dateStr);
        const now = new Date();
        const diff = now.getTime() - date.getTime();
        const minutes = Math.floor(diff / 60000);
        const hours = Math.floor(diff / 3600000);
        const days = Math.floor(diff / 86400000);

        if (minutes < 1) return t('workOrders_comments_justNow');
        if (minutes < 60) return t('workOrders_comments_minutesAgo', { count: minutes });
        if (hours < 24) return t('workOrders_comments_hoursAgo', { count: hours });
        if (days < 7) return t('workOrders_comments_daysAgo', { count: days });
        return formatDate(date);
    };

    const getInitials = (name: string) => {
        return name
            .split(' ')
            .map(n => n[0])
            .join('')
            .toUpperCase()
            .slice(0, 2);
    };

    const handleSaveEdit = () => {
        if (editContent.trim()) {
            onEdit({ ...comment, content: editContent.trim() });
            setIsEditing(false);
        }
    };

    const handleCancelEdit = () => {
        setEditContent(comment.content);
        setIsEditing(false);
    };

    const handleDelete = () => {
        onDelete(comment.id);
        setShowDeleteConfirm(false);
    };

    const hasAttachments = comment.attachments && comment.attachments.length > 0;
    const isEdited = new Date(comment.updatedAt).getTime() > new Date(comment.createdAt).getTime() + 1000;

    return (
        <div className={`flex gap-3 ${isOwn ? 'flex-row-reverse' : ''}`}>
            {/* Avatar */}
            <div className="flex-shrink-0">
                {comment.user.avatar ? (
                    <img
                        src={comment.user.avatar}
                        alt={comment.user.name}
                        className="w-8 h-8 rounded-full object-cover"
                    />
                ) : (
                    <div className="w-8 h-8 rounded-full bg-n-accent/20 flex items-center justify-center text-n-accent text-xs font-semibold">
                        {getInitials(comment.user.name)}
                    </div>
                )}
            </div>

            {/* Content */}
            <div className={`flex-1 ${isOwn ? 'items-end' : 'items-start'} flex flex-col`}>
                {/* Header */}
                <div className={`flex items-center gap-2 mb-1 ${isOwn ? 'flex-row-reverse' : ''}`}>
                    <span className="text-sm font-medium text-n-text">
                        {comment.user.name}
                    </span>
                    <span className="text-xs text-n-muted">
                        {formatTimestamp(comment.createdAt)}
                    </span>
                    {isEdited && (
                        <span className="text-xs text-n-muted">{t('workOrders_comments_edited')}</span>
                    )}
                </div>

                {/* Message bubble */}
                <div
                    className={`max-w-[80%] rounded-lg px-3 py-2 ${
                        isOwn
                            ? 'bg-n-accent text-[rgb(var(--n-on-accent))] rounded-br-none'
                            : 'bg-n-panel-alt text-n-text rounded-bl-none border border-n-border'
                    }`}
                >
                    {isEditing ? (
                        <div className="space-y-2">
                            <textarea
                                value={editContent}
                                onChange={(e) => setEditContent(e.target.value)}
                                className="w-full bg-white/10 border-0 rounded px-2 py-1 text-sm resize-none focus:outline-none focus:ring-1 focus:ring-white/50"
                                rows={2}
                                autoFocus
                            />
                            <div className="flex justify-end gap-1">
                                <button
                                    type="button"
                                    onClick={handleSaveEdit}
                                    aria-label={t('common.save')}
                                    className="p-3 hover:bg-white/20 rounded"
                                >
                                    <Check size={14} />
                                </button>
                                <button
                                    type="button"
                                    onClick={handleCancelEdit}
                                    aria-label={t('common.cancel')}
                                    className="p-3 hover:bg-white/20 rounded"
                                >
                                    <X size={14} />
                                </button>
                            </div>
                        </div>
                    ) : (
                        <>
                            <p className="text-sm whitespace-pre-wrap">{comment.content}</p>

                            {/* Attachments */}
                            {hasAttachments && (
                                <div className="flex flex-wrap gap-2 mt-2">
                                    {comment.attachments.map((attachment, index) => {
                                        const label = attachment.name ?? attachment.fileName ?? '';
                                        const { documentId } = attachment;
                                        return documentId ? (
                                            <button
                                                key={index}
                                                type="button"
                                                onClick={() => {
                                                    void documentsAPI.openDownload(documentId)
                                                        .catch(() => toast.error(t('common.downloadFailed')));
                                                }}
                                                className="min-h-11 flex items-center gap-1 text-xs opacity-80 hover:opacity-100 underline"
                                            >
                                                <Paperclip size={12} />
                                                {label}
                                            </button>
                                        ) : (
                                            <span key={index} className="flex items-center gap-1 text-xs opacity-70">
                                                <Paperclip size={12} />
                                                {label} ({t('workOrders.commentPhotos.unavailable')})
                                            </span>
                                        );
                                    })}
                                </div>
                            )}
                        </>
                    )}
                </div>

                {/* Actions */}
                {isOwn && !isEditing && !showDeleteConfirm && (
                    <div className={`flex items-center gap-1 mt-1 ${isOwn ? 'flex-row-reverse' : ''}`}>
                        <button
                            onClick={() => setIsEditing(true)}
                            className="p-1 text-n-muted hover:text-n-accent transition-colors"
                            title={t('common.edit')}
                        >
                            <Edit2 size={12} />
                        </button>
                        <button
                            onClick={() => setShowDeleteConfirm(true)}
                            className="p-1 text-n-muted hover:text-n-crit transition-colors"
                            title={t('common.delete')}
                        >
                            <Trash2 size={12} />
                        </button>
                    </div>
                )}

                {/* Delete confirmation */}
                {showDeleteConfirm && (
                    <div className="flex items-center gap-2 mt-1 text-xs">
                        <span className="text-n-muted">{t('workOrders_comments_deleteConfirm')}</span>
                        <button
                            onClick={handleDelete}
                            className="text-n-crit hover:underline"
                        >
                            {t('common.yes')}
                        </button>
                        <button
                            onClick={() => setShowDeleteConfirm(false)}
                            className="text-n-muted hover:underline"
                        >
                            {t('common.no')}
                        </button>
                    </div>
                )}
            </div>
        </div>
    );
}
