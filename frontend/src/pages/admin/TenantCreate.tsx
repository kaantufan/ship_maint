import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { ArrowLeft, Buildings, CheckCircle, ShieldCheck, UserPlus, WarningCircle } from '@phosphor-icons/react';
import { Button } from '../../components/ui/button';
import { adminErrorMessage, tenantsAPI } from '../../services/adminApi';
import { ADMIN_PLAN_CODES, defaultTenantLimits, MAX_EQUIPMENT_OVERRIDE, MAX_STORAGE_MB_OVERRIDE, parseOptionalLimit, planHasUnlimitedSites } from '../../config/subscriptionOffers';

interface TenantCreateForm {
    name: string;
    subdomain: string;
    plan: (typeof ADMIN_PLAN_CODES)[number];
    maxUsers: number;
    maxFacilities: number;
    /** '' = plan default. */
    maxEquipment: string;
    maxStorageMB: string;
    taxId: string;
    billingEmail: string;
    trialDays: number;
    adminEmail: string;
    adminName: string;
    adminPassword: string;
}

const initialForm: TenantCreateForm = {
    name: '',
    subdomain: '',
    plan: 'basic',
    // Starter's package limits (8 operation users, unlimited sites); the operator sets the contracted numbers before saving.
    ...defaultTenantLimits('basic'),
    maxEquipment: '',
    maxStorageMB: '',
    taxId: '',
    billingEmail: '',
    // 0: a console trial locks users out when it ends (docs/runbooks/musteri-paket-ayari.md).
    trialDays: 0,
    adminEmail: '',
    adminName: '',
    adminPassword: '',
};

function strongPassword(password: string) {
    return password.length >= 12 && /[A-Z]/.test(password) && /[a-z]/.test(password) && /\d/.test(password);
}

export default function TenantCreate() {
    const { t } = useTranslation();
    const navigate = useNavigate();
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [form, setForm] = useState<TenantCreateForm>(initialForm);

    const handleChange = (event: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => {
        const { name, value } = event.target;
        setForm((previous) => ({
            ...previous,
            [name]: ['maxUsers', 'maxFacilities', 'trialDays'].includes(name) ? Number(value) : value,
            ...(name === 'plan' ? defaultTenantLimits(value as TenantCreateForm['plan']) : {}),
        } as TenantCreateForm));
    };

    const handleSubmit = async (event: React.FormEvent) => {
        event.preventDefault();
        setError(null);

        const normalizedSubdomain = form.subdomain.trim().toLowerCase();
        const hasInitialAdmin = Boolean(form.adminEmail.trim() || form.adminName.trim() || form.adminPassword);
        const validSubdomain = !normalizedSubdomain || /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(normalizedSubdomain);
        const maxEquipment = parseOptionalLimit(form.maxEquipment, MAX_EQUIPMENT_OVERRIDE);
        const maxStorageMB = parseOptionalLimit(form.maxStorageMB, MAX_STORAGE_MB_OVERRIDE);
        const validLimits = maxEquipment !== undefined && maxStorageMB !== undefined && Number.isInteger(form.maxUsers) && form.maxUsers > 0 && Number.isInteger(form.maxFacilities) && form.maxFacilities > 0 && Number.isInteger(form.trialDays) && form.trialDays >= 0;
        const validInitialAdmin = !hasInitialAdmin || (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.adminEmail.trim()) && form.adminName.trim().length >= 2 && strongPassword(form.adminPassword));

        if (!form.name.trim() || !validSubdomain || !validLimits || !validInitialAdmin) {
            setError(t('common.validationErrorSummary'));
            return;
        }

        setLoading(true);
        try {
            const result = await tenantsAPI.create({ ...form, name: form.name.trim(), subdomain: normalizedSubdomain, maxEquipment: maxEquipment ?? undefined, maxStorageMB: maxStorageMB ?? undefined, taxId: form.taxId.trim() });
            if (!result?.success) throw new Error(t('admin.tenants.create.error'));
            const companyId = result.data?.company?.id || result.data?.id;
            if (!companyId) throw new Error(t('admin.tenants.create.error'));
            navigate(`/admin/tenants/${companyId}`);
        } catch (createError: unknown) {
            setError(adminErrorMessage(createError, t, t('admin.tenants.create.error')));
        } finally {
            setLoading(false);
        }
    };

    return (
        <div className="mx-auto max-w-4xl space-y-6">
            <div>
                <button type="button" onClick={() => navigate('/admin/tenants')} className="mb-3 inline-flex items-center gap-2 text-sm text-n-muted transition-colors hover:text-n-text-sub"><ArrowLeft size={16} aria-hidden="true" />{t('admin.tenants.detail.back')}</button>
                <div className="flex items-start gap-3"><span className="mt-1 flex h-10 w-10 items-center justify-center rounded-btn bg-n-accent/10 text-n-accent"><Buildings size={20} aria-hidden="true" /></span><div><p className="label mb-1">{t('nav.management')}</p><h1 className="text-2xl font-semibold tracking-tight text-n-text sm:text-3xl">{t('admin.tenants.create.title')}</h1></div></div>
            </div>

            {error && <div className="flex items-start gap-3 rounded-card border border-n-crit/30 bg-n-crit/10 px-4 py-3 text-sm text-n-crit" role="alert"><WarningCircle size={18} className="mt-0.5 shrink-0" aria-hidden="true" /><span>{error}</span></div>}

            <form onSubmit={handleSubmit} className="space-y-6">
                <section className="card p-5 sm:p-6">
                    <div className="mb-5 flex items-start gap-3"><Buildings size={19} className="mt-0.5 text-n-accent" aria-hidden="true" /><div><h2 className="text-lg font-semibold text-n-text">{t('onboarding.companyInfo')}</h2><p className="mt-1 text-sm text-n-muted">{t('admin.tenants.create.subdomainHint')}</p></div></div>
                    <div className="grid gap-5 sm:grid-cols-2">
                        <div><label htmlFor="tenant-create-name" className="label">{t('admin.tenants.create.companyName')}</label><input id="tenant-create-name" name="name" value={form.name} onChange={handleChange} required className="input mt-2" autoComplete="organization" /></div>
                        <div><label htmlFor="tenant-create-subdomain" className="label">{t('admin.tenants.create.subdomain')}</label><input id="tenant-create-subdomain" name="subdomain" value={form.subdomain} onChange={handleChange} className="input mt-2 font-mono" autoComplete="off" aria-describedby="tenant-create-subdomain-hint" /><p id="tenant-create-subdomain-hint" className="mt-2 text-xs text-n-muted">{form.subdomain ? `${form.subdomain}.neryth.com` : t('admin.tenants.create.subdomainPlaceholder')}</p></div>
                        <div><label htmlFor="tenant-create-billing" className="label">{t('admin.tenants.billingEmail')}</label><input id="tenant-create-billing" name="billingEmail" type="email" value={form.billingEmail} onChange={handleChange} className="input mt-2" autoComplete="email" /></div>
                        <div><label htmlFor="tenant-create-tax-id" className="label">{t('admin.tenants.taxId')}</label><input id="tenant-create-tax-id" name="taxId" value={form.taxId} onChange={handleChange} className="input mt-2 font-mono" maxLength={40} autoComplete="off" /></div>
                    </div>
                </section>

                <section className="card p-5 sm:p-6">
                    <div className="mb-5 flex items-start gap-3"><CheckCircle size={19} className="mt-0.5 text-n-accent" aria-hidden="true" /><div><h2 className="text-lg font-semibold text-n-text">{t('admin.tenants.create.planLimits')}</h2><p className="mt-1 text-sm text-n-muted">{t('admin.tenants.create.trialDaysHint')}</p></div></div>
                    <div className="grid gap-5 sm:grid-cols-3">
                        <div><label htmlFor="tenant-create-plan" className="label">{t('admin.tenants.plan')}</label><select id="tenant-create-plan" name="plan" value={form.plan} onChange={handleChange} className="select mt-2 w-full">{ADMIN_PLAN_CODES.filter((code) => code !== 'evaluation').map((code) => <option key={code} value={code}>{t(`admin.plans.${code}`)}</option>)}</select></div>
                        <div><label htmlFor="tenant-create-max-users" className="label">{t('admin.tenants.maxUsers')}</label><input id="tenant-create-max-users" name="maxUsers" type="number" min={1} value={form.maxUsers} onChange={handleChange} className="input mt-2" /></div>
                        {planHasUnlimitedSites(form.plan)
                            ? <div><p className="label">{t('admin.tenants.maxFacilities')}</p><p className="mt-2 text-sm font-medium text-n-text">{t('subscription.unlimited')}</p></div>
                            : <div><label htmlFor="tenant-create-max-facilities" className="label">{t('admin.tenants.maxFacilities')}</label><input id="tenant-create-max-facilities" name="maxFacilities" type="number" min={1} value={form.maxFacilities} onChange={handleChange} className="input mt-2" /></div>}
                        <div><label htmlFor="tenant-create-max-equipment" className="label">{t('admin.tenants.maxEquipment')}</label><input id="tenant-create-max-equipment" name="maxEquipment" type="number" min={1} max={MAX_EQUIPMENT_OVERRIDE} value={form.maxEquipment} onChange={handleChange} placeholder={t('admin.tenants.planDefault')} className="input mt-2" /></div>
                        <div><label htmlFor="tenant-create-max-storage" className="label">{t('admin.tenants.maxStorageMB')}</label><input id="tenant-create-max-storage" name="maxStorageMB" type="number" min={1} max={MAX_STORAGE_MB_OVERRIDE} value={form.maxStorageMB} onChange={handleChange} placeholder={t('admin.tenants.planDefault')} className="input mt-2" /></div>
                    </div>
                    <div className="mt-5 max-w-xs"><label htmlFor="tenant-create-trial" className="label">{t('admin.tenants.create.trialDays')}</label><input id="tenant-create-trial" name="trialDays" type="number" min={0} value={form.trialDays} onChange={handleChange} className="input mt-2" /></div>
                </section>

                <section className="card p-5 sm:p-6">
                    <div className="mb-5 flex items-start gap-3"><UserPlus size={19} className="mt-0.5 text-n-accent" aria-hidden="true" /><div><h2 className="text-lg font-semibold text-n-text">{t('admin.tenants.create.initialAdmin')}</h2><p className="mt-1 text-sm text-n-muted">{t('admin.tenants.create.initialAdminDesc')}</p></div></div>
                    <div className="mb-5 flex items-start gap-3 rounded-btn border border-n-warn/30 bg-n-warn/10 p-3 text-sm text-n-text-sub"><ShieldCheck size={18} className="mt-0.5 shrink-0 text-n-warn" aria-hidden="true" /><span>{t('admin.users.createDialog.passwordHint')}</span></div>
                    <div className="grid gap-5 sm:grid-cols-2">
                        <div><label htmlFor="tenant-create-admin-email" className="label">{t('admin.tenants.create.adminEmail')}</label><input id="tenant-create-admin-email" name="adminEmail" type="email" value={form.adminEmail} onChange={handleChange} className="input mt-2" autoComplete="email" /></div>
                        <div><label htmlFor="tenant-create-admin-name" className="label">{t('admin.tenants.create.adminName')}</label><input id="tenant-create-admin-name" name="adminName" value={form.adminName} onChange={handleChange} className="input mt-2" autoComplete="name" /></div>
                        <div className="sm:col-span-2"><label htmlFor="tenant-create-admin-password" className="label">{t('admin.tenants.create.adminPassword')}</label><input id="tenant-create-admin-password" name="adminPassword" type="password" value={form.adminPassword} onChange={handleChange} className="input mt-2 font-mono" autoComplete="new-password" /><p className="mt-2 text-xs text-n-muted">{t('admin.users.createDialog.passwordPlaceholder')}</p></div>
                    </div>
                </section>

                <div className="flex flex-col-reverse gap-3 border-t border-n-border pt-5 sm:flex-row sm:justify-end"><Button type="button" variant="ghost" onClick={() => navigate('/admin/tenants')}>{t('common.cancel')}</Button><Button type="submit" loading={loading} disabled={loading}>{t('admin.tenants.create.submit')}</Button></div>
            </form>
        </div>
    );
}
