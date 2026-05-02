import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { format, formatDistanceToNow } from 'date-fns';
import { tr } from 'date-fns/locale';
import {
    UserPlus,
    Shield,
    ShieldCheck,
    LifePreserver,
    Pencil,
    Key,
    UserMinus,
    X as Close,
    Check,
    Warning,
} from '@phosphor-icons/react';
import toast from 'react-hot-toast';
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

const ROLE_META: Record<AdminRole, { label: string; tone: string; icon: typeof Shield; description: string }> = {
    SUPER_ADMIN: {
        label: 'Super Admin',
        tone: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
        icon: ShieldCheck,
        description: 'Diğer god kullanıcılarını yönetir, tüm yetkilere sahiptir.',
    },
    PLATFORM_ADMIN: {
        label: 'Platform Admin',
        tone: 'bg-sky-500/15 text-sky-300 border-sky-500/30',
        icon: Shield,
        description: 'Tenant yönetimi yapar; god user CRUD yetkisi yoktur.',
    },
    PLATFORM_SUPPORT: {
        label: 'Platform Support',
        tone: 'bg-zinc-500/15 text-zinc-300 border-zinc-500/30',
        icon: LifePreserver,
        description: 'Salt-okunur destek erişimi.',
    },
};

function RoleBadge({ role }: { role: AdminRole }) {
    const meta = ROLE_META[role];
    const Icon = meta.icon;
    return (
        <span className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-md text-xs font-medium border ${meta.tone}`}>
            <Icon size={12} weight="bold" />
            {meta.label}
        </span>
    );
}

function CreateUserDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
    const queryClient = useQueryClient();
    const [form, setForm] = useState({ email: '', name: '', password: '', role: 'PLATFORM_SUPPORT' as AdminRole });
    const [showPw, setShowPw] = useState(false);

    const createMutation = useMutation({
        mutationFn: () => adminUsersAPI.create(form),
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: ['admin', 'users'] });
            toast.success(`${form.email} başarıyla oluşturuldu`);
            setForm({ email: '', name: '', password: '', role: 'PLATFORM_SUPPORT' });
            onClose();
        },
        onError: (err: any) => {
            const msg = err?.response?.data?.error?.message || 'Oluşturulamadı';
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
                        <h2 className="text-base font-semibold text-zinc-100">Yeni God User</h2>
                    </div>
                    <button onClick={onClose} className="p-1.5 text-zinc-500 hover:text-zinc-200 rounded-md hover:bg-white/5">
                        <Close size={16} />
                    </button>
                </div>

                <div className="p-5 space-y-4">
                    <div>
                        <label className="block text-xs font-medium text-zinc-400 mb-1.5">E-posta</label>
                        <input
                            type="email"
                            value={form.email}
                            onChange={(e) => setForm({ ...form, email: e.target.value })}
                            placeholder="ops@neryth.com"
                            className="w-full px-3 py-2 bg-white/5 border border-white/10 rounded-lg text-sm text-zinc-100 placeholder-zinc-600 focus:outline-none focus:border-amber-500/50"
                        />
                    </div>

                    <div>
                        <label className="block text-xs font-medium text-zinc-400 mb-1.5">İsim</label>
                        <input
                            value={form.name}
                            onChange={(e) => setForm({ ...form, name: e.target.value })}
                            placeholder="Ad Soyad"
                            className="w-full px-3 py-2 bg-white/5 border border-white/10 rounded-lg text-sm text-zinc-100 placeholder-zinc-600 focus:outline-none focus:border-amber-500/50"
                        />
                    </div>

                    <div>
                        <label className="block text-xs font-medium text-zinc-400 mb-1.5">Geçici Şifre</label>
                        <div className="relative">
                            <input
                                type={showPw ? 'text' : 'password'}
                                value={form.password}
                                onChange={(e) => setForm({ ...form, password: e.target.value })}
                                placeholder="En az 12 karakter, büyük/küçük harf + rakam"
                                className="w-full px-3 py-2 pr-16 bg-white/5 border border-white/10 rounded-lg text-sm text-zinc-100 placeholder-zinc-600 focus:outline-none focus:border-amber-500/50 font-mono"
                            />
                            <button
                                type="button"
                                onClick={() => setShowPw(!showPw)}
                                className="absolute right-2 top-1/2 -translate-y-1/2 text-xs text-zinc-500 hover:text-zinc-200 px-2 py-0.5"
                            >
                                {showPw ? 'Gizle' : 'Göster'}
                            </button>
                        </div>
                        {form.password.length > 0 && !passwordStrong && (
                            <p className="mt-1.5 text-xs text-amber-400 flex items-center gap-1">
                                <Warning size={12} /> 12+ karakter, büyük/küçük harf ve rakam gerekli.
                            </p>
                        )}
                    </div>

                    <div>
                        <label className="block text-xs font-medium text-zinc-400 mb-1.5">Rol</label>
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
                                            <p className="text-sm font-medium text-zinc-100">{meta.label}</p>
                                            <p className="text-xs text-zinc-500 mt-0.5">{meta.description}</p>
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
                        İptal
                    </button>
                    <button
                        onClick={() => createMutation.mutate()}
                        disabled={!canSubmit || createMutation.isPending}
                        className="px-3.5 py-1.5 text-sm font-medium bg-amber-500 hover:bg-amber-400 text-zinc-950 rounded-md disabled:opacity-40 disabled:cursor-not-allowed"
                    >
                        {createMutation.isPending ? 'Oluşturuluyor…' : 'Oluştur'}
                    </button>
                </div>
            </div>
        </div>
    );
}

function ResetPasswordDialog({ user, open, onClose }: { user: AdminUserRecord | null; open: boolean; onClose: () => void }) {
    const [pw, setPw] = useState('');
    const resetMutation = useMutation({
        mutationFn: () => adminUsersAPI.resetPassword(user!.id, pw),
        onSuccess: () => {
            toast.success(`${user!.email} şifresi güncellendi`);
            setPw('');
            onClose();
        },
        onError: (err: any) => toast.error(err?.response?.data?.error?.message || 'Şifre güncellenemedi'),
    });

    if (!open || !user) return null;
    const strong = pw.length >= 12 && /[A-Z]/.test(pw) && /[a-z]/.test(pw) && /\d/.test(pw);

    return (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm" onClick={onClose}>
            <div className="w-full max-w-md mx-4 bg-[#0F1421] border border-white/10 rounded-xl shadow-2xl" onClick={(e) => e.stopPropagation()}>
                <div className="px-5 py-4 border-b border-white/10">
                    <h2 className="text-base font-semibold text-zinc-100">Şifre Sıfırla</h2>
                    <p className="text-xs text-zinc-500 mt-0.5">{user.email}</p>
                </div>
                <div className="p-5 space-y-3">
                    <input
                        type="text"
                        value={pw}
                        onChange={(e) => setPw(e.target.value)}
                        placeholder="Yeni şifre (12+ karakter)"
                        className="w-full px-3 py-2 bg-white/5 border border-white/10 rounded-lg text-sm text-zinc-100 placeholder-zinc-600 focus:outline-none focus:border-amber-500/50 font-mono"
                    />
                    <p className="text-xs text-zinc-500">
                        Güvenlik için en az 12 karakter, büyük/küçük harf ve rakam içermelidir.
                    </p>
                </div>
                <div className="flex items-center justify-end gap-2 px-5 py-3 border-t border-white/10 bg-white/[0.02]">
                    <button onClick={onClose} className="px-3.5 py-1.5 text-sm text-zinc-300 hover:text-zinc-100 rounded-md hover:bg-white/5">İptal</button>
                    <button
                        onClick={() => resetMutation.mutate()}
                        disabled={!strong || resetMutation.isPending}
                        className="px-3.5 py-1.5 text-sm font-medium bg-amber-500 hover:bg-amber-400 text-zinc-950 rounded-md disabled:opacity-40 disabled:cursor-not-allowed"
                    >
                        {resetMutation.isPending ? 'Kaydediliyor…' : 'Sıfırla'}
                    </button>
                </div>
            </div>
        </div>
    );
}

export default function AdminUsers() {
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
            toast.success('Kullanıcı güncellendi');
        },
        onError: (err: any) => toast.error(err?.response?.data?.error?.message || 'Güncellenemedi'),
    });

    const handleRoleChange = (user: AdminUserRecord, role: AdminRole) => {
        if (user.id === me?.id) {
            toast.error('Kendi rolünü değiştiremezsin');
            return;
        }
        updateMutation.mutate({ id: user.id, payload: { role } });
    };

    const handleToggleActive = (user: AdminUserRecord) => {
        if (user.id === me?.id) {
            toast.error('Kendini deaktive edemezsin');
            return;
        }
        if (!user.isActive) {
            updateMutation.mutate({ id: user.id, payload: { isActive: true } });
            return;
        }
        if (!window.confirm(`${user.email} pasifleştirilsin mi? (Tekrar aktive edebilirsin)`)) return;
        updateMutation.mutate({ id: user.id, payload: { isActive: false } });
    };

    return (
        <div className="space-y-5">
            {/* Header */}
            <div className="flex items-center justify-between">
                <div>
                    <h1 className="text-xl font-semibold text-zinc-100">God Users</h1>
                    <p className="text-sm text-zinc-500 mt-0.5">Platform yöneticilerini yönet</p>
                </div>
                {isSuperAdmin && (
                    <button
                        onClick={() => setCreateOpen(true)}
                        className="inline-flex items-center gap-2 px-3.5 py-2 bg-amber-500 hover:bg-amber-400 text-zinc-950 rounded-md text-sm font-medium transition-colors"
                    >
                        <UserPlus size={14} weight="bold" />
                        Yeni God User
                    </button>
                )}
            </div>

            {/* Notice for non-super admins */}
            {!isSuperAdmin && (
                <div className="flex items-start gap-3 p-3 rounded-lg border border-amber-500/30 bg-amber-500/[0.05]">
                    <Warning size={16} className="text-amber-400 flex-shrink-0 mt-0.5" />
                    <div className="text-xs text-zinc-300">
                        Yeni god user oluşturmak veya silmek için <span className="font-semibold text-amber-300">SUPER_ADMIN</span> yetkisi gerekir.
                        Aşağıdaki listeyi yalnızca görüntüleyebilirsin.
                    </div>
                </div>
            )}

            {/* Table */}
            <div className="rounded-xl border border-white/10 bg-[#0F1421] overflow-hidden">
                <table className="w-full">
                    <thead>
                        <tr className="border-b border-white/10 bg-white/[0.02]">
                            <th className="text-left text-xs font-semibold uppercase tracking-wider text-zinc-500 px-4 py-3">Kullanıcı</th>
                            <th className="text-left text-xs font-semibold uppercase tracking-wider text-zinc-500 px-4 py-3">Rol</th>
                            <th className="text-left text-xs font-semibold uppercase tracking-wider text-zinc-500 px-4 py-3">Durum</th>
                            <th className="text-left text-xs font-semibold uppercase tracking-wider text-zinc-500 px-4 py-3">Son Giriş</th>
                            <th className="text-right text-xs font-semibold uppercase tracking-wider text-zinc-500 px-4 py-3">İşlemler</th>
                        </tr>
                    </thead>
                    <tbody>
                        {isLoading && (
                            <tr><td colSpan={5} className="px-4 py-8 text-center text-sm text-zinc-500">Yükleniyor…</td></tr>
                        )}
                        {!isLoading && users.length === 0 && (
                            <tr><td colSpan={5} className="px-4 py-8 text-center text-sm text-zinc-500">Kayıt yok</td></tr>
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
                                                    {isMe && <span className="ml-2 text-xs text-amber-300 font-normal">(siz)</span>}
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
                                                    <option key={r} value={r} className="bg-[#0F1421]">{ROLE_META[r].label}</option>
                                                ))}
                                            </select>
                                        ) : (
                                            <RoleBadge role={u.role} />
                                        )}
                                    </td>
                                    <td className="px-4 py-3">
                                        <span className={`inline-flex items-center gap-1.5 text-xs ${u.isActive ? 'text-emerald-400' : 'text-zinc-500'}`}>
                                            <span className={`w-1.5 h-1.5 rounded-full ${u.isActive ? 'bg-emerald-400' : 'bg-zinc-600'}`} />
                                            {u.isActive ? 'Aktif' : 'Pasif'}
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
                                                    title="Şifre sıfırla"
                                                    className="p-1.5 rounded-md text-zinc-500 hover:text-amber-300 hover:bg-amber-500/10"
                                                >
                                                    <Key size={14} />
                                                </button>
                                            )}
                                            {isSuperAdmin && !isMe && (
                                                <button
                                                    onClick={() => handleToggleActive(u)}
                                                    title={u.isActive ? 'Pasifleştir' : 'Aktive et'}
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
