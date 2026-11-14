import { CircleNotch as Loader2, Warning as AlertTriangle } from '@phosphor-icons/react';
import Modal from './Modal';
import { useTranslation } from 'react-i18next';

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
    confirmText,
    cancelText,
    isLoading = false,
    isDestructive = false,
    variant
}: ConfirmDialogProps) {
    const { t } = useTranslation();
    const effectiveVariant = variant ?? (isDestructive ? 'danger' : 'warning');
    const effectiveConfirmText = confirmText ?? t('common.confirm');
    const effectiveCancelText = cancelText ?? t('common.cancel');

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
                        {effectiveCancelText}
                    </button>
                    <button
                        type="button"
                        onClick={onConfirm}
                        disabled={isLoading}
                        className={`min-h-11 px-4 py-2 rounded-lg font-medium transition-colors duration-200 hover:brightness-90 ${effectiveVariant === 'danger'
                                ? 'bg-n-crit text-[rgb(var(--n-on-crit))]'
                                : 'bg-n-warn text-[rgb(var(--n-on-warn))]'
                            }`}
                    >
                        {isLoading ? (
                            <>
                                <Loader2 className="w-4 h-4 mr-2 animate-spin inline" />
                                {t('common.processing')}
                            </>
                        ) : (
                            effectiveConfirmText
                        )}
                    </button>
                </div>
            </div>
        </Modal>
    );
}
