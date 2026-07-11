import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import {
    ArrowRight,
    Buildings,
    Check,
    MagnifyingGlass,
    Pause,
    Play,
    Plus,
    Warning,
    X,
} from '@phosphor-icons/react';
import { tenantsAPI } from '../../services/adminApi';
import { Button } from '../../components/ui/button';

interface Tenant {
    id: string;
    name: string;
    subdomain: string;
    plan: string;
    status?: string;
    isActive: boolean;
    suspendedAt: string | null;
    trialEndsAt: string | null;
    subscriptionEndDate: string | null;
    createdAt: string;
    _count: { users: number; facilities: number; workOrders?: number };
}

interface TenantResponse {
    success?: boolean;
    data?: Tenant[];
    total?: number;
    pagination?: { total?: number };
    totalPages?: number;
    page?: number;
    pageSize?: number;
}

function StatusBadge({ tenant, t }: { tenant: Tenant; t: (key: string) => string }) {
    if (tenant.suspendedAt || tenant.status === 'suspended') return <span className="badge-danger badge"><Warning size={12} />{t('admin.tenants.suspend')}</span>;
    if (tenant.status === 'trial' || (tenant.trialEndsAt && new Date(tenant.trialEndsAt) > new Date())) return <span className="badge-warning badge">{t('admin.tenants.status.trial')}</span>;
    if (!tenant.isActive || tenant.status === 'cancelled') return <span className="badge-neutral badge">{t('common.inactive')}</span>;
    return <span className="badge-success badge"><Check size={12} />{t('common.active')}</span>;
}

function PlanBadge({ plan, t }: { plan: string; t: (key: string) => string }) {
    const label = plan === 'enterprise' ? t('admin.plans.enterprise') : plan === 'professional' || plan === 'pro' ? t('admin.plans.pro') : t('admin.plans.basic');
    return <span className="badge-info badge">{label}</span>;
}

export default function TenantList() {
    const { t } = useTranslation();
    const [params, setParams] = useSearchParams();
    const page = Math.max(1, Number(params.get('page') || '1'));
    const search = params.get('search') || '';
    const plan = params.get('plan') || '';
    const status = params.get('status') || '';
    const [searchInput, setSearchInput] = useState(search);
    const [tenants, setTenants] = useState<Tenant[]>([]);
    const [total, setTotal] = useState(0);
    const [totalPages, setTotalPages] = useState(1);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState(false);
    const [pendingAction, setPendingAction] = useState<{ type: 'suspend' | 'activate'; tenant: Tenant } | null>(null);
    const [reason, setReason] = useState('');
    const pageSize = 20;

    const updateParams = (updates: Record<string, string | undefined>) => {
        const next = new URLSearchParams(params);
        Object.entries(updates).forEach(([key, value]) => {
            if (value) next.set(key, value);
            else next.delete(key);
        });
        setParams(next);
    };

    const loadTenants = useCallback(async () => {
        setLoading(true);
        setError(false);
        try {
            const result = await tenantsAPI.getAll({ page, pageSize, search: search || undefined, plan: plan || undefined, status: status || undefined }) as TenantResponse;
            const rows = result.data || [];
            setTenants(rows);
            setTotal(result.total ?? result.pagination?.total ?? rows.length);
            setTotalPages(result.totalPages || Math.max(1, Math.ceil((result.total ?? rows.length) / pageSize)));
        } catch {
            setError(true);
        } finally {
            setLoading(false);
        }
    }, [page, pageSize, plan, search, status]);

    useEffect(() => { void loadTenants(); }, [loadTenants]);
    useEffect(() => { setSearchInput(search); }, [search]);

    const applySearch = (event: React.FormEvent) => {
        event.preventDefault();
        updateParams({ search: searchInput.trim(), page: '1' });
    };

    const hasFilters = Boolean(search || plan || status);
    const summary = useMemo(() => `${total.toLocaleString()} ${t('common.records')}`, [t, total]);

    const executeAction = async () => {
        if (!pendingAction) return;
        try {
            if (pendingAction.type === 'suspend') await tenantsAPI.suspend(pendingAction.tenant.id, reason.trim());
            else await tenantsAPI.activate(pendingAction.tenant.id);
            setPendingAction(null);
            setReason('');
            await loadTenants();
        } catch {
            setError(true);
        }
    };

    return (
        <div className="space-y-6">
            <div className="flex flex-col gap-4 md:flex-row md:items-end md:justify-between">
                <div>
                    <p className="nav-section mb-2">{t('nav.management')}</p>
                    <h1 className="text-2xl font-semibold tracking-tight text-n-text sm:text-3xl">{t('admin.nav.tenants')}</h1>
                    <p className="mt-1 text-sm text-n-muted">{summary}</p>
                </div>
                <Link to="/admin/tenants/new"><Button leftIcon={<Plus size={17} />}>{t('admin.tenants.list.newTenant')}</Button></Link>
            </div>

            <section className="card p-4">
                <div className="flex flex-col gap-3 lg:flex-row lg:items-center">
                    <form onSubmit={applySearch} className="relative flex-1">
                        <MagnifyingGlass size={17} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-n-muted" aria-hidden="true" />
                        <input value={searchInput} onChange={(event) => setSearchInput(event.target.value)} className="input h-11 w-full pl-10 pr-24" placeholder={t('admin.tenants.list.searchPlaceholder')} aria-label={t('common.search')} />
                        <button type="submit" className="absolute right-1.5 top-1.5 h-8 rounded-btn bg-n-accent px-3 text-xs font-semibold text-white hover:bg-n-accent-strong">{t('common.search')}</button>
                    </form>
                    <div className="flex flex-wrap gap-2">
                        <select value={plan} onChange={(event) => updateParams({ plan: event.target.value, page: '1' })} className="select h-11 min-w-[150px]" aria-label={t('admin.tenants.plan')}>
                            <option value="">{t('admin.tenants.list.allPlans')}</option>
                            <option value="free">{t('admin.plans.basic')}</option>
                            <option value="starter">{t('admin.plans.basic')}</option>
                            <option value="professional">{t('admin.plans.pro')}</option>
                            <option value="enterprise">{t('admin.plans.enterprise')}</option>
                        </select>
                        <select value={status} onChange={(event) => updateParams({ status: event.target.value, page: '1' })} className="select h-11 min-w-[150px]" aria-label={t('common.status')}>
                            <option value="">{t('common.all')}</option>
                            <option value="active">{t('common.active')}</option>
                            <option value="trial">{t('admin.tenants.status.trial')}</option>
                            <option value="suspended">{t('admin.tenants.suspend')}</option>
                            <option value="cancelled">{t('common.inactive')}</option>
                        </select>
                        {hasFilters && <Button variant="ghost" size="icon" onClick={() => setParams(new URLSearchParams())} aria-label={t('common.clearFilters')}><X size={17} /></Button>}
                    </div>
                </div>
            </section>

            {error && <div className="flex items-center justify-between gap-3 rounded-card border border-n-crit/30 bg-n-crit/10 px-4 py-3 text-sm text-n-crit" role="alert"><span>{t('common.connectionError')}</span><Button variant="outline" size="sm" onClick={() => void loadTenants()}>{t('common.retry')}</Button></div>}

            <section className="table-card">
                {loading ? (
                    <div className="space-y-3 p-5" aria-busy="true"><div className="skeleton h-12" /><div className="skeleton h-12" /><div className="skeleton h-12" /><div className="skeleton h-12" /></div>
                ) : tenants.length === 0 ? (
                    <div className="flex min-h-[280px] flex-col items-center justify-center gap-3 px-5 text-center"><Buildings size={30} className="text-n-muted" /><p className="text-sm text-n-muted">{hasFilters ? t('common.noItemsFound') : t('common.noData')}</p></div>
                ) : (
                    <>
                        <div className="hidden overflow-x-auto md:block">
                            <table className="w-full">
                                <thead><tr><th>{t('admin.tenants.list.table.tenant')}</th><th>{t('nav.facilities')}</th><th>{t('admin.tenants.plan')}</th><th>{t('common.status')}</th><th>{t('admin.tenants.maxUsers')}</th><th>{t('common.date')}</th><th>{t('common.actions')}</th></tr></thead>
                                <tbody>
                                    {tenants.map((tenant) => <tr key={tenant.id}>
                                        <td><Link to={`/admin/tenants/${tenant.id}`} className="group flex min-w-[220px] items-center gap-3"><span className="flex h-9 w-9 items-center justify-center rounded-btn bg-n-accent/10 text-n-accent"><Buildings size={17} /></span><span><span className="block font-semibold text-n-text group-hover:text-n-accent">{tenant.name}</span><span className="mt-0.5 block text-xs text-n-muted">{tenant.subdomain}</span></span></Link></td>
                                        <td className="text-n-text-sub">{tenant._count.facilities}</td>
                                        <td><PlanBadge plan={tenant.plan} t={t} /></td>
                                        <td><StatusBadge tenant={tenant} t={t} /></td>
                                        <td className="text-n-text-sub">{tenant._count.users}</td>
                                        <td className="text-n-muted">{new Date(tenant.createdAt).toLocaleDateString()}</td>
                                        <td><div className="flex items-center gap-1"><Link to={`/admin/tenants/${tenant.id}`} className="icon-button" aria-label={t('common.details')}><ArrowRight size={16} /></Link>{tenant.suspendedAt || tenant.status === 'suspended' ? <button type="button" className="icon-button text-n-ok" onClick={() => setPendingAction({ type: 'activate', tenant })} aria-label={t('admin.tenants.activate')}><Play size={16} /></button> : <button type="button" className="icon-button text-n-crit" onClick={() => setPendingAction({ type: 'suspend', tenant })} aria-label={t('admin.tenants.suspend')}><Pause size={16} /></button>}</div></td>
                                    </tr>)}
                                </tbody>
                            </table>
                        </div>
                        <div className="divide-y divide-n-border md:hidden">
                            {tenants.map((tenant) => <div key={tenant.id} className="space-y-3 p-4"><div className="flex items-start justify-between gap-3"><Link to={`/admin/tenants/${tenant.id}`} className="flex min-w-0 items-center gap-3"><span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-btn bg-n-accent/10 text-n-accent"><Buildings size={17} /></span><span className="min-w-0"><span className="block truncate font-semibold text-n-text">{tenant.name}</span><span className="block truncate text-xs text-n-muted">{tenant.subdomain}</span></span></Link><StatusBadge tenant={tenant} t={t} /></div><div className="grid grid-cols-3 gap-2 text-xs"><div className="rounded-btn bg-n-bg p-2"><span className="block text-n-muted">{t('admin.tenants.plan')}</span><span className="mt-1 block"><PlanBadge plan={tenant.plan} t={t} /></span></div><div className="rounded-btn bg-n-bg p-2"><span className="block text-n-muted">{t('nav.facilities')}</span><span className="mt-1 block font-semibold text-n-text">{tenant._count.facilities}</span></div><div className="rounded-btn bg-n-bg p-2"><span className="block text-n-muted">{t('admin.tenants.maxUsers')}</span><span className="mt-1 block font-semibold text-n-text">{tenant._count.users}</span></div></div><div className="flex justify-end"><Button variant="ghost" size="sm" rightIcon={<ArrowRight size={15} />} onClick={() => setPendingAction({ type: tenant.suspendedAt || tenant.status === 'suspended' ? 'activate' : 'suspend', tenant })}>{tenant.suspendedAt || tenant.status === 'suspended' ? t('admin.tenants.activate') : t('admin.tenants.suspend')}</Button></div></div>)}
                        </div>
                    </>
                )}
            </section>

            {totalPages > 1 && <div className="flex items-center justify-between gap-3 text-sm text-n-muted"><span>{t('admin.tenants.list.pageOf', { page, total: totalPages })}</span><div className="flex gap-2"><Button variant="outline" size="sm" disabled={page <= 1} onClick={() => updateParams({ page: String(page - 1) })}>{t('common.previous')}</Button><Button variant="outline" size="sm" disabled={page >= totalPages} onClick={() => updateParams({ page: String(page + 1) })}>{t('common.next')}</Button></div></div>}

            {pendingAction && <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4" role="dialog" aria-modal="true" aria-labelledby="tenant-action-title"><div className="card w-full max-w-md p-5 shadow-elevated"><div className="flex items-start justify-between gap-4"><div><p className="nav-section mb-2">{t('common.action')}</p><h2 id="tenant-action-title" className="text-lg font-semibold text-n-text">{pendingAction.type === 'suspend' ? t('admin.tenants.suspend') : t('admin.tenants.activate')}</h2><p className="mt-1 text-sm text-n-muted">{pendingAction.tenant.name}</p></div><button type="button" className="icon-button" onClick={() => setPendingAction(null)} aria-label={t('common.close')}><X size={17} /></button></div>{pendingAction.type === 'suspend' && <textarea value={reason} onChange={(event) => setReason(event.target.value)} className="input mt-5 min-h-[100px] w-full resize-y" placeholder={t('admin.tenants.detail.suspendPrompt')} aria-label={t('admin.tenants.detail.suspendPrompt')} /> }<div className="mt-5 flex justify-end gap-2"><Button variant="ghost" onClick={() => setPendingAction(null)}>{t('common.cancel')}</Button><Button variant={pendingAction.type === 'suspend' ? 'destructive' : 'default'} onClick={() => void executeAction()}>{pendingAction.type === 'suspend' ? t('admin.tenants.suspend') : t('admin.tenants.activate')}</Button></div></div></div>}
        </div>
    );
}
