import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { tenantsAPI } from '../../services/adminApi';

export default function TenantCreate() {
    const { t } = useTranslation();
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
                const companyId = result.data?.company?.id || result.data?.id;
                if (companyId) navigate(`/admin/tenants/${companyId}`);
            }
        } catch (err: any) {
            const apiError = err.response?.data?.error;
            setError(typeof apiError === 'string' ? apiError : apiError?.message || t('admin.tenants.create.error'));
        } finally {
            setLoading(false);
        }
    };

    return (
        <div className="max-w-2xl mx-auto space-y-6">
            <h1 className="text-2xl font-bold text-n-text">{t('admin.tenants.create.title')}</h1>

            {error && (
                <div className="p-3 bg-n-crit/10 border border-n-crit/30 rounded-lg text-n-crit text-sm">
                    {error}
                </div>
            )}

            <form onSubmit={handleSubmit} className="space-y-6">
                {/* Company Info */}
                <div className="bg-n-panel rounded-lg border border-n-border shadow-panel p-6 space-y-4">
                    <h2 className="text-lg font-semibold text-n-text">{t('onboarding.companyInfo')}</h2>

                    <div className="grid grid-cols-2 gap-4">
                        <div>
                            <label className="block text-sm font-medium text-n-text-sub mb-1">{t('admin.tenants.create.companyName')}</label>
                            <input name="name" value={form.name} onChange={handleChange} required
                                className="w-full px-3 py-2 bg-n-panel-alt border border-n-border rounded-lg text-sm text-n-text focus:ring-2 focus:ring-n-accent focus:border-transparent transition-colors duration-200 ease-maritime" />
                        </div>
                        <div>
                            <label className="block text-sm font-medium text-n-text-sub mb-1">{t('admin.tenants.create.subdomain')}</label>
                            <input name="subdomain" value={form.subdomain} onChange={handleChange}
                                pattern="^[a-z0-9]([a-z0-9-]*[a-z0-9])?$"
                                placeholder={t('admin.tenants.create.subdomainPlaceholder')}
                                className="w-full px-3 py-2 bg-n-panel-alt border border-n-border rounded-lg text-sm text-n-text focus:ring-2 focus:ring-n-accent focus:border-transparent transition-colors duration-200 ease-maritime" />
                            <p className="text-xs text-n-muted mt-1">{form.subdomain ? form.subdomain + '.neryth.com' : t('admin.tenants.create.subdomainHint')}</p>
                        </div>
                    </div>

                    <div>
                        <label className="block text-sm font-medium text-n-text-sub mb-1">{t('admin.tenants.billingEmail')}</label>
                        <input name="billingEmail" type="email" value={form.billingEmail} onChange={handleChange}
                            className="w-full px-3 py-2 bg-n-panel-alt border border-n-border rounded-lg text-sm text-n-text focus:ring-2 focus:ring-n-accent focus:border-transparent transition-colors duration-200 ease-maritime" />
                    </div>
                </div>

                {/* Plan */}
                <div className="bg-n-panel rounded-lg border border-n-border shadow-panel p-6 space-y-4">
                    <h2 className="text-lg font-semibold text-n-text">{t('admin.tenants.create.planLimits')}</h2>

                    <div className="grid grid-cols-3 gap-4">
                        <div>
                            <label className="block text-sm font-medium text-n-text-sub mb-1">{t('admin.tenants.plan')}</label>
                            <select name="plan" value={form.plan} onChange={handleChange}
                                className="w-full px-3 py-2 bg-n-panel-alt border border-n-border rounded-lg text-sm text-n-text focus:ring-2 focus:ring-n-accent focus:border-transparent transition-colors duration-200 ease-maritime">
                                <option value="basic">{t('admin.plans.basic')}</option>
                                <option value="pro">{t('admin.plans.pro')}</option>
                                <option value="enterprise">{t('admin.plans.enterprise')}</option>
                            </select>
                        </div>
                        <div>
                            <label className="block text-sm font-medium text-n-text-sub mb-1">{t('admin.tenants.maxUsers')}</label>
                            <input name="maxUsers" type="number" min={1} value={form.maxUsers} onChange={handleChange}
                                className="w-full px-3 py-2 bg-n-panel-alt border border-n-border rounded-lg text-sm text-n-text focus:ring-2 focus:ring-n-accent focus:border-transparent transition-colors duration-200 ease-maritime" />
                        </div>
                        <div>
                            <label className="block text-sm font-medium text-n-text-sub mb-1">{t('admin.tenants.maxFacilities')}</label>
                            <input name="maxFacilities" type="number" min={1} value={form.maxFacilities} onChange={handleChange}
                                className="w-full px-3 py-2 bg-n-panel-alt border border-n-border rounded-lg text-sm text-n-text focus:ring-2 focus:ring-n-accent focus:border-transparent transition-colors duration-200 ease-maritime" />
                        </div>
                    </div>

                    <div>
                        <label className="block text-sm font-medium text-n-text-sub mb-1">{t('admin.tenants.create.trialDays')}</label>
                        <input name="trialDays" type="number" min={0} value={form.trialDays} onChange={handleChange}
                            className="w-full max-w-xs px-3 py-2 bg-n-panel-alt border border-n-border rounded-lg text-sm text-n-text focus:ring-2 focus:ring-n-accent focus:border-transparent transition-colors duration-200 ease-maritime" />
                        <p className="text-xs text-n-muted mt-1">{t('admin.tenants.create.trialDaysHint')}</p>
                    </div>
                </div>

                {/* Initial Admin */}
                <div className="bg-n-panel rounded-lg border border-n-border shadow-panel p-6 space-y-4">
                    <h2 className="text-lg font-semibold text-n-text">{t('admin.tenants.create.initialAdmin')}</h2>
                    <p className="text-sm text-n-muted">{t('admin.tenants.create.initialAdminDesc')}</p>

                    <div className="grid grid-cols-2 gap-4">
                        <div>
                            <label className="block text-sm font-medium text-n-text-sub mb-1">{t('admin.tenants.create.adminEmail')}</label>
                            <input name="adminEmail" type="email" value={form.adminEmail} onChange={handleChange}
                                className="w-full px-3 py-2 bg-n-panel-alt border border-n-border rounded-lg text-sm text-n-text focus:ring-2 focus:ring-n-accent focus:border-transparent transition-colors duration-200 ease-maritime" />
                        </div>
                        <div>
                            <label className="block text-sm font-medium text-n-text-sub mb-1">{t('admin.tenants.create.adminName')}</label>
                            <input name="adminName" value={form.adminName} onChange={handleChange}
                                className="w-full px-3 py-2 bg-n-panel-alt border border-n-border rounded-lg text-sm text-n-text focus:ring-2 focus:ring-n-accent focus:border-transparent transition-colors duration-200 ease-maritime" />
                        </div>
                    </div>
                    <div>
                        <label className="block text-sm font-medium text-n-text-sub mb-1">{t('admin.tenants.create.adminPassword')}</label>
                        <input name="adminPassword" type="password" value={form.adminPassword} onChange={handleChange}
                            className="w-full max-w-sm px-3 py-2 bg-n-panel-alt border border-n-border rounded-lg text-sm text-n-text focus:ring-2 focus:ring-n-accent focus:border-transparent transition-colors duration-200 ease-maritime" />
                    </div>
                </div>

                {/* Actions */}
                <div className="flex justify-end gap-3">
                    <button
                        type="button"
                        onClick={() => navigate('/admin/tenants')}
                        className="px-4 py-2 border border-n-border rounded-lg text-sm text-n-text-sub hover:bg-n-panel-alt transition-colors duration-200 ease-maritime"
                    >
                        {t('common.cancel')}
                    </button>
                    <button
                        type="submit"
                        disabled={loading}
                        className="px-6 py-2 bg-n-accent hover:bg-n-accent/80 disabled:opacity-50 text-white rounded-lg text-sm font-medium transition-colors duration-200 ease-maritime"
                    >
                        {loading ? t('workOrders.creating') : t('admin.tenants.create.submit')}
                    </button>
                </div>
            </form>
        </div>
    );
}
