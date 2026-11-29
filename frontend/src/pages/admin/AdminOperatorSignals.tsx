import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { adminErrorsAPI, adminSupportAPI } from '../../services/adminApi';
import { useAdminCan } from '../../store/adminStore';

function Signal({ to, label, value, failed, failedLabel }: { to: string; label: string; value: number | null | undefined; failed: boolean; failedLabel: string }) {
    const attention = typeof value === 'number' && value > 0;
    return (
        <Link to={to} className={`card block p-4 transition-colors hover:border-n-accent/40 ${attention ? 'border-n-warn/40' : ''}`}>
            <p className="label">{label}</p>
            <p className={`mt-2 text-2xl font-semibold tabular-nums ${attention ? 'text-n-warn' : 'text-n-text'}`}>{failed ? '—' : (value ?? '…')}</p>
            {failed && <p className="mt-1 text-xs text-n-crit">{failedLabel}</p>}
        </Link>
    );
}

/** What needs the operator now: support, feedback and errors. */
export default function AdminOperatorSignals() {
    const { t } = useTranslation();
    const canReadSupport = useAdminCan('support.read');
    const canReadErrors = useAdminCan('security.read');
    const support = useQuery({ queryKey: ['admin', 'support-summary'], queryFn: () => adminSupportAPI.summary(), enabled: canReadSupport, refetchInterval: 60_000 });
    const errors = useQuery({ queryKey: ['admin', 'errors-summary'], queryFn: () => adminErrorsAPI.summary(), enabled: canReadErrors, refetchInterval: 60_000 });
    const failedLabel = t('admin.inbox.loadFailed');

    return (
        <section className="space-y-3" aria-label={t('admin.signals.title')}>
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
                {canReadSupport && <Signal to="/admin/support?status=OPEN" label={t('admin.signals.openThreads')} value={support.data?.openThreads} failed={support.isError} failedLabel={failedLabel} />}
                {canReadSupport && <Signal to="/admin/support" label={t('admin.signals.unreadThreads')} value={support.data?.unreadThreads} failed={support.isError} failedLabel={failedLabel} />}
                {canReadSupport && support.data?.newFeedback !== null && <Signal to="/admin/support?tab=feedback&status=NEW" label={t('admin.signals.newFeedback')} value={support.data?.newFeedback} failed={support.isError} failedLabel={failedLabel} />}
                {canReadErrors && <Signal to="/admin/errors" label={t('admin.signals.newErrorGroups')} value={errors.data ? errors.data.newGroups24h : undefined} failed={errors.isError} failedLabel={failedLabel} />}
            </div>
        </section>
    );
}
