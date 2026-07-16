import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, Navigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import toast from 'react-hot-toast';
import {
    Check,
    CircleNotch as Loader2,
    EnvelopeSimple as Mail,
    Key as KeyRound,
    Plus,
    Shield,
    UserCircle,
    X,
} from '@phosphor-icons/react';
import {
    tenantAccessAPI,
    type TenantAccessAction,
    type TenantAccessUser,
    type TenantAssignableRole,
} from '../services/api';
import { queryKeys } from '../services/queryKeys';
import { isTenantAdmin, useAuthStore } from '../store/authStore';

const TENANT_ASSIGNABLE_ROLES: TenantAssignableRole[] = [
    'ADMIN',
    'MANAGER',
    'TECHNICIAN',
    'VIEWER',
    'REQUESTER',
];

type AccessMutation =
    | { kind: 'role'; userId: string; expectedVersion: string; accessRole: TenantAssignableRole }
    | { kind: 'state'; userId: string; expectedVersion: string; action: 'ACTIVATE' | 'DEACTIVATE' }
    | { kind: 'reset'; userId: string; expectedVersion: string }
    | { kind: 'resend'; userId: string; expectedVersion: string }
    | { kind: 'approve'; userId: string; expectedVersion: string }
    | { kind: 'restore'; userId: string; expectedVersion: string };

interface CreateDraft {
    name: string;
    email: string;
    accessRole: TenantAssignableRole;
}

interface ErrorEnvelope {
    response?: {
        status?: number;
        data?: {
            error?: { code?: string; message?: string } | string;
        };
    };
}

export function isAccessConflict(error: unknown): boolean {
    const candidate = error as ErrorEnvelope;
    const code = typeof candidate.response?.data?.error === 'object'
        ? candidate.response.data.error?.code
        : undefined;
    return candidate.response?.status === 409
        || code === 'STALE_VERSION'
        || code === 'AUTHORIZATION_CHANGED';
}

function getErrorMessage(error: unknown, fallback: string): string {
    const candidate = error as ErrorEnvelope;
    const payload = candidate.response?.data?.error;
    if (typeof payload === 'string') return payload;
    if (payload?.message) return payload.message;
    return fallback;
}

function roleLabel(role: TenantAssignableRole, translate: (key: string, fallback?: string) => string): string {
    return translate(`roles.${role}`, role);
}

function statusLabel(status: TenantAccessUser['status'], translate: (key: string, fallback?: string) => string): string {
    return translate(`accessManagement.status.${status.toLowerCase()}`, status);
}

function AccessManagementContent() {
    const { t } = useTranslation();
    const translate = (key: string, fallback?: string) => t(key, { defaultValue: fallback });
    const queryClient = useQueryClient();
    const [isCreateOpen, setCreateOpen] = useState(false);
    const [draft, setDraft] = useState<CreateDraft>({
        name: '',
        email: '',
        accessRole: 'TECHNICIAN',
    });

    const usersQuery = useQuery({
        queryKey: queryKeys.tenantAccess.all(),
        queryFn: tenantAccessAPI.getAll,
        staleTime: 30_000,
    });

    const refreshUsers = () => queryClient.invalidateQueries({ queryKey: queryKeys.tenantAccess.all() });

    const rowMutation = useMutation({
        mutationFn: async (mutation: AccessMutation) => {
            switch (mutation.kind) {
                case 'role':
                    return tenantAccessAPI.changeRole(mutation.userId, {
                        accessRole: mutation.accessRole,
                        expectedVersion: mutation.expectedVersion,
                    });
                case 'state':
                    return tenantAccessAPI.changeState(mutation.userId, {
                        action: mutation.action,
                        expectedVersion: mutation.expectedVersion,
                    });
                case 'reset':
                    return tenantAccessAPI.resetPassword(mutation.userId, mutation.expectedVersion);
                case 'resend':
                    return tenantAccessAPI.resendConfirmation(mutation.userId, mutation.expectedVersion);
                case 'approve':
                    return tenantAccessAPI.changeState(mutation.userId, {
                        action: 'APPROVE',
                        expectedVersion: mutation.expectedVersion,
                    });
                case 'restore':
                    return tenantAccessAPI.changeState(mutation.userId, {
                        action: 'RESTORE',
                        expectedVersion: mutation.expectedVersion,
                    });
            }
        },
        onSuccess: (_response, mutation) => {
            void refreshUsers();
            const message = mutation.kind === 'role'
                ? t('accessManagement.roleUpdated', 'Access role updated')
                : mutation.kind === 'state' || mutation.kind === 'approve' || mutation.kind === 'restore'
                    ? t('accessManagement.stateUpdated', 'Account state updated')
                    : mutation.kind === 'reset'
                        ? t('accessManagement.passwordReset', 'Password reset request sent')
                        : t('accessManagement.confirmationSent', 'Confirmation email sent');
            toast.success(message);
        },
        onError: (error: unknown) => {
            if (isAccessConflict(error)) {
                void refreshUsers();
                toast.error(t('accessManagement.staleVersion', 'This account changed. The latest data has been loaded.'));
                return;
            }
            toast.error(getErrorMessage(error, t('accessManagement.mutationFailed', 'Access update failed')));
        },
    });

    const createMutation = useMutation({
        mutationFn: tenantAccessAPI.create,
        onSuccess: () => {
            void refreshUsers();
            setCreateOpen(false);
            setDraft({ name: '', email: '', accessRole: 'TECHNICIAN' });
            toast.success(t('accessManagement.created', 'Tenant user created'));
        },
        onError: (error: unknown) => {
            if (isAccessConflict(error)) {
                void refreshUsers();
                toast.error(t('accessManagement.staleVersion', 'This account changed. The latest data has been loaded.'));
                return;
            }
            toast.error(getErrorMessage(error, t('accessManagement.mutationFailed', 'Access update failed')));
        },
    });

    const users = useMemo(() => usersQuery.data?.data ?? [], [usersQuery.data]);
    const isRowPending = (userId: string) => rowMutation.isPending && rowMutation.variables?.userId === userId;
    const allows = (user: TenantAccessUser, action: TenantAccessAction) => user.allowedActions.includes(action);

    const submitCreate = (event: React.FormEvent<HTMLFormElement>) => {
        event.preventDefault();
        if (!draft.name.trim() || !draft.email.trim() || createMutation.isPending) return;
        createMutation.mutate({
            name: draft.name.trim(),
            email: draft.email.trim(),
            accessRole: draft.accessRole,
        });
    };

    if (usersQuery.isLoading) {
        return <div className="card py-16 text-center text-n-muted" role="status">{t('accessManagement.loading', 'Loading tenant access...')}</div>;
    }

    if (usersQuery.isError) {
        return (
            <div className="card flex flex-col items-center gap-4 py-16 text-center" role="alert">
                <p className="text-n-crit">{t('accessManagement.loadError', 'Could not load tenant access')}</p>
                <button type="button" className="btn-secondary min-h-11" onClick={() => void usersQuery.refetch()}>
                    {t('common.retry', 'Retry')}
                </button>
            </div>
        );
    }

    return (
        <div className="space-y-6">
            <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
                <div>
                    <div className="flex items-center gap-2">
                        <Shield className="h-6 w-6 text-n-accent" aria-hidden="true" />
                        <h1 className="page-title">{t('accessManagement.title', 'Access Management')}</h1>
                    </div>
                    <p className="page-subtitle">{t('accessManagement.subtitle', 'Manage tenant account access')}</p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                    <Link to="/personnel" className="btn-secondary min-h-11">
                        {t('accessManagement.operationalLink', 'Manage operational responsibilities')}
                    </Link>
                    <button type="button" className="btn-primary min-h-11" onClick={() => setCreateOpen(true)}>
                        <Plus className="mr-2 h-4 w-4" aria-hidden="true" />
                        {t('accessManagement.create', 'Create user')}
                    </button>
                </div>
            </div>

            {users.length === 0 ? (
                <div className="card flex flex-col items-center gap-2 py-16 text-center">
                    <UserCircle className="h-10 w-10 text-n-muted" aria-hidden="true" />
                    <p className="font-medium text-n-text">{t('accessManagement.noUsers', 'No tenant users')}</p>
                </div>
            ) : (
                <div className="card overflow-hidden p-0">
                    <div className="overflow-x-auto">
                        <table className="min-w-[960px] w-full text-left">
                            <caption className="sr-only">{t('accessManagement.title', 'Access Management')}</caption>
                            <thead className="border-b border-n-border bg-n-panel-alt/50 text-xs uppercase tracking-wide text-n-muted">
                                <tr>
                                    <th scope="col" className="px-4 py-3">{t('accessManagement.user', 'User')}</th>
                                    <th scope="col" className="px-4 py-3">{t('accessManagement.accessRole', 'Access role')}</th>
                                    <th scope="col" className="px-4 py-3">{t('accessManagement.operationalRank', 'Operational rank')}</th>
                                    <th scope="col" className="px-4 py-3">{t('accessManagement.statusLabel', 'Status')}</th>
                                    <th scope="col" className="px-4 py-3">{t('accessManagement.security', 'Security')}</th>
                                    <th scope="col" className="px-4 py-3">{t('accessManagement.actions', 'Actions')}</th>
                                </tr>
                            </thead>
                            <tbody className="divide-y divide-n-border">
                                {users.map((user) => {
                                    const pending = isRowPending(user.id);
                                    const roleOptions = user.assignableRoles.length > 0
                                        ? user.assignableRoles
                                        : [user.accessRole];
                                    return (
                                        <tr key={user.id}>
                                            <td className="px-4 py-4 align-top">
                                                <p className="font-medium text-n-text">{user.name}</p>
                                                <p className="mt-1 text-xs text-n-muted">{user.email}</p>
                                            </td>
                                            <td className="px-4 py-4 align-top">
                                                <label className="sr-only" htmlFor={`access-role-${user.id}`}>
                                                    {t('accessManagement.accessRole', 'Access role')} {user.name}
                                                </label>
                                                {allows(user, 'CHANGE_ROLE') ? (
                                                    <select
                                                        id={`access-role-${user.id}`}
                                                        className="input min-w-40 py-2 text-sm"
                                                        value={user.accessRole}
                                                        disabled={pending}
                                                        onChange={(event) => rowMutation.mutate({
                                                            kind: 'role',
                                                            userId: user.id,
                                                            expectedVersion: user.version,
                                                            accessRole: event.target.value as TenantAssignableRole,
                                                        })}
                                                    >
                                                        {roleOptions.map((role) => (
                                                            <option key={role} value={role}>{roleLabel(role, translate)}</option>
                                                        ))}
                                                    </select>
                                                ) : (
                                                    <span>{roleLabel(user.accessRole, translate)}</span>
                                                )}
                                                {user.denialReasons.CHANGE_ROLE && (
                                                    <p className="mt-1 max-w-48 text-xs text-n-muted" title={user.denialReasons.CHANGE_ROLE}>
                                                        {user.denialReasons.CHANGE_ROLE}
                                                    </p>
                                                )}
                                            </td>
                                            <td className="px-4 py-4 align-top">
                                                <span>{user.operationalRank?.name ?? t('accessManagement.noRank', 'No operational rank')}</span>
                                            </td>
                                            <td className="px-4 py-4 align-top">
                                                <div className="flex flex-wrap items-center gap-2">
                                                    <span className={`badge ${user.isActive ? 'badge-success' : 'badge-muted'}`}>
                                                        {user.isActive
                                                            ? t('accessManagement.active', 'Active')
                                                            : t('accessManagement.inactive', 'Inactive')}
                                                    </span>
                                                    <span className="badge badge-info">{statusLabel(user.status, translate)}</span>
                                                </div>
                                            </td>
                                            <td className="px-4 py-4 align-top text-xs text-n-muted">
                                                <p>{user.emailVerified
                                                    ? t('accessManagement.emailVerified', 'Email verified')
                                                    : t('accessManagement.emailUnverified', 'Email not verified')}</p>
                                                <p className="mt-1">{user.twoFactorEnabled
                                                    ? t('accessManagement.twoFactorOn', '2FA enabled')
                                                    : t('accessManagement.twoFactorOff', '2FA not enabled')}</p>
                                                <p className="mt-1">{user.lastActiveAt
                                                    ? new Date(user.lastActiveAt).toLocaleString()
                                                    : t('accessManagement.neverActive', 'No recorded activity')}</p>
                                            </td>
                                            <td className="px-4 py-4 align-top">
                                                <div className="flex min-w-56 flex-wrap gap-2">
                                                    {allows(user, 'ACTIVATE') || allows(user, 'DEACTIVATE') ? (
                                                        <button
                                                            type="button"
                                                            className="btn-secondary min-h-10 text-xs"
                                                            disabled={pending}
                                                            title={user.denialReasons[user.isActive ? 'DEACTIVATE' : 'ACTIVATE']}
                                                            onClick={() => rowMutation.mutate({
                                                                kind: 'state',
                                                                userId: user.id,
                                                                expectedVersion: user.version,
                                                                action: user.isActive ? 'DEACTIVATE' : 'ACTIVATE',
                                                            })}
                                                        >
                                                            {user.isActive
                                                                ? t('accessManagement.deactivate', 'Deactivate')
                                                                : t('accessManagement.activate', 'Activate')}
                                                        </button>
                                                    ) : null}
                                                    {allows(user, 'APPROVE') && (
                                                        <button
                                                            type="button"
                                                            className="btn-secondary min-h-10 text-xs"
                                                            disabled={pending}
                                                            title={user.denialReasons.APPROVE}
                                                            aria-label={`${t('accessManagement.approve', 'Approve')} ${user.name}`}
                                                            onClick={() => rowMutation.mutate({ kind: 'approve', userId: user.id, expectedVersion: user.version })}
                                                        >
                                                            <Check className="mr-1 h-3.5 w-3.5" aria-hidden="true" />
                                                            {t('accessManagement.approve', 'Approve')}
                                                        </button>
                                                    )}
                                                    {allows(user, 'RESTORE') && (
                                                        <button
                                                            type="button"
                                                            className="btn-secondary min-h-10 text-xs"
                                                            disabled={pending}
                                                            title={user.denialReasons.RESTORE}
                                                            onClick={() => rowMutation.mutate({ kind: 'restore', userId: user.id, expectedVersion: user.version })}
                                                        >
                                                            {t('accessManagement.restore', 'Restore')}
                                                        </button>
                                                    )}
                                                    {allows(user, 'RESET_PASSWORD') && (
                                                        <button
                                                            type="button"
                                                            className="btn-secondary min-h-10 text-xs"
                                                            disabled={pending}
                                                            title={user.denialReasons.RESET_PASSWORD}
                                                            aria-label={`${t('accessManagement.resetPassword', 'Reset password')} ${user.name}`}
                                                            onClick={() => rowMutation.mutate({ kind: 'reset', userId: user.id, expectedVersion: user.version })}
                                                        >
                                                            <KeyRound className="mr-1 h-3.5 w-3.5" aria-hidden="true" />
                                                            {t('accessManagement.resetPassword', 'Reset password')}
                                                        </button>
                                                    )}
                                                    {allows(user, 'RESEND_CONFIRMATION') && (
                                                        <button
                                                            type="button"
                                                            className="btn-secondary min-h-10 text-xs"
                                                            disabled={pending}
                                                            title={user.denialReasons.RESEND_CONFIRMATION}
                                                            aria-label={`${t('accessManagement.resendConfirmation', 'Resend confirmation')} ${user.name}`}
                                                            onClick={() => rowMutation.mutate({ kind: 'resend', userId: user.id, expectedVersion: user.version })}
                                                        >
                                                            <Mail className="mr-1 h-3.5 w-3.5" aria-hidden="true" />
                                                            {t('accessManagement.resendConfirmation', 'Resend confirmation')}
                                                        </button>
                                                    )}
                                                    {pending && <Loader2 className="h-4 w-4 animate-spin text-n-muted" aria-label={t('accessManagement.saving', 'Saving')} />}
                                                </div>
                                            </td>
                                        </tr>
                                    );
                                })}
                            </tbody>
                        </table>
                    </div>
                </div>
            )}

            {isCreateOpen && (
                <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" role="presentation">
                    <div className="card w-full max-w-lg" role="dialog" aria-modal="true" aria-labelledby="create-access-title">
                        <div className="flex items-center justify-between gap-4">
                            <h2 id="create-access-title" className="text-lg font-semibold text-n-text">
                                {t('accessManagement.createTitle', 'Create tenant user')}
                            </h2>
                            <button type="button" className="btn-icon min-h-11 min-w-11" onClick={() => setCreateOpen(false)} aria-label={t('common.close', 'Close')}>
                                <X className="h-5 w-5" aria-hidden="true" />
                            </button>
                        </div>
                        <form className="mt-5 space-y-4" onSubmit={submitCreate}>
                            <div>
                                <label className="label" htmlFor="access-name">{t('accessManagement.name', 'Name')}</label>
                                <input id="access-name" className="input" required value={draft.name} onChange={(event) => setDraft((current) => ({ ...current, name: event.target.value }))} />
                            </div>
                            <div>
                                <label className="label" htmlFor="access-email">{t('accessManagement.email', 'Email')}</label>
                                <input id="access-email" type="email" className="input" required value={draft.email} onChange={(event) => setDraft((current) => ({ ...current, email: event.target.value }))} />
                            </div>
                            <div>
                                <label className="label" htmlFor="access-role">{t('accessManagement.accessRole', 'Access role')}</label>
                                <select id="access-role" className="input" value={draft.accessRole} onChange={(event) => setDraft((current) => ({ ...current, accessRole: event.target.value as TenantAssignableRole }))}>
                                    {TENANT_ASSIGNABLE_ROLES.map((role) => <option key={role} value={role}>{roleLabel(role, translate)}</option>)}
                                </select>
                            </div>
                            <div className="flex justify-end gap-3 pt-2">
                                <button type="button" className="btn-secondary min-h-11" onClick={() => setCreateOpen(false)}>{t('common.cancel', 'Cancel')}</button>
                                <button type="submit" className="btn-primary min-h-11" disabled={createMutation.isPending}>
                                    {createMutation.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />}
                                    {t('accessManagement.create', 'Create user')}
                                </button>
                            </div>
                        </form>
                    </div>
                </div>
            )}
        </div>
    );
}

export default function AccessManagement() {
    const user = useAuthStore((state) => state.user);
    if (!isTenantAdmin(user)) return <Navigate to="/" replace />;
    return <AccessManagementContent />;
}
