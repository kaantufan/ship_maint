import { useState, useEffect, useCallback } from 'react';
import { Link } from 'react-router-dom';
import { tenantsAPI } from '../../services/adminApi';

interface Tenant {
    id: string;
    name: string;
    subdomain: string;
    plan: string;
    isActive: boolean;
    suspendedAt: string | null;
    trialEndsAt: string | null;
    subscriptionEndDate: string | null;
    createdAt: string;
    _count: { users: number; facilities: number };
}

export default function TenantList() {
    const [tenants, setTenants] = useState<Tenant[]>([]);
    const [loading, setLoading] = useState(true);
    const [search, setSearch] = useState('');
    const [planFilter, setPlanFilter] = useState('');
    const [page, setPage] = useState(1);
    const [total, setTotal] = useState(0);

    const loadTenants = useCallback(async () => {
        setLoading(true);
        try {
            const params: any = { page };
            if (search) params.search = search;
            if (planFilter) params.plan = planFilter;

            const result = await tenantsAPI.getAll(params);
            if (result.success) {
                setTenants(result.data);
                setTotal(result.pagination?.total || result.data.length);
            }
        } catch (err) {
            console.error('Failed to load tenants:', err);
        } finally {
            setLoading(false);
        }
    }, [page, search, planFilter]);

    useEffect(() => {
        loadTenants();
    }, [loadTenants]);

    const handleSuspend = async (id: string, name: string) => {
        const reason = prompt(`Reason for suspending "${name}":`);
        if (!reason) return;
        try {
            await tenantsAPI.suspend(id, reason);
            loadTenants();
        } catch (err) {
            console.error('Failed to suspend tenant:', err);
        }
    };

    const handleActivate = async (id: string) => {
        try {
            await tenantsAPI.activate(id);
            loadTenants();
        } catch (err) {
            console.error('Failed to activate tenant:', err);
        }
    };

    const getStatusBadge = (tenant: Tenant) => {
        if (tenant.suspendedAt) return <span className="px-2.5 py-1 text-xs font-bold rounded-lg bg-n-crit/15 text-n-crit">Suspended</span>;
        if (!tenant.isActive) return <span className="px-2.5 py-1 text-xs font-bold rounded-lg bg-n-panel-alt text-n-muted">Inactive</span>;
        if (tenant.trialEndsAt && new Date(tenant.trialEndsAt) > new Date()) {
            return <span className="px-2.5 py-1 text-xs font-bold rounded-lg bg-n-warn/15 text-n-warn">Trial</span>;
        }
        return <span className="px-2.5 py-1 text-xs font-bold rounded-lg bg-n-ok/15 text-n-ok">Active</span>;
    };

    return (
        <div className="space-y-4">
            <div className="flex items-center justify-between">
                <h1 className="text-2xl font-bold text-n-text">Tenants</h1>
                <Link
                    to="/admin/tenants/new"
                    className="px-4 py-2 bg-n-accent hover:bg-n-accent/80 text-white rounded-lg text-sm font-medium transition-colors duration-200 ease-maritime"
                >
                    + New Tenant
                </Link>
            </div>

            {/* Filters */}
            <div className="flex gap-3">
                <input
                    type="text"
                    value={search}
                    onChange={(e) => { setSearch(e.target.value); setPage(1); }}
                    placeholder="Search tenants..."
                    className="flex-1 max-w-sm px-4 py-2 bg-n-panel border border-n-border rounded-lg text-sm text-n-text focus:ring-2 focus:ring-n-accent focus:border-transparent transition-colors duration-200 ease-maritime"
                />
                <select
                    value={planFilter}
                    onChange={(e) => { setPlanFilter(e.target.value); setPage(1); }}
                    className="px-4 py-2 bg-n-panel border border-n-border rounded-lg text-sm text-n-text focus:ring-2 focus:ring-n-accent focus:border-transparent transition-colors duration-200 ease-maritime"
                >
                    <option value="">All Plans</option>
                    <option value="basic">Basic</option>
                    <option value="pro">Pro</option>
                    <option value="enterprise">Enterprise</option>
                </select>
            </div>

            {/* Table */}
            <div className="bg-n-panel rounded-lg border border-n-border shadow-panel overflow-hidden">
                {loading ? (
                    <div className="flex items-center justify-center h-48">
                        <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-n-accent" />
                    </div>
                ) : (
                    <div className="overflow-x-auto">
                        <table className="w-full">
                            <thead>
                                <tr className="text-left text-xs text-n-muted uppercase tracking-wider bg-n-panel-alt">
                                    <th className="px-6 py-3">Tenant</th>
                                    <th className="px-6 py-3">Subdomain</th>
                                    <th className="px-6 py-3">Plan</th>
                                    <th className="px-6 py-3">Status</th>
                                    <th className="px-6 py-3">Users</th>
                                    <th className="px-6 py-3">Facilities</th>
                                    <th className="px-6 py-3">Created</th>
                                    <th className="px-6 py-3">Actions</th>
                                </tr>
                            </thead>
                            <tbody className="divide-y divide-n-border">
                                {tenants.map((tenant) => (
                                    <tr key={tenant.id} className="hover:bg-n-panel-alt transition-colors duration-200 ease-maritime">
                                        <td className="px-6 py-3">
                                            <Link to={`/admin/tenants/${tenant.id}`} className="text-n-accent-light hover:text-n-accent font-medium transition-colors duration-200 ease-maritime">
                                                {tenant.name}
                                            </Link>
                                        </td>
                                        <td className="px-6 py-3 text-sm text-n-text-sub font-mono">
                                            {tenant.subdomain}
                                        </td>
                                        <td className="px-6 py-3">
                                            <span className={`px-2.5 py-1 text-xs rounded-lg font-bold ${
                                                tenant.plan === 'enterprise' ? 'bg-n-accent/15 text-n-accent-light' :
                                                tenant.plan === 'pro' ? 'bg-n-accent/10 text-n-accent-light' :
                                                'bg-n-panel-alt text-n-text-sub'
                                            }`}>
                                                {tenant.plan}
                                            </span>
                                        </td>
                                        <td className="px-6 py-3">{getStatusBadge(tenant)}</td>
                                        <td className="px-6 py-3 text-sm text-n-text-sub">{tenant._count.users}</td>
                                        <td className="px-6 py-3 text-sm text-n-text-sub">{tenant._count.facilities}</td>
                                        <td className="px-6 py-3 text-sm text-n-muted">
                                            {new Date(tenant.createdAt).toLocaleDateString()}
                                        </td>
                                        <td className="px-6 py-3">
                                            <div className="flex items-center gap-2">
                                                {tenant.suspendedAt ? (
                                                    <button
                                                        onClick={() => handleActivate(tenant.id)}
                                                        className="text-xs text-n-ok hover:text-n-ok/70 transition-colors duration-200 ease-maritime"
                                                    >
                                                        Activate
                                                    </button>
                                                ) : (
                                                    <button
                                                        onClick={() => handleSuspend(tenant.id, tenant.name)}
                                                        className="text-xs text-n-crit hover:text-n-crit/70 transition-colors duration-200 ease-maritime"
                                                    >
                                                        Suspend
                                                    </button>
                                                )}
                                            </div>
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                )}
            </div>

            {/* Pagination */}
            {total > 20 && (
                <div className="flex justify-center gap-2">
                    <button
                        onClick={() => setPage(p => Math.max(1, p - 1))}
                        disabled={page === 1}
                        className="px-3 py-1 text-sm rounded-lg bg-n-panel-alt text-n-text-sub disabled:opacity-50 hover:bg-n-panel transition-colors duration-200 ease-maritime"
                    >
                        Previous
                    </button>
                    <span className="px-3 py-1 text-sm text-n-text-sub">
                        Page {page} of {Math.ceil(total / 20)}
                    </span>
                    <button
                        onClick={() => setPage(p => p + 1)}
                        disabled={page >= Math.ceil(total / 20)}
                        className="px-3 py-1 text-sm rounded-lg bg-n-panel-alt text-n-text-sub disabled:opacity-50 hover:bg-n-panel transition-colors duration-200 ease-maritime"
                    >
                        Next
                    </button>
                </div>
            )}
        </div>
    );
}
