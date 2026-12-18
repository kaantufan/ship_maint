import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Warning } from '@phosphor-icons/react';
import { ADMIN_SYSTEM_STATUS_KEY, adminErrorsAPI, adminReleaseAPI, adminSupportAPI, adminSystemStatusAPI } from '../../services/adminApi';
import { useAdminCan } from '../../store/adminStore';
import { frontendReleaseSha } from '../../lib/releaseIdentity';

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

/** What needs the operator now (support, feedback, errors) and which build is running. */
export default function AdminOperatorSignals() {
    const { t } = useTranslation();
    const canReadSupport = useAdminCan('support.read');
    const canReadErrors = useAdminCan('security.read');
    const support = useQuery({ queryKey: ['admin', 'support-summary'], queryFn: () => adminSupportAPI.summary(), enabled: canReadSupport, refetchInterval: 60_000 });
    const errors = useQuery({ queryKey: ['admin', 'errors-summary'], queryFn: () => adminErrorsAPI.summary(), enabled: canReadErrors, refetchInterval: 60_000 });
    const system = useQuery({ queryKey: ADMIN_SYSTEM_STATUS_KEY, queryFn: () => adminSystemStatusAPI.get(), enabled: canReadErrors, refetchInterval: 60_000 });
    // /health/detailed needs security.read too; without it the backend build reads "unknown".
    const backend = useQuery({ queryKey: ['admin', 'release'], queryFn: () => adminReleaseAPI.backend(), enabled: canReadErrors, refetchInterval: 300_000 });
    const frontendSha = frontendReleaseSha();
    const backendSha = backend.data?.sha ?? null;
    const unknown = t('admin.errorReports.unknown');
    const failedLabel = t('admin.inbox.loadFailed');
    const mismatch = Boolean(backendSha && frontendSha && backendSha !== frontendSha);

    return (
        <section className="space-y-3" aria-label={t('admin.signals.title')}>
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
                {canReadSupport && <Signal to="/admin/support?status=OPEN" label={t('admin.signals.openThreads')} value={support.data?.openThreads} failed={support.isError} failedLabel={failedLabel} />}
                {canReadSupport && <Signal to="/admin/support" label={t('admin.signals.unreadThreads')} value={support.data?.unreadThreads} failed={support.isError} failedLabel={failedLabel} />}
                {canReadSupport && typeof support.data?.newFeedback === 'number' && <Signal to="/admin/support?tab=feedback&status=NEW" label={t('admin.signals.newFeedback')} value={support.data?.newFeedback} failed={support.isError} failedLabel={failedLabel} />}
                {canReadErrors && <Signal to="/admin/errors" label={t('admin.signals.newErrorGroups')} value={errors.data ? errors.data.serverGroups24h : undefined} failed={errors.isError} failedLabel={failedLabel} />}
                {canReadErrors && <Signal to="/admin/system" label={t('admin.systemStatus.openAlerts')} value={system.data ? system.data.checks.filter((check) => check.status === 'WARN' || check.status === 'FAIL').length : undefined} failed={system.isError || Boolean(system.data?.monitorStale)} failedLabel={system.data?.monitorStale ? t('admin.systemStatus.monitorSilent') : failedLabel} />}
            </div>
            <div className={`card flex flex-col gap-2 px-4 py-3 text-xs sm:flex-row sm:items-center sm:justify-between ${mismatch ? 'border-n-warn/40' : ''}`}>
                <p className="font-medium text-n-text">{t('admin.signals.release')}</p>
                <p className="flex flex-wrap gap-x-4 gap-y-1 text-n-muted">
                    <span>{t('admin.signals.backend')}: <span className="font-mono text-n-text">{backendSha ? backendSha.slice(0, 12) : unknown}</span>{backend.data?.builtAt ? ` · ${new Date(backend.data.builtAt).toLocaleString()}` : ''}</span>
                    <span>{t('admin.signals.frontend')}: <span className="font-mono text-n-text">{frontendSha ? frontendSha.slice(0, 12) : unknown}</span></span>
                </p>
                {mismatch && <p className="flex items-center gap-1 text-n-warn" role="status"><Warning size={14} aria-hidden="true" />{t('admin.signals.mismatch')}</p>}
            </div>
        </section>
    );
}
