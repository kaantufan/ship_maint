import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { format, formatDistanceToNow } from 'date-fns';
import { tr } from 'date-fns/locale';
import {
    UserPlus,
    Shield,
    ShieldCheck,
    Headset,
    Key,
    UserMinus,
    X as Close,
    Check,
    Warning,
} from '@phosphor-icons/react';
import toast from 'react-hot-toast';
import { useTranslation, Trans } from 'react-i18next';
import { adminUsersAPI } from '../../services/adminApi';
import { useAdminStore } from '../../store/adminStore';

type AdminRole = 'SUPER_ADMIN' | 'PLATFORM_ADMIN' | 'PLATFORM_SUPPORT';

interface AdminUserRecord {
    id: string;
    email: string;
    name: string;
    role: AdminRole;
    isActive: boolean;
    lastLoginAt: string | null;
    createdAt: string;
}

const ROLE_META: Record<AdminRole, { labelKey: string; tone: string; icon: typeof Shield; descriptionKey: string }> = {
    SUPER_ADMIN: {
        labelKey: 'roles.SUPER_ADMIN',
        tone: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
        icon: ShieldCheck,
        descriptionKey: 'admin.users.roles.superAdmin.desc',
    },
    PLATFORM_ADMIN: {
        labelKey: 'admin.login.title',
        tone: 'bg-sky-500/15 text-sky-300 border-sky-500/30',
        icon: Shield,
        descriptionKey: 'admin.users.roles.platformAdmin.desc',
    },
    PLATFORM_SUPPORT: {
        labelKey: 'admin.users.roles.platformSupport.label',
        tone: 'bg-zinc-500/15 text-zinc-300 border-zinc-500/30',
        icon: Headset,
        descriptionKey: 'admin.users.roles.platformSupport.desc',
    },
};

function RoleBadge({ role }: { role: AdminRole }) {
    const { t } = useTranslation();
    const meta = ROLE_META[role];
    const Icon = meta.icon;
    return (
        <span className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-md text-xs font-medium border ${meta.tone}`}>
            <Icon size={12} weight="bold" />
            {t(meta.labelKey)}
        </span>
    );
}

function CreateUserDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
    const { t } = useTranslation();
    const queryClient = useQueryClient();
    const [form, setForm] = useState({ email: '', name: '', password: '', role: 'PLATFORM_SUPPORT' as AdminRole });
    const [showPw, setShowPw] = useState(false);

    const createMutation = useMutation({
        mutationFn: () => adminUsersAPI.create(form),
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: ['admin', 'users'] });
            toast.success(t('admin.users.toast.created', { email: form.email }));
            setForm({ email: '', name: '', password: '', role: 'PLATFORM_SUPPORT' });
            onClose();
        },
        onError: (err: any) => {
            const msg = err?.response?.data?.error?.message || t('admin.users.toast.createFailed');
            toast.error(msg);
        },
    });

    if (!open) return null;

    const passwordStrong = form.password.length >= 12 && /[A-Z]/.test(form.password) && /[a-z]/.test(form.password) && /\d/.test(form.password);
    const canSubmit = form.email.includes('@') && form.name.trim().length >= 2 && passwordStrong;

    return (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm" onClick={onClose}>
            <div className="w-full max-w-md mx-4 bg-[#0F1421] border border-white/10 rounded-xl shadow-2xl" onClick={(e) => e.stopPropagation()}>
                <div className="flex items-center justify-between px-5 py-4 border-b border-white/10">
                    <div className="flex items-center gap-2.5">
                        <div className="w-8 h-8 rounded-lg bg-amber-500/15 text-amber-300 flex items-center justify-center">
                            <UserPlus size={16} weight="bold" />
                        </div>
                        <h2 className="text-base font-semibold text-zinc-100">{t('admin.users.createDialog.title')}</h2>
                    </div>
                    <button onClick={onClose} className="p-1.5 text-zinc-500 hover:text-zinc-200 rounded-md hover:bg-white/5">
                        <Close size={16} />
                    </button>
                </div>

                <div className="p-5 space-y-4">
                    <div>
                        <label className="block text-xs font-medium text-zinc-400 mb-1.5">{t('common.email')}</label>
                        <input
                            type="email"
                            value={form.email}
                            onChange={(e) => setForm({ ...form, email: e.target.value })}
                            placeholder="ops@neryth.com"
                            className="w-full px-3 py-2 bg-white/5 border border-white/10 rounded-lg text-sm text-zinc-100 placeholder-zinc-600 focus:outline-none focus:border-amber-500/50"
                        />
                    </div>

                    <div>
                        <label className="block text-xs font-medium text-zinc-400 mb-1.5">{t('common.name')}</label>
                        <input
                            value={form.name}
                            onChange={(e) => setForm({ ...form, name: e.target.value })}
                            placeholder={t('personnel.fullName')}
                            className="w-full px-3 py-2 bg-white/5 border border-white/10 rounded-lg text-sm text-zinc-100 placeholder-zinc-600 focus:outline-none focus:border-amber-500/50"
                        />
                    </div>

                    <div>
                        <label className="block text-xs font-medium text-zinc-400 mb-1.5">{t('admin.users.createDialog.tempPassword')}</label>
                        <div className="relative">
                            <input
                                type={showPw ? 'text' : 'password'}
                                value={form.password}
                                onChange={(e) => setForm({ ...form, password: e.target.value })}
                                placeholder={t('admin.users.createDialog.passwordPlaceholder')}
                                className="w-full px-3 py-2 pr-16 bg-white/5 border border-white/10 rounded-lg text-sm text-zinc-100 placeholder-zinc-600 focus:outline-none focus:border-amber-500/50 font-mono"
                            />
                            <button
                                type="button"
                                onClick={() => setShowPw(!showPw)}
                                className="absolute right-2 top-1/2 -translate-y-1/2 text-xs text-zinc-500 hover:text-zinc-200 px-2 py-0.5"
                            >
                                {showPw ? t('onboarding.setup.dismissConfirm') : t('admin.common.show')}
                            </button>
                        </div>
                        {form.password.length > 0 && !passwordStrong && (
                            <p className="mt-1.5 text-xs text-amber-400 flex items-center gap-1">
                                <Warning size={12} /> {t('admin.users.createDialog.passwordHint')}
                            </p>
                        )}
                    </div>

                    <div>
                        <label className="block text-xs font-medium text-zinc-400 mb-1.5">{t('personnel.role')}</label>
                        <div className="grid grid-cols-1 gap-2">
                            {(['SUPER_ADMIN', 'PLATFORM_ADMIN', 'PLATFORM_SUPPORT'] as AdminRole[]).map((r) => {
                                const meta = ROLE_META[r];
                                const Icon = meta.icon;
                                const selected = form.role === r;
                                return (
                                    <button
                                        key={r}
                                        type="button"
                                        onClick={() => setForm({ ...form, role: r })}
                                        className={`flex items-start gap-3 p-3 rounded-lg border text-left transition-colors ${
                                            selected ? 'border-amber-500/50 bg-amber-500/5' : 'border-white/10 bg-white/[0.02] hover:bg-white/5'
                                        }`}
                                    >
                                        <div className={`w-8 h-8 rounded-lg flex items-center justify-center flex-shrink-0 ${meta.tone.replace('border-', '').split(' ').slice(0, 2).join(' ')}`}>
                                            <Icon size={14} weight="bold" />
                                        </div>
                                        <div className="flex-1 min-w-0">
                                            <p className="text-sm font-medium text-zinc-100">{t(meta.labelKey)}</p>
                                            <p className="text-xs text-zinc-500 mt-0.5">{t(meta.descriptionKey)}</p>
                                        </div>
                                        {selected && <Check size={14} className="text-amber-400 flex-shrink-0 mt-1" />}
                                    </button>
                                );
                            })}
                        </div>
                    </div>
                </div>

                <div className="flex items-center justify-end gap-2 px-5 py-3 border-t border-white/10 bg-white/[0.02]">
                    <button
                        onClick={onClose}
                        disabled={createMutation.isPending}
                        className="px-3.5 py-1.5 text-sm text-zinc-300 hover:text-zinc-100 rounded-md hover:bg-white/5"
                    >
                        {t('workOrders.cancelled')}
                    </button>
                    <button
                        onClick={() => createMutation.mutate()}
                        disabled={!canSubmit || createMutation.isPending}
                        className="px-3.5 py-1.5 text-sm font-medium bg-amber-500 hover:bg-amber-400 text-zinc-950 rounded-md disabled:opacity-40 disabled:cursor-not-allowed"
                    >
                        {createMutation.isPending ? t('admin.users.createDialog.creating') : t('common.create')}
                    </button>
                </div>
            </div>
        </div>
    );
}

function ResetPasswordDialog({ user, open, onClose }: { user: AdminUserRecord | null; open: boolean; onClose: () => void }) {
    const { t } = useTranslation();
    const [pw, setPw] = useState('');
    const resetMutation = useMutation({
        mutationFn: () => adminUsersAPI.resetPassword(user!.id, pw),
        onSuccess: () => {
            toast.success(t('admin.users.toast.passwordUpdated', { email: user!.email }));
            setPw('');
            onClose();
        },
        onError: (err: any) => toast.error(err?.response?.data?.error?.message || t('admin.users.toast.passwordUpdateFailed')),
    });

    if (!open || !user) return null;
    const strong = pw.length >= 12 && /[A-Z]/.test(pw) && /[a-z]/.test(pw) && /\d/.test(pw);

    return (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm" onClick={onClose}>
            <div className="w-full max-w-md mx-4 bg-[#0F1421] border border-white/10 rounded-xl shadow-2xl" onClick={(e) => e.stopPropagation()}>
                <div className="px-5 py-4 border-b border-white/10">
                    <h2 className="text-base font-semibold text-zinc-100">{t('auth.resetPassword')}</h2>
                    <p className="text-xs text-zinc-500 mt-0.5">{user.email}</p>
                </div>
                <div className="p-5 space-y-3">
                    <input
                        type="text"
                        value={pw}
                        onChange={(e) => setPw(e.target.value)}
                        placeholder={t('admin.users.resetDialog.placeholder')}
                        className="w-full px-3 py-2 bg-white/5 border border-white/10 rounded-lg text-sm text-zinc-100 placeholder-zinc-600 focus:outline-none focus:border-amber-500/50 font-mono"
                    />
                    <p className="text-xs text-zinc-500">
                        {t('admin.users.resetDialog.hint')}
                    </p>
                </div>
                <div className="flex items-center justify-end gap-2 px-5 py-3 border-t border-white/10 bg-white/[0.02]">
                    <button onClick={onClose} className="px-3.5 py-1.5 text-sm text-zinc-300 hover:text-zinc-100 rounded-md hover:bg-white/5">{t('workOrders.cancelled')}</button>
                    <button
                        onClick={() => resetMutation.mutate()}
                        disabled={!strong || resetMutation.isPending}
                        className="px-3.5 py-1.5 text-sm font-medium bg-amber-500 hover:bg-amber-400 text-zinc-950 rounded-md disabled:opacity-40 disabled:cursor-not-allowed"
                    >
                        {resetMutation.isPending ? t('common.saving') : t('settings.reset')}
                    </button>
                </div>
            </div>
        </div>
    );
}

export default function AdminUsers() {
    const { t } = useTranslation();
    const queryClient = useQueryClient();
    const me = useAdminStore((s) => s.adminUser);
    const isSuperAdmin = me?.role === 'SUPER_ADMIN';

    const [createOpen, setCreateOpen] = useState(false);
    const [resetTarget, setResetTarget] = useState<AdminUserRecord | null>(null);

    const { data: users = [], isLoading } = useQuery<AdminUserRecord[]>({
        queryKey: ['admin', 'users'],
        queryFn: () => adminUsersAPI.list(),
    });

    const updateMutation = useMutation({
        mutationFn: ({ id, payload }: { id: string; payload: Partial<{ role: AdminRole; isActive: boolean }> }) =>
            adminUsersAPI.update(id, payload),
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: ['admin', 'users'] });
            toast.success(t('admin.users.toast.updated'));
        },
        onError: (err: any) => toast.error(err?.response?.data?.error?.message || t('common.couldNotUpdate')),
    });

    const handleRoleChange = (user: AdminUserRecord, role: AdminRole) => {
        if (user.id === me?.id) {
            toast.error(t('admin.users.toast.cannotChangeOwnRole'));
            return;
        }
        updateMutation.mutate({ id: user.id, payload: { role } });
    };

    const handleToggleActive = (user: AdminUserRecord) => {
        if (user.id === me?.id) {
            toast.error(t('admin.users.toast.cannotDeactivateSelf'));
            return;
        }
        if (!user.isActive) {
            updateMutation.mutate({ id: user.id, payload: { isActive: true } });
            return;
        }
        if (!window.confirm(t('admin.users.confirm.deactivate', { email: user.email }))) return;
        updateMutation.mutate({ id: user.id, payload: { isActive: false } });
    };

    return (
        <div className="space-y-5">
            {/* Header */}
            <div className="flex items-center justify-between">
                <div>
                    <h1 className="text-xl font-semibold text-zinc-100">{t('admin.nav.godUsers')}</h1>
                    <p className="text-sm text-zinc-500 mt-0.5">{t('admin.users.subtitle')}</p>
                </div>
                {isSuperAdmin && (
                    <button
                        onClick={() => setCreateOpen(true)}
                        className="inline-flex items-center gap-2 px-3.5 py-2 bg-amber-500 hover:bg-amber-400 text-zinc-950 rounded-md text-sm font-medium transition-colors"
                    >
                        <UserPlus size={14} weight="bold" />
                        {t('admin.users.createDialog.title')}
                    </button>
                )}
            </div>

            {/* Notice for non-super admins */}
            {!isSuperAdmin && (
                <div className="flex items-start gap-3 p-3 rounded-lg border border-amber-500/30 bg-amber-500/[0.05]">
                    <Warning size={16} className="text-amber-400 flex-shrink-0 mt-0.5" />
                    <div className="text-xs text-zinc-300">
                        <Trans i18nKey="admin.users.superAdminNotice" components={[<span className="font-semibold text-amber-300" />]} />
                    </div>
                </div>
            )}

            {/* Table */}
            <div className="rounded-xl border border-white/10 bg-[#0F1421] overflow-hidden">
                <table className="w-full">
                    <thead>
                        <tr className="border-b border-white/10 bg-white/[0.02]">
                            <th className="text-left text-xs font-semibold uppercase tracking-wider text-zinc-500 px-4 py-3">{t('admin.users.table.user')}</th>
                            <th className="text-left text-xs font-semibold uppercase tracking-wider text-zinc-500 px-4 py-3">{t('personnel.role')}</th>
                            <th className="text-left text-xs font-semibold uppercase tracking-wider text-zinc-500 px-4 py-3">{t('common.status')}</th>
                            <th className="text-left text-xs font-semibold uppercase tracking-wider text-zinc-500 px-4 py-3">{t('admin.users.table.lastLogin')}</th>
                            <th className="text-right text-xs font-semibold uppercase tracking-wider text-zinc-500 px-4 py-3">{t('common.actions')}</th>
                        </tr>
                    </thead>
                    <tbody>
                        {isLoading && (
                            <tr><td colSpan={5} className="px-4 py-8 text-center text-sm text-zinc-500">{t('common.loading')}</td></tr>
                        )}
                        {!isLoading && users.length === 0 && (
                            <tr><td colSpan={5} className="px-4 py-8 text-center text-sm text-zinc-500">{t('admin.users.table.empty')}</td></tr>
                        )}
                        {users.map((u) => {
                            const isMe = u.id === me?.id;
                            return (
                                <tr key={u.id} className="border-b border-white/5 last:border-0 hover:bg-white/[0.02]">
                                    <td className="px-4 py-3">
                                        <div className="flex items-center gap-3">
                                            <div className="w-8 h-8 rounded-full bg-gradient-to-br from-amber-500/30 to-amber-500/10 border border-amber-500/30 flex items-center justify-center text-xs font-semibold text-amber-200">
                                                {u.name.split(' ').map((p) => p[0]).slice(0, 2).join('').toUpperCase()}
                                            </div>
                                            <div className="min-w-0">
                                                <p className="text-sm font-medium text-zinc-100 truncate">
                                                    {u.name}
                                                    {isMe && <span className="ml-2 text-xs text-amber-300 font-normal">{t('admin.users.you')}</span>}
                                                </p>
                                                <p className="text-xs text-zinc-500 truncate">{u.email}</p>
                                            </div>
                                        </div>
                                    </td>
                                    <td className="px-4 py-3">
                                        {isSuperAdmin && !isMe ? (
                                            <select
                                                value={u.role}
                                                onChange={(e) => handleRoleChange(u, e.target.value as AdminRole)}
                                                disabled={updateMutation.isPending}
                                                className="bg-white/5 border border-white/10 text-zinc-100 text-xs rounded-md px-2 py-1 focus:outline-none focus:border-amber-500/50"
                                            >
                                                {(['SUPER_ADMIN', 'PLATFORM_ADMIN', 'PLATFORM_SUPPORT'] as AdminRole[]).map((r) => (
                                                    <option key={r} value={r} className="bg-[#0F1421]">{t(ROLE_META[r].labelKey)}</option>
                                                ))}
                                            </select>
                                        ) : (
                                            <RoleBadge role={u.role} />
                                        )}
                                    </td>
                                    <td className="px-4 py-3">
                                        <span className={`inline-flex items-center gap-1.5 text-xs ${u.isActive ? 'text-emerald-400' : 'text-zinc-500'}`}>
                                            <span className={`w-1.5 h-1.5 rounded-full ${u.isActive ? 'bg-emerald-400' : 'bg-zinc-600'}`} />
                                            {u.isActive ? t('common.active') : t('common.inactive')}
                                        </span>
                                    </td>
                                    <td className="px-4 py-3 text-xs text-zinc-400">
                                        {u.lastLoginAt ? (
                                            <span title={format(new Date(u.lastLoginAt), 'dd MMM yyyy HH:mm', { locale: tr })}>
                                                {formatDistanceToNow(new Date(u.lastLoginAt), { addSuffix: true, locale: tr })}
                                            </span>
                                        ) : (
                                            <span className="text-zinc-600">—</span>
                                        )}
                                    </td>
                                    <td className="px-4 py-3">
                                        <div className="flex items-center justify-end gap-1">
                                            {isSuperAdmin && (
                                                <button
                                                    onClick={() => setResetTarget(u)}
                                                    title={t('admin.users.resetTooltip')}
                                                    className="p-1.5 rounded-md text-zinc-500 hover:text-amber-300 hover:bg-amber-500/10"
                                                >
                                                    <Key size={14} />
                                                </button>
                                            )}
                                            {isSuperAdmin && !isMe && (
                                                <button
                                                    onClick={() => handleToggleActive(u)}
                                                    title={u.isActive ? t('admin.users.deactivate') : t('admin.users.activate')}
                                                    className="p-1.5 rounded-md text-zinc-500 hover:text-rose-300 hover:bg-rose-500/10"
                                                >
                                                    <UserMinus size={14} />
                                                </button>
                                            )}
                                            {(!isSuperAdmin || isMe) && (
                                                <span className="text-xs text-zinc-600 px-2">—</span>
                                            )}
                                        </div>
                                    </td>
                                </tr>
                            );
                        })}
                    </tbody>
                </table>
            </div>

            <CreateUserDialog open={createOpen} onClose={() => setCreateOpen(false)} />
            <ResetPasswordDialog user={resetTarget} open={!!resetTarget} onClose={() => setResetTarget(null)} />
        </div>
    );
}
