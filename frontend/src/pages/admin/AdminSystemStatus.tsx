import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { ArrowClockwise, CheckCircle, MinusCircle, WarningCircle, XCircle } from '@phosphor-icons/react';
import { ADMIN_SYSTEM_STATUS_KEY, adminSystemStatusAPI, type AdminSystemStatusCheck } from '../../services/adminApi';
import { Button } from '../../components/ui/button';

const RESOLVED_VISIBLE_MS = 7 * 24 * 60 * 60 * 1000;

type Display = 'OK' | 'WARN' | 'FAIL' | 'UNCHECKED';

/** A check nobody measured recently is never shown as OK. */
function displayLevel(check: AdminSystemStatusCheck): Display {
    return check.status === 'OK' && check.stale ? 'UNCHECKED' : check.status;
}

// The level is always written out and has its own icon, so colour is never the only signal.
const LEVEL_VIEW: Record<Display, { badge: string; Icon: typeof CheckCircle }> = {
    OK: { badge: 'badge-success', Icon: CheckCircle },
    WARN: { badge: 'badge-warning', Icon: WarningCircle },
    FAIL: { badge: 'badge-danger', Icon: XCircle },
    UNCHECKED: { badge: 'badge-neutral', Icon: MinusCircle },
};

function LevelBadge({ level, label }: { level: Display; label: string }) {
    const { badge, Icon } = LEVEL_VIEW[level];
    return <span className={`badge ${badge} inline-flex shrink-0 items-center gap-1`}><Icon size={13} weight="fill" aria-hidden="true" />{label}</span>;
}

function when(value: string | null | undefined, never: string): string {
    return value ? new Date(value).toLocaleString() : never;
}

export default function AdminSystemStatus() {
    const { t } = useTranslation();
    const queryClient = useQueryClient();
    const status = useQuery({ queryKey: ADMIN_SYSTEM_STATUS_KEY, queryFn: () => adminSystemStatusAPI.get(), refetchInterval: 60_000 });
    const markSeen = useMutation({
        mutationFn: (keys?: string[]) => adminSystemStatusAPI.markSeen(keys),
        onSuccess: () => queryClient.invalidateQueries({ queryKey: ADMIN_SYSTEM_STATUS_KEY }),
    });
    const data = status.data;
    const never = t('admin.systemStatus.never');
    const level = (check: AdminSystemStatusCheck) => t(`admin.systemStatus.levels.${displayLevel(check)}`);

    const checks = data?.checks ?? [];
    const failing = checks.filter((check) => check.status === 'FAIL').length;
    const attention = checks.filter((check) => check.status === 'WARN' || (check.status !== 'FAIL' && displayLevel(check) === 'UNCHECKED')).length;
    const open = checks.filter((check) => check.status === 'WARN' || check.status === 'FAIL').sort((a, b) => Number(b.status === 'FAIL') - Number(a.status === 'FAIL'));
    const resolved = checks.filter((check) => check.status === 'OK' && check.resolvedAt && Date.now() - new Date(check.resolvedAt).getTime() < RESOLVED_VISIBLE_MS);

    const bannerLevel: Display = !data ? 'UNCHECKED' : data.monitorStale || failing ? 'FAIL' : attention ? 'WARN' : 'OK';
    const staleMinutes = data?.lastCheckedAt ? Math.max(1, Math.round((Date.now() - new Date(data.lastCheckedAt).getTime()) / 60_000)) : 0;
    const bannerText = !data ? '' : data.monitorStale
        ? (data.lastCheckedAt ? t('admin.systemStatus.banner.stale', { minutes: staleMinutes }) : t('admin.systemStatus.banner.never'))
        : failing ? t('admin.systemStatus.banner.fail', { count: failing })
            : attention ? t('admin.systemStatus.banner.warn', { count: attention })
                : t('admin.systemStatus.banner.ok');

    /** Failing parts and numbers only; the table holds nothing else. */
    const detailOf = (check: AdminSystemStatusCheck): string => {
        if (check.key === 'app-errors') return t('admin.systemStatus.errorCount', { count: check.values.count15m ?? 0 });
        if (check.key === 'app-ai') return t('admin.systemStatus.aiCalls', { failed: check.values.failed30m ?? 0, calls: check.values.calls30m ?? 0 });
        return Object.entries(check.parts)
            .filter(([, partLevel]) => partLevel !== 'OK')
            .map(([part]) => {
                // Container names are technical identifiers, shown as they are.
                const label = check.key === 'host-containers' ? part : t(`admin.systemStatus.parts.${part}`);
                return check.values[part] === undefined ? label : `${label} (${check.values[part]}%)`;
            })
            .join(', ');
    };

    return (
        <div className="space-y-6">
            <header className="flex flex-col gap-3 md:flex-row md:items-end md:justify-between">
                <div>
                    <p className="nav-section mb-2">{t('nav.operations')}</p>
                    <h1 className="text-2xl font-semibold text-n-text">{t('admin.systemStatus.title')}</h1>
                    <p className="mt-1 text-sm text-n-muted">{t('admin.systemStatus.subtitle')}</p>
                </div>
                <Button variant="outline" size="icon" aria-label={t('common.refresh')} onClick={() => void status.refetch()}><ArrowClockwise size={17} aria-hidden="true" /></Button>
            </header>

            {status.isLoading && <p className="text-sm text-n-muted">{t('common.loading')}</p>}
            {status.isError && (
                <div className="card flex items-center justify-between gap-4 p-5 text-sm text-n-crit" role="alert">
                    <span>{t('admin.systemStatus.loadFailed')}</span>
                    <Button variant="outline" size="sm" onClick={() => void status.refetch()}>{t('common.retry')}</Button>
                </div>
            )}

            {data && (
                <>
                    <section className="card flex flex-col gap-3 p-5 sm:flex-row sm:items-center sm:justify-between" aria-label={t('admin.systemStatus.title')}>
                        <div className="space-y-1">
                            <p className="flex items-center gap-2 text-sm font-semibold text-n-text" role="status">
                                <LevelBadge level={bannerLevel} label={t(`admin.systemStatus.levels.${bannerLevel}`)} />
                                {bannerText}
                            </p>
                            {data.lastCheckedAt && <p className="text-xs text-n-muted">{t('admin.systemStatus.banner.lastCheck', { time: when(data.lastCheckedAt, never) })}</p>}
                        </div>
                        {data.unseen > 0 && <Button variant="outline" size="sm" disabled={markSeen.isPending} onClick={() => markSeen.mutate(undefined)}>{t('admin.systemStatus.markAllSeen')}</Button>}
                    </section>
                    {markSeen.isError && <p className="text-sm text-n-crit" role="alert">{t('admin.systemStatus.markFailed')}</p>}

                    <section className="card overflow-hidden" aria-label={t('admin.systemStatus.sections.alerts')}>
                        <h2 className="border-b border-n-border px-5 py-3 text-sm font-semibold text-n-text">{t('admin.systemStatus.sections.alerts')}</h2>
                        {!open.length && <p className="p-5 text-sm text-n-muted">{t('admin.systemStatus.noAlerts')}</p>}
                        <ul className="divide-y divide-n-border">
                            {open.map((check) => (
                                <li key={check.key} className="flex flex-col gap-3 px-5 py-4 sm:flex-row sm:items-start sm:justify-between">
                                    <div className="min-w-0 space-y-1">
                                        <p className="flex flex-wrap items-center gap-2 text-sm font-medium text-n-text">
                                            <LevelBadge level={check.status as Display} label={level(check)} />
                                            {t(`admin.systemStatus.checks.${check.key}`)}
                                        </p>
                                        <p className="break-words text-sm text-n-text-sub">{detailOf(check)}</p>
                                        <p className="text-[11px] text-n-muted">
                                            {t('admin.systemStatus.firstSeen')} {when(check.openedAt, never)} · {t('admin.systemStatus.lastSeen')} {when(check.lastSeenAt, never)} · {t('admin.systemStatus.repeats', { count: check.occurrences })}
                                            {check.reopenCount > 0 && ` · ${t('admin.systemStatus.reopened', { count: check.reopenCount })}`}
                                        </p>
                                        {check.key === 'app-errors' && <Link to="/admin/errors" className="inline-block text-xs text-n-accent underline">{t('admin.systemStatus.openErrorReports')}</Link>}
                                    </div>
                                    {check.seenAt
                                        ? <span className="shrink-0 text-xs text-n-muted">{t('admin.systemStatus.seen')}</span>
                                        : <Button variant="outline" size="sm" disabled={markSeen.isPending} onClick={() => markSeen.mutate([check.key])}>{t('admin.systemStatus.markSeen')}</Button>}
                                </li>
                            ))}
                        </ul>
                    </section>

                    {resolved.length > 0 && (
                        <section className="card overflow-hidden" aria-label={t('admin.systemStatus.sections.resolved')}>
                            <h2 className="border-b border-n-border px-5 py-3 text-sm font-semibold text-n-text">{t('admin.systemStatus.sections.resolved')}</h2>
                            <ul className="divide-y divide-n-border">
                                {resolved.map((check) => (
                                    <li key={check.key} className="flex flex-wrap items-center justify-between gap-2 px-5 py-3 text-sm">
                                        <span className="text-n-text">{t(`admin.systemStatus.checks.${check.key}`)}</span>
                                        <span className="text-xs text-n-muted">{t('admin.systemStatus.resolvedAt')} {when(check.resolvedAt, never)}{check.reopenCount > 0 && ` · ${t('admin.systemStatus.reopened', { count: check.reopenCount })}`}</span>
                                    </li>
                                ))}
                            </ul>
                        </section>
                    )}

                    <section className="card overflow-hidden" aria-label={t('admin.systemStatus.sections.checks')}>
                        <h2 className="border-b border-n-border px-5 py-3 text-sm font-semibold text-n-text">{t('admin.systemStatus.sections.checks')}</h2>
                        <ul className="divide-y divide-n-border">
                            {checks.map((check) => (
                                <li key={check.key} className="flex flex-wrap items-center justify-between gap-2 px-5 py-3 text-sm">
                                    <span className="flex items-center gap-2 text-n-text">
                                        <LevelBadge level={displayLevel(check)} label={level(check)} />
                                        {t(`admin.systemStatus.checks.${check.key}`)}
                                    </span>
                                    <span className="text-xs text-n-muted">{t('admin.systemStatus.lastOk')} {when(check.lastOkAt, never)} · {t('admin.systemStatus.lastChecked')} {when(check.lastCheckedAt, never)}</span>
                                </li>
                            ))}
                        </ul>
                    </section>
                </>
            )}
        </div>
    );
}
