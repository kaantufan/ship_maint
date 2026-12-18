import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import {
    ArrowRight,
    CheckCircle,
    EnvelopeSimple,
    MagnifyingGlass,
    UserCircle,
    X,
} from '@phosphor-icons/react';
import {
    adminRegistrationsAPI,
    type AdminEnrollmentStatus,
    type AdminRegistrationRecord,
    type AdminSubscriptionStatus,
} from '../../services/adminApi';
import { useAdminCan } from '../../store/adminStore';
import { Button } from '../../components/ui/button';
import { planNameKey } from '../../config/subscriptionOffers';
import AdminDialog from './AdminDialog';

const ENROLLMENT_STATUSES: AdminEnrollmentStatus[] = [
    'PENDING_EMAIL_VERIFICATION',
    'PENDING_ADMIN_APPROVAL',
    'APPROVED',
    'REJECTED',
    'EXPIRED',
    'CANCELED',
];

const SUBSCRIPTION_STATUSES: AdminSubscriptionStatus[] = [
    'PENDING_EMAIL_VERIFICATION',
    'PENDING_ADMIN_APPROVAL',
    'TRIALING',
    'ACTIVE',
    'PAST_DUE',
    'SUSPENDED',
    'CANCELED',
    'EXPIRED',
];

function isEnrollmentStatus(value: string): value is AdminEnrollmentStatus {
    return ENROLLMENT_STATUSES.includes(value as AdminEnrollmentStatus);
}

function isSubscriptionStatus(value: string): value is AdminSubscriptionStatus {
    return SUBSCRIPTION_STATUSES.includes(value as AdminSubscriptionStatus);
}

function EnrollmentBadge({ status }: { status: AdminEnrollmentStatus }) {
    const { t } = useTranslation();
    const tone = status === 'APPROVED'
        ? 'badge-success'
        : status === 'PENDING_EMAIL_VERIFICATION' || status === 'PENDING_ADMIN_APPROVAL'
            ? 'badge-warning'
            : status === 'REJECTED'
                ? 'badge-danger'
            : 'badge-neutral';
    return <span className={`badge ${tone}`}>{t(`admin.registrations.states.${status}`)}</span>;
}

function SubscriptionBadge({ status }: { status: AdminSubscriptionStatus }) {
    const { t } = useTranslation();
    const tone = status === 'ACTIVE' || status === 'TRIALING'
        ? 'badge-success'
        : status === 'PENDING_EMAIL_VERIFICATION' || status === 'PENDING_ADMIN_APPROVAL' || status === 'PAST_DUE'
            ? 'badge-warning'
            : status === 'SUSPENDED'
                ? 'badge-danger'
                : 'badge-neutral';
    return <span className={`badge ${tone}`}>{t(`subscription.state.${status}`)}</span>;
}

function RegistrationIdentity({ registration }: { registration: AdminRegistrationRecord }) {
    return (
        <div className="flex min-w-[220px] items-center gap-3">
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-n-accent/10 text-n-accent">
                <UserCircle size={20} aria-hidden="true" />
            </span>
            <span className="min-w-0">
                <span className="block truncate font-semibold text-n-text">{registration.owner.name}</span>
                <span className="block truncate text-xs text-n-muted">{registration.owner.email}</span>
            </span>
        </div>
    );
}

type RegistrationAction = 'approve' | 'reject' | 'remaining-days';

function actionErrorMessage(error: unknown, fallback: string) {
    const responseError = (error as { response?: { data?: { error?: unknown } } })?.response?.data?.error;
    if (typeof responseError === 'string') return responseError;
    if (responseError && typeof responseError === 'object' && 'message' in responseError) {
        const message = (responseError as { message?: unknown }).message;
        if (typeof message === 'string') return message;
    }
    return fallback;
}

export default function AdminRegistrations() {
    const { t, i18n } = useTranslation();
    const canManage = useAdminCan('tenant.manage');
    const [params, setParams] = useSearchParams();
    const requestedPage = Number(params.get('page') || '1');
    const page = Number.isInteger(requestedPage) && requestedPage > 0 ? requestedPage : 1;
    const search = params.get('search') || '';
    const rawEnrollmentStatus = params.get('status') || '';
    const rawSubscriptionStatus = params.get('subscriptionStatus') || '';
    const rawEmailVerified = params.get('emailVerified') || '';
    const enrollmentStatus = isEnrollmentStatus(rawEnrollmentStatus) ? rawEnrollmentStatus : '';
    const subscriptionStatus = isSubscriptionStatus(rawSubscriptionStatus) ? rawSubscriptionStatus : '';
    const emailVerified = rawEmailVerified === 'true' ? true : rawEmailVerified === 'false' ? false : undefined;
    const [searchInput, setSearchInput] = useState(search);
    const pageSize = 25;
    const queryClient = useQueryClient();
    const [actionTarget, setActionTarget] = useState<{ action: RegistrationAction; registration: AdminRegistrationRecord } | null>(null);
    const [rejectionReason, setRejectionReason] = useState('');
    const [remainingDays, setRemainingDays] = useState('30');
    const [actionError, setActionError] = useState<string | null>(null);

    useEffect(() => setSearchInput(search), [search]);

    const query = useQuery({
        queryKey: ['admin', 'registrations', page, search, enrollmentStatus, subscriptionStatus, emailVerified],
        queryFn: () => adminRegistrationsAPI.list({
            page,
            pageSize,
            ...(search ? { search } : {}),
            ...(enrollmentStatus ? { status: enrollmentStatus } : {}),
            ...(subscriptionStatus ? { subscriptionStatus } : {}),
            ...(emailVerified !== undefined ? { emailVerified } : {}),
        }),
    });

    const actionMutation = useMutation({
        mutationFn: async () => {
            if (!actionTarget) return;
            const { action, registration } = actionTarget;
            const result = action === 'approve'
                ? await adminRegistrationsAPI.approve(registration.id, { trialDays: 30 })
                : action === 'reject'
                    ? await adminRegistrationsAPI.reject(registration.id, { reason: rejectionReason.trim() })
                    : await adminRegistrationsAPI.setRemainingDays(registration.id, { daysRemaining: Number(remainingDays) });
            if (!result.success) throw new Error(t('common.operationFailed'));
            return result;
        },
        onSuccess: async () => {
            setActionTarget(null);
            setRejectionReason('');
            setActionError(null);
            await queryClient.invalidateQueries({ queryKey: ['admin', 'registrations'] });
        },
        onError: (error) => setActionError(actionErrorMessage(error, t('common.operationFailed'))),
    });

    const dateFormatter = useMemo(
        () => new Intl.DateTimeFormat(i18n.language, { dateStyle: 'medium', timeStyle: 'short' }),
        [i18n.language],
    );
    const formatDate = (value: string | null) => {
        if (!value) return t('admin.registrations.noActivity');
        const date = new Date(value);
        return Number.isFinite(date.getTime()) ? dateFormatter.format(date) : t('admin.registrations.noActivity');
    };

    const updateParams = (updates: Record<string, string | undefined>) => {
        setParams((current) => {
            const next = new URLSearchParams(current);
            for (const [key, value] of Object.entries(updates)) {
                if (value) next.set(key, value);
                else next.delete(key);
            }
            return next;
        });
    };

    const applySearch = (event: React.FormEvent) => {
        event.preventDefault();
        updateParams({ search: searchInput.trim(), page: '1' });
    };

    const hasFilters = Boolean(search || enrollmentStatus || subscriptionStatus || emailVerified !== undefined);
    const rows = query.data?.data ?? [];
    const total = query.data?.total ?? 0;
    const totalPages = query.data?.totalPages ?? 1;

    const openAction = (action: RegistrationAction, registration: AdminRegistrationRecord) => {
        setActionError(null);
        setRejectionReason('');
        setRemainingDays('30');
        setActionTarget({ action, registration });
    };

    const canApprove = (registration: AdminRegistrationRecord) =>
        canManage
        && registration.status === 'PENDING_ADMIN_APPROVAL'
        && registration.subscription.status === 'PENDING_ADMIN_APPROVAL';
    const canAdjustDays = (registration: AdminRegistrationRecord) =>
        canManage &&
        registration.status === 'APPROVED' && registration.subscription.status === 'TRIALING'
        // Only reviewed evaluations; a started Fleet Pilot has no approved trial days and a fixed length.
        && typeof registration.approvedTrialDays === 'number';

    const renderActions = (registration: AdminRegistrationRecord, mobile = false) => (
        <div className={`flex flex-wrap items-center gap-2 ${mobile ? 'justify-between' : 'justify-end'}`}>
            {canApprove(registration) && <>
                <Button size="sm" onClick={() => openAction('approve', registration)}>{t('admin.registrations.approve')}</Button>
                <Button size="sm" variant="outline" onClick={() => openAction('reject', registration)}>{t('admin.registrations.reject')}</Button>
            </>}
            {canAdjustDays(registration) && <Button size="sm" variant="outline" onClick={() => openAction('remaining-days', registration)}>{t('admin.registrations.adjustDays')}</Button>}
            <Link to={`/admin/tenants/${registration.company.id}`} className="inline-flex items-center gap-1 text-sm font-semibold text-n-accent hover:underline" aria-label={t('admin.registrations.manage')}>{t('admin.registrations.manage')}<ArrowRight size={15} aria-hidden="true" /></Link>
        </div>
    );

    const submitAction = (event: React.FormEvent) => {
        event.preventDefault();
        if (!actionTarget) return;
        if (actionTarget.action === 'reject' && (rejectionReason.trim().length < 3 || rejectionReason.trim().length > 500)) {
            setActionError(t('admin.registrations.rejectionReasonHelp'));
            return;
        }
        if (actionTarget.action === 'remaining-days') {
            const days = Number(remainingDays);
            if (!Number.isInteger(days) || days < 1 || days > 365) {
                setActionError(t('admin.registrations.remainingDaysHelp'));
                return;
            }
        }
        setActionError(null);
        actionMutation.mutate();
    };

    const closeAction = () => {
        if (!actionMutation.isPending) {
            setActionTarget(null);
            setActionError(null);
        }
    };

    return (
        <div className="space-y-6">
            <div>
                <p className="nav-section mb-2">{t('nav.management')}</p>
                <h1 className="text-2xl font-semibold tracking-tight text-n-text sm:text-3xl">{t('admin.nav.registrations')}</h1>
                <p className="mt-1 text-sm text-n-muted">{t('admin.registrations.subtitle', { count: total })}</p>
            </div>

            <section className="card p-4">
                <div className="flex flex-col gap-3 xl:flex-row xl:items-center">
                    <form onSubmit={applySearch} className="relative flex-1">
                        <MagnifyingGlass size={17} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-n-muted" aria-hidden="true" />
                        <input
                            value={searchInput}
                            onChange={(event) => setSearchInput(event.target.value)}
                            className="input h-11 w-full pl-10 pr-24"
                            placeholder={t('admin.registrations.searchPlaceholder')}
                            aria-label={t('common.search')}
                        />
                        <Button type="submit" size="sm" className="absolute right-1.5 top-1.5 h-8 px-3 text-xs">{t('common.search')}</Button>
                    </form>
                    <div className="flex flex-wrap gap-2">
                        <select
                            value={enrollmentStatus}
                            onChange={(event) => updateParams({ status: event.target.value, page: '1' })}
                            className="select h-11 min-w-[190px]"
                            aria-label={t('admin.registrations.enrollmentStatus')}
                        >
                            <option value="">{t('admin.registrations.allEnrollmentStates')}</option>
                            {ENROLLMENT_STATUSES.map((status) => <option key={status} value={status}>{t(`admin.registrations.states.${status}`)}</option>)}
                        </select>
                        <select
                            value={subscriptionStatus}
                            onChange={(event) => updateParams({ subscriptionStatus: event.target.value, page: '1' })}
                            className="select h-11 min-w-[180px]"
                            aria-label={t('nav.subscription')}
                        >
                            <option value="">{t('admin.registrations.allSubscriptionStates')}</option>
                            {SUBSCRIPTION_STATUSES.map((status) => <option key={status} value={status}>{t(`subscription.state.${status}`)}</option>)}
                        </select>
                        <select
                            value={emailVerified === undefined ? '' : String(emailVerified)}
                            onChange={(event) => updateParams({ emailVerified: event.target.value, page: '1' })}
                            className="select h-11 min-w-[170px]"
                            aria-label={t('admin.registrations.verificationStatus')}
                        >
                            <option value="">{t('admin.registrations.allVerificationStates')}</option>
                            <option value="true">{t('admin.registrations.verified')}</option>
                            <option value="false">{t('admin.registrations.unverified')}</option>
                        </select>
                        {hasFilters && <Button variant="ghost" size="icon" onClick={() => setParams(new URLSearchParams())} aria-label={t('common.clearFilters')}><X size={17} /></Button>}
                    </div>
                </div>
            </section>

            {query.isError && (
                <div className="flex items-center justify-between gap-3 rounded-card border border-n-crit/30 bg-n-crit/10 px-4 py-3 text-sm text-n-crit" role="alert">
                    <span>{t('admin.registrations.loadFailed')}</span>
                    <Button variant="outline" size="sm" onClick={() => void query.refetch()}>{t('common.retry')}</Button>
                </div>
            )}

            <section className="table-card">
                {query.isLoading ? (
                    <div className="space-y-3 p-5" aria-busy="true"><div className="skeleton h-12" /><div className="skeleton h-12" /><div className="skeleton h-12" /></div>
                ) : rows.length === 0 ? (
                    <div className="flex min-h-[280px] flex-col items-center justify-center gap-3 px-5 text-center">
                        <EnvelopeSimple size={30} className="text-n-muted" aria-hidden="true" />
                        <p className="text-sm text-n-muted">{t('admin.registrations.empty')}</p>
                    </div>
                ) : (
                    <>
                        <div className="hidden overflow-x-auto lg:block">
                            <table className="w-full">
                                <thead><tr><th scope="col">{t('common.name')}</th><th scope="col">{t('admin.registrations.workspace')}</th><th scope="col">{t('admin.registrations.verificationStatus')}</th><th scope="col">{t('nav.subscription')}</th><th scope="col">{t('admin.registrations.lastActivity')}</th><th scope="col">{t('admin.registrations.requestedAt')}</th><th scope="col">{t('common.actions')}</th></tr></thead>
                                <tbody>{rows.map((registration) => <tr key={registration.id}>
                                    <td><RegistrationIdentity registration={registration} /></td>
                                    <td><Link to={`/admin/tenants/${registration.company.id}`} className="font-semibold text-n-text hover:text-n-accent">{registration.company.name}</Link><span className="mt-0.5 block font-mono text-xs text-n-muted">{registration.company.subdomain}</span></td>
                                    <td><div className="space-y-1.5"><span className={`badge ${registration.owner.emailVerified ? 'badge-success' : 'badge-warning'}`}>{registration.owner.emailVerified ? <CheckCircle size={12} aria-hidden="true" /> : null}{t(registration.owner.emailVerified ? 'admin.registrations.verified' : 'admin.registrations.unverified')}</span><div><EnrollmentBadge status={registration.status} /></div></div></td>
                                    <td><div className="space-y-1.5"><SubscriptionBadge status={registration.subscription.status} /><span className="block text-xs text-n-muted">{t(planNameKey(registration.subscription.planCode))}</span></div></td>
                                    <td className="text-xs text-n-muted">{formatDate(registration.owner.lastActivityAt)}</td>
                                    <td className="text-xs text-n-muted">{formatDate(registration.reviewRequestedAt ?? registration.verifiedAt ?? registration.createdAt)}</td>
                                    <td>{renderActions(registration)}</td>
                                </tr>)}</tbody>
                            </table>
                        </div>
                        <div className="divide-y divide-n-border lg:hidden">
                            {rows.map((registration) => <article key={registration.id} className="space-y-4 p-4">
                                <div className="flex items-start justify-between gap-3"><RegistrationIdentity registration={registration} /><span className={`badge ${registration.owner.emailVerified ? 'badge-success' : 'badge-warning'}`}>{t(registration.owner.emailVerified ? 'admin.registrations.verified' : 'admin.registrations.unverified')}</span></div>
                                <div className="grid grid-cols-2 gap-2 text-xs"><div className="rounded-btn bg-n-bg p-3"><span className="block text-n-muted">{t('admin.registrations.workspace')}</span><span className="mt-1 block font-semibold text-n-text">{registration.company.name}</span></div><div className="rounded-btn bg-n-bg p-3"><span className="block text-n-muted">{t('nav.subscription')}</span><span className="mt-1 block"><SubscriptionBadge status={registration.subscription.status} /></span></div></div>
                                <div className="space-y-2"><EnrollmentBadge status={registration.status} /><span className="block text-xs text-n-muted">{t('admin.registrations.requestedAt')}: {formatDate(registration.reviewRequestedAt ?? registration.verifiedAt ?? registration.createdAt)}</span>{renderActions(registration, true)}</div>
                            </article>)}
                        </div>
                    </>
                )}
            </section>

            {totalPages > 1 && (
                <div className="flex items-center justify-between gap-3 text-sm text-n-muted">
                    <span>{t('admin.tenants.list.pageOf', { page, total: totalPages })}</span>
                    <div className="flex gap-2"><Button variant="outline" size="sm" disabled={page <= 1} onClick={() => updateParams({ page: String(page - 1) })}>{t('common.previous')}</Button><Button variant="outline" size="sm" disabled={page >= totalPages} onClick={() => updateParams({ page: String(page + 1) })}>{t('common.next')}</Button></div>
                </div>
            )}

            <AdminDialog
                open={Boolean(actionTarget)}
                title={actionTarget ? t(`admin.registrations.dialogs.${actionTarget.action}.title`) : ''}
                closeLabel={t('common.closeDialog')}
                onClose={closeAction}
                size="sm"
            >
                <form onSubmit={submitAction} className="space-y-4">
                    {actionTarget?.action === 'approve' && <p className="text-sm text-n-text-sub">{t('admin.registrations.approvePrompt')}</p>}
                    {actionTarget?.action === 'reject' && <>
                        <p className="text-sm text-n-text-sub">{t('admin.registrations.rejectPrompt')}</p>
                        <div>
                            <label htmlFor="registration-rejection-reason" className="label">{t('admin.registrations.rejectionReason')}</label>
                            <textarea id="registration-rejection-reason" className="input mt-2 min-h-28 w-full resize-y" value={rejectionReason} onChange={(event) => setRejectionReason(event.target.value)} minLength={3} maxLength={500} autoFocus />
                            <p className="mt-1 text-xs text-n-muted">{t('admin.registrations.rejectionReasonHelp')}</p>
                        </div>
                    </>}
                    {actionTarget?.action === 'remaining-days' && <>
                        <p className="text-sm text-n-text-sub">{t('admin.registrations.remainingDaysPrompt')}</p>
                        <div>
                            <label htmlFor="registration-remaining-days" className="label">{t('admin.registrations.remainingDays')}</label>
                            <input id="registration-remaining-days" type="number" className="input mt-2" min={1} max={365} step={1} value={remainingDays} onChange={(event) => setRemainingDays(event.target.value)} autoFocus />
                            <p className="mt-1 text-xs text-n-muted">{t('admin.registrations.remainingDaysHelp')}</p>
                        </div>
                    </>}
                    {actionError && <p role="alert" className="text-sm text-n-crit">{actionError}</p>}
                    <div className="flex justify-end gap-2 border-t border-n-border pt-4">
                        <Button type="button" variant="ghost" disabled={actionMutation.isPending} onClick={closeAction}>{t('common.cancel')}</Button>
                        <Button type="submit" variant={actionTarget?.action === 'reject' ? 'destructive' : 'default'} loading={actionMutation.isPending}>
                            {actionTarget?.action === 'approve' ? t('admin.registrations.approve') : actionTarget?.action === 'reject' ? t('admin.registrations.reject') : t('admin.registrations.saveRemainingDays')}
                        </Button>
                    </div>
                </form>
            </AdminDialog>
        </div>
    );
}
