import { Warning as AlertTriangle, ArrowsClockwise as RefreshCw } from '@phosphor-icons/react';
import { useTranslation } from 'react-i18next';
import { Button } from './button';

interface ErrorStateProps {
    message?: string;
    onRetry?: () => void;
}

export default function ErrorState({ message = 'Failed to load data', onRetry }: ErrorStateProps) {
    const { t } = useTranslation();
    return (
        <div className="flex flex-col items-center justify-center py-16 px-4" role="alert">
            <div className="w-12 h-12 rounded-xl flex items-center justify-center mb-4"
                 style={{ background: 'rgba(var(--n-crit), 0.1)' }}>
                <AlertTriangle className="w-6 h-6 text-n-crit" />
            </div>
            <p className="text-sm text-n-text-sub font-medium mb-1">{message}</p>
            <p className="text-xs text-n-muted mb-4">{t('errors.tryAgainOrSupport')}</p>
            {onRetry && (
                <Button variant="outline" size="sm" onClick={onRetry} leftIcon={<RefreshCw className="w-3.5 h-3.5" />}>
                    {t('common.retry')}
                </Button>
            )}
        </div>
    );
}

/** A background refresh failed: the data on screen stays, and the user is told it may be out of date. */
export function RefreshFailedNotice({ onRetry }: { onRetry: () => void }) {
    const { t } = useTranslation();
    return (
        <div className="flex flex-wrap items-center gap-3 rounded-lg border border-n-warn/40 bg-n-warn/10 px-3 py-2 text-sm text-n-text" role="alert">
            <AlertTriangle className="w-4 h-4 shrink-0 text-n-warn" aria-hidden="true" />
            <span className="flex-1">{t('common.refreshFailed')}</span>
            <Button variant="outline" size="sm" onClick={onRetry} leftIcon={<RefreshCw className="w-3.5 h-3.5" />}>
                {t('common.retry')}
            </Button>
        </div>
    );
}
