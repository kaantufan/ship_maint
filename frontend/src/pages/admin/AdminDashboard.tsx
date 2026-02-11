import { useState, useEffect } from 'react';
import { Link } from 'react-router-dom';
import { tenantsAPI } from '../../services/adminApi';

interface DashboardStats {
    totalTenants: number;
    activeTenants: number;
    totalUsers: number;
    totalFacilities: number;
    trialExpiringSoon: number;
    suspendedTenants: number;
    recentTenants: Array<{
        id: string;
        name: string;
        subdomain: string;
        plan: string;
        createdAt: string;
        _count: { users: number; facilities: number };
    }>;
}

export default function AdminDashboard() {
    const [stats, setStats] = useState<DashboardStats | null>(null);
    const [loading, setLoading] = useState(true);

    useEffect(() => {
        loadStats();
    }, []);

    const loadStats = async () => {
        try {
            const result = await tenantsAPI.getDashboard();
            if (result.success) setStats(result.data);
        } catch (err) {
            console.error('Failed to load dashboard:', err);
        } finally {
            setLoading(false);
        }
    };

    if (loading) {
        return (
            <div className="flex items-center justify-center h-64">
                <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-purple-500" />
            </div>
        );
    }

    if (!stats) return <div className="text-red-400 p-4">Failed to load dashboard</div>;

    const statCards = [
        { label: 'Total Tenants', value: stats.totalTenants, color: 'bg-blue-500', icon: '🏢' },
        { label: 'Active', value: stats.activeTenants, color: 'bg-green-500', icon: '✅' },
        { label: 'Total Users', value: stats.totalUsers, color: 'bg-indigo-500', icon: '👥' },
        { label: 'Total Facilities', value: stats.totalFacilities, color: 'bg-cyan-500', icon: '🚢' },
        { label: 'Trial Expiring', value: stats.trialExpiringSoon, color: 'bg-yellow-500', icon: '⏳' },
        { label: 'Suspended', value: stats.suspendedTenants, color: 'bg-red-500', icon: '🚫' },
    ];

    return (
        <div className="space-y-6">
            <div className="flex items-center justify-between">
                <h1 className="text-2xl font-bold text-gray-900 dark:text-white">Platform Dashboard</h1>
                <Link
                    to="/admin/tenants/new"
                    className="px-4 py-2 bg-purple-600 hover:bg-purple-700 text-white rounded-lg text-sm font-medium transition-colors"
                >
                    + New Tenant
                </Link>
            </div>

            {/* Stats Grid */}
            <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-4">
                {statCards.map((card) => (
                    <div key={card.label} className="bg-white dark:bg-gray-800 rounded-xl p-4 border border-gray-200 dark:border-gray-700">
                        <div className="text-2xl mb-1">{card.icon}</div>
                        <div className="text-2xl font-bold text-gray-900 dark:text-white">{card.value}</div>
                        <div className="text-xs text-gray-500 dark:text-gray-400">{card.label}</div>
                    </div>
                ))}
            </div>

            {/* Recent Tenants */}
            <div className="bg-white dark:bg-gray-800 rounded-xl border border-gray-200 dark:border-gray-700">
                <div className="px-6 py-4 border-b border-gray-200 dark:border-gray-700 flex items-center justify-between">
                    <h2 className="text-lg font-semibold text-gray-900 dark:text-white">Recent Tenants</h2>
                    <Link to="/admin/tenants" className="text-sm text-purple-500 hover:text-purple-400">
                        View All →
                    </Link>
                </div>
                <div className="overflow-x-auto">
                    <table className="w-full">
                        <thead>
                            <tr className="text-left text-xs text-gray-500 dark:text-gray-400 uppercase tracking-wider">
                                <th className="px-6 py-3">Tenant</th>
                                <th className="px-6 py-3">Subdomain</th>
                                <th className="px-6 py-3">Plan</th>
                                <th className="px-6 py-3">Users</th>
                                <th className="px-6 py-3">Facilities</th>
                                <th className="px-6 py-3">Created</th>
                            </tr>
                        </thead>
                        <tbody className="divide-y divide-gray-100 dark:divide-gray-700">
                            {stats.recentTenants?.map((tenant) => (
                                <tr key={tenant.id} className="hover:bg-gray-50 dark:hover:bg-gray-700/50">
                                    <td className="px-6 py-3">
                                        <Link to={`/admin/tenants/${tenant.id}`} className="text-purple-500 hover:text-purple-400 font-medium">
                                            {tenant.name}
                                        </Link>
                                    </td>
                                    <td className="px-6 py-3 text-sm text-gray-600 dark:text-gray-300">{tenant.subdomain}</td>
                                    <td className="px-6 py-3">
                                        <span className={`px-2 py-0.5 text-xs rounded-full font-medium ${
                                            tenant.plan === 'enterprise' ? 'bg-purple-100 text-purple-700 dark:bg-purple-900/30 dark:text-purple-400' :
                                            tenant.plan === 'pro' ? 'bg-blue-100 text-blue-700 dark:bg-blue-900/30 dark:text-blue-400' :
                                            'bg-gray-100 text-gray-700 dark:bg-gray-700 dark:text-gray-300'
                                        }`}>
                                            {tenant.plan}
                                        </span>
                                    </td>
                                    <td className="px-6 py-3 text-sm text-gray-600 dark:text-gray-300">{tenant._count.users}</td>
                                    <td className="px-6 py-3 text-sm text-gray-600 dark:text-gray-300">{tenant._count.facilities}</td>
                                    <td className="px-6 py-3 text-sm text-gray-500 dark:text-gray-400">
                                        {new Date(tenant.createdAt).toLocaleDateString()}
                                    </td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            </div>
        </div>
    );
}
