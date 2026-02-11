import { useState, useEffect } from 'react';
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

    useEffect(() => {
        loadTenants();
    }, [page, search, planFilter]);

    const loadTenants = async () => {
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
    };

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
        if (tenant.suspendedAt) return <span className="px-2 py-0.5 text-xs rounded-full bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-400">Suspended</span>;
        if (!tenant.isActive) return <span className="px-2 py-0.5 text-xs rounded-full bg-gray-100 text-gray-700 dark:bg-gray-700 dark:text-gray-400">Inactive</span>;
        if (tenant.trialEndsAt && new Date(tenant.trialEndsAt) > new Date()) {
            return <span className="px-2 py-0.5 text-xs rounded-full bg-yellow-100 text-yellow-700 dark:bg-yellow-900/30 dark:text-yellow-400">Trial</span>;
        }
        return <span className="px-2 py-0.5 text-xs rounded-full bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-400">Active</span>;
    };

    return (
        <div className="space-y-4">
            <div className="flex items-center justify-between">
                <h1 className="text-2xl font-bold text-gray-900 dark:text-white">Tenants</h1>
                <Link
                    to="/admin/tenants/new"
                    className="px-4 py-2 bg-purple-600 hover:bg-purple-700 text-white rounded-lg text-sm font-medium"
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
                    className="flex-1 max-w-sm px-4 py-2 bg-white dark:bg-gray-800 border border-gray-300 dark:border-gray-600 rounded-lg text-sm text-gray-900 dark:text-white"
                />
                <select
                    value={planFilter}
                    onChange={(e) => { setPlanFilter(e.target.value); setPage(1); }}
                    className="px-4 py-2 bg-white dark:bg-gray-800 border border-gray-300 dark:border-gray-600 rounded-lg text-sm text-gray-900 dark:text-white"
                >
                    <option value="">All Plans</option>
                    <option value="basic">Basic</option>
                    <option value="pro">Pro</option>
                    <option value="enterprise">Enterprise</option>
                </select>
            </div>

            {/* Table */}
            <div className="bg-white dark:bg-gray-800 rounded-xl border border-gray-200 dark:border-gray-700 overflow-hidden">
                {loading ? (
                    <div className="flex items-center justify-center h-48">
                        <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-purple-500" />
                    </div>
                ) : (
                    <div className="overflow-x-auto">
                        <table className="w-full">
                            <thead>
                                <tr className="text-left text-xs text-gray-500 dark:text-gray-400 uppercase tracking-wider bg-gray-50 dark:bg-gray-900/50">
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
                            <tbody className="divide-y divide-gray-100 dark:divide-gray-700">
                                {tenants.map((tenant) => (
                                    <tr key={tenant.id} className="hover:bg-gray-50 dark:hover:bg-gray-700/50">
                                        <td className="px-6 py-3">
                                            <Link to={`/admin/tenants/${tenant.id}`} className="text-purple-500 hover:text-purple-400 font-medium">
                                                {tenant.name}
                                            </Link>
                                        </td>
                                        <td className="px-6 py-3 text-sm text-gray-600 dark:text-gray-300 font-mono">
                                            {tenant.subdomain}
                                        </td>
                                        <td className="px-6 py-3">
                                            <span className={`px-2 py-0.5 text-xs rounded-full font-medium ${
                                                tenant.plan === 'enterprise' ? 'bg-purple-100 text-purple-700 dark:bg-purple-900/30 dark:text-purple-400' :
                                                tenant.plan === 'pro' ? 'bg-blue-100 text-blue-700 dark:bg-blue-900/30 dark:text-blue-400' :
                                                'bg-gray-100 text-gray-700 dark:bg-gray-700 dark:text-gray-300'
                                            }`}>
                                                {tenant.plan}
                                            </span>
                                        </td>
                                        <td className="px-6 py-3">{getStatusBadge(tenant)}</td>
                                        <td className="px-6 py-3 text-sm text-gray-600 dark:text-gray-300">{tenant._count.users}</td>
                                        <td className="px-6 py-3 text-sm text-gray-600 dark:text-gray-300">{tenant._count.facilities}</td>
                                        <td className="px-6 py-3 text-sm text-gray-500 dark:text-gray-400">
                                            {new Date(tenant.createdAt).toLocaleDateString()}
                                        </td>
                                        <td className="px-6 py-3">
                                            <div className="flex items-center gap-2">
                                                {tenant.suspendedAt ? (
                                                    <button
                                                        onClick={() => handleActivate(tenant.id)}
                                                        className="text-xs text-green-500 hover:text-green-400"
                                                    >
                                                        Activate
                                                    </button>
                                                ) : (
                                                    <button
                                                        onClick={() => handleSuspend(tenant.id, tenant.name)}
                                                        className="text-xs text-red-500 hover:text-red-400"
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
                        className="px-3 py-1 text-sm rounded-lg bg-gray-200 dark:bg-gray-700 disabled:opacity-50"
                    >
                        Previous
                    </button>
                    <span className="px-3 py-1 text-sm text-gray-600 dark:text-gray-300">
                        Page {page} of {Math.ceil(total / 20)}
                    </span>
                    <button
                        onClick={() => setPage(p => p + 1)}
                        disabled={page >= Math.ceil(total / 20)}
                        className="px-3 py-1 text-sm rounded-lg bg-gray-200 dark:bg-gray-700 disabled:opacity-50"
                    >
                        Next
                    </button>
                </div>
            )}
        </div>
    );
}
