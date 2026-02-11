import { useState, useEffect } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { tenantsAPI } from '../../services/adminApi';
import { useAdminStore } from '../../store/adminStore';
import { useAuthStore } from '../../store/authStore';

interface TenantDetail {
    id: string;
    name: string;
    subdomain: string;
    logoUrl: string | null;
    plan: string;
    maxUsers: number;
    maxFacilities: number;
    billingEmail: string | null;
    features: Record<string, boolean>;
    subscriptionStartDate: string | null;
    subscriptionEndDate: string | null;
    trialEndsAt: string | null;
    suspendedAt: string | null;
    suspendedReason: string | null;
    isActive: boolean;
    createdAt: string;
    _count: { users: number; facilities: number };
    domains: Array<{
        id: string;
        domain: string;
        isVerified: boolean;
        verifiedAt: string | null;
    }>;
}

export default function TenantDetailPage() {
    const { id } = useParams<{ id: string }>();
    const navigate = useNavigate();
    const { startImpersonation } = useAdminStore();
    const { login: authLogin } = useAuthStore();

    const [tenant, setTenant] = useState<TenantDetail | null>(null);
    const [loading, setLoading] = useState(true);
    const [editing, setEditing] = useState(false);
    const [editForm, setEditForm] = useState<Record<string, any>>({});
    const [newDomain, setNewDomain] = useState('');

    useEffect(() => {
        loadTenant();
    }, [id]);

    const loadTenant = async () => {
        if (!id) return;
        try {
            const result = await tenantsAPI.getById(id);
            if (result.success) {
                setTenant(result.data);
                setEditForm({
                    name: result.data.name,
                    plan: result.data.plan,
                    maxUsers: result.data.maxUsers,
                    maxFacilities: result.data.maxFacilities,
                    billingEmail: result.data.billingEmail || '',
                });
            }
        } catch (err) {
            console.error('Failed to load tenant:', err);
        } finally {
            setLoading(false);
        }
    };

    const handleSave = async () => {
        if (!id) return;
        try {
            await tenantsAPI.update(id, editForm);
            setEditing(false);
            loadTenant();
        } catch (err) {
            console.error('Failed to update tenant:', err);
        }
    };

    const handleSuspend = async () => {
        if (!id || !tenant) return;
        const reason = prompt('Reason for suspension:');
        if (!reason) return;
        try {
            await tenantsAPI.suspend(id, reason);
            loadTenant();
        } catch (err) {
            console.error('Failed to suspend:', err);
        }
    };

    const handleActivate = async () => {
        if (!id) return;
        try {
            await tenantsAPI.activate(id);
            loadTenant();
        } catch (err) {
            console.error('Failed to activate:', err);
        }
    };

    const handleImpersonate = async () => {
        if (!id || !tenant) return;
        if (!confirm(`Impersonate tenant "${tenant.name}"? You will be logged in as their admin.`)) return;
        try {
            const result = await tenantsAPI.impersonate(id);
            if (result.success) {
                startImpersonation(result.data.token, tenant.name);
                authLogin(result.data.token, result.data.user);
                navigate('/');
            }
        } catch (err) {
            console.error('Failed to impersonate:', err);
        }
    };

    const handleAddDomain = async () => {
        if (!id || !newDomain) return;
        try {
            await tenantsAPI.addDomain(id, newDomain);
            setNewDomain('');
            loadTenant();
        } catch (err) {
            console.error('Failed to add domain:', err);
        }
    };

    const handleVerifyDomain = async (domainId: string) => {
        if (!id) return;
        try {
            const result = await tenantsAPI.verifyDomain(id, domainId);
            if (result.success) {
                alert('Domain verified successfully!');
                loadTenant();
            }
        } catch (err: any) {
            alert(err.response?.data?.error || 'Domain verification failed');
        }
    };

    const handleRemoveDomain = async (domainId: string) => {
        if (!id) return;
        if (!confirm('Remove this domain?')) return;
        try {
            await tenantsAPI.removeDomain(id, domainId);
            loadTenant();
        } catch (err) {
            console.error('Failed to remove domain:', err);
        }
    };

    if (loading) {
        return (
            <div className="flex items-center justify-center h-64">
                <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-purple-500" />
            </div>
        );
    }

    if (!tenant) return <div className="text-red-400 p-4">Tenant not found</div>;

    return (
        <div className="space-y-6 max-w-4xl">
            {/* Header */}
            <div className="flex items-center justify-between">
                <div>
                    <button onClick={() => navigate('/admin/tenants')} className="text-sm text-gray-500 hover:text-gray-400 mb-1">
                        ← Back to Tenants
                    </button>
                    <h1 className="text-2xl font-bold text-gray-900 dark:text-white">{tenant.name}</h1>
                    <p className="text-sm text-gray-500 dark:text-gray-400 font-mono">{tenant.subdomain}</p>
                </div>
                <div className="flex gap-2">
                    <button
                        onClick={handleImpersonate}
                        className="px-3 py-1.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg text-sm"
                    >
                        Impersonate
                    </button>
                    {tenant.suspendedAt ? (
                        <button onClick={handleActivate} className="px-3 py-1.5 bg-green-600 hover:bg-green-700 text-white rounded-lg text-sm">
                            Activate
                        </button>
                    ) : (
                        <button onClick={handleSuspend} className="px-3 py-1.5 bg-red-600 hover:bg-red-700 text-white rounded-lg text-sm">
                            Suspend
                        </button>
                    )}
                </div>
            </div>

            {/* Info Cards */}
            <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
                <div className="bg-white dark:bg-gray-800 rounded-xl p-4 border border-gray-200 dark:border-gray-700">
                    <div className="text-sm text-gray-500 dark:text-gray-400">Plan</div>
                    <div className="text-lg font-bold text-gray-900 dark:text-white capitalize">{tenant.plan}</div>
                </div>
                <div className="bg-white dark:bg-gray-800 rounded-xl p-4 border border-gray-200 dark:border-gray-700">
                    <div className="text-sm text-gray-500 dark:text-gray-400">Users</div>
                    <div className="text-lg font-bold text-gray-900 dark:text-white">{tenant._count.users} / {tenant.maxUsers}</div>
                </div>
                <div className="bg-white dark:bg-gray-800 rounded-xl p-4 border border-gray-200 dark:border-gray-700">
                    <div className="text-sm text-gray-500 dark:text-gray-400">Facilities</div>
                    <div className="text-lg font-bold text-gray-900 dark:text-white">{tenant._count.facilities} / {tenant.maxFacilities}</div>
                </div>
                <div className="bg-white dark:bg-gray-800 rounded-xl p-4 border border-gray-200 dark:border-gray-700">
                    <div className="text-sm text-gray-500 dark:text-gray-400">Status</div>
                    <div className="text-lg font-bold">
                        {tenant.suspendedAt ? (
                            <span className="text-red-500">Suspended</span>
                        ) : tenant.trialEndsAt && new Date(tenant.trialEndsAt) > new Date() ? (
                            <span className="text-yellow-500">Trial</span>
                        ) : (
                            <span className="text-green-500">Active</span>
                        )}
                    </div>
                </div>
            </div>

            {/* Edit Form */}
            <div className="bg-white dark:bg-gray-800 rounded-xl border border-gray-200 dark:border-gray-700 p-6">
                <div className="flex items-center justify-between mb-4">
                    <h2 className="text-lg font-semibold text-gray-900 dark:text-white">Details</h2>
                    {!editing ? (
                        <button onClick={() => setEditing(true)} className="text-sm text-purple-500 hover:text-purple-400">Edit</button>
                    ) : (
                        <div className="flex gap-2">
                            <button onClick={() => setEditing(false)} className="text-sm text-gray-500">Cancel</button>
                            <button onClick={handleSave} className="text-sm text-purple-500 font-medium">Save</button>
                        </div>
                    )}
                </div>

                <div className="grid grid-cols-2 gap-4">
                    <div>
                        <label className="block text-sm text-gray-500 dark:text-gray-400 mb-1">Name</label>
                        {editing ? (
                            <input value={editForm.name} onChange={e => setEditForm(f => ({ ...f, name: e.target.value }))}
                                className="w-full px-3 py-2 bg-white dark:bg-gray-700 border border-gray-300 dark:border-gray-600 rounded-lg text-sm text-gray-900 dark:text-white" />
                        ) : (
                            <p className="text-sm text-gray-900 dark:text-white">{tenant.name}</p>
                        )}
                    </div>
                    <div>
                        <label className="block text-sm text-gray-500 dark:text-gray-400 mb-1">Plan</label>
                        {editing ? (
                            <select value={editForm.plan} onChange={e => setEditForm(f => ({ ...f, plan: e.target.value }))}
                                className="w-full px-3 py-2 bg-white dark:bg-gray-700 border border-gray-300 dark:border-gray-600 rounded-lg text-sm text-gray-900 dark:text-white">
                                <option value="basic">Basic</option>
                                <option value="pro">Pro</option>
                                <option value="enterprise">Enterprise</option>
                            </select>
                        ) : (
                            <p className="text-sm text-gray-900 dark:text-white capitalize">{tenant.plan}</p>
                        )}
                    </div>
                    <div>
                        <label className="block text-sm text-gray-500 dark:text-gray-400 mb-1">Max Users</label>
                        {editing ? (
                            <input type="number" value={editForm.maxUsers} onChange={e => setEditForm(f => ({ ...f, maxUsers: parseInt(e.target.value) }))}
                                className="w-full px-3 py-2 bg-white dark:bg-gray-700 border border-gray-300 dark:border-gray-600 rounded-lg text-sm text-gray-900 dark:text-white" />
                        ) : (
                            <p className="text-sm text-gray-900 dark:text-white">{tenant.maxUsers}</p>
                        )}
                    </div>
                    <div>
                        <label className="block text-sm text-gray-500 dark:text-gray-400 mb-1">Max Facilities</label>
                        {editing ? (
                            <input type="number" value={editForm.maxFacilities} onChange={e => setEditForm(f => ({ ...f, maxFacilities: parseInt(e.target.value) }))}
                                className="w-full px-3 py-2 bg-white dark:bg-gray-700 border border-gray-300 dark:border-gray-600 rounded-lg text-sm text-gray-900 dark:text-white" />
                        ) : (
                            <p className="text-sm text-gray-900 dark:text-white">{tenant.maxFacilities}</p>
                        )}
                    </div>
                    <div className="col-span-2">
                        <label className="block text-sm text-gray-500 dark:text-gray-400 mb-1">Billing Email</label>
                        {editing ? (
                            <input type="email" value={editForm.billingEmail} onChange={e => setEditForm(f => ({ ...f, billingEmail: e.target.value }))}
                                className="w-full px-3 py-2 bg-white dark:bg-gray-700 border border-gray-300 dark:border-gray-600 rounded-lg text-sm text-gray-900 dark:text-white" />
                        ) : (
                            <p className="text-sm text-gray-900 dark:text-white">{tenant.billingEmail || '—'}</p>
                        )}
                    </div>
                </div>

                {/* Dates */}
                <div className="mt-4 pt-4 border-t border-gray-200 dark:border-gray-700 grid grid-cols-3 gap-4 text-sm">
                    <div>
                        <span className="text-gray-500 dark:text-gray-400">Created:</span>
                        <span className="ml-2 text-gray-900 dark:text-white">{new Date(tenant.createdAt).toLocaleDateString()}</span>
                    </div>
                    {tenant.trialEndsAt && (
                        <div>
                            <span className="text-gray-500 dark:text-gray-400">Trial ends:</span>
                            <span className="ml-2 text-gray-900 dark:text-white">{new Date(tenant.trialEndsAt).toLocaleDateString()}</span>
                        </div>
                    )}
                    {tenant.subscriptionEndDate && (
                        <div>
                            <span className="text-gray-500 dark:text-gray-400">Subscription ends:</span>
                            <span className="ml-2 text-gray-900 dark:text-white">{new Date(tenant.subscriptionEndDate).toLocaleDateString()}</span>
                        </div>
                    )}
                </div>
            </div>

            {/* Custom Domains */}
            <div className="bg-white dark:bg-gray-800 rounded-xl border border-gray-200 dark:border-gray-700 p-6">
                <h2 className="text-lg font-semibold text-gray-900 dark:text-white mb-4">Custom Domains</h2>

                {tenant.domains && tenant.domains.length > 0 ? (
                    <div className="space-y-2 mb-4">
                        {tenant.domains.map((domain) => (
                            <div key={domain.id} className="flex items-center justify-between p-3 bg-gray-50 dark:bg-gray-700/50 rounded-lg">
                                <div>
                                    <span className="text-sm text-gray-900 dark:text-white font-mono">{domain.domain}</span>
                                    {domain.isVerified ? (
                                        <span className="ml-2 px-2 py-0.5 text-xs rounded-full bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-400">Verified</span>
                                    ) : (
                                        <span className="ml-2 px-2 py-0.5 text-xs rounded-full bg-yellow-100 text-yellow-700 dark:bg-yellow-900/30 dark:text-yellow-400">Pending</span>
                                    )}
                                </div>
                                <div className="flex gap-2">
                                    {!domain.isVerified && (
                                        <button onClick={() => handleVerifyDomain(domain.id)} className="text-xs text-blue-500 hover:text-blue-400">
                                            Verify
                                        </button>
                                    )}
                                    <button onClick={() => handleRemoveDomain(domain.id)} className="text-xs text-red-500 hover:text-red-400">
                                        Remove
                                    </button>
                                </div>
                            </div>
                        ))}
                    </div>
                ) : (
                    <p className="text-sm text-gray-500 dark:text-gray-400 mb-4">No custom domains configured.</p>
                )}

                <div className="flex gap-2">
                    <input
                        type="text"
                        value={newDomain}
                        onChange={(e) => setNewDomain(e.target.value)}
                        placeholder="example.com"
                        className="flex-1 max-w-sm px-3 py-2 bg-white dark:bg-gray-700 border border-gray-300 dark:border-gray-600 rounded-lg text-sm text-gray-900 dark:text-white"
                    />
                    <button
                        onClick={handleAddDomain}
                        disabled={!newDomain}
                        className="px-4 py-2 bg-purple-600 hover:bg-purple-700 disabled:opacity-50 text-white rounded-lg text-sm"
                    >
                        Add Domain
                    </button>
                </div>
            </div>
        </div>
    );
}
