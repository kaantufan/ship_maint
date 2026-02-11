import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { tenantsAPI } from '../../services/adminApi';

export default function TenantCreate() {
    const navigate = useNavigate();
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState('');

    const [form, setForm] = useState({
        name: '',
        subdomain: '',
        plan: 'basic',
        maxUsers: 10,
        maxFacilities: 5,
        billingEmail: '',
        trialDays: 14,
        adminEmail: '',
        adminName: '',
        adminPassword: '',
    });

    const handleChange = (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => {
        const { name, value } = e.target;
        setForm(prev => ({
            ...prev,
            [name]: ['maxUsers', 'maxFacilities', 'trialDays'].includes(name) ? parseInt(value) || 0 : value
        }));
    };

    const handleSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        setError('');
        setLoading(true);

        try {
            const result = await tenantsAPI.create(form);
            if (result.success) {
                navigate(`/admin/tenants/${result.data.id}`);
            }
        } catch (err: any) {
            setError(err.response?.data?.error || 'Failed to create tenant');
        } finally {
            setLoading(false);
        }
    };

    return (
        <div className="max-w-2xl mx-auto space-y-6">
            <h1 className="text-2xl font-bold text-gray-900 dark:text-white">Create New Tenant</h1>

            {error && (
                <div className="p-3 bg-red-500/10 border border-red-500/30 rounded-lg text-red-600 dark:text-red-400 text-sm">
                    {error}
                </div>
            )}

            <form onSubmit={handleSubmit} className="space-y-6">
                {/* Company Info */}
                <div className="bg-white dark:bg-gray-800 rounded-xl border border-gray-200 dark:border-gray-700 p-6 space-y-4">
                    <h2 className="text-lg font-semibold text-gray-900 dark:text-white">Company Information</h2>

                    <div className="grid grid-cols-2 gap-4">
                        <div>
                            <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">Company Name *</label>
                            <input name="name" value={form.name} onChange={handleChange} required
                                className="w-full px-3 py-2 bg-white dark:bg-gray-700 border border-gray-300 dark:border-gray-600 rounded-lg text-sm text-gray-900 dark:text-white" />
                        </div>
                        <div>
                            <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">Subdomain *</label>
                            <input name="subdomain" value={form.subdomain} onChange={handleChange} required
                                pattern="^[a-z0-9]([a-z0-9-]*[a-z0-9])?$"
                                placeholder="acme"
                                className="w-full px-3 py-2 bg-white dark:bg-gray-700 border border-gray-300 dark:border-gray-600 rounded-lg text-sm text-gray-900 dark:text-white" />
                            <p className="text-xs text-gray-400 mt-1">{form.subdomain || 'acme'}.yourdomain.com</p>
                        </div>
                    </div>

                    <div>
                        <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">Billing Email</label>
                        <input name="billingEmail" type="email" value={form.billingEmail} onChange={handleChange}
                            className="w-full px-3 py-2 bg-white dark:bg-gray-700 border border-gray-300 dark:border-gray-600 rounded-lg text-sm text-gray-900 dark:text-white" />
                    </div>
                </div>

                {/* Plan */}
                <div className="bg-white dark:bg-gray-800 rounded-xl border border-gray-200 dark:border-gray-700 p-6 space-y-4">
                    <h2 className="text-lg font-semibold text-gray-900 dark:text-white">Plan & Limits</h2>

                    <div className="grid grid-cols-3 gap-4">
                        <div>
                            <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">Plan</label>
                            <select name="plan" value={form.plan} onChange={handleChange}
                                className="w-full px-3 py-2 bg-white dark:bg-gray-700 border border-gray-300 dark:border-gray-600 rounded-lg text-sm text-gray-900 dark:text-white">
                                <option value="basic">Basic</option>
                                <option value="pro">Pro</option>
                                <option value="enterprise">Enterprise</option>
                            </select>
                        </div>
                        <div>
                            <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">Max Users</label>
                            <input name="maxUsers" type="number" min={1} value={form.maxUsers} onChange={handleChange}
                                className="w-full px-3 py-2 bg-white dark:bg-gray-700 border border-gray-300 dark:border-gray-600 rounded-lg text-sm text-gray-900 dark:text-white" />
                        </div>
                        <div>
                            <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">Max Facilities</label>
                            <input name="maxFacilities" type="number" min={1} value={form.maxFacilities} onChange={handleChange}
                                className="w-full px-3 py-2 bg-white dark:bg-gray-700 border border-gray-300 dark:border-gray-600 rounded-lg text-sm text-gray-900 dark:text-white" />
                        </div>
                    </div>

                    <div>
                        <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">Trial Days</label>
                        <input name="trialDays" type="number" min={0} value={form.trialDays} onChange={handleChange}
                            className="w-full max-w-xs px-3 py-2 bg-white dark:bg-gray-700 border border-gray-300 dark:border-gray-600 rounded-lg text-sm text-gray-900 dark:text-white" />
                        <p className="text-xs text-gray-400 mt-1">Set to 0 for no trial period</p>
                    </div>
                </div>

                {/* Initial Admin */}
                <div className="bg-white dark:bg-gray-800 rounded-xl border border-gray-200 dark:border-gray-700 p-6 space-y-4">
                    <h2 className="text-lg font-semibold text-gray-900 dark:text-white">Initial Admin User (optional)</h2>
                    <p className="text-sm text-gray-500 dark:text-gray-400">Create an admin user for this tenant during provisioning.</p>

                    <div className="grid grid-cols-2 gap-4">
                        <div>
                            <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">Admin Email</label>
                            <input name="adminEmail" type="email" value={form.adminEmail} onChange={handleChange}
                                className="w-full px-3 py-2 bg-white dark:bg-gray-700 border border-gray-300 dark:border-gray-600 rounded-lg text-sm text-gray-900 dark:text-white" />
                        </div>
                        <div>
                            <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">Admin Name</label>
                            <input name="adminName" value={form.adminName} onChange={handleChange}
                                className="w-full px-3 py-2 bg-white dark:bg-gray-700 border border-gray-300 dark:border-gray-600 rounded-lg text-sm text-gray-900 dark:text-white" />
                        </div>
                    </div>
                    <div>
                        <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">Admin Password</label>
                        <input name="adminPassword" type="password" value={form.adminPassword} onChange={handleChange}
                            className="w-full max-w-sm px-3 py-2 bg-white dark:bg-gray-700 border border-gray-300 dark:border-gray-600 rounded-lg text-sm text-gray-900 dark:text-white" />
                    </div>
                </div>

                {/* Actions */}
                <div className="flex justify-end gap-3">
                    <button
                        type="button"
                        onClick={() => navigate('/admin/tenants')}
                        className="px-4 py-2 border border-gray-300 dark:border-gray-600 rounded-lg text-sm text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-700"
                    >
                        Cancel
                    </button>
                    <button
                        type="submit"
                        disabled={loading}
                        className="px-6 py-2 bg-purple-600 hover:bg-purple-700 disabled:opacity-50 text-white rounded-lg text-sm font-medium"
                    >
                        {loading ? 'Creating...' : 'Create Tenant'}
                    </button>
                </div>
            </form>
        </div>
    );
}
