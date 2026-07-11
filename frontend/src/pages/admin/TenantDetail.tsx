import { useState, useEffect, useCallback } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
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
        isVerified?: boolean;
        verified?: boolean;
        verifiedAt: string | null;
    }>;
}

export default function TenantDetailPage() {
    const { t } = useTranslation();
    const { id } = useParams<{ id: string }>();
    const navigate = useNavigate();
    const { startImpersonation } = useAdminStore();
    const { login: authLogin } = useAuthStore();

    const [tenant, setTenant] = useState<TenantDetail | null>(null);
    const [loading, setLoading] = useState(true);
    const [editing, setEditing] = useState(false);
    const [editForm, setEditForm] = useState<Record<string, any>>({});
    const [newDomain, setNewDomain] = useState('');

    const loadTenant = useCallback(async () => {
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
    }, [id]);

    useEffect(() => {
        loadTenant();
    }, [loadTenant]);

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
        if (!window.confirm(t('admin.tenants.detail.impersonateConfirm', { name: tenant.name }))) return;
        const confirmPassword = window.prompt(t('auth.password'));
        if (!confirmPassword) return;
        try {
            const result = await tenantsAPI.impersonate(id, { confirmPassword });
            if (result.success) {
                startImpersonation(result.data.token, tenant.name);
                authLogin(result.data.token, result.data.refreshToken || '', result.data.user);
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
                window.alert(t('admin.tenants.detail.domainVerified'));
                loadTenant();
            }
        } catch (err: any) {
            const apiError = err.response?.data?.error;
            window.alert(typeof apiError === 'string' ? apiError : apiError?.message || t('admin.tenants.detail.domainVerifyFailed'));
        }
    };

    const handleRemoveDomain = async (domainId: string) => {
        if (!id) return;
        if (!window.confirm(t('admin.tenants.detail.removeDomainConfirm'))) return;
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
                <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-n-accent" />
            </div>
        );
    }

    if (!tenant) return <div className="card p-4 text-n-crit">{t('admin.tenants.detail.notFound')}</div>;

    return (
        <div className="space-y-6 max-w-4xl">
            {/* Header */}
            <div className="flex items-center justify-between">
                <div>
                    <button onClick={() => navigate('/admin/tenants')} className="text-sm text-n-muted hover:text-n-text-sub transition-colors duration-200 ease-maritime mb-1">
                        ← Back to Tenants
                    </button>
                    <h1 className="text-2xl font-bold text-n-text">{tenant.name}</h1>
                    <p className="text-sm text-n-muted font-mono">{tenant.subdomain}</p>
                </div>
                <div className="flex gap-2">
                    <button
                        onClick={handleImpersonate}
                        className="px-3 py-1.5 bg-n-accent hover:bg-n-accent/80 text-white rounded-lg text-sm transition-colors duration-200 ease-maritime"
                    >
                        Impersonate
                    </button>
                    {tenant.suspendedAt ? (
                        <button onClick={handleActivate} className="px-3 py-1.5 bg-n-ok hover:bg-n-ok/80 text-white rounded-lg text-sm transition-colors duration-200 ease-maritime">
                            Activate
                        </button>
                    ) : (
                        <button onClick={handleSuspend} className="px-3 py-1.5 bg-n-crit hover:bg-n-crit/80 text-white rounded-lg text-sm transition-colors duration-200 ease-maritime">
                            Suspend
                        </button>
                    )}
                </div>
            </div>

            {/* Info Cards */}
            <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
                <div className="bg-n-panel rounded-lg p-4 border border-n-border shadow-panel">
                    <div className="text-sm text-n-muted">Plan</div>
                    <div className="text-lg font-bold text-n-text capitalize">{tenant.plan}</div>
                </div>
                <div className="bg-n-panel rounded-lg p-4 border border-n-border shadow-panel">
                    <div className="text-sm text-n-muted">Users</div>
                    <div className="text-lg font-bold text-n-text">{tenant._count.users} / {tenant.maxUsers}</div>
                </div>
                <div className="bg-n-panel rounded-lg p-4 border border-n-border shadow-panel">
                    <div className="text-sm text-n-muted">Facilities</div>
                    <div className="text-lg font-bold text-n-text">{tenant._count.facilities} / {tenant.maxFacilities}</div>
                </div>
                <div className="bg-n-panel rounded-lg p-4 border border-n-border shadow-panel">
                    <div className="text-sm text-n-muted">Status</div>
                    <div className="text-lg font-bold">
                        {tenant.suspendedAt ? (
                            <span className="text-n-crit">Suspended</span>
                        ) : tenant.trialEndsAt && new Date(tenant.trialEndsAt) > new Date() ? (
                            <span className="text-n-warn">Trial</span>
                        ) : (
                            <span className="text-n-ok">Active</span>
                        )}
                    </div>
                </div>
            </div>

            {/* Edit Form */}
            <div className="bg-n-panel rounded-lg border border-n-border shadow-panel p-6">
                <div className="flex items-center justify-between mb-4">
                    <h2 className="text-lg font-semibold text-n-text">Details</h2>
                    {!editing ? (
                        <button onClick={() => setEditing(true)} className="text-sm text-n-accent-light hover:text-n-accent transition-colors duration-200 ease-maritime">Edit</button>
                    ) : (
                        <div className="flex gap-2">
                            <button onClick={() => setEditing(false)} className="text-sm text-n-muted hover:text-n-text-sub transition-colors duration-200 ease-maritime">Cancel</button>
                            <button onClick={handleSave} className="text-sm text-n-accent-light font-medium hover:text-n-accent transition-colors duration-200 ease-maritime">Save</button>
                        </div>
                    )}
                </div>

                <div className="grid grid-cols-2 gap-4">
                    <div>
                        <label className="block text-sm text-n-muted mb-1">Name</label>
                        {editing ? (
                            <input value={editForm.name} onChange={e => setEditForm(f => ({ ...f, name: e.target.value }))}
                                className="w-full px-3 py-2 bg-n-panel-alt border border-n-border rounded-lg text-sm text-n-text focus:ring-2 focus:ring-n-accent focus:border-transparent transition-colors duration-200 ease-maritime" />
                        ) : (
                            <p className="text-sm text-n-text">{tenant.name}</p>
                        )}
                    </div>
                    <div>
                        <label className="block text-sm text-n-muted mb-1">Plan</label>
                        {editing ? (
                            <select value={editForm.plan} onChange={e => setEditForm(f => ({ ...f, plan: e.target.value }))}
                                className="w-full px-3 py-2 bg-n-panel-alt border border-n-border rounded-lg text-sm text-n-text focus:ring-2 focus:ring-n-accent focus:border-transparent transition-colors duration-200 ease-maritime">
                                <option value="basic">Basic</option>
                                <option value="pro">Pro</option>
                                <option value="enterprise">Enterprise</option>
                            </select>
                        ) : (
                            <p className="text-sm text-n-text capitalize">{tenant.plan}</p>
                        )}
                    </div>
                    <div>
                        <label className="block text-sm text-n-muted mb-1">Max Users</label>
                        {editing ? (
                            <input type="number" value={editForm.maxUsers} onChange={e => setEditForm(f => ({ ...f, maxUsers: parseInt(e.target.value) }))}
                                className="w-full px-3 py-2 bg-n-panel-alt border border-n-border rounded-lg text-sm text-n-text focus:ring-2 focus:ring-n-accent focus:border-transparent transition-colors duration-200 ease-maritime" />
                        ) : (
                            <p className="text-sm text-n-text">{tenant.maxUsers}</p>
                        )}
                    </div>
                    <div>
                        <label className="block text-sm text-n-muted mb-1">Max Facilities</label>
                        {editing ? (
                            <input type="number" value={editForm.maxFacilities} onChange={e => setEditForm(f => ({ ...f, maxFacilities: parseInt(e.target.value) }))}
                                className="w-full px-3 py-2 bg-n-panel-alt border border-n-border rounded-lg text-sm text-n-text focus:ring-2 focus:ring-n-accent focus:border-transparent transition-colors duration-200 ease-maritime" />
                        ) : (
                            <p className="text-sm text-n-text">{tenant.maxFacilities}</p>
                        )}
                    </div>
                    <div className="col-span-2">
                        <label className="block text-sm text-n-muted mb-1">Billing Email</label>
                        {editing ? (
                            <input type="email" value={editForm.billingEmail} onChange={e => setEditForm(f => ({ ...f, billingEmail: e.target.value }))}
                                className="w-full px-3 py-2 bg-n-panel-alt border border-n-border rounded-lg text-sm text-n-text focus:ring-2 focus:ring-n-accent focus:border-transparent transition-colors duration-200 ease-maritime" />
                        ) : (
                            <p className="text-sm text-n-text">{tenant.billingEmail || '—'}</p>
                        )}
                    </div>
                </div>

                {/* Dates */}
                <div className="mt-4 pt-4 border-t border-n-border grid grid-cols-3 gap-4 text-sm">
                    <div>
                        <span className="text-n-muted">Created:</span>
                        <span className="ml-2 text-n-text">{new Date(tenant.createdAt).toLocaleDateString()}</span>
                    </div>
                    {tenant.trialEndsAt && (
                        <div>
                            <span className="text-n-muted">Trial ends:</span>
                            <span className="ml-2 text-n-text">{new Date(tenant.trialEndsAt).toLocaleDateString()}</span>
                        </div>
                    )}
                    {tenant.subscriptionEndDate && (
                        <div>
                            <span className="text-n-muted">Subscription ends:</span>
                            <span className="ml-2 text-n-text">{new Date(tenant.subscriptionEndDate).toLocaleDateString()}</span>
                        </div>
                    )}
                </div>
            </div>

            {/* Custom Domains — hidden unless VITE_ENABLE_CUSTOM_DOMAINS=true (backend guard is the 2nd line of defense) */}
            {import.meta.env.VITE_ENABLE_CUSTOM_DOMAINS === 'true' && (
            <div className="bg-n-panel rounded-lg border border-n-border shadow-panel p-6">
                <h2 className="text-lg font-semibold text-n-text mb-4">Custom Domains</h2>

                {tenant.domains && tenant.domains.length > 0 ? (
                    <div className="space-y-2 mb-4">
                        {tenant.domains.map((domain) => (
                            <div key={domain.id} className="flex items-center justify-between p-3 bg-n-panel-alt rounded-lg">
                                <div>
                                    <span className="text-sm text-n-text font-mono">{domain.domain}</span>
                                    {domain.isVerified ? (
                                        <span className="ml-2 px-2 py-0.5 text-xs rounded-lg bg-n-ok/15 text-n-ok">Verified</span>
                                    ) : (
                                        <span className="ml-2 px-2 py-0.5 text-xs rounded-lg bg-n-warn/15 text-n-warn">Pending</span>
                                    )}
                                </div>
                                <div className="flex gap-2">
                                    {!domain.isVerified && (
                                        <button onClick={() => handleVerifyDomain(domain.id)} className="text-xs text-n-accent-light hover:text-n-accent transition-colors duration-200 ease-maritime">
                                            Verify
                                        </button>
                                    )}
                                    <button onClick={() => handleRemoveDomain(domain.id)} className="text-xs text-n-crit hover:text-n-crit/70 transition-colors duration-200 ease-maritime">
                                        Remove
                                    </button>
                                </div>
                            </div>
                        ))}
                    </div>
                ) : (
                    <p className="text-sm text-n-muted mb-4">No custom domains configured.</p>
                )}

                <div className="flex gap-2">
                    <input
                        type="text"
                        value={newDomain}
                        onChange={(e) => setNewDomain(e.target.value)}
                        placeholder="example.com"
                        className="flex-1 max-w-sm px-3 py-2 bg-n-panel-alt border border-n-border rounded-lg text-sm text-n-text focus:ring-2 focus:ring-n-accent focus:border-transparent transition-colors duration-200 ease-maritime"
                    />
                    <button
                        onClick={handleAddDomain}
                        disabled={!newDomain}
                        className="px-4 py-2 bg-n-accent hover:bg-n-accent/80 disabled:opacity-50 text-white rounded-lg text-sm transition-colors duration-200 ease-maritime"
                    >
                        Add Domain
                    </button>
                </div>
            </div>
            )}
        </div>
    );
}
