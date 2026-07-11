import { useEffect } from 'react';
import { Outlet, Link, useLocation, Navigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useAdminStore } from '../../store/adminStore';
import { adminAuthAPI } from '../../services/adminApi';
import {
    SquaresFour as DashboardIcon,
    ChartLine as AnalyticsIcon,
    Buildings as TenantsIcon,
    UsersThree as GodUsersIcon,
    SignOut as LogoutIcon,
} from '@phosphor-icons/react';

export default function AdminLayout() {
    const { t } = useTranslation();
    const { isAdminAuthenticated, adminUser, adminLogout, impersonation } = useAdminStore();
    const location = useLocation();

    // BUG FIX (post-rollout): When AdminRole enum gains a new value (e.g. SUPER_ADMIN)
    // or an existing admin's role/status is changed by another super admin,
    // the cached sessionStorage adminUser is stale until the user re-logs in.
    // On every layout mount we fetch /admin/me and reconcile the store so role-
    // gated UI (the "Yeni God User" button, etc.) reacts to current DB state.
    useEffect(() => {
        if (!isAdminAuthenticated) return;
        let cancelled = false;
        adminAuthAPI.me()
            .then((fresh: { id: string; email: string; name: string; role: 'SUPER_ADMIN' | 'PLATFORM_ADMIN' | 'PLATFORM_SUPPORT' }) => {
                if (cancelled || !fresh) return;
                const store = useAdminStore.getState();
                const cached = store.adminUser;
                if (!cached) return;
                if (cached.role !== fresh.role || cached.name !== fresh.name || cached.email !== fresh.email) {
                    store.adminLogin(store.adminToken || '', {
                        id: fresh.id,
                        email: fresh.email,
                        name: fresh.name,
                        role: fresh.role,
                    });
                }
            })
            .catch(() => { /* /me may 401 if token expired — interceptor handles redirect */ });
        return () => { cancelled = true; };
    }, [isAdminAuthenticated]);

    if (!isAdminAuthenticated) {
        return <Navigate to="/admin/login" replace />;
    }

    const navItems = [
        { to: '/admin', label: t('nav.dashboard'), Icon: DashboardIcon },
        { to: '/admin/analytics', label: t('modules.analytics'), Icon: AnalyticsIcon },
        { to: '/admin/tenants', label: t('admin.nav.tenants'), Icon: TenantsIcon },
        { to: '/admin/users', label: t('admin.nav.godUsers'), Icon: GodUsersIcon },
    ];

    const isActive = (path: string) => {
        if (path === '/admin') return location.pathname === '/admin';
        return location.pathname.startsWith(path);
    };

    const initials = adminUser?.name
        ? adminUser.name.split(' ').map((p) => p[0]).slice(0, 2).join('').toUpperCase()
        : '·';

    return (
        <div className="min-h-screen bg-[#06090F] text-zinc-100">
            {/* Top bar */}
            <header className="sticky top-0 z-40 bg-[#06090F]/85 backdrop-blur-xl border-b border-white/10">
                <div className="max-w-[1600px] mx-auto px-4 sm:px-6 lg:px-8">
                    <div className="flex items-center justify-between h-14">
                        <div className="flex items-center gap-7">
                            <Link to="/admin" className="flex items-center gap-2.5">
                                <div className="w-8 h-8 rounded-lg bg-gradient-to-br from-amber-400 to-amber-600 flex items-center justify-center shadow-[inset_0_-2px_4px_rgba(0,0,0,0.18)]">
                                    <svg className="w-4 h-4 text-zinc-950" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.4} d="M9 12l2 2 4-4m5.618-4.016A11.955 11.955 0 0112 2.944a11.955 11.955 0 01-8.618 3.04A12.02 12.02 0 003 9c0 5.591 3.824 10.29 9 11.622 5.176-1.332 9-6.03 9-11.622 0-1.042-.133-2.052-.382-3.016z" />
                                    </svg>
                                </div>
                                <div className="leading-tight">
                                    <span className="block text-sm font-semibold text-zinc-100">{t('admin.login.title')}</span>
                                    <span className="block text-[10px] uppercase tracking-[0.16em] text-zinc-500">{t('admin.layout.brandSubtitle')}</span>
                                </div>
                            </Link>

                            <nav className="flex items-center gap-1">
                                {navItems.map(({ to, label, Icon }) => {
                                    const active = isActive(to);
                                    return (
                                        <Link
                                            key={to}
                                            to={to}
                                            className={`flex items-center gap-2 px-3 py-1.5 rounded-md text-sm transition-colors duration-200 ${
                                                active
                                                    ? 'bg-amber-500/15 text-amber-100 border border-amber-500/30'
                                                    : 'text-zinc-400 hover:text-zinc-100 hover:bg-white/5 border border-transparent'
                                            }`}
                                        >
                                            <Icon size={14} weight={active ? 'fill' : 'regular'} />
                                            {label}
                                        </Link>
                                    );
                                })}
                            </nav>
                        </div>

                        <div className="flex items-center gap-4">
                            {impersonation.isImpersonating && (
                                <div className="flex items-center gap-2 px-3 py-1 rounded-md bg-amber-500/15 border border-amber-500/30 text-amber-200 text-xs">
                                    <span className="w-1.5 h-1.5 rounded-full bg-amber-300 animate-pulse" />
                                    {t('admin.layout.impersonating', { company: impersonation.impersonatedCompanyName })}
                                </div>
                            )}

                            <div className="flex items-center gap-2.5">
                                <div className="w-7 h-7 rounded-full bg-gradient-to-br from-amber-500/40 to-amber-500/10 border border-amber-500/30 flex items-center justify-center text-[10px] font-semibold text-amber-200">
                                    {initials}
                                </div>
                                <div className="leading-tight hidden sm:block">
                                    <p className="text-xs text-zinc-100 font-medium">{adminUser?.name}</p>
                                    <p className="text-[10px] uppercase tracking-wider text-zinc-500">{adminUser?.role.replace('_', ' ')}</p>
                                </div>
                            </div>

                            <button
                                onClick={adminLogout}
                                className="p-2 text-zinc-500 hover:text-zinc-100 rounded-md hover:bg-white/5"
                                title={t('nav.logOut')}
                            >
                                <LogoutIcon size={16} />
                            </button>
                        </div>
                    </div>
                </div>
            </header>

            {/* Content */}
            <main className="max-w-[1600px] mx-auto px-4 sm:px-6 lg:px-8 py-6">
                <Outlet />
            </main>
        </div>
    );
}
