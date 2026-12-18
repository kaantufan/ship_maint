import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { ArrowClockwise, Bug } from '@phosphor-icons/react';
import { adminErrorsAPI } from '../../services/adminApi';
import { Button } from '../../components/ui/button';

type Source = 'server' | 'browser';
// Server errors first: browser reports come from a public endpoint and are a separate, opt-in tab.
const SOURCES: Source[] = ['server', 'browser'];
const PERIODS = [1, 7, 30];

function releaseLabel(release: string | null, releaseSource: 'server' | 'client', unknown: string, clientReported: string): string {
    if (!release) return unknown;
    return releaseSource === 'client' ? `${release.slice(0, 12)} (${clientReported})` : release.slice(0, 12);
}

function when(value: string | null | undefined): string {
    return value ? new Date(value).toLocaleString() : '—';
}

/**
 * Error reports carry browser- and exception-supplied text. Everything here is
 * rendered as React text (pre blocks for stacks), never as HTML or as a link.
 */
export default function AdminErrors() {
    const { t } = useTranslation();
    const [source, setSource] = useState<Source>('server');
    const [days, setDays] = useState(7);
    const [selectedId, setSelectedId] = useState('');
    const groups = useQuery({ queryKey: ['admin', 'errors', source, days], queryFn: () => adminErrorsAPI.groups({ source, days, limit: 50 }) });
    const detail = useQuery({ queryKey: ['admin', 'errors', 'detail', selectedId], queryFn: () => adminErrorsAPI.get(selectedId), enabled: Boolean(selectedId) });
    const unknown = t('admin.errorReports.unknown');
    const item = detail.data;

    return (
        <div className="space-y-6">
            <header className="flex flex-col gap-3 md:flex-row md:items-end md:justify-between">
                <div>
                    <p className="nav-section mb-2">{t('nav.operations')}</p>
                    <h1 className="text-2xl font-semibold text-n-text">{t('admin.errorReports.title')}</h1>
                    <p className="mt-1 text-sm text-n-muted">{t('admin.errorReports.subtitle')}</p>
                </div>
                <div className="flex flex-wrap items-end gap-2">
                    <div className="flex rounded-btn border border-n-border bg-n-panel p-1" role="group" aria-label={t('admin.errorReports.source')}>
                        {SOURCES.map((value) => <Button key={value} type="button" size="sm" variant={source === value ? 'default' : 'ghost'} aria-pressed={source === value} onClick={() => { setSource(value); setSelectedId(''); }}>{t(`admin.errorReports.sources.${value}`)}</Button>)}
                    </div>
                    <label className="text-sm"><span className="label">{t('admin.errorReports.period')}</span>
                        <select className="select mt-2" value={days} onChange={(event) => { setDays(Number(event.target.value)); setSelectedId(''); }}>
                            {PERIODS.map((value) => <option key={value} value={value}>{value} {t('common.days')}</option>)}
                        </select>
                    </label>
                    <Button variant="outline" size="icon" aria-label={t('common.refresh')} onClick={() => { void groups.refetch(); if (selectedId) void detail.refetch(); }}><ArrowClockwise size={17} aria-hidden="true" /></Button>
                </div>
            </header>
            <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
                <section className="card overflow-hidden">
                    {groups.isLoading && <p className="p-5 text-sm text-n-muted">{t('common.loading')}</p>}
                    {groups.isError && <div className="flex items-center justify-between gap-4 p-5 text-sm text-n-crit" role="alert"><span>{t('admin.errorReports.loadFailed')}</span><Button variant="outline" size="sm" onClick={() => void groups.refetch()}>{t('common.retry')}</Button></div>}
                    {!groups.isLoading && !groups.isError && !groups.data?.length && <p className="p-5 text-sm text-n-muted">{t('admin.errorReports.empty')}</p>}
                    <ul className="divide-y divide-n-border">
                        {(groups.data ?? []).map((group) => (
                            <li key={`${group.type}:${group.id}`}>
                                <button type="button" disabled={!group.id} onClick={() => group.id && setSelectedId(group.id)} className={`block w-full px-5 py-4 text-left ${selectedId && selectedId === group.id ? 'bg-n-accent/10' : ''}`}>
                                    <div className="flex items-start justify-between gap-3">
                                        <p className="min-w-0 break-words font-mono text-xs text-n-text">{group.message ?? unknown}</p>
                                        <span className="badge badge-danger shrink-0 tabular-nums">{group.count}</span>
                                    </div>
                                    <p className="mt-2 text-[11px] text-n-muted">
                                        {group.type ?? unknown} · {t('admin.errorReports.firstSeen')} {when(group.firstSeen)} · {t('admin.errorReports.lastSeen')} {when(group.lastSeen)}
                                    </p>
                                    <p className="mt-1 text-[11px] text-n-muted">
                                        {t('admin.errorReports.tenants')}: {group.tenantCount ? group.tenants.map((tenant) => tenant.name ?? unknown).join(', ') + (group.tenantCount > group.tenants.length ? ` +${group.tenantCount - group.tenants.length}` : '') : unknown}
                                        {' · '}{t('admin.errorReports.users')}: {group.userCount}
                                        {' · '}{t('admin.errorReports.release')}: <span className="font-mono">{releaseLabel(group.release, group.releaseSource, unknown, t('admin.errorReports.clientReported'))}</span>
                                    </p>
                                </button>
                            </li>
                        ))}
                    </ul>
                </section>
                <section className="card min-h-[360px] overflow-hidden">
                    {detail.isLoading && <p className="p-5 text-sm text-n-muted">{t('common.loading')}</p>}
                    {detail.isError && <div className="flex items-center justify-between gap-4 p-5 text-sm text-n-crit" role="alert"><span>{t('admin.errorReports.loadFailed')}</span><Button variant="outline" size="sm" onClick={() => void detail.refetch()}>{t('common.retry')}</Button></div>}
                    {!selectedId && <div className="flex min-h-[360px] flex-col items-center justify-center p-6 text-center text-sm text-n-muted"><Bug size={32} className="mb-3 text-n-accent" aria-hidden="true" />{t('admin.errorReports.select')}</div>}
                    {item && (
                        <div className="space-y-4 p-5 text-sm">
                            <div>
                                <p className="break-words font-mono text-xs text-n-text">{item.message ?? unknown}</p>
                                <p className="mt-2 text-[11px] text-n-muted">{item.type ?? unknown} · {item.severity} · {item.method ?? ''} {item.endpoint ?? ''} {item.statusCode ?? ''}</p>
                            </div>
                            <dl className="grid grid-cols-2 gap-3 text-xs">
                                <div><dt className="label">{t('admin.errorReports.count')}</dt><dd className="mt-1 tabular-nums text-n-text">{item.stats.count}</dd></div>
                                <div><dt className="label">{t('admin.errorReports.release')}</dt><dd className="mt-1 font-mono text-n-text">{releaseLabel(item.release, item.releaseSource, unknown, t('admin.errorReports.clientReported'))}</dd></div>
                                <div><dt className="label">{t('admin.errorReports.firstSeen')}</dt><dd className="mt-1 text-n-text">{when(item.stats.firstSeen)}</dd></div>
                                <div><dt className="label">{t('admin.errorReports.lastSeen')}</dt><dd className="mt-1 text-n-text">{when(item.stats.lastSeen)}</dd></div>
                                <div><dt className="label">{t('admin.errorReports.tenants')}</dt><dd className="mt-1 break-words text-n-text">{item.company?.name ?? unknown}</dd></div>
                                <div><dt className="label">{t('admin.errorReports.users')}</dt><dd className="mt-1 break-words text-n-text">{item.user?.name ?? unknown}</dd></div>
                            </dl>
                            {item.stackTrace && <div><p className="label">{t('admin.errorReports.stack')}</p><pre className="mt-2 max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-btn bg-n-bg p-3 font-mono text-[11px] text-n-text-sub">{item.stackTrace}</pre></div>}
                            {(item.context.url || item.context.componentStack || item.context.errorCode || item.context.requestId || item.userAgent) && (
                                <div>
                                    <p className="label">{t('admin.errorReports.context')}</p>
                                    <pre className="mt-2 max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-btn bg-n-bg p-3 font-mono text-[11px] text-n-text-sub">{[item.context.url, item.context.errorCode, item.context.requestId, item.userAgent, item.context.componentStack].filter(Boolean).join('\n')}</pre>
                                </div>
                            )}
                            <div>
                                <p className="label">{t('admin.errorReports.occurrences')}</p>
                                <ul className="mt-2 divide-y divide-n-border rounded-btn border border-n-border text-[11px]">
                                    {item.occurrences.map((row) => (
                                        <li key={row.id} className="flex flex-wrap justify-between gap-2 px-3 py-2 text-n-muted">
                                            <time dateTime={row.createdAt}>{when(row.createdAt)}</time>
                                            <span className="break-all">{row.company?.name ?? unknown} · {row.endpoint ?? ''} · <span className="font-mono">{releaseLabel(row.release, item.releaseSource, unknown, t('admin.errorReports.clientReported'))}</span></span>
                                        </li>
                                    ))}
                                </ul>
                            </div>
                        </div>
                    )}
                </section>
            </div>
        </div>
    );
}
