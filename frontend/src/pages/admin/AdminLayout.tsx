import { useEffect, useMemo, useState } from 'react';
import { Link, Navigate, Outlet, useLocation } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import {
    ChartLineUp,
    List,
    MagnifyingGlass,
    SignOut,
    SquaresFour,
    UsersThree,
    X,
} from '@phosphor-icons/react';
import { useAdminStore } from '../../store/adminStore';
import { adminAuthAPI } from '../../services/adminApi';
import NerythLogo from '../../components/NerythLogo';

type AdminRole = 'SUPER_ADMIN' | 'PLATFORM_ADMIN' | 'PLATFORM_SUPPORT';

interface NavItem {
    to: string;
    label: string;
    icon: typeof SquaresFour;
    exact?: boolean;
}

function isRouteActive(pathname: string, item: NavItem) {
    if (item.exact) return pathname === item.to;
    return pathname === item.to || pathname.startsWith(`${item.to}/`);
}

export default function AdminLayout() {
    const { t } = useTranslation();
    const { isAdminAuthenticated, adminUser, adminLogout, impersonation } = useAdminStore();
    const location = useLocation();
    const [mobileOpen, setMobileOpen] = useState(false);
    const [search, setSearch] = useState('');

    useEffect(() => {
        if (!isAdminAuthenticated) return;
        let cancelled = false;
        adminAuthAPI.me()
            .then((fresh: { id: string; email: string; name: string; role: AdminRole }) => {
                if (cancelled || !fresh) return;
                const store = useAdminStore.getState();
                const cached = store.adminUser;
                if (!cached) return;
                if (cached.role !== fresh.role || cached.name !== fresh.name || cached.email !== fresh.email) {
                    store.adminLogin(store.adminToken || '', fresh);
                }
            })
            .catch(() => undefined);
        return () => { cancelled = true; };
    }, [isAdminAuthenticated]);

    useEffect(() => {
        setMobileOpen(false);
        setSearch('');
    }, [location.pathname]);

    const navGroups = useMemo(() => {
        const overview: NavItem[] = [
            { to: '/admin', label: t('nav.dashboard'), icon: SquaresFour, exact: true },
            { to: '/admin/analytics', label: t('modules.analytics'), icon: ChartLineUp },
        ];
        const tenants: NavItem[] = [
            { to: '/admin/tenants', label: t('admin.nav.tenants'), icon: List },
            { to: '/admin/users', label: t('admin.nav.godUsers'), icon: UsersThree },
        ];
        return [
            { label: t('nav.operations'), items: overview },
            { label: t('nav.management'), items: tenants },
        ];
    }, [t]);

    const filteredItems = navGroups.flatMap((group) => group.items)
        .filter((item) => !search || item.label.toLocaleLowerCase().includes(search.toLocaleLowerCase()));

    if (!isAdminAuthenticated) return <Navigate to="/admin/login" replace />;

    const initials = adminUser?.name
        ? adminUser.name.split(' ').map((part) => part[0]).slice(0, 2).join('').toUpperCase()
        : '·';
    const currentItem = navGroups.flatMap((group) => group.items).find((item) => isRouteActive(location.pathname, item));

    const renderNav = (mobile = false) => (
        <nav aria-label={t('nav.admin')} className="space-y-6">
            {navGroups.map((group) => {
                const items = group.items.filter((item) => !search || filteredItems.includes(item));
                if (items.length === 0) return null;
                return (
                    <div key={group.label}>
                        <p className="nav-section px-3 mb-2">{group.label}</p>
                        <div className="space-y-1">
                            {items.map((item) => {
                                const active = isRouteActive(location.pathname, item);
                                const Icon = item.icon;
                                return (
                                    <Link
                                        key={item.to}
                                        to={item.to}
                                        onClick={() => mobile && setMobileOpen(false)}
                                        aria-current={active ? 'page' : undefined}
                                        className={`nav-item w-full ${active ? 'is-active' : ''}`}
                                    >
                                        <Icon size={17} weight={active ? 'fill' : 'regular'} aria-hidden="true" />
                                        <span>{item.label}</span>
                                    </Link>
                                );
                            })}
                        </div>
                    </div>
                );
            })}
        </nav>
    );

    return (
        <div className="min-h-screen bg-n-bg text-n-text">
            <aside className="fixed inset-y-0 left-0 z-40 hidden w-[248px] border-r border-n-border bg-n-panel lg:flex lg:flex-col">
                <div className="flex h-[var(--header-height)] items-center border-b border-n-border px-5">
                    <Link to="/admin" className="flex items-center gap-3" aria-label="Neryth admin home">
                        <span className="flex h-8 w-8 items-center justify-center rounded-btn bg-n-accent text-white">
                            <NerythLogo size={21} />
                        </span>
                        <span className="leading-tight">
                            <span className="block text-sm font-semibold text-n-text">Neryth</span>
                            <span className="nav-section block mt-0.5">{t('admin.layout.brandSubtitle')}</span>
                        </span>
                    </Link>
                </div>
                <div className="flex-1 overflow-y-auto px-3 py-6">
                    {renderNav()}
                </div>
                <div className="border-t border-n-border p-3">
                    <div className="flex items-center gap-3 rounded-btn bg-n-bg px-3 py-2.5">
                        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-n-accent/35 bg-n-accent/10 text-xs font-semibold text-n-accent">
                            {initials}
                        </span>
                        <div className="min-w-0 flex-1">
                            <p className="truncate text-xs font-semibold text-n-text">{adminUser?.name}</p>
                            <p className="truncate text-[10px] uppercase tracking-[0.12em] text-n-muted">{adminUser?.role.replace('_', ' ')}</p>
                        </div>
                        <button type="button" onClick={adminLogout} className="icon-button" aria-label={t('nav.logOut')}>
                            <SignOut size={16} aria-hidden="true" />
                        </button>
                    </div>
                </div>
            </aside>

            {mobileOpen && (
                <div className="fixed inset-0 z-50 lg:hidden" role="dialog" aria-modal="true" aria-label={t('nav.admin')}>
                    <button type="button" className="absolute inset-0 bg-black/45" onClick={() => setMobileOpen(false)} aria-label={t('common.close')} />
                    <aside className="relative flex h-full w-[min(86vw,320px)] flex-col border-r border-n-border bg-n-panel shadow-elevated">
                        <div className="flex h-[var(--header-height)] items-center justify-between border-b border-n-border px-5">
                            <Link to="/admin" className="flex items-center gap-3" onClick={() => setMobileOpen(false)}>
                                <span className="flex h-8 w-8 items-center justify-center rounded-btn bg-n-accent text-white"><NerythLogo size={21} /></span>
                                <span className="text-sm font-semibold text-n-text">Neryth</span>
                            </Link>
                            <button type="button" className="icon-button" onClick={() => setMobileOpen(false)} aria-label={t('common.close')}><X size={18} /></button>
                        </div>
                        <div className="flex-1 overflow-y-auto px-3 py-6">{renderNav(true)}</div>
                    </aside>
                </div>
            )}

            <div className="lg:pl-[248px]">
                <header className="sticky top-0 z-30 border-b border-n-border bg-n-bg/95 backdrop-blur" style={{ minHeight: 'var(--header-height)' }}>
                    <div className="flex min-h-[var(--header-height)] items-center gap-3 px-4 sm:px-6 lg:px-8">
                        <button type="button" className="icon-button lg:hidden" onClick={() => setMobileOpen(true)} aria-label={t('nav.expandMenu')}>
                            <List size={20} />
                        </button>
                        <div className="hidden min-w-0 items-center gap-2 text-xs text-n-muted sm:flex">
                            <span>{t('nav.admin')}</span>
                            <span aria-hidden="true">/</span>
                            <span className="truncate text-n-text-sub">{currentItem?.label || t('nav.dashboard')}</span>
                        </div>
                        <div className="relative ml-auto flex w-full max-w-[360px] items-center sm:w-auto">
                            <MagnifyingGlass size={16} className="pointer-events-none absolute left-3 text-n-muted" aria-hidden="true" />
                            <input
                                value={search}
                                onChange={(event) => setSearch(event.target.value)}
                                className="input h-10 w-full pl-9 pr-3 text-xs sm:w-[240px]"
                                placeholder={t('common.search')}
                                aria-label={t('common.search')}
                            />
                        </div>
                        {impersonation.isImpersonating && (
                            <div className="hidden items-center gap-2 rounded-btn border border-n-warn/35 bg-n-warn/10 px-3 py-2 text-xs text-n-warn md:flex">
                                <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-n-warn" />
                                {t('admin.layout.impersonating', { company: impersonation.impersonatedCompanyName })}
                            </div>
                        )}
                        <div className="hidden items-center gap-2 md:flex">
                            <span className="flex h-8 w-8 items-center justify-center rounded-full border border-n-accent/35 bg-n-accent/10 text-xs font-semibold text-n-accent">{initials}</span>
                            <span className="hidden text-xs font-medium text-n-text xl:block">{adminUser?.name}</span>
                        </div>
                        <button type="button" className="icon-button md:hidden" onClick={adminLogout} aria-label={t('nav.logOut')}><SignOut size={17} /></button>
                    </div>
                </header>

                <main className="mx-auto w-full max-w-[1560px] px-4 py-6 sm:px-6 lg:px-8 lg:py-8">
                    <Outlet />
                </main>
            </div>
        </div>
    );
}
