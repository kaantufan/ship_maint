import { useState, useRef, useCallback, useEffect } from 'react';
import { Socket } from 'socket.io-client';
import { useTranslation } from 'react-i18next';
import { PaperPlaneRight as Send, Image, X, CircleNotch as Loader2 } from '@phosphor-icons/react';

interface Attachment {
    url: string;
    type: string;
    name: string;
}

interface CommentInputProps {
    workOrderId: string;
    socket: Socket | null;
    isConnected: boolean;
    onSubmit: (content: string, attachments: Attachment[]) => Promise<void>;
    disabled?: boolean;
}

export function CommentInput({
    workOrderId,
    socket,
    isConnected,
    onSubmit,
    disabled = false,
}: CommentInputProps) {
    const { t } = useTranslation();
    const [content, setContent] = useState('');
    const [attachments, setAttachments] = useState<Attachment[]>([]);
    const [isSubmitting, setIsSubmitting] = useState(false);
    const [isTyping, setIsTyping] = useState(false);
    const inputRef = useRef<HTMLTextAreaElement>(null);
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
        if (isSubmitting || disabled) return;

        // Stop typing indicator
        setIsTyping(false);
        emitTyping(false);
        if (typingTimeoutRef.current) {
            clearTimeout(typingTimeoutRef.current);
        }

        setIsSubmitting(true);

        try {
            await onSubmit(trimmedContent, attachments);
            setContent('');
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

    const handleImageSelect = () => {
        // Create a hidden file input
        const input = document.createElement('input');
        input.type = 'file';
        input.accept = 'image/*';
        input.multiple = true;

        input.onchange = async (e) => {
            const files = (e.target as HTMLInputElement).files;
            if (!files) return;

            // Convert files to attachments (in production, upload to server first)
            const newAttachments: Attachment[] = [];
            for (const file of Array.from(files)) {
                // Create object URL for preview
                const url = URL.createObjectURL(file);
                newAttachments.push({
                    url,
                    type: file.type,
                    name: file.name,
                });
            }

            setAttachments(prev => [...prev, ...newAttachments]);
        };

        input.click();
    };

    const removeAttachment = (index: number) => {
        setAttachments(prev => {
            const removed = prev[index];
            // Revoke object URL to prevent memory leaks
            if (removed?.url?.startsWith('blob:')) {
                URL.revokeObjectURL(removed.url);
            }
            return prev.filter((_, i) => i !== index);
        });
    };

    const canSubmit = (content.trim() || attachments.length > 0) && !isSubmitting && !disabled;

    return (
        <div className="border-t border-n-border p-4">
            {/* Attachment previews */}
            {attachments.length > 0 && (
                <div className="flex flex-wrap gap-2 mb-3">
                    {attachments.map((attachment, index) => (
                        <div key={index} className="relative group">
                            {attachment.type.startsWith('image/') ? (
                                <img
                                    src={attachment.url}
                                    alt={attachment.name}
                                    className="w-16 h-16 object-cover rounded-lg border border-n-border"
                                />
                            ) : (
                                <div className="w-16 h-16 flex items-center justify-center bg-n-panel-alt rounded-lg border border-n-border">
                                    <span className="text-xs text-n-muted text-center px-1">
                                        {attachment.name.slice(0, 10)}...
                                    </span>
                                </div>
                            )}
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
                        className="w-full min-h-[60px] max-h-[120px] bg-n-panel-alt border border-n-border rounded-lg px-3 py-2 pr-10 text-sm text-n-text resize-none focus:outline-none focus:border-n-accent disabled:opacity-50"
                        rows={2}
                    />
                    <button
                        onClick={handleImageSelect}
                        disabled={disabled || isSubmitting}
                        className="absolute right-2 bottom-2 p-1.5 text-n-muted hover:text-n-accent transition-colors disabled:opacity-50"
                        title={t('workOrders_comments_addImage')}
                    >
                        <Image size={18} />
                    </button>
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
