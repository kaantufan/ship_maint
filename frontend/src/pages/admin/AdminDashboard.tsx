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
        _count?: { users: number; facilities: number };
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
                <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-n-accent" />
            </div>
        );
    }

    if (!stats) return <div className="text-n-crit p-4">Failed to load dashboard</div>;

    const statCards = [
        { label: 'Total Tenants', value: stats.totalTenants, color: 'bg-n-accent', icon: '🏢' },
        { label: 'Active', value: stats.activeTenants, color: 'bg-n-ok', icon: '✅' },
        { label: 'Total Users', value: stats.totalUsers, color: 'bg-n-accent', icon: '👥' },
        { label: 'Total Facilities', value: stats.totalFacilities, color: 'bg-n-accent-light', icon: '🚢' },
        { label: 'Trial Expiring', value: stats.trialExpiringSoon, color: 'bg-n-warn', icon: '⏳' },
        { label: 'Suspended', value: stats.suspendedTenants, color: 'bg-n-crit', icon: '🚫' },
    ];

    return (
        <div className="space-y-6">
            <div className="flex items-center justify-between">
                <h1 className="text-2xl font-bold text-n-text">Platform Dashboard</h1>
                <Link
                    to="/admin/tenants/new"
                    className="px-4 py-2 bg-n-accent hover:bg-n-accent/80 text-white rounded-lg text-sm font-medium transition-colors duration-200 ease-maritime"
                >
                    + New Tenant
                </Link>
            </div>

            {/* Stats Grid */}
            <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-4">
                {statCards.map((card) => (
                    <div key={card.label} className="bg-n-panel rounded-lg p-4 border border-n-border shadow-panel">
                        <div className="text-2xl mb-1">{card.icon}</div>
                        <div className="text-2xl font-bold text-n-text">{card.value}</div>
                        <div className="text-xs text-n-muted">{card.label}</div>
                    </div>
                ))}
            </div>

            {/* Recent Tenants */}
            <div className="bg-n-panel rounded-lg border border-n-border shadow-panel">
                <div className="px-6 py-4 border-b border-n-border flex items-center justify-between">
                    <h2 className="text-lg font-semibold text-n-text">Recent Tenants</h2>
                    <Link to="/admin/tenants" className="text-sm text-n-accent-light hover:text-n-accent transition-colors duration-200 ease-maritime">
                        View All →
                    </Link>
                </div>
                <div className="overflow-x-auto">
                    <table className="w-full">
                        <thead>
                            <tr className="text-left text-xs text-n-muted uppercase tracking-wider">
                                <th className="px-6 py-3">Tenant</th>
                                <th className="px-6 py-3">Subdomain</th>
                                <th className="px-6 py-3">Plan</th>
                                <th className="px-6 py-3">Users</th>
                                <th className="px-6 py-3">Facilities</th>
                                <th className="px-6 py-3">Created</th>
                            </tr>
                        </thead>
                        <tbody className="divide-y divide-n-border">
                            {stats.recentTenants?.map((tenant) => (
                                <tr key={tenant.id} className="hover:bg-n-panel-alt transition-colors duration-200 ease-maritime">
                                    <td className="px-6 py-3">
                                        <Link to={`/admin/tenants/${tenant.id}`} className="text-n-accent-light hover:text-n-accent font-medium transition-colors duration-200 ease-maritime">
                                            {tenant.name}
                                        </Link>
                                    </td>
                                    <td className="px-6 py-3 text-sm text-n-text-sub">{tenant.subdomain}</td>
                                    <td className="px-6 py-3">
                                        <span className={`px-2.5 py-1 text-xs rounded-lg font-bold ${
                                            tenant.plan === 'enterprise' ? 'bg-n-accent/15 text-n-accent-light' :
                                            tenant.plan === 'pro' ? 'bg-n-accent/10 text-n-accent-light' :
                                            'bg-n-panel-alt text-n-text-sub'
                                        }`}>
                                            {tenant.plan}
                                        </span>
                                    </td>
                                    <td className="px-6 py-3 text-sm text-n-text-sub">{tenant._count?.users ?? 0}</td>
                                    <td className="px-6 py-3 text-sm text-n-text-sub">{tenant._count?.facilities ?? 0}</td>
                                    <td className="px-6 py-3 text-sm text-n-muted">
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
