import { CircleNotch as Loader2, Warning as AlertTriangle } from '@phosphor-icons/react';
import Modal from './Modal';

interface ConfirmDialogProps {
    isOpen: boolean;
    onClose: () => void;
    onConfirm: () => void;
    title: string;
    message: string;
    confirmText?: string;
    cancelText?: string;
    isLoading?: boolean;
    isDestructive?: boolean;
    variant?: 'danger' | 'warning';
}

export default function ConfirmDialog({
    isOpen,
    onClose,
    onConfirm,
    title,
    message,
    confirmText = 'Confirm',
    cancelText = 'Cancel',
    isLoading = false,
    isDestructive = false,
    variant
}: ConfirmDialogProps) {
    const effectiveVariant = variant ?? (isDestructive ? 'danger' : 'warning');

    return (
        <Modal isOpen={isOpen} onClose={onClose} title={title} size="sm">
            <div className="text-center">
                <div className={`mx-auto w-12 h-12 rounded-lg flex items-center justify-center mb-4 ${effectiveVariant === 'danger'
                        ? 'bg-n-crit/10'
                        : 'bg-n-warn/10'
                    }`}>
                    <AlertTriangle className={`w-6 h-6 ${effectiveVariant === 'danger' ? 'text-n-crit' : 'text-n-warn'
                        }`} />
                </div>

                <p className="text-n-text-sub mb-6">
                    {message}
                </p>

                <div className="flex justify-center gap-3">
                    <button
                        type="button"
                        onClick={onClose}
                        disabled={isLoading}
                        className="btn-secondary"
                    >
                        {cancelText}
                    </button>
                    <button
                        type="button"
                        onClick={onConfirm}
                        disabled={isLoading}
                        className={`px-4 py-2 rounded-lg font-medium text-white transition-colors duration-200 ${effectiveVariant === 'danger'
                                ? 'bg-n-crit hover:bg-n-crit/80'
                                : 'bg-n-warn hover:bg-n-warn/80'
                            }`}
                    >
                        {isLoading ? (
                            <>
                                <Loader2 className="w-4 h-4 mr-2 animate-spin inline" />
                                Processing...
                            </>
                        ) : (
                            confirmText
                        )}
                    </button>
                </div>
            </div>
        </Modal>
    );
}
