import * as React from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { useTranslation } from 'react-i18next';
import { cn } from '../../lib/utils';
import { X } from '@phosphor-icons/react';

/**
 * Neryth 4.0 Bottom Sheet Component
 * Mobile-first bottom panel for menus and modals
 */

export interface BottomSheetProps {
    children: React.ReactNode;
    isOpen: boolean;
    onClose: () => void;
    title?: string;
    description?: string;
    showHandle?: boolean;
    showCloseButton?: boolean;
    snapPoints?: number[]; // percentages
    initialSnap?: number;
    className?: string;
    contentClassName?: string;
    hideOnBackdropClick?: boolean;
}

export function BottomSheet({
    children,
    isOpen,
    onClose,
    title,
    description,
    showHandle = true,
    showCloseButton = true,
    hideOnBackdropClick = true,
    className,
    contentClassName,
}: BottomSheetProps) {
    const [isClosing, setIsClosing] = React.useState(false);
    const contentRef = React.useRef<HTMLDivElement>(null);

    const handleClose = React.useCallback(() => {
        setIsClosing(true);
        setTimeout(() => {
            setIsClosing(false);
            onClose();
        }, 200);
    }, [onClose]);

    const handleBackdropClick = () => {
        if (hideOnBackdropClick) {
            handleClose();
        }
    };

    // Lock body scroll when open
    React.useEffect(() => {
        if (isOpen) {
            document.body.style.overflow = 'hidden';
        } else {
            document.body.style.overflow = '';
        }
        return () => {
            document.body.style.overflow = '';
        };
    }, [isOpen]);

    // Handle escape key
    React.useEffect(() => {
        const handleKeyDown = (e: KeyboardEvent) => {
            if (e.key === 'Escape' && isOpen) {
                handleClose();
            }
        };

        document.addEventListener('keydown', handleKeyDown);
        return () => document.removeEventListener('keydown', handleKeyDown);
    }, [isOpen, handleClose]);

    return (
        <AnimatePresence>
            {isOpen && (
                <>
                    {/* Backdrop */}
                    <motion.div
                        initial={{ opacity: 0 }}
                        animate={{ opacity: 1 }}
                        exit={{ opacity: 0 }}
                        transition={{ duration: 0.2 }}
                        onClick={handleBackdropClick}
                        className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm"
                    />

                    {/* Sheet */}
                    <motion.div
                        ref={contentRef}
                        initial={{ y: '100%' }}
                        animate={{ y: isClosing ? '100%' : 0 }}
                        exit={{ y: '100%' }}
                        transition={{ type: 'spring', damping: 25, stiffness: 300 }}
                        drag="y"
                        dragConstraints={{ top: 0, bottom: 0 }}
                        dragElastic={0.2}
                        onDragEnd={(_, info) => {
                            if (info.offset.y > 100 || info.velocity.y > 500) {
                                handleClose();
                            }
                        }}
                        className={cn(
                            'fixed bottom-0 left-0 right-0 z-50',
                            'bg-[rgb(var(--n-panel))]',
                            'rounded-t-2xl',
                            'shadow-2xl',
                            'max-h-[90vh] overflow-hidden',
                            'flex flex-col',
                            className
                        )}
                    >
                        {/* Handle bar */}
                        {showHandle && (
                            <div className="w-full flex justify-center pt-3 pb-1">
                                <div className="w-12 h-1.5 rounded-full bg-[rgb(var(--n-border))]" />
                            </div>
                        )}

                        {/* Header */}
                        {(title || showCloseButton) && (
                            <div className="flex items-center justify-between px-4 pt-2 pb-3">
                                <div className="flex-1">
                                    {title && (
                                        <h3 className="text-lg font-semibold text-[rgb(var(--n-text-0))]">
                                            {title}
                                        </h3>
                                    )}
                                    {description && (
                                        <p className="text-sm text-[rgb(var(--n-muted))] mt-0.5">
                                            {description}
                                        </p>
                                    )}
                                </div>
                                {showCloseButton && (
                                    <button
                                        onClick={handleClose}
                                        className={cn(
                                            'p-2 rounded-lg',
                                            'text-[rgb(var(--n-muted))]',
                                            'hover:text-[rgb(var(--n-text-0))] hover:bg-[rgb(var(--n-panel-alt))]',
                                            'transition-colors'
                                        )}
                                    >
                                        <X size={20} />
                                    </button>
                                )}
                            </div>
                        )}

                        {/* Content */}
                        <div
                            className={cn(
                                'flex-1 overflow-y-auto p-4',
                                contentClassName
                            )}
                        >
                            {children}
                        </div>
                    </motion.div>
                </>
            )}
        </AnimatePresence>
    );
}

// Bottom sheet trigger button
export interface BottomSheetTriggerProps {
    children: React.ReactNode;
    onClick?: () => void;
    className?: string;
}

export function BottomSheetTrigger({ children, onClick, className }: BottomSheetTriggerProps) {
    return (
        <button onClick={onClick} className={className}>
            {children}
        </button>
    );
}

// Action sheet (simple list of actions)
export interface Action {
    label: string;
    icon?: React.ReactNode;
    onClick: () => void;
    destructive?: boolean;
    disabled?: boolean;
}

export interface ActionSheetProps extends Omit<BottomSheetProps, 'children'> {
    actions: Action[];
    cancelLabel?: string;
}

export function ActionSheet({
    actions,
    cancelLabel = 'Cancel',
    isOpen,
    onClose,
    title,
    ...props
}: ActionSheetProps) {
    const handleActionClick = (action: Action) => {
        if (!action.disabled) {
            action.onClick();
            onClose();
        }
    };

    return (
        <BottomSheet isOpen={isOpen} onClose={onClose} title={title} showHandle {...props}>
            <div className="space-y-1">
                {actions.map((action, index) => (
                    <button
                        key={index}
                        onClick={() => handleActionClick(action)}
                        disabled={action.disabled}
                        className={cn(
                            'w-full flex items-center gap-3 px-4 py-3',
                            'rounded-xl text-left',
                            'transition-colors',
                            'text-[rgb(var(--n-text-0))]',
                            'hover:bg-[rgb(var(--n-panel-alt))]',
                            action.destructive && 'text-[rgb(var(--n-crit))]',
                            action.disabled && 'opacity-50 cursor-not-allowed'
                        )}
                    >
                        {action.icon && (
                            <span className={action.destructive ? 'text-[rgb(var(--n-crit))]' : ''}>
                                {action.icon}
                            </span>
                        )}
                        <span className="font-medium">{action.label}</span>
                    </button>
                ))}

                <div className="pt-2 mt-2 border-t border-[rgb(var(--n-border))]/30">
                    <button
                        onClick={onClose}
                        className={cn(
                            'w-full px-4 py-3',
                            'rounded-xl text-center',
                            'font-medium text-[rgb(var(--n-muted))]',
                            'hover:bg-[rgb(var(--n-panel-alt))]',
                            'transition-colors'
                        )}
                    >
                        {cancelLabel}
                    </button>
                </div>
            </div>
        </BottomSheet>
    );
}

// Confirmation sheet
export interface ConfirmSheetProps extends Omit<BottomSheetProps, 'children'> {
    message: string;
    confirmLabel?: string;
    cancelLabel?: string;
    onConfirm: () => void;
    onCancel: () => void;
    destructive?: boolean;
}

export function ConfirmSheet({
    message,
    confirmLabel = 'Confirm',
    cancelLabel = 'Cancel',
    onConfirm,
    onCancel,
    destructive = false,
    isOpen,
    onClose,
    title,
    ...props
}: ConfirmSheetProps) {
    const { t } = useTranslation();
    const resolvedTitle = title ?? t('common.areYouSure');
    const handleConfirm = () => {
        onConfirm();
        onClose();
    };

    const handleCancel = () => {
        onCancel();
        onClose();
    };

    return (
        <BottomSheet
            isOpen={isOpen}
            onClose={handleCancel}
            title={resolvedTitle}
            showHandle
            hideOnBackdropClick={false}
            {...props}
        >
            <p className="text-[rgb(var(--n-text-1))] mb-6">{message}</p>

            <div className="space-y-2">
                <button
                    onClick={handleConfirm}
                    className={cn(
                        'w-full py-3 rounded-xl font-medium',
                        'transition-colors',
                        destructive
                            ? 'bg-[rgb(var(--n-crit))] text-white hover:bg-[rgb(var(--n-crit))]/90'
                            : 'bg-[rgb(var(--n-accent))] text-[rgb(var(--n-on-accent))] hover:bg-[rgb(var(--n-accent))]/90'
                    )}
                >
                    {confirmLabel}
                </button>
                <button
                    onClick={handleCancel}
                    className={cn(
                        'w-full py-3 rounded-xl font-medium',
                        'bg-[rgb(var(--n-panel-alt))] text-[rgb(var(--n-text-0))]',
                        'hover:bg-[rgb(var(--n-border))]/30',
                        'transition-colors'
                    )}
                >
                    {cancelLabel}
                </button>
            </div>
        </BottomSheet>
    );
}
