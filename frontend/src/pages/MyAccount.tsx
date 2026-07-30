import { useState } from 'react';
import { useQuery, useMutation } from '@tanstack/react-query';
import { useForm } from 'react-hook-form';
import { useTranslation } from 'react-i18next';
import { authAPI } from '../services/api';
import { queryKeys } from '../services/queryKeys';
import { useAuthStore, getRankDisplayName, isAdmin } from '../store/authStore';
import { useTerminology } from '../hooks/useTerminology';
import HintButton from '../components/HintButton';
import {
    User,
    EnvelopeSimple as Mail,
    Shield,
    Buildings as Building2,
    Lock,
    CircleNotch as Loader2,
    CheckCircle,
    XCircle,
    Clock,
    Briefcase,
    Wrench
} from '@phosphor-icons/react';
import { format } from 'date-fns';
import toast from 'react-hot-toast';
import { satisfiesPasswordPolicy } from '../lib/passwordPolicy';
import { apiErrorMessage } from '../lib/apiError';

interface ChangePasswordForm {
    currentPassword: string;
    newPassword: string;
    confirmPassword: string;
}

export default function MyAccount() {
    const { user } = useAuthStore();
    const t = useTerminology();
    const { t: i18n } = useTranslation();
    const [showPasswordForm, setShowPasswordForm] = useState(false);
    const [maintenancePage, setMaintenancePage] = useState(1);
    const maintenanceLimit = 10;

    const { register, handleSubmit, reset, watch, formState: { errors } } = useForm<ChangePasswordForm>();
    const newPassword = watch('newPassword');

    // Fetch full profile with assignments
    const { data: profileData, isLoading: profileLoading } = useQuery({
        queryKey: queryKeys.myAccount.profile(),
        queryFn: () => authAPI.me()
    });

    // Fetch user's recent maintenance records
    const { data: maintenanceData, isLoading: maintenanceLoading } = useQuery({
        queryKey: queryKeys.myAccount.maintenance(maintenancePage, maintenanceLimit),
        queryFn: () => authAPI.getMyMaintenance({ page: maintenancePage, limit: maintenanceLimit })
    });

    const changePasswordMutation = useMutation({
        mutationFn: (data: { currentPassword: string; newPassword: string }) =>
            authAPI.changePassword(data.currentPassword, data.newPassword),
        onSuccess: () => {
            toast.success(i18n('account.passwordChanged'));
            reset();
            setShowPasswordForm(false);
        },
        onError: (error: unknown) => {
            toast.error(apiErrorMessage(error, i18n('account.passwordChangeFailed')));
        }
    });

    const onPasswordSubmit = (data: ChangePasswordForm) => {
        changePasswordMutation.mutate({
            currentPassword: data.currentPassword,
            newPassword: data.newPassword
        });
    };

    const profile = profileData?.data;
    const myRecords = maintenanceData?.data || [];
    const maintenancePagination = maintenanceData?.pagination;

    const getStatusIcon = (status: string) => {
        switch (status) {
            case 'APPROVED': return <CheckCircle className="w-4 h-4 text-n-ok" />;
            case 'REJECTED': return <XCircle className="w-4 h-4 text-n-crit" />;
            default: return <Clock className="w-4 h-4 text-n-warn" />;
        }
    };

    const getStatusLabel = (status: string) => {
        switch (status) {
            case 'APPROVED': return i18n('maintenance.approved');
            case 'REJECTED': return i18n('maintenance.rejected');
            default: return i18n('maintenance.pending');
        }
    };

    if (profileLoading) {
        return (
            <div className="max-w-4xl mx-auto space-y-6">
                <div className="skeleton h-8 w-48 rounded-lg" />
                <div className="card p-6">
                    <div className="flex items-start gap-6">
                        <div className="skeleton w-20 h-20 rounded-full" />
                        <div className="flex-1 space-y-3">
                            <div className="skeleton h-6 w-48 rounded-lg" />
                            <div className="skeleton h-4 w-64 rounded-lg" />
                            <div className="skeleton h-4 w-40 rounded-lg" />
                        </div>
                    </div>
                </div>
                <div className="card p-6">
                    <div className="skeleton h-6 w-40 rounded-lg mb-4" />
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        {[1, 2].map(i => <div key={i} className="skeleton h-16 rounded-lg" />)}
                    </div>
                </div>
            </div>
        );
    }

    return (
        <div className="max-w-4xl mx-auto space-y-6">
            <div className="flex items-center gap-2">
                <h1 className="page-title">{i18n('account.title')}</h1>
                <HintButton hint={i18n("account.hint", { facility: t.facility.toLowerCase() })} />
            </div>

            {/* Profile Card */}
            <div className="card p-6">
                <div className="flex items-start gap-6">
                    <div className="w-20 h-20 rounded-full bg-n-panel-alt flex items-center justify-center flex-shrink-0 border border-n-border">
                        <User className="w-10 h-10 text-n-muted" />
                    </div>
                    <div className="flex-1 min-w-0">
                        <h2 className="text-xl font-semibold text-n-text">{user?.name}</h2>
                        <div className="mt-3 space-y-2">
                            <div className="flex items-center gap-2 text-sm text-n-muted">
                                <Mail className="w-4 h-4" />
                                <span>{user?.email}</span>
                            </div>
                            <div className="flex items-center gap-2 text-sm text-n-muted">
                                <Shield className="w-4 h-4" />
                                <span>{user && isAdmin(user) ? i18n(`roles.${user.role}`) : getRankDisplayName(user?.rank)}</span>
                            </div>
                            <div className="flex items-center gap-2 text-sm text-n-muted">
                                <Briefcase className="w-4 h-4" />
                                <span>{user?.companyName}</span>
                            </div>
                        </div>
                    </div>
                </div>
            </div>

            {/* Facility Assignments */}
            <div className="card p-6">
                <h3 className="text-lg font-semibold text-n-text mb-4 flex items-center gap-2">
                    <Building2 className="w-5 h-5" />
                    {i18n('account.assignedFacilities')}
                </h3>
                {profile?.facilityAssignments && profile.facilityAssignments.length > 0 ? (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        {profile.facilityAssignments.map((a: any) => (
                            <div key={a.facility.id} className="flex items-center gap-3 p-3 bg-n-panel-alt rounded-lg border border-n-border">
                                <Building2 className="w-5 h-5 text-n-accent" />
                                <div>
                                    <p className="font-medium text-n-text">{a.facility.name}</p>
                                    <p className="text-xs text-n-muted">{a.facility.identifier || ''}</p>
                                </div>
                            </div>
                        ))}
                    </div>
                ) : (
                    <p className="text-sm text-n-muted">{isAdmin(user) ? i18n('account.allFacilitiesAccess') : i18n('account.noAssignedFacility')}</p>
                )}
            </div>

            {/* Part Assignments */}
            <div className="card p-6">
                <h3 className="text-lg font-semibold text-n-text mb-4 flex items-center gap-2">
                    <Wrench className="w-5 h-5" />
                    {i18n('account.assignedParts')}
                </h3>
                {profile?.partAssignments && profile.partAssignments.length > 0 ? (
                    <div className="flex flex-wrap gap-2">
                        {profile.partAssignments.map((a: any) => (
                            <span key={a.part.id} className="px-3 py-1.5 bg-n-accent/10 text-sm rounded-lg text-n-text-sub border border-n-border">
                                {a.part.name}
                            </span>
                        ))}
                    </div>
                ) : (
                    <p className="text-sm text-n-muted">{i18n('account.noAssignedPart')}</p>
                )}
            </div>

            {/* Change Password */}
            <div className="card p-6">
                <div className="flex items-center justify-between mb-4">
                    <h3 className="text-lg font-semibold text-n-text flex items-center gap-2">
                        <Lock className="w-5 h-5" />
                        {i18n('account.password')}
                    </h3>
                    {!showPasswordForm && (
                        <button
                            onClick={() => setShowPasswordForm(true)}
                            className="btn-secondary text-sm"
                        >
                            {i18n('account.changePassword')}
                        </button>
                    )}
                </div>

                {showPasswordForm && (
                    <form onSubmit={handleSubmit(onPasswordSubmit)} className="space-y-4 max-w-md">
                        <div>
                            <label htmlFor="account-current-password" className="label">{i18n('account.currentPassword')}</label>
                            <input
                                id="account-current-password"
                                type="password"
                                {...register('currentPassword', { required: i18n('account.currentPasswordRequired') as string })}
                                className="input"
                                placeholder={i18n('account.currentPasswordPlaceholder') as string}
                                aria-invalid={!!errors.currentPassword}
                                aria-describedby={errors.currentPassword ? 'account-current-password-error' : undefined}
                            />
                            {errors.currentPassword && (
                                <p id="account-current-password-error" className="text-sm text-n-crit mt-1">{errors.currentPassword.message}</p>
                            )}
                        </div>
                        <div>
                            <label htmlFor="account-new-password" className="label">{i18n('account.newPassword')}</label>
                            <input
                                id="account-new-password"
                                type="password"
                                {...register('newPassword', {
                                    required: i18n('account.newPasswordRequired') as string,
                                    validate: (value) =>
                                        satisfiesPasswordPolicy(value) || i18n('auth.passwordPolicy') as string,
                                })}
                                className="input"
                                placeholder={i18n('account.newPasswordPlaceholder') as string}
                                aria-invalid={!!errors.newPassword}
                                aria-describedby={errors.newPassword ? 'account-new-password-error' : undefined}
                            />
                            {errors.newPassword && (
                                <p id="account-new-password-error" className="text-sm text-n-crit mt-1">{errors.newPassword.message}</p>
                            )}
                        </div>
                        <div>
                            <label htmlFor="account-confirm-password" className="label">{i18n('account.confirmPassword')}</label>
                            <input
                                id="account-confirm-password"
                                type="password"
                                {...register('confirmPassword', {
                                    required: i18n('register.confirmRequired') as string,
                                    validate: value => value === newPassword || (i18n('register.passwordsDoNotMatch') as string)
                                })}
                                className="input"
                                placeholder={i18n('account.confirmPasswordPlaceholder') as string}
                                aria-invalid={!!errors.confirmPassword}
                                aria-describedby={errors.confirmPassword ? 'account-confirm-password-error' : undefined}
                            />
                            {errors.confirmPassword && (
                                <p id="account-confirm-password-error" className="text-sm text-n-crit mt-1">{errors.confirmPassword.message}</p>
                            )}
                        </div>
                        <div className="flex gap-3">
                            <button type="submit" className="btn-primary" disabled={changePasswordMutation.isPending}>
                                {changePasswordMutation.isPending && <Loader2 className="w-4 h-4 mr-2 animate-spin" />}
                                {i18n('account.updatePassword')}
                            </button>
                            <button
                                type="button"
                                onClick={() => { setShowPasswordForm(false); reset(); }}
                                className="btn-secondary"
                            >
                                {i18n('common.cancel')}
                            </button>
                        </div>
                    </form>
                )}
            </div>

            {/* Recent Maintenance Activity */}
            <div className="card p-6">
                <h3 className="text-lg font-semibold text-n-text mb-4 flex items-center gap-2">
                    <Clock className="w-5 h-5" />
                    {i18n('account.recentActivities')}
                </h3>
                {maintenanceLoading ? (
                    <div className="flex justify-center py-8">
                        <Loader2 className="w-6 h-6 animate-spin text-n-muted" />
                    </div>
                ) : myRecords.length === 0 ? (
                    <div className="text-center py-6">
                        <Wrench className="w-8 h-8 mx-auto text-n-muted mb-2" />
                        <p className="text-n-muted text-sm">{i18n('account.noMaintenanceRecords')}</p>
                    </div>
                ) : (
                    <div className="space-y-4">
                        <div className="space-y-3">
                            {myRecords.map((record: any) => (
                                <div key={record.id} className="flex items-start gap-3 p-3 bg-n-panel-alt rounded-lg border border-n-border">
                                    {getStatusIcon(record.status)}
                                    <div className="flex-1 min-w-0">
                                        <div className="flex items-center gap-2 flex-wrap">
                                            <p className="font-medium text-n-text text-sm">
                                                {record.part?.name || i18n('account.unknownPart', { part: t.part })}
                                            </p>
                                            <span className={`text-xs px-2.5 py-1 font-bold ${
                                                record.status === 'APPROVED' ? 'badge-success' :
                                                record.status === 'REJECTED' ? 'badge-danger' :
                                                'badge-warning'
                                            }`}>
                                                {getStatusLabel(record.status)}
                                            </span>
                                        </div>
                                        <p className="text-xs text-n-muted mt-1 truncate">{record.workDescription}</p>
                                        <p className="text-xs text-n-muted mt-1">
                                            {format(new Date(record.performedDate), 'MMM d, yyyy')}
                                        </p>
                                    </div>
                                </div>
                            ))}
                        </div>

                        {maintenancePagination && maintenancePagination.pages > 1 && (
                            <div className="flex items-center justify-between pt-2">
                                <p className="text-xs text-n-muted">
                                    {i18n('common.page')} {maintenancePagination.page} / {maintenancePagination.pages}
                                </p>
                                <div className="flex gap-2">
                                    <button
                                        className="btn-secondary text-xs px-3 py-1.5"
                                        onClick={() => setMaintenancePage((p) => Math.max(1, p - 1))}
                                        disabled={maintenancePagination.page <= 1}
                                    >
                                        {i18n('common.previous')}
                                    </button>
                                    <button
                                        className="btn-secondary text-xs px-3 py-1.5"
                                        onClick={() => setMaintenancePage((p) => p + 1)}
                                        disabled={maintenancePagination.page >= maintenancePagination.pages}
                                    >
                                        {i18n('common.next')}
                                    </button>
                                </div>
                            </div>
                        )}
                    </div>
                )}
            </div>
        </div>
    );
}
