import { useState, useRef, useCallback, useEffect } from 'react';
import { Socket } from 'socket.io-client';
import { useTranslation } from 'react-i18next';
import { PaperPlaneRight as Send, Image, X, CircleNotch as Loader2 } from '@phosphor-icons/react';
import toast from 'react-hot-toast';
import { documentsAPI } from '../../services/api';
import { apiErrorCode } from '../../lib/apiError';

// Same photo types and size cap as POST /documents/upload/wo/:id (backend routes/documents.ts).
const PHOTO_TYPES = ['image/jpeg', 'image/png', 'image/gif', 'image/webp'];
const MAX_PHOTO_BYTES = 10 * 1024 * 1024;
const UPLOAD_ERROR_KEYS: Record<string, string> = {
    DOCUMENT_FILE_TOO_LARGE: 'workOrders.commentPhotos.tooLarge',
    INVALID_DOCUMENT_CONTENT: 'workOrders.commentPhotos.invalid',
    DOCUMENT_UPLOAD_INVALID: 'workOrders.commentPhotos.invalid',
    RATE_LIMIT_EXCEEDED: 'workOrders.commentPhotos.rateLimited',
    SUBSCRIPTION_STORAGE_LIMIT_REACHED: 'errors.SUBSCRIPTION_STORAGE_LIMIT_REACHED',
};

/** A photo already stored as a work-order document; the preview URL never leaves this browser. */
interface UploadedPhoto {
    documentId: string;
    name: string;
    previewUrl: string;
}

interface CommentInputProps {
    workOrderId: string;
    socket: Socket | null;
    isConnected: boolean;
    onSubmit: (content: string, attachments: Array<{ documentId: string }>) => Promise<void>;
    disabled?: boolean;
    /** Upload rights of the work-order document endpoint: assignee, WORK_ORDER_MANAGE or admin. */
    canAttach?: boolean;
}

export function CommentInput({
    workOrderId,
    socket,
    isConnected,
    onSubmit,
    disabled = false,
    canAttach = false,
}: CommentInputProps) {
    const { t } = useTranslation();
    const [content, setContent] = useState('');
    const [attachments, setAttachments] = useState<UploadedPhoto[]>([]);
    const [uploading, setUploading] = useState(0);
    const [isSubmitting, setIsSubmitting] = useState(false);
    const [isTyping, setIsTyping] = useState(false);
    const inputRef = useRef<HTMLTextAreaElement>(null);
    const fileInputRef = useRef<HTMLInputElement>(null);
    const typingTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

    // Emit typing indicator
    const emitTyping = useCallback((typing: boolean) => {
        if (!socket || !isConnected) return;
        socket.emit('comment:typing', { workOrderId, isTyping: typing });
    }, [socket, isConnected, workOrderId]);

    // Handle input change with debounced typing indicator
    const handleChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
        const value = e.target.value;
        setContent(value);

        // Emit typing start
        if (!isTyping && value.length > 0) {
            setIsTyping(true);
            emitTyping(true);
        }

        // Clear existing timeout
        if (typingTimeoutRef.current) {
            clearTimeout(typingTimeoutRef.current);
        }

        // Set new timeout to stop typing indicator
        typingTimeoutRef.current = setTimeout(() => {
            setIsTyping(false);
            emitTyping(false);
        }, 1000);
    };

    // Cleanup typing timeout on unmount
    useEffect(() => {
        return () => {
            if (typingTimeoutRef.current) {
                clearTimeout(typingTimeoutRef.current);
            }
            // Emit typing stop on unmount
            if (isTyping) {
                emitTyping(false);
            }
        };
    }, [isTyping, emitTyping]);

    const handleSubmit = async () => {
        const trimmedContent = content.trim();
        if (!trimmedContent && attachments.length === 0) return;
        if (isSubmitting || disabled || uploading > 0) return;

        // Stop typing indicator
        setIsTyping(false);
        emitTyping(false);
        if (typingTimeoutRef.current) {
            clearTimeout(typingTimeoutRef.current);
        }

        setIsSubmitting(true);

        try {
            await onSubmit(trimmedContent, attachments.map(({ documentId }) => ({ documentId })));
            setContent('');
            attachments.forEach((photo) => URL.revokeObjectURL(photo.previewUrl));
            setAttachments([]);
            inputRef.current?.focus();
        } finally {
            setIsSubmitting(false);
        }
    };

    const handleKeyDown = (e: React.KeyboardEvent) => {
        if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            handleSubmit();
        }
    };

    // Each photo is uploaded as a work-order document as soon as it is picked, so the comment
    // stores only document ids and every viewer opens it through the scanned download path.
    const handlePhotoFiles = async (e: React.ChangeEvent<HTMLInputElement>) => {
        const files = Array.from(e.target.files ?? []);
        e.target.value = '';
        for (const file of files) {
            if (!PHOTO_TYPES.includes(file.type)) {
                toast.error(t('workOrders.commentPhotos.invalid', { name: file.name }));
                continue;
            }
            if (file.size > MAX_PHOTO_BYTES) {
                toast.error(t('workOrders.commentPhotos.tooLarge', { name: file.name }));
                continue;
            }
            setUploading((n) => n + 1);
            try {
                const { data } = await documentsAPI.uploadForWorkOrder(workOrderId, file);
                const photo = { documentId: data.id, name: data.fileName ?? file.name, previewUrl: URL.createObjectURL(file) };
                setAttachments((prev) => [...prev, photo]);
            } catch (error) {
                const key = UPLOAD_ERROR_KEYS[apiErrorCode(error) ?? ''] ?? 'workOrders.commentPhotos.failed';
                toast.error(t(key, { name: file.name }));
            } finally {
                setUploading((n) => n - 1);
            }
        }
    };

    // shortcut: removing a photo from the draft keeps the uploaded document on the work order
    // (it stays in its Documents list); add a delete call if orphaned drafts become a problem.
    const removeAttachment = (index: number) => {
        setAttachments(prev => {
            const removed = prev[index];
            if (removed) URL.revokeObjectURL(removed.previewUrl);
            return prev.filter((_, i) => i !== index);
        });
    };

    const canSubmit = (content.trim() || attachments.length > 0) && !isSubmitting && !disabled && uploading === 0;

    return (
        <div className="border-t border-n-border p-4">
            {/* Attachment previews */}
            {attachments.length > 0 && (
                <div className="flex flex-wrap gap-2 mb-3">
                    {attachments.map((attachment, index) => (
                        <div key={attachment.documentId} className="relative group">
                            <img
                                src={attachment.previewUrl}
                                alt={attachment.name}
                                className="w-16 h-16 object-cover rounded-lg border border-n-border"
                            />
                            <button
                                type="button"
                                onClick={() => removeAttachment(index)}
                                aria-label={`${t('common.remove')}: ${attachment.name}`}
                                className="absolute -top-1 -right-1 w-5 h-5 bg-n-crit text-[rgb(var(--n-on-crit))] rounded-full flex items-center justify-center opacity-0 group-hover:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100 transition-opacity before:absolute before:-inset-3 before:content-['']"
                            >
                                <X size={12} />
                            </button>
                        </div>
                    ))}
                </div>
            )}
            {uploading > 0 && (
                <p role="status" className="flex items-center gap-1.5 text-xs text-n-muted mb-2">
                    <Loader2 size={12} className="animate-spin" /> {t('workOrders.commentPhotos.uploading')}
                </p>
            )}

            {/* Input area */}
            <div className="flex items-end gap-2">
                <div className="flex-1 relative">
                    <textarea
                        ref={inputRef}
                        value={content}
                        onChange={handleChange}
                        onKeyDown={handleKeyDown}
                        disabled={disabled || isSubmitting}
                        placeholder={isConnected ? t('chat.inputPlaceholder') : t('workOrders_comments_reconnecting')}
                        className={`w-full min-h-[60px] max-h-[120px] bg-n-panel-alt border border-n-border rounded-lg px-3 py-2 ${canAttach ? 'pr-12' : ''} text-sm text-n-text resize-none focus:outline-none focus:border-n-accent disabled:opacity-50`}
                        rows={2}
                    />
                    {canAttach && (
                        <>
                            <input
                                ref={fileInputRef}
                                type="file"
                                accept={PHOTO_TYPES.join(',')}
                                multiple
                                className="hidden"
                                data-testid="comment-photo-input"
                                onChange={handlePhotoFiles}
                            />
                            <button
                                type="button"
                                onClick={() => fileInputRef.current?.click()}
                                disabled={disabled || isSubmitting}
                                aria-label={t('workOrders_comments_addImage')}
                                title={t('workOrders_comments_addImage')}
                                className="absolute right-1 bottom-1 min-h-11 min-w-11 inline-flex items-center justify-center text-n-muted hover:text-n-accent transition-colors disabled:opacity-50"
                            >
                                <Image size={18} />
                            </button>
                        </>
                    )}
                </div>

                <button
                    type="button"
                    onClick={handleSubmit}
                    disabled={!canSubmit}
                    aria-label={t('common.send')}
                    className={`p-3 rounded-lg transition-colors ${
                        canSubmit
                            ? 'bg-n-accent text-[rgb(var(--n-on-accent))] hover:bg-n-accent-light'
                            : 'bg-n-border text-n-muted cursor-not-allowed'
                    }`}
                >
                    {isSubmitting ? (
                        <Loader2 size={18} className="animate-spin" />
                    ) : (
                        <Send size={18} />
                    )}
                </button>
            </div>

            <p className="text-xs text-n-muted mt-2">
                {t('workOrders_comments_inputHint')}
            </p>
        </div>
    );
}
