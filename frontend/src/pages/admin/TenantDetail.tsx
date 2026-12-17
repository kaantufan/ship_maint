import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import {
    ArrowLeft,
    CheckCircle,
    FloppyDisk,
    Globe,
    LockKey,
    Pause,
    PencilSimple,
    Play,
    Plus,
    ShieldCheck,
    Sparkle,
    Trash,
    UserSwitch,
    WarningCircle,
} from '@phosphor-icons/react';
import toast from 'react-hot-toast';
import { adminErrorMessage, adminTenantUsersAPI, tenantsAPI, type AdminTenantUserRecord } from '../../services/adminApi';
import { useAdminCan, useAdminStore } from '../../store/adminStore';
import { adminPlanLabel, ADMIN_PLAN_CODES, defaultTenantLimits, hasNoUserLimit, MAX_EQUIPMENT_OVERRIDE, MAX_STORAGE_MB_OVERRIDE, parseOptionalLimit, planHasUnlimitedSites } from '../../config/subscriptionOffers';
import { Button } from '../../components/ui/button';
import AdminDialog from './AdminDialog';

interface TenantDomain {
    id: string;
    domain: string;
    verified?: boolean;
    isVerified?: boolean;
    verifiedAt: string | null;
}

interface DnsRecord {
    type: string;
    name: string;
    value: string;
}

interface DomainInstructions {
    record: DnsRecord;
    ownershipChallenge: DnsRecord;
}

interface TenantDetail {
    id: string;
    name: string;
    subdomain: string;
    plan: string;
    status?: string;
    maxUsers: number;
    maxFacilities: number;
    /** null = plan default. */
    maxEquipment?: number | null;
    maxStorageMB?: number | null;
    taxId?: string | null;
    /** Effective limits after plan defaults and overrides. */
    effectiveLimits?: { maxEquipment: number };
    billingEmail: string | null;
    subscriptionStartDate: string | null;
    subscriptionEndDate: string | null;
    trialEndsAt: string | null;
    suspendedAt: string | null;
    suspendedReason: string | null;
    isActive: boolean;
    createdAt: string;
    _count: { users: number; facilities: number; workOrders?: number; parts?: number };
    domains?: TenantDomain[];
    tenantDomains?: TenantDomain[];
}

interface TenantEditForm {
    name: string;
    plan: string;
    maxUsers: number;
    maxFacilities: number;
    /** '' = plan default. */
    maxEquipment: string;
    maxStorageMB: string;
    taxId: string;
    billingEmail: string;
}

const optionalText = (value: number | null | undefined) => (value == null ? '' : String(value));
// Same normalization as the backend: uppercase, no spaces, dots, dashes or slashes.
const normalizeTaxId = (value: string) => value.trim().toUpperCase().replace(/[\s./-]/g, '');

type TenantUserAction = 'SUSPEND' | 'REACTIVATE';

function tenantUserRoleLabel(role: string, t: (key: string) => string) {
    const roles = new Set(['SUPER_ADMIN', 'ADMIN', 'MANAGER', 'TECHNICIAN', 'VIEWER', 'REQUESTER']);
    return roles.has(role) ? t(`roles.${role}`) : t('common.unknownUser');
}

function isVerified(domain: TenantDomain) {
    return domain.verified ?? domain.isVerified ?? false;
}

export default function TenantDetailPage() {
    const { t, i18n } = useTranslation();
    const { id } = useParams<{ id: string }>();
    const navigate = useNavigate();
    const canManage = useAdminCan('tenant.manage');
    const canImpersonate = useAdminCan('tenant.impersonate');
    const isSuperAdmin = useAdminStore((state) => state.adminUser?.role === 'SUPER_ADMIN');

    const [tenant, setTenant] = useState<TenantDetail | null>(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const [editing, setEditing] = useState(false);
    const [saving, setSaving] = useState(false);
    const [actionLoading, setActionLoading] = useState(false);
    const [editForm, setEditForm] = useState<TenantEditForm>({ name: '', plan: 'basic', maxUsers: 1, maxFacilities: 1, maxEquipment: '', maxStorageMB: '', taxId: '', billingEmail: '' });
    const [newDomain, setNewDomain] = useState('');
    const [domainLoading, setDomainLoading] = useState<string | null>(null);
    const [suspendOpen, setSuspendOpen] = useState(false);
    const [suspendReason, setSuspendReason] = useState('');
    const [impersonateOpen, setImpersonateOpen] = useState(false);
    const [confirmPassword, setConfirmPassword] = useState('');
    const [impersonateReason, setImpersonateReason] = useState('');
    const [removeTarget, setRemoveTarget] = useState<TenantDomain | null>(null);
    // The ownership TXT value is returned only by the add call; the server keeps just its hash.
    const [dnsInstructions, setDnsInstructions] = useState<DomainInstructions | null>(null);
    const [dialogError, setDialogError] = useState<string | null>(null);
    const [tenantUsers, setTenantUsers] = useState<AdminTenantUserRecord[]>([]);
    const [tenantUsersPage, setTenantUsersPage] = useState(1);
    const [tenantUsersTotal, setTenantUsersTotal] = useState(0);
    const [tenantUsersTotalPages, setTenantUsersTotalPages] = useState(1);
    const [tenantUsersLoading, setTenantUsersLoading] = useState(true);
    const [tenantUsersError, setTenantUsersError] = useState<string | null>(null);
    const [tenantUserAction, setTenantUserAction] = useState<{ user: AdminTenantUserRecord; action: TenantUserAction } | null>(null);
    const [tenantUserReason, setTenantUserReason] = useState('');
    const [tenantUserActionLoading, setTenantUserActionLoading] = useState(false);
    const [pilotOpen, setPilotOpen] = useState(false);
    const [pilotTaxId, setPilotTaxId] = useState('');

    const loadTenant = useCallback(async () => {
        if (!id) return;
        setLoading(true);
        setError(null);
        try {
            const result = await tenantsAPI.getById(id);
            if (!result?.success || !result.data) {
                throw new Error(t('admin.tenants.detail.notFound'));
            }
            setTenant(result.data);
            setEditForm({
                name: result.data.name,
                plan: result.data.plan,
                maxUsers: result.data.maxUsers,
                maxFacilities: result.data.maxFacilities,
                maxEquipment: optionalText(result.data.maxEquipment),
                maxStorageMB: optionalText(result.data.maxStorageMB),
                taxId: result.data.taxId ?? '',
                billingEmail: result.data.billingEmail || '',
            });
        } catch (loadError) {
            setError(adminErrorMessage(loadError, t, t('common.connectionError')));
        } finally {
            setLoading(false);
        }
    }, [id, t]);

    const loadTenantUsers = useCallback(async () => {
        if (!id) return;
        setTenantUsersLoading(true);
        setTenantUsersError(null);
        try {
            const result = await adminTenantUsersAPI.list(id, { page: tenantUsersPage, pageSize: 25 });
            setTenantUsers(result.data);
            setTenantUsersTotal(result.total);
            setTenantUsersTotalPages(Math.max(1, result.totalPages || 1));
        } catch (loadError) {
            setTenantUsersError(adminErrorMessage(loadError, t, t('admin.tenants.detail.tenantUsersLoadFailed')));
        } finally {
            setTenantUsersLoading(false);
        }
    }, [id, t, tenantUsersPage]);

    useEffect(() => {
        void loadTenant();
    }, [loadTenant]);

    useEffect(() => {
        void loadTenantUsers();
    }, [loadTenantUsers]);

    const domains = useMemo(() => tenant?.tenantDomains ?? tenant?.domains ?? [], [tenant]);
    const dateFormatter = useMemo(() => new Intl.DateTimeFormat(i18n.language, { dateStyle: 'medium' }), [i18n.language]);
    const formatDate = useCallback((value: string | null) => value ? dateFormatter.format(new Date(value)) : t('common.unknownUser'), [dateFormatter, t]);

    const isSuspended = Boolean(tenant?.suspendedAt) || tenant?.status === 'suspended' || tenant?.isActive === false;
    const isTrial = Boolean(tenant?.trialEndsAt && new Date(tenant.trialEndsAt) > new Date()) && !isSuspended;
    // The backend also refuses a second pilot; this only hides the action where it cannot apply.
    const canStartPilot = isSuperAdmin && tenant?.plan === 'free' && tenant.status === 'active' && tenant.isActive;

    const handleSave = async (event: React.FormEvent) => {
        event.preventDefault();
        if (!id) return;
        const name = editForm.name.trim();
        const maxEquipment = parseOptionalLimit(editForm.maxEquipment, MAX_EQUIPMENT_OVERRIDE);
        const maxStorageMB = parseOptionalLimit(editForm.maxStorageMB, MAX_STORAGE_MB_OVERRIDE);
        if (!name || !Number.isInteger(editForm.maxUsers) || editForm.maxUsers < 1 || !Number.isInteger(editForm.maxFacilities) || editForm.maxFacilities < 1 || maxEquipment === undefined || maxStorageMB === undefined) {
            setError(t('common.validationErrorSummary'));
            return;
        }

        setSaving(true);
        setError(null);
        try {
            const result = await tenantsAPI.update(id, { ...editForm, name, maxEquipment, maxStorageMB, taxId: editForm.taxId.trim() || null });
            if (!result?.success) throw new Error(t('common.couldNotUpdate'));
            setEditing(false);
            toast.success(t('common.updated'));
            await loadTenant();
        } catch (saveError) {
            setError(adminErrorMessage(saveError, t, t('common.couldNotUpdate')));
        } finally {
            setSaving(false);
        }
    };

    const handleSuspend = async (event: React.FormEvent) => {
        event.preventDefault();
        if (!id || !suspendReason.trim()) {
            setDialogError(t('common.validationErrorSummary'));
            return;
        }
        setActionLoading(true);
        setDialogError(null);
        try {
            const result = await tenantsAPI.suspend(id, suspendReason.trim());
            if (!result?.success) throw new Error(t('common.operationFailed'));
            setSuspendOpen(false);
            setSuspendReason('');
            toast.success(t('common.updated'));
            await loadTenant();
        } catch (suspendError) {
            setDialogError(adminErrorMessage(suspendError, t, t('common.operationFailed')));
        } finally {
            setActionLoading(false);
        }
    };

    const handleActivate = async () => {
        if (!id) return;
        setActionLoading(true);
        setError(null);
        try {
            const result = await tenantsAPI.activate(id);
            if (!result?.success) throw new Error(t('common.operationFailed'));
            toast.success(t('common.updated'));
            await loadTenant();
        } catch (activateError) {
            setError(adminErrorMessage(activateError, t, t('common.operationFailed')));
        } finally {
            setActionLoading(false);
        }
    };

    const handleStartPilot = async (event: React.FormEvent) => {
        event.preventDefault();
        if (!id) return;
        const taxId = normalizeTaxId(pilotTaxId);
        if (!/^[A-Z0-9]{5,20}$/.test(taxId)) {
            setDialogError(t('admin.errors.fleetPilotInvalidRequest'));
            return;
        }
        setActionLoading(true);
        setDialogError(null);
        try {
            const result = await tenantsAPI.startFleetPilot(id, taxId);
            if (!result?.success) throw new Error(t('common.operationFailed'));
            setPilotOpen(false);
            toast.success(t('admin.tenants.detail.fleetPilotStarted'));
            await loadTenant();
        } catch (pilotError) {
            setDialogError(adminErrorMessage(pilotError, t, t('common.operationFailed')));
        } finally {
            setActionLoading(false);
        }
    };

    const handleImpersonate = async (event: React.FormEvent) => {
        event.preventDefault();
        if (!id || !tenant || !confirmPassword.trim()) {
            setDialogError(t('common.validationErrorSummary'));
            return;
        }
        const reason = impersonateReason.trim();
        if (reason.length < 3 || reason.length > 500) {
            setDialogError(t('admin.tenants.detail.userActionReasonHelp'));
            return;
        }
        setActionLoading(true);
        setDialogError(null);
        try {
            const result = await tenantsAPI.impersonate(id, { confirmPassword, reason });
            if (!result?.success || !result.data?.url) throw new Error(t('common.operationFailed'));
            // The tenant app spends the one-time code; the admin origin never holds a tenant token.
            window.location.assign(result.data.url);
        } catch (impersonateError) {
            setDialogError(adminErrorMessage(impersonateError, t, t('common.operationFailed')));
        } finally {
            setActionLoading(false);
        }
    };

    const handleAddDomain = async (event: React.FormEvent) => {
        event.preventDefault();
        if (!id || !newDomain.trim()) return;
        setDomainLoading('new');
        setError(null);
        try {
            const result = await tenantsAPI.addDomain(id, newDomain.trim().toLowerCase());
            if (!result?.success) throw new Error(t('common.couldNotCreate'));
            setNewDomain('');
            setDnsInstructions(result.instructions ?? null);
            toast.success(t('common.added'));
            await loadTenant();
        } catch (domainError) {
            setError(adminErrorMessage(domainError, t, t('common.couldNotCreate')));
        } finally {
            setDomainLoading(null);
        }
    };

    const handleVerifyDomain = async (domainId: string) => {
        if (!id) return;
        setDomainLoading(domainId);
        setError(null);
        try {
            const result = await tenantsAPI.verifyDomain(id, domainId);
            if (!result?.success) throw new Error(t('admin.tenants.detail.domainVerifyFailed'));
            toast.success(t('admin.tenants.detail.domainVerified'));
            setDnsInstructions(null);
            await loadTenant();
        } catch (verifyError) {
            setError(adminErrorMessage(verifyError, t, t('admin.tenants.detail.domainVerifyFailed')));
        } finally {
            setDomainLoading(null);
        }
    };

    const handleRemoveDomain = async (event: React.FormEvent) => {
        event.preventDefault();
        if (!id || !removeTarget) return;
        setDomainLoading(removeTarget.id);
        setDialogError(null);
        try {
            const result = await tenantsAPI.removeDomain(id, removeTarget.id);
            if (!result?.success) throw new Error(t('common.couldNotDelete'));
            setRemoveTarget(null);
            setDnsInstructions(null);
            toast.success(t('common.deleted'));
            await loadTenant();
        } catch (removeError) {
            setDialogError(adminErrorMessage(removeError, t, t('common.couldNotDelete')));
        } finally {
            setDomainLoading(null);
        }
    };

    const openTenantUserAction = (user: AdminTenantUserRecord, action: TenantUserAction) => {
        if (action === 'SUSPEND' && user.lastActiveAdminRequired) return;
        setTenantUserReason('');
        setDialogError(null);
        setTenantUserAction({ user, action });
    };

    const handleTenantUserAction = async (event: React.FormEvent) => {
        event.preventDefault();
        if (!id || !tenantUserAction) return;
        const reason = tenantUserReason.trim();
        if (reason.length < 3 || reason.length > 500) {
            setDialogError(t('admin.tenants.detail.userActionReasonHelp'));
            return;
        }
        setTenantUserActionLoading(true);
        setDialogError(null);
        try {
            const result = await adminTenantUsersAPI.updateAccess(id, tenantUserAction.user.id, {
                action: tenantUserAction.action,
                reason,
            });
            if (!result.success) throw new Error(t('common.operationFailed'));
            setTenantUserAction(null);
            toast.success(t('common.updated'));
            await Promise.all([loadTenantUsers(), loadTenant()]);
        } catch (userActionError) {
            setDialogError(adminErrorMessage(userActionError, t, t('common.operationFailed')));
        } finally {
            setTenantUserActionLoading(false);
        }
    };

    if (loading) {
        return <div className="card flex min-h-64 items-center justify-center" aria-busy="true"><div role="status" className="flex items-center gap-3 text-sm text-n-muted"><div className="h-8 w-8 animate-spin rounded-full border-2 border-n-accent/25 border-t-n-accent" /><span className="sr-only">{t('common.loading')}</span></div></div>;
    }

    if (!tenant) {
        return <div className="card flex flex-col items-start gap-4 p-6" role="alert"><p className="text-sm text-n-crit">{error || t('admin.tenants.detail.notFound')}</p><Button variant="outline" onClick={() => navigate('/admin/tenants')}>{t('admin.tenants.detail.back')}</Button></div>;
    }

    return (
        <div className="space-y-6">
            <div className="flex flex-col gap-5 xl:flex-row xl:items-end xl:justify-between">
                <div className="min-w-0">
                    <button type="button" onClick={() => navigate('/admin/tenants')} className="mb-3 inline-flex items-center gap-2 text-sm text-n-muted transition-colors hover:text-n-text-sub">
                        <ArrowLeft size={16} aria-hidden="true" />
                        {t('admin.tenants.detail.back')}
                    </button>
                    <div className="flex flex-wrap items-center gap-3">
                        <h1 className="truncate text-2xl font-semibold tracking-tight text-n-text sm:text-3xl">{tenant.name}</h1>
                        <span className={`badge ${isSuspended ? 'badge-danger' : isTrial ? 'badge-warning' : 'badge-success'}`}>
                            {isSuspended ? t('admin.tenants.suspend') : isTrial ? t('admin.tenants.status.trial') : t('common.active')}
                        </span>
                    </div>
                    <p className="mt-1 flex items-center gap-2 font-mono text-xs text-n-muted"><Globe size={14} aria-hidden="true" />{tenant.subdomain}</p>
                </div>
                <div className="flex flex-wrap gap-2">
                    {canStartPilot && <Button variant="outline" onClick={() => { setDialogError(null); setPilotTaxId(tenant.taxId ?? ''); setPilotOpen(true); }} leftIcon={<Sparkle size={16} aria-hidden="true" />}>{t('admin.tenants.detail.fleetPilotStart')}</Button>}
                    {canImpersonate && <Button variant="outline" onClick={() => { setDialogError(null); setImpersonateOpen(true); }} leftIcon={<UserSwitch size={16} aria-hidden="true" />}>{t('admin.tenants.detail.impersonate')}</Button>}
                    {canManage && (isSuspended ? <Button variant="success" loading={actionLoading} onClick={() => void handleActivate()} leftIcon={<Play size={16} aria-hidden="true" />}>{t('admin.tenants.activate')}</Button> : <Button variant="destructive" loading={actionLoading} onClick={() => { setDialogError(null); setSuspendOpen(true); }} leftIcon={<Pause size={16} aria-hidden="true" />}>{t('admin.tenants.suspend')}</Button>)}
                </div>
            </div>

            {error && <div className="flex items-start gap-3 rounded-card border border-n-crit/30 bg-n-crit/10 px-4 py-3 text-sm text-n-crit" role="alert"><WarningCircle size={18} className="mt-0.5 shrink-0" aria-hidden="true" /><span>{error}</span><button type="button" className="ml-auto text-xs font-semibold underline" onClick={() => void loadTenant()}>{t('common.retry')}</button></div>}

            <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
                <div className="card p-4"><p className="label">{t('admin.tenants.plan')}</p><p className="mt-2 text-xl font-semibold text-n-text">{adminPlanLabel(tenant.plan, t)}</p></div>
                <div className="card p-4"><p className="label">{t('admin.tenants.detail.users')}</p><p className="mt-2 font-mono text-xl font-semibold tabular-nums text-n-text">{tenant._count.users}<span className="text-sm font-normal text-n-muted"> / {hasNoUserLimit(tenant.maxUsers) ? t('subscription.noUserLimit') : tenant.maxUsers}</span></p></div>
                <div className="card p-4"><p className="label">{t('nav.facilities')}</p><p className="mt-2 font-mono text-xl font-semibold tabular-nums text-n-text">{tenant._count.facilities}<span className="text-sm font-normal text-n-muted"> / {planHasUnlimitedSites(tenant.plan) ? t('subscription.unlimited') : tenant.maxFacilities}</span></p></div>
                <div className="card p-4"><p className="label">{t('subscription.equipment')}</p><p className="mt-2 font-mono text-xl font-semibold tabular-nums text-n-text">{tenant._count.parts ?? '—'}<span className="text-sm font-normal text-n-muted"> / {tenant.effectiveLimits?.maxEquipment ?? tenant.maxEquipment ?? '—'}</span></p></div>
                <div className="card p-4"><p className="label">{t('common.date')}</p><p className="mt-2 text-sm font-semibold text-n-text">{formatDate(tenant.createdAt)}</p></div>
            </div>

            <div className="grid gap-6 xl:grid-cols-[minmax(0,1.4fr)_minmax(280px,0.6fr)]">
                <section className="card p-5 sm:p-6">
                    <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
                        <div><p className="label mb-1">{t('common.details')}</p><h2 className="text-lg font-semibold text-n-text">{tenant.name}</h2></div>
                        {!canManage ? null : !editing ? <Button variant="ghost" size="sm" onClick={() => { setError(null); setEditing(true); }} leftIcon={<PencilSimple size={15} />}>{t('common.edit')}</Button> : <div className="flex gap-2"><Button variant="ghost" size="sm" disabled={saving} onClick={() => setEditing(false)}>{t('common.cancel')}</Button><Button size="sm" loading={saving} onClick={(event) => void handleSave(event)} leftIcon={<FloppyDisk size={15} />}>{t('common.save')}</Button></div>}
                    </div>
                    <form onSubmit={handleSave} className="grid gap-5 sm:grid-cols-2">
                        <div><label htmlFor="tenant-name" className="label">{t('common.name')}</label><input id="tenant-name" className="input mt-2" value={editing ? editForm.name : tenant.name} disabled={!editing} onChange={(event) => setEditForm((form) => ({ ...form, name: event.target.value }))} /></div>
                        <div><label htmlFor="tenant-plan" className="label">{t('admin.tenants.plan')}</label>{editing ? <select id="tenant-plan" className="select mt-2 w-full" value={editForm.plan} onChange={(event) => { const plan = event.target.value as (typeof ADMIN_PLAN_CODES)[number]; setEditForm((form) => ({ ...form, plan, ...(plan === tenant.plan ? { maxUsers: tenant.maxUsers, maxFacilities: tenant.maxFacilities, maxEquipment: optionalText(tenant.maxEquipment), maxStorageMB: optionalText(tenant.maxStorageMB) } : { ...defaultTenantLimits(plan), maxEquipment: '', maxStorageMB: '' }) })); }}>{ADMIN_PLAN_CODES.filter((code) => code !== 'evaluation' || tenant.plan === 'evaluation').map((code) => <option key={code} value={code}>{t(`admin.plans.${code}`)}</option>)}</select> : <p className="mt-2 text-sm font-medium text-n-text">{adminPlanLabel(tenant.plan, t)}</p>}</div>
                        <div><label htmlFor="tenant-max-users" className="label">{t('admin.tenants.maxUsers')}</label><input id="tenant-max-users" type="number" min={1} className="input mt-2" value={editing ? editForm.maxUsers : tenant.maxUsers} disabled={!editing} onChange={(event) => setEditForm((form) => ({ ...form, maxUsers: Number(event.target.value) }))} /></div>
                        {planHasUnlimitedSites(editing ? editForm.plan : tenant.plan)
                            ? <div><p className="label">{t('admin.tenants.maxFacilities')}</p><p className="mt-2 text-sm font-medium text-n-text">{t('subscription.unlimited')}</p></div>
                            : <div><label htmlFor="tenant-max-facilities" className="label">{t('admin.tenants.maxFacilities')}</label><input id="tenant-max-facilities" type="number" min={1} className="input mt-2" value={editing ? editForm.maxFacilities : tenant.maxFacilities} disabled={!editing} onChange={(event) => setEditForm((form) => ({ ...form, maxFacilities: Number(event.target.value) }))} /></div>}
                        <div><label htmlFor="tenant-max-equipment" className="label">{t('admin.tenants.maxEquipment')}</label><input id="tenant-max-equipment" type="number" min={1} max={MAX_EQUIPMENT_OVERRIDE} className="input mt-2" placeholder={t('admin.tenants.planDefault')} value={editing ? editForm.maxEquipment : optionalText(tenant.maxEquipment)} disabled={!editing} onChange={(event) => setEditForm((form) => ({ ...form, maxEquipment: event.target.value }))} /></div>
                        <div><label htmlFor="tenant-max-storage" className="label">{t('admin.tenants.maxStorageMB')}</label><input id="tenant-max-storage" type="number" min={1} max={MAX_STORAGE_MB_OVERRIDE} className="input mt-2" placeholder={t('admin.tenants.planDefault')} value={editing ? editForm.maxStorageMB : optionalText(tenant.maxStorageMB)} disabled={!editing} onChange={(event) => setEditForm((form) => ({ ...form, maxStorageMB: event.target.value }))} /></div>
                        <div><label htmlFor="tenant-tax-id" className="label">{t('admin.tenants.taxId')}</label><input id="tenant-tax-id" className="input mt-2 font-mono" maxLength={40} autoComplete="off" value={editing ? editForm.taxId : tenant.taxId ?? ''} disabled={!editing} onChange={(event) => setEditForm((form) => ({ ...form, taxId: event.target.value }))} /></div>
                        <div className="sm:col-span-2"><label htmlFor="tenant-billing-email" className="label">{t('admin.tenants.billingEmail')}</label><input id="tenant-billing-email" type="email" className="input mt-2" value={editing ? editForm.billingEmail : tenant.billingEmail || t('common.unknownUser')} disabled={!editing} onChange={(event) => setEditForm((form) => ({ ...form, billingEmail: event.target.value }))} /></div>
                    </form>
                </section>

                <aside className="card p-5 sm:p-6">
                    <div className="mb-5 flex items-center gap-2"><ShieldCheck size={18} className="text-n-accent" aria-hidden="true" /><h2 className="text-lg font-semibold text-n-text">{t('common.status')}</h2></div>
                    <dl className="space-y-4 text-sm">
                        <div className="flex items-start justify-between gap-4"><dt className="text-n-muted">{t('admin.tenants.detail.createdLabel')}</dt><dd className="text-right font-medium text-n-text">{formatDate(tenant.createdAt)}</dd></div>
                        {tenant.trialEndsAt && <div className="flex items-start justify-between gap-4"><dt className="text-n-muted">{t('admin.tenants.detail.trialEnds')}</dt><dd className="text-right font-medium text-n-text">{formatDate(tenant.trialEndsAt)}</dd></div>}
                        {tenant.subscriptionEndDate && <div className="flex items-start justify-between gap-4"><dt className="text-n-muted">{t('admin.tenants.detail.subscriptionEnds')}</dt><dd className="text-right font-medium text-n-text">{formatDate(tenant.subscriptionEndDate)}</dd></div>}
                        {tenant.suspendedReason && <div className="border-t border-n-border pt-4"><dt className="text-n-muted">{t('admin.tenants.suspend')}</dt><dd className="mt-1 text-n-text-sub">{tenant.suspendedReason}</dd></div>}
                    </dl>
                </aside>
            </div>

            <section className="card p-5 sm:p-6" aria-labelledby="tenant-users-title">
                <div className="mb-5 flex flex-wrap items-start justify-between gap-3">
                    <div>
                        <p className="label mb-1">{t('admin.tenants.detail.tenantUsers')}</p>
                        <h2 id="tenant-users-title" className="text-lg font-semibold text-n-text">{t('admin.tenants.detail.tenantUsersSubtitle')}</h2>
                    </div>
                    <span className="badge badge-neutral">{t('admin.tenants.detail.tenantUsersCount', { count: tenantUsersTotal })}</span>
                </div>
                {tenantUsersLoading ? <div className="space-y-3" aria-busy="true"><div className="skeleton h-16" /><div className="skeleton h-16" /></div> : tenantUsersError ? <div className="flex flex-wrap items-center justify-between gap-3 rounded-btn border border-n-crit/30 bg-n-crit/10 p-4 text-sm text-n-crit" role="alert"><span>{tenantUsersError}</span><Button variant="outline" size="sm" onClick={() => void loadTenantUsers()}>{t('common.retry')}</Button></div> : tenantUsers.length === 0 ? <p className="rounded-btn border border-dashed border-n-border px-4 py-8 text-center text-sm text-n-muted">{t('admin.tenants.detail.noTenantUsers')}</p> : <div className="divide-y divide-n-border rounded-btn border border-n-border">
                    {tenantUsers.map((user) => {
                        const suspended = !user.isActive;
                        const protectedAdmin = Boolean(user.lastActiveAdminRequired && !suspended);
                        return <div key={user.id} className="flex flex-col gap-4 p-4 lg:flex-row lg:items-center lg:justify-between">
                            <div className="min-w-0">
                                <p className="truncate font-semibold text-n-text">{user.name}</p>
                                <p className="truncate text-sm text-n-muted">{user.email}</p>
                                <div className="mt-2 flex flex-wrap gap-2"><span className="badge badge-neutral">{tenantUserRoleLabel(user.role, t)}</span><span className={`badge ${suspended ? 'badge-neutral' : 'badge-success'}`}>{suspended ? t('accessManagement.inactive') : t('common.active')}</span><span className={`badge ${user.emailVerified ? 'badge-success' : 'badge-warning'}`}>{user.emailVerified ? t('admin.registrations.verified') : t('admin.registrations.unverified')}</span></div>
                                {protectedAdmin && <p className="mt-2 text-xs text-n-warn">{t('admin.tenants.detail.lastActiveAdmin')}</p>}
                            </div>
                            {!canManage ? null : suspended ? <Button size="sm" variant="outline" onClick={() => openTenantUserAction(user, 'REACTIVATE')}>{t('admin.tenants.detail.reactivateUser')}</Button> : <Button size="sm" variant="destructive" disabled={protectedAdmin} onClick={() => openTenantUserAction(user, 'SUSPEND')}>{t('admin.tenants.detail.suspendUser')}</Button>}
                        </div>;
                    })}
                </div>}
                {tenantUsersTotalPages > 1 && <div className="mt-4 flex items-center justify-between gap-3 text-sm text-n-muted"><span>{t('admin.tenants.list.pageOf', { page: tenantUsersPage, total: tenantUsersTotalPages })}</span><div className="flex gap-2"><Button variant="outline" size="sm" disabled={tenantUsersPage <= 1} onClick={() => setTenantUsersPage((page) => page - 1)}>{t('common.previous')}</Button><Button variant="outline" size="sm" disabled={tenantUsersPage >= tenantUsersTotalPages} onClick={() => setTenantUsersPage((page) => page + 1)}>{t('common.next')}</Button></div></div>}
            </section>

            {import.meta.env.VITE_ENABLE_CUSTOM_DOMAINS === 'true' && <section className="card p-5 sm:p-6">
                <div className="mb-5 flex flex-wrap items-start justify-between gap-3"><div><p className="label mb-1">{t('admin.tenants.detail.customDomains')}</p><h2 className="text-lg font-semibold text-n-text">{tenant.name}</h2></div><Globe size={22} className="text-n-accent" aria-hidden="true" /></div>
                {domains.length > 0 ? <div className="space-y-2">{domains.map((domain) => <div key={domain.id} className="flex flex-col gap-3 rounded-btn border border-n-border bg-n-bg p-3 sm:flex-row sm:items-center sm:justify-between"><div className="min-w-0"><p className="truncate font-mono text-sm text-n-text">{domain.domain}</p><span className={`badge mt-2 ${isVerified(domain) ? 'badge-success' : 'badge-warning'}`}>{isVerified(domain) ? <><CheckCircle size={12} aria-hidden="true" />{t('admin.tenants.detail.verified')}</> : t('personnel.pending')}</span></div>{canManage && <div className="flex gap-2"><Button variant="ghost" size="sm" disabled={Boolean(isVerified(domain)) || domainLoading === domain.id} loading={domainLoading === domain.id && !isVerified(domain)} onClick={() => void handleVerifyDomain(domain.id)}>{t('admin.tenants.detail.verify')}</Button><Button variant="ghost" size="sm" className="text-n-crit" disabled={domainLoading === domain.id} onClick={() => { setDialogError(null); setRemoveTarget(domain); }} leftIcon={<Trash size={14} aria-hidden="true" />}>{t('common.remove')}</Button></div>}</div>)}</div> : <div className="rounded-btn border border-dashed border-n-border px-4 py-8 text-center text-sm text-n-muted">{t('admin.tenants.detail.noDomains')}</div>}
                {dnsInstructions && <div className="mt-4 rounded-btn border border-n-accent/30 bg-n-accent/10 p-4 text-sm" role="status"><p className="font-semibold text-n-text">{t('admin.tenants.detail.dnsInstructionsTitle')}</p><p className="mt-1 text-xs text-n-muted">{t('admin.tenants.detail.dnsChallengeShownOnce')}</p><dl className="mt-3 space-y-2 font-mono text-xs">{[dnsInstructions.record, dnsInstructions.ownershipChallenge].map((record) => <div key={`${record.type}-${record.name}`} className="break-all"><dt className="text-n-muted">{record.type} {record.name}</dt><dd className="text-n-text">{record.value}</dd></div>)}</dl></div>}
                {canManage && <form onSubmit={handleAddDomain} className="mt-5 flex flex-col gap-2 sm:flex-row"><label htmlFor="new-domain" className="sr-only">{t('admin.tenants.detail.customDomains')}</label><input id="new-domain" type="text" inputMode="url" className="input flex-1" value={newDomain} onChange={(event) => setNewDomain(event.target.value)} disabled={domainLoading === 'new'} /><Button type="submit" disabled={!newDomain.trim()} loading={domainLoading === 'new'} leftIcon={<Plus size={15} aria-hidden="true" />}>{t('admin.tenants.detail.addDomain')}</Button></form>}
            </section>}

            <AdminDialog open={suspendOpen} title={t('admin.tenants.suspend')} closeLabel={t('common.closeDialog')} onClose={() => { if (!actionLoading) setSuspendOpen(false); }} size="sm">
                <form onSubmit={handleSuspend} className="space-y-4"><p className="text-sm text-n-muted">{tenant.name}</p><label htmlFor="suspend-reason" className="label">{t('admin.tenants.detail.suspendPrompt')}</label><textarea id="suspend-reason" className="input min-h-28 w-full resize-y" value={suspendReason} onChange={(event) => setSuspendReason(event.target.value)} autoFocus />{dialogError && <p className="text-sm text-n-crit" role="alert">{dialogError}</p>}<div className="flex justify-end gap-2 border-t border-n-border pt-4"><Button type="button" variant="ghost" disabled={actionLoading} onClick={() => setSuspendOpen(false)}>{t('common.cancel')}</Button><Button type="submit" variant="destructive" loading={actionLoading}>{t('admin.tenants.suspend')}</Button></div></form>
            </AdminDialog>

            <AdminDialog open={pilotOpen} title={t('admin.tenants.detail.fleetPilotStart')} closeLabel={t('common.closeDialog')} onClose={() => { if (!actionLoading) setPilotOpen(false); }} size="sm">
                <form onSubmit={handleStartPilot} className="space-y-4">
                    <p className="text-sm text-n-text-sub">{t('admin.tenants.detail.fleetPilotPrompt', { name: tenant.name })}</p>
                    <div><label htmlFor="fleet-pilot-tax-id" className="label">{t('admin.tenants.taxId')}</label><input id="fleet-pilot-tax-id" className="input mt-2 font-mono" maxLength={40} autoComplete="off" value={pilotTaxId} onChange={(event) => setPilotTaxId(event.target.value)} required aria-required="true" aria-describedby="fleet-pilot-tax-id-help" autoFocus /><p id="fleet-pilot-tax-id-help" className="mt-1 text-xs text-n-muted">{t('admin.tenants.detail.fleetPilotTaxIdHelp')}</p></div>
                    {dialogError && <p className="text-sm text-n-crit" role="alert">{dialogError}</p>}
                    <div className="flex justify-end gap-2 border-t border-n-border pt-4"><Button type="button" variant="ghost" disabled={actionLoading} onClick={() => setPilotOpen(false)}>{t('common.cancel')}</Button><Button type="submit" loading={actionLoading}>{t('admin.tenants.detail.fleetPilotStart')}</Button></div>
                </form>
            </AdminDialog>

            <AdminDialog open={impersonateOpen} title={t('admin.tenants.detail.impersonate')} closeLabel={t('common.closeDialog')} onClose={() => { if (!actionLoading) setImpersonateOpen(false); }} size="sm">
                <form onSubmit={handleImpersonate} className="space-y-4"><div className="flex items-start gap-3 rounded-btn border border-n-warn/30 bg-n-warn/10 p-3 text-sm text-n-text-sub"><LockKey size={18} className="mt-0.5 shrink-0 text-n-warn" aria-hidden="true" /><p>{t('admin.tenants.detail.impersonateConfirm', { name: tenant.name })}</p></div><div><label htmlFor="impersonate-reason" className="label">{t('admin.tenants.detail.userActionReason')}</label><textarea id="impersonate-reason" className="input mt-2 min-h-20 w-full resize-y" value={impersonateReason} onChange={(event) => setImpersonateReason(event.target.value)} minLength={3} maxLength={500} aria-required="true" /><p className="mt-1 text-xs text-n-muted">{t('admin.tenants.detail.userActionReasonHelp')}</p></div><div><label htmlFor="impersonate-password" className="label">{t('auth.password')}</label><input id="impersonate-password" type="password" className="input mt-2" value={confirmPassword} onChange={(event) => setConfirmPassword(event.target.value)} autoComplete="current-password" /></div>{dialogError && <p className="text-sm text-n-crit" role="alert">{dialogError}</p>}<div className="flex justify-end gap-2 border-t border-n-border pt-4"><Button type="button" variant="ghost" disabled={actionLoading} onClick={() => setImpersonateOpen(false)}>{t('common.cancel')}</Button><Button type="submit" loading={actionLoading} leftIcon={<UserSwitch size={15} />}>{t('admin.tenants.detail.impersonate')}</Button></div></form>
            </AdminDialog>

            <AdminDialog open={Boolean(removeTarget)} title={t('common.remove')} closeLabel={t('common.closeDialog')} onClose={() => { if (!domainLoading) setRemoveTarget(null); }} size="sm">
                <form onSubmit={handleRemoveDomain} className="space-y-4"><p className="text-sm text-n-muted">{removeTarget?.domain}</p><p className="text-sm text-n-text-sub">{t('admin.tenants.detail.removeDomainConfirm')}</p>{dialogError && <p className="text-sm text-n-crit" role="alert">{dialogError}</p>}<div className="flex justify-end gap-2 border-t border-n-border pt-4"><Button type="button" variant="ghost" disabled={Boolean(domainLoading)} onClick={() => setRemoveTarget(null)}>{t('common.cancel')}</Button><Button type="submit" variant="destructive" loading={Boolean(removeTarget && domainLoading === removeTarget.id)} leftIcon={<Trash size={15} />}>{t('common.remove')}</Button></div></form>
            </AdminDialog>

            <AdminDialog open={Boolean(tenantUserAction)} title={tenantUserAction ? t(tenantUserAction.action === 'SUSPEND' ? 'admin.tenants.detail.suspendUser' : 'admin.tenants.detail.reactivateUser') : ''} closeLabel={t('common.closeDialog')} onClose={() => { if (!tenantUserActionLoading) setTenantUserAction(null); }} size="sm">
                <form onSubmit={handleTenantUserAction} className="space-y-4">
                    <p className="text-sm text-n-text-sub">{tenantUserAction ? t(tenantUserAction.action === 'SUSPEND' ? 'admin.tenants.detail.suspendUserPrompt' : 'admin.tenants.detail.reactivateUserPrompt', { name: tenantUserAction.user.name }) : ''}</p>
                    {tenantUserAction && <div><label htmlFor="tenant-user-action-reason" className="label">{t('admin.tenants.detail.userActionReason')}</label><textarea id="tenant-user-action-reason" className="input mt-2 min-h-24 w-full resize-y" value={tenantUserReason} onChange={(event) => setTenantUserReason(event.target.value)} minLength={3} maxLength={500} autoFocus aria-required="true" /><p className="mt-1 text-xs text-n-muted">{t('admin.tenants.detail.userActionReasonHelp')}</p></div>}
                    {dialogError && <p className="text-sm text-n-crit" role="alert">{dialogError}</p>}
                    <div className="flex justify-end gap-2 border-t border-n-border pt-4"><Button type="button" variant="ghost" disabled={tenantUserActionLoading} onClick={() => setTenantUserAction(null)}>{t('common.cancel')}</Button><Button type="submit" variant={tenantUserAction?.action === 'SUSPEND' ? 'destructive' : 'default'} loading={tenantUserActionLoading}>{tenantUserAction?.action === 'SUSPEND' ? t('admin.tenants.detail.suspendUser') : t('admin.tenants.detail.reactivateUser')}</Button></div>
                </form>
            </AdminDialog>
        </div>
    );
}
