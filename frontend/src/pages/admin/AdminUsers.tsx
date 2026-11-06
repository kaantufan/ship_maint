import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { formatDistanceToNow } from 'date-fns';
import { useTranslation, Trans } from 'react-i18next';
import { Key, Plus, ShieldCheck, UserMinus } from '@phosphor-icons/react';
import toast from 'react-hot-toast';
import { adminErrorMessage, adminUsersAPI } from '../../services/adminApi';
import { useAdminCan, useAdminStore } from '../../store/adminStore';
import { Button } from '../../components/ui/button';
import { getDateLocale } from '../../lib/dateLocale';
import AdminDialog from './AdminDialog';

type AdminRole = 'SUPER_ADMIN' | 'PLATFORM_ADMIN' | 'PLATFORM_SUPPORT';
interface AdminUserRecord { id: string; email: string; name: string; role: AdminRole; isActive: boolean; lastLoginAt: string | null; createdAt: string; }

const ROLE_KEYS: Record<AdminRole, { label: string; description: string; tone: string }> = {
    SUPER_ADMIN: { label: 'roles.SUPER_ADMIN', description: 'admin.users.roles.superAdmin.desc', tone: 'badge-danger' },
    PLATFORM_ADMIN: { label: 'admin.login.title', description: 'admin.users.roles.platformAdmin.desc', tone: 'badge-info' },
    PLATFORM_SUPPORT: { label: 'admin.users.roles.platformSupport.label', description: 'admin.users.roles.platformSupport.desc', tone: 'badge-neutral' },
};

function RoleBadge({ role }: { role: AdminRole }) {
    const { t } = useTranslation();
    const metadata = ROLE_KEYS[role] ?? { label: 'common.unknownUser', tone: 'badge-neutral' };
    return <span className={`badge ${metadata.tone}`}><ShieldCheck size={12} aria-hidden="true" />{t(metadata.label)}</span>;
}

function Modal({ title, children, onClose }: { title: string; children: React.ReactNode; onClose: () => void }) {
    const { t } = useTranslation();
    return <AdminDialog open title={title} closeLabel={t('common.closeDialog')} onClose={onClose}>{children}</AdminDialog>;
}

function CreateUserDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
    const { t } = useTranslation();
    const client = useQueryClient();
    const [form, setForm] = useState({ email: '', name: '', password: '', role: 'PLATFORM_SUPPORT' as AdminRole });
    const mutation = useMutation({
        mutationFn: () => adminUsersAPI.create(form),
        onSuccess: () => { void client.invalidateQueries({ queryKey: ['admin', 'users'] }); toast.success(t('admin.users.toast.created', { email: form.email })); setForm({ email: '', name: '', password: '', role: 'PLATFORM_SUPPORT' }); onClose(); },
        onError: (error: unknown) => toast.error(adminErrorMessage(error, t, t('admin.users.toast.createFailed'))),
    });
    if (!open) return null;
    const strong = form.password.length >= 12 && /[A-Z]/.test(form.password) && /[a-z]/.test(form.password) && /\d/.test(form.password);
    return <Modal title={t('admin.users.createDialog.title')} onClose={onClose}>
        <div className="space-y-4 pt-5">
            <div><label className="label" htmlFor="god-email">{t('common.email')}</label><input id="god-email" type="email" className="input mt-2" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} autoComplete="email" /></div>
            <div><label className="label" htmlFor="god-name">{t('common.name')}</label><input id="god-name" className="input mt-2" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} autoComplete="name" /></div>
            <div><label className="label" htmlFor="god-password">{t('admin.users.createDialog.tempPassword')}</label><input id="god-password" type="password" className="input mt-2 font-mono" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} placeholder={t('admin.users.createDialog.passwordPlaceholder')} autoComplete="new-password" />{form.password && !strong && <p className="mt-2 text-xs text-n-warn">{t('admin.users.createDialog.passwordHint')}</p>}</div>
            <fieldset><legend className="label mb-2">{t('personnel.role')}</legend><div className="space-y-2">{(['SUPER_ADMIN', 'PLATFORM_ADMIN', 'PLATFORM_SUPPORT'] as AdminRole[]).map((role) => <label key={role} className={`flex cursor-pointer items-start gap-3 rounded-btn border p-3 ${form.role === role ? 'border-n-accent/50 bg-n-accent/5' : 'border-n-border bg-n-bg'}`}><input type="radio" name="god-role" value={role} checked={form.role === role} onChange={() => setForm({ ...form, role })} className="mt-1 accent-[rgb(var(--n-accent))]" /><span><span className="block text-sm font-semibold text-n-text">{t(ROLE_KEYS[role].label)}</span><span className="mt-1 block text-xs text-n-muted">{t(ROLE_KEYS[role].description)}</span></span></label>)}</div></fieldset>
            <div className="flex justify-end gap-2 border-t border-n-border pt-4"><Button variant="ghost" onClick={onClose}>{t('common.cancel')}</Button><Button disabled={!form.email.includes('@') || form.name.trim().length < 2 || !strong} loading={mutation.isPending} onClick={() => mutation.mutate()}>{t('common.create')}</Button></div>
        </div>
    </Modal>;
}

function ResetPasswordDialog({ user, onClose }: { user: AdminUserRecord; onClose: () => void }) {
    const { t } = useTranslation();
    const [password, setPassword] = useState('');
    const mutation = useMutation({ mutationFn: () => adminUsersAPI.resetPassword(user.id, password), onSuccess: () => { toast.success(t('admin.users.toast.passwordUpdated', { email: user.email })); onClose(); }, onError: (error: unknown) => toast.error(adminErrorMessage(error, t, t('admin.users.toast.passwordUpdateFailed'))) });
    const strong = password.length >= 12 && /[A-Z]/.test(password) && /[a-z]/.test(password) && /\d/.test(password);
    return <Modal title={t('auth.resetPassword')} onClose={onClose}><div className="space-y-4 pt-5"><p className="text-sm text-n-muted">{user.email}</p><div><label htmlFor="admin-reset-password" className="label">{t('admin.users.resetDialog.placeholder')}</label><input id="admin-reset-password" type="password" className="input mt-2 font-mono" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" aria-describedby="admin-reset-password-hint" /></div><p id="admin-reset-password-hint" className="text-xs text-n-muted">{t('admin.users.resetDialog.hint')}</p><div className="flex justify-end gap-2 border-t border-n-border pt-4"><Button variant="ghost" onClick={onClose}>{t('common.cancel')}</Button><Button disabled={!strong} loading={mutation.isPending} onClick={() => mutation.mutate()}>{t('settings.reset')}</Button></div></div></Modal>;
}

export default function AdminUsers() {
    const { t } = useTranslation();
    const client = useQueryClient();
    const me = useAdminStore((state) => state.adminUser);
    const canManageAdmins = useAdminCan('adminUser.manage');
    const [createOpen, setCreateOpen] = useState(false);
    const [resetTarget, setResetTarget] = useState<AdminUserRecord | null>(null);
    const [deactivateTarget, setDeactivateTarget] = useState<AdminUserRecord | null>(null);
    const usersQuery = useQuery<AdminUserRecord[]>({ queryKey: ['admin', 'users'], queryFn: () => adminUsersAPI.list() });
    const update = useMutation({ mutationFn: ({ id, payload }: { id: string; payload: Partial<{ role: AdminRole; isActive: boolean }> }) => adminUsersAPI.update(id, payload), onSuccess: () => { void client.invalidateQueries({ queryKey: ['admin', 'users'] }); toast.success(t('admin.users.toast.updated')); }, onError: (error: unknown) => toast.error(adminErrorMessage(error, t, t('common.couldNotUpdate'))) });

    const toggle = (user: AdminUserRecord) => {
        if (user.id === me?.id) { toast.error(t(user.isActive ? 'admin.users.toast.cannotDeactivateSelf' : 'admin.users.toast.cannotChangeOwnRole')); return; }
        if (user.isActive) {
            setDeactivateTarget(user);
            return;
        }
        update.mutate({ id: user.id, payload: { isActive: true } });
    };

    return <div className="space-y-6">
        <div className="flex flex-col gap-4 md:flex-row md:items-end md:justify-between"><div><p className="nav-section mb-2">{t('nav.management')}</p><h1 className="text-2xl font-semibold tracking-tight text-n-text sm:text-3xl">{t('admin.nav.godUsers')}</h1><p className="mt-1 text-sm text-n-muted">{t('admin.users.subtitle')}</p></div>{canManageAdmins && <Button leftIcon={<Plus size={17} aria-hidden="true" />} onClick={() => setCreateOpen(true)}>{t('admin.users.createDialog.title')}</Button>}</div>
        {!canManageAdmins && <div className="flex items-start gap-3 rounded-card border border-n-warn/30 bg-n-warn/10 p-4 text-sm text-n-text-sub"><ShieldCheck size={18} className="mt-0.5 shrink-0 text-n-warn" aria-hidden="true" /><Trans i18nKey="admin.users.superAdminNotice" components={[<span className="font-semibold text-n-warn" />]} /></div>}
        <section className="table-card">
            <div className="hidden overflow-x-auto md:block"><table className="w-full"><thead><tr><th scope="col">{t('admin.users.table.user')}</th><th scope="col">{t('personnel.role')}</th><th scope="col">{t('common.status')}</th><th scope="col">{t('admin.users.table.lastLogin')}</th><th scope="col" className="text-right">{t('common.actions')}</th></tr></thead><tbody>{usersQuery.isLoading && <tr><td colSpan={5} className="px-5 py-10 text-center text-sm text-n-muted">{t('common.loading')}</td></tr>}{!usersQuery.isLoading && !usersQuery.data?.length && <tr><td colSpan={5} className="px-5 py-10 text-center text-sm text-n-muted">{t('admin.users.table.empty')}</td></tr>}{usersQuery.data?.map((user) => { const isMe = user.id === me?.id; return <tr key={user.id}><td><div className="flex items-center gap-3"><span className="flex h-9 w-9 items-center justify-center rounded-full bg-n-accent/10 text-xs font-semibold text-n-accent">{user.name.split(' ').map((part) => part[0]).slice(0, 2).join('').toUpperCase()}</span><div className="min-w-0"><p className="truncate font-semibold text-n-text">{user.name}{isMe && <span className="ml-2 text-xs font-normal text-n-muted">{t('admin.users.you')}</span>}</p><p className="truncate text-xs text-n-muted">{user.email}</p></div></div></td><td>{canManageAdmins && !isMe ? <select className="select h-9 min-w-[160px] text-xs" value={user.role} onChange={(e) => update.mutate({ id: user.id, payload: { role: e.target.value as AdminRole } })}>{(['SUPER_ADMIN', 'PLATFORM_ADMIN', 'PLATFORM_SUPPORT'] as AdminRole[]).map((role) => <option key={role} value={role}>{t(ROLE_KEYS[role].label)}</option>)}</select> : <RoleBadge role={user.role} />}</td><td><span className={`badge ${user.isActive ? 'badge-success' : 'badge-neutral'}`}>{user.isActive ? t('common.active') : t('common.inactive')}</span></td><td className="text-xs text-n-muted">{user.lastLoginAt ? formatDistanceToNow(new Date(user.lastLoginAt), { addSuffix: true, locale: getDateLocale() }) : t('common.unknownUser')}</td><td><div className="flex justify-end gap-1">{canManageAdmins && <button type="button" className="icon-button" onClick={() => setResetTarget(user)} aria-label={t('admin.users.resetTooltip')}><Key size={16} aria-hidden="true" /></button>}{canManageAdmins && !isMe && <button type="button" className="icon-button text-n-crit" onClick={() => toggle(user)} aria-label={user.isActive ? t('admin.users.deactivate') : t('admin.users.activate')}><UserMinus size={16} aria-hidden="true" /></button>}</div></td></tr>; })}</tbody></table></div>
            <div className="divide-y divide-n-border md:hidden">{usersQuery.data?.map((user) => <div key={user.id} className="space-y-3 p-4"><div className="flex items-start justify-between gap-3"><div className="flex min-w-0 items-center gap-3"><span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-n-accent/10 text-xs font-semibold text-n-accent">{user.name.split(' ').map((part) => part[0]).slice(0, 2).join('').toUpperCase()}</span><div className="min-w-0"><p className="truncate font-semibold text-n-text">{user.name}</p><p className="truncate text-xs text-n-muted">{user.email}</p></div></div><RoleBadge role={user.role} /></div><div className="flex items-center justify-between"><span className={`badge ${user.isActive ? 'badge-success' : 'badge-neutral'}`}>{user.isActive ? t('common.active') : t('common.inactive')}</span><div className="flex gap-1">{canManageAdmins && <button type="button" className="icon-button" onClick={() => setResetTarget(user)} aria-label={t('admin.users.resetTooltip')}><Key size={16} /></button>}{canManageAdmins && user.id !== me?.id && <button type="button" className="icon-button text-n-crit" onClick={() => toggle(user)} aria-label={user.isActive ? t('admin.users.deactivate') : t('admin.users.activate')}><UserMinus size={16} /></button>}</div></div></div>)}</div>
        </section>
        <CreateUserDialog open={createOpen} onClose={() => setCreateOpen(false)} />
        {resetTarget && <ResetPasswordDialog user={resetTarget} onClose={() => setResetTarget(null)} />}
        <AdminDialog open={Boolean(deactivateTarget)} title={t('admin.users.deactivate')} closeLabel={t('common.closeDialog')} onClose={() => { if (!update.isPending) setDeactivateTarget(null); }} size="sm">
            <div className="space-y-4">
                <p className="text-sm text-n-text-sub">{deactivateTarget && t('admin.users.confirm.deactivate', { email: deactivateTarget.email })}</p>
                <div className="flex justify-end gap-2 border-t border-n-border pt-4"><Button variant="ghost" disabled={update.isPending} onClick={() => setDeactivateTarget(null)}>{t('common.cancel')}</Button><Button variant="destructive" loading={update.isPending} onClick={() => { if (!deactivateTarget) return; update.mutate({ id: deactivateTarget.id, payload: { isActive: false } }, { onSuccess: () => setDeactivateTarget(null) }); }}>{t('admin.users.deactivate')}</Button></div>
            </div>
        </AdminDialog>
    </div>;
}
