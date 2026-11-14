import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { ChartLineUp, Check, PaperPlaneTilt, Plus, WarningCircle } from '@phosphor-icons/react';
import { adminUsageAPI } from '../../services/adminApi';
import { useAdminCan } from '../../store/adminStore';
import AdminScopeSelector from '../../components/admin/AdminScopeSelector';
import { Button } from '../../components/ui/button';

const METRICS = ['REQUEST_COUNT', 'ERROR_RATE', 'P95_LATENCY_MS', 'REQUEST_BYTES', 'RESPONSE_BYTES', 'BLOCKED_REQUEST_COUNT'] as const;
const SCOPES = ['COMPANY', 'USER', 'FACILITY', 'ROUTE'] as const;
const WINDOWS = ['MINUTE', 'HOUR', 'DAY'] as const;

export default function AdminUsage() {
    const { t } = useTranslation();
    const canManage = useAdminCan('threshold.manage');
    const queryClient = useQueryClient();
    const [companyId, setCompanyId] = useState('');
    const [form, setForm] = useState({ name: '', scope: 'COMPANY', metric: 'REQUEST_COUNT', window: 'HOUR', limit: '1000' });
    const usage = useQuery({ queryKey: ['admin', 'usage', companyId], queryFn: () => adminUsageAPI.overview(companyId ? { companyId } : {}) });
    const thresholds = useQuery({ queryKey: ['admin', 'usage', 'thresholds', companyId], queryFn: () => adminUsageAPI.thresholds(companyId || undefined) });
    const alerts = useQuery({ queryKey: ['admin', 'usage', 'alerts', companyId], queryFn: () => adminUsageAPI.alerts(companyId ? { companyId, status: 'OPEN' } : { status: 'OPEN' }) });
    const createThreshold = useMutation({ mutationFn: () => adminUsageAPI.createThreshold({ companyId, ...form, limit: Number(form.limit) }), onSuccess: () => { setForm((current) => ({ ...current, name: '' })); void queryClient.invalidateQueries({ queryKey: ['admin', 'usage'] }); } });
    const acknowledge = useMutation({ mutationFn: adminUsageAPI.acknowledgeAlert, onSuccess: () => void queryClient.invalidateQueries({ queryKey: ['admin', 'usage', 'alerts'] }) });
    const notify = useMutation({ mutationFn: (id: string) => adminUsageAPI.notifyAlert(id, { title: t('admin.usage.notifyTitle'), message: t('admin.usage.notifyMessage') }) });
    const data = usage.data;

    return (
        <div className="space-y-6">
            <header className="flex flex-col gap-3 md:flex-row md:items-end md:justify-between">
                <div><p className="nav-section mb-2">{t('nav.operations')}</p><h1 className="text-2xl font-semibold tracking-tight text-n-text sm:text-3xl">{t('admin.usage.title')}</h1><p className="mt-1 max-w-2xl text-sm text-n-muted">{t('admin.usage.subtitle')}</p></div>
                <div className="w-full md:w-72"><AdminScopeSelector companyId={companyId} onCompanyChange={setCompanyId} /></div>
            </header>

            {usage.isError ? <section className="card p-6 text-sm text-n-crit" role="alert"><WarningCircle size={18} className="mr-2 inline" aria-hidden="true" />{t('admin.usage.loadFailed')}</section> : (
                <>
                    <section className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
                        <div className="card p-5"><p className="nav-section">{t('admin.usage.requests')}</p><p className="mt-2 text-2xl font-semibold text-n-text">{data?.totals.requests ?? 0}</p></div>
                        <div className="card p-5"><p className="nav-section">{t('admin.usage.errorRate')}</p><p className="mt-2 text-2xl font-semibold text-n-text">{((data?.totals.errorRate ?? 0) * 100).toFixed(2)}%</p></div>
                        <div className="card p-5"><p className="nav-section">{t('admin.usage.avgLatency')}</p><p className="mt-2 text-2xl font-semibold text-n-text">{Math.round(data?.totals.avgLatencyMs ?? 0)} ms</p></div>
                        <div className="card p-5"><p className="nav-section">{t('admin.usage.p95Latency')}</p><p className="mt-2 text-2xl font-semibold text-n-text">{Math.round(data?.totals.p95LatencyMs ?? 0)} ms</p></div>
                    </section>

                    <section className="card overflow-hidden">
                        <div className="flex items-center gap-3 border-b border-n-border px-5 py-4"><ChartLineUp size={20} className="text-n-accent" aria-hidden="true" /><h2 className="text-sm font-semibold text-n-text">{t('admin.usage.companies')}</h2></div>
                        <div className="overflow-x-auto"><table className="w-full text-left text-sm"><thead className="bg-n-surface text-xs text-n-muted"><tr><th scope="col" className="px-5 py-3">{t('admin.activity.company')}</th><th scope="col" className="px-5 py-3">{t('admin.usage.requests')}</th><th scope="col" className="px-5 py-3">{t('admin.usage.errors')}</th><th scope="col" className="px-5 py-3">{t('admin.usage.blocked')}</th><th scope="col" className="px-5 py-3">{t('admin.usage.avgLatency')}</th></tr></thead><tbody className="divide-y divide-n-border">{(data?.companies ?? []).map((row) => <tr key={row.company.id}><td className="px-5 py-3 font-medium text-n-text">{row.company.name}</td><td className="px-5 py-3 text-n-text-sub">{row.requests}</td><td className="px-5 py-3 text-n-text-sub">{row.errors}</td><td className="px-5 py-3 text-n-text-sub">{row.blocked}</td><td className="px-5 py-3 text-n-text-sub">{Math.round(row.avgLatencyMs)} ms</td></tr>)}{!data?.companies.length && <tr><td colSpan={5} className="px-5 py-8 text-center text-sm text-n-muted">{t('admin.usage.noData')}</td></tr>}</tbody></table></div>
                    </section>

                    <section className="grid gap-6 lg:grid-cols-2">
                        <div className="card overflow-hidden"><div className="border-b border-n-border px-5 py-4"><h2 className="text-sm font-semibold text-n-text">{t('admin.usage.users')}</h2></div><div className="divide-y divide-n-border">{(data?.users ?? []).slice(0, 20).map((row) => <div key={row.user?.id} className="flex items-center justify-between gap-4 px-5 py-3 text-sm"><div><p className="font-medium text-n-text">{row.user?.name}</p><p className="text-xs text-n-muted">{row.company.name} · {row.user?.email}</p></div><span className="text-n-text-sub">{row.requests} {t('admin.usage.requests').toLocaleLowerCase()}</span></div>)}{!data?.users.length && <p className="p-5 text-sm text-n-muted">{t('admin.usage.noData')}</p>}</div></div>
                        <div className="card overflow-hidden"><div className="border-b border-n-border px-5 py-4"><h2 className="text-sm font-semibold text-n-text">{t('admin.usage.alerts')}</h2></div><div className="divide-y divide-n-border">{(alerts.data ?? []).map((alert) => <div key={alert.id} className="space-y-3 px-5 py-4"><div className="flex items-start justify-between gap-3"><div><p className="text-sm font-medium text-n-text">{alert.threshold.name}</p><p className="mt-1 text-xs text-n-muted">{alert.company.name} · {alert.message}</p></div><span className="badge border border-n-warn/35 bg-n-warn/10 text-n-warn">{alert.value} / {alert.limit}</span></div>{canManage && <div className="flex gap-2"><Button variant="outline" size="sm" leftIcon={<Check size={14} aria-hidden="true" />} loading={acknowledge.isPending} onClick={() => acknowledge.mutate(alert.id)}>{t('admin.usage.acknowledge')}</Button><Button variant="outline" size="sm" leftIcon={<PaperPlaneTilt size={14} aria-hidden="true" />} loading={notify.isPending} onClick={() => notify.mutate(alert.id)}>{t('admin.usage.notify')}</Button></div>}</div>)}{!alerts.data?.length && <p className="p-5 text-sm text-n-muted">{t('admin.usage.noData')}</p>}</div></div>
                    </section>

                    <section className="card p-5 sm:p-6"><div className="flex items-center justify-between gap-4"><div><h2 className="text-sm font-semibold text-n-text">{t('admin.usage.thresholds')}</h2><p className="mt-1 text-xs text-n-muted">{t('admin.usage.subtitle')}</p></div><Plus size={18} className="text-n-accent" aria-hidden="true" /></div>{canManage && <div className="mt-5 grid gap-3 md:grid-cols-2 lg:grid-cols-3"><label><span className="label">{t('admin.usage.thresholdName')}</span><input className="input mt-2 w-full" value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} placeholder={t('admin.usage.thresholdNamePlaceholder')} /></label><label><span className="label">{t('admin.usage.scope')}</span><select className="select mt-2 w-full" value={form.scope} onChange={(event) => setForm({ ...form, scope: event.target.value })}>{SCOPES.map((value) => <option key={value} value={value}>{t(`admin.usage.scopeLabels.${value}`)}</option>)}</select></label><label><span className="label">{t('admin.usage.metric')}</span><select className="select mt-2 w-full" value={form.metric} onChange={(event) => setForm({ ...form, metric: event.target.value })}>{METRICS.map((value) => <option key={value} value={value}>{t(`admin.usage.metricLabels.${value}`)}</option>)}</select></label><label><span className="label">{t('admin.usage.window')}</span><select className="select mt-2 w-full" value={form.window} onChange={(event) => setForm({ ...form, window: event.target.value })}>{WINDOWS.map((value) => <option key={value} value={value}>{t(`admin.usage.windowLabels.${value}`)}</option>)}</select></label><label><span className="label">{t('admin.usage.limit')}</span><input className="input mt-2 w-full" type="number" min="1" value={form.limit} onChange={(event) => setForm({ ...form, limit: event.target.value })} /></label><div className="flex items-end"><Button className="w-full" disabled={!companyId || !form.name || createThreshold.isPending} loading={createThreshold.isPending} onClick={() => createThreshold.mutate()}>{t('admin.usage.save')}</Button></div></div>}<div className="mt-5 divide-y divide-n-border border-t border-n-border">{(thresholds.data ?? []).map((threshold) => <div key={threshold.id} className="flex items-center justify-between gap-3 py-3 text-sm"><span className="text-n-text">{threshold.name}</span><span className="text-xs text-n-muted">{t(`admin.usage.metricLabels.${threshold.metric}`)} · {threshold.limit}</span></div>)}</div></section>
                </>
            )}
        </div>
    );
}
