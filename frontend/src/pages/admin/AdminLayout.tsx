import { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link, Navigate, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import {
    Bug,
    ChatCircleText,
    ChartLineUp,
    CircleNotch as Loader2,
    List,
    MagnifyingGlass,
    Pulse,
    SignOut,
    SquaresFour,
    ShieldCheck,
    UsersThree,
    UserPlus,
    X,
} from '@phosphor-icons/react';
import { useAdminCan, useAdminStore } from '../../store/adminStore';
import { ADMIN_SYSTEM_STATUS_KEY, adminAuthAPI, adminSystemStatusAPI } from '../../services/adminApi';
import NerythLogo from '../../components/NerythLogo';
import AdminStepUpDialog from '../../components/admin/AdminStepUpDialog';
import { Button } from '../../components/ui/button';
import { foldForSearch } from '../../lib/format';
import { motion } from 'framer-motion';
import { seat, instant, useReducedMotion } from '../../lib/motion';

type AdminRole = 'SUPER_ADMIN' | 'PLATFORM_ADMIN' | 'PLATFORM_SUPPORT';

interface NavItem {
    to: string;
    label: string;
    icon: typeof SquaresFour;
    exact?: boolean;
    badge?: number | string;
}

const ROLE_LABEL_KEYS: Record<AdminRole, string> = {
    SUPER_ADMIN: 'roles.SUPER_ADMIN',
    PLATFORM_ADMIN: 'admin.login.title',
    PLATFORM_SUPPORT: 'admin.users.roles.platformSupport.label',
};

const MOBILE_FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

function isRouteActive(pathname: string, item: NavItem) {
    if (item.exact) return pathname === item.to;
    return pathname === item.to || pathname.startsWith(`${item.to}/`);
}

export default function AdminLayout() {
    const { t } = useTranslation();
    const reduceMotion = useReducedMotion();
    const {
        isAdminAuthenticated,
        adminToken,
        adminUser,
        adminLogout,
        adminLogin,
        adminSyncSession,
        impersonation,
        isRecoveryRestricted,
    } = useAdminStore();
    const location = useLocation();
    const navigate = useNavigate();
    const [mobileOpen, setMobileOpen] = useState(false);
    const [search, setSearch] = useState('');
    const [bootstrapping, setBootstrapping] = useState(true);
    const [bootstrapError, setBootstrapError] = useState<string | null>(null);
    const [bootstrapAttempt, setBootstrapAttempt] = useState(0);
    const [logoutPending, setLogoutPending] = useState(false);
    const mobileMenuRef = useRef<HTMLElement>(null);
    const mobileCloseRef = useRef<HTMLButtonElement>(null);
    const mobileTriggerRef = useRef<HTMLButtonElement>(null);
    const initialSessionRef = useRef(Boolean(isAdminAuthenticated && adminToken && adminUser));

    useEffect(() => {
        let cancelled = false;
        const hadInMemorySession = initialSessionRef.current;

        const bootstrap = async () => {
            try {
                let me;
                if (initialSessionRef.current) {
                    // A fresh login already has a short-lived access token in
                    // memory. Validate that token directly before attempting a
                    // refresh; this avoids a refresh-cookie race immediately
                    // after the password/authenticator bootstrap redirects here.
                    me = await adminAuthAPI.me();
                } else if (typeof adminAuthAPI.refreshSession === 'function') {
                    const refreshed = await adminAuthAPI.refreshSession();
                    if (cancelled) return;
                    adminLogin(refreshed.accessToken, refreshed.user);
                    me = await adminAuthAPI.me();
                } else {
                    me = await adminAuthAPI.me();
                }
                if (cancelled) return;
                setBootstrapError(null);
                adminSyncSession({
                    adminUser: me.user ?? me,
                    adminAuthLevel: me.authLevel ?? null,
                    adminSessionId: me.sessionId ?? null,
                    isRecoveryRestricted: me.authLevel === 'RECOVERY' || me.authLevel === 'PASSWORD',
                });
            } catch {
                if (!cancelled) {
                    adminLogout();
                    if (hadInMemorySession) {
                        setBootstrapError(t('common.operationFailed'));
                    } else {
                        navigate('/admin/login', { replace: true });
                    }
                }
            } finally {
                if (!cancelled) setBootstrapping(false);
            }
        };

        void bootstrap();
        return () => { cancelled = true; };
    }, [adminLogin, adminLogout, adminSyncSession, bootstrapAttempt, navigate, t]);

    useEffect(() => {
        setMobileOpen(false);
        setSearch('');
    }, [location.pathname]);

    useEffect(() => {
        if (!mobileOpen) return;

        const trigger = mobileTriggerRef.current;
        const previousOverflow = document.body.style.overflow;
        document.body.style.overflow = 'hidden';
        const handleKeyDown = (event: KeyboardEvent) => {
            if (event.key === 'Escape') {
                event.preventDefault();
                setMobileOpen(false);
                return;
            }
            if (event.key !== 'Tab' || !mobileMenuRef.current) return;
            const focusable = Array.from(mobileMenuRef.current.querySelectorAll<HTMLElement>(MOBILE_FOCUSABLE));
            if (!focusable.length) return;
            const first = focusable[0];
            const last = focusable[focusable.length - 1];
            if (event.shiftKey && document.activeElement === first) {
                event.preventDefault();
                last.focus();
            } else if (!event.shiftKey && document.activeElement === last) {
                event.preventDefault();
                first.focus();
            }
        };

        document.addEventListener('keydown', handleKeyDown);
        requestAnimationFrame(() => mobileCloseRef.current?.focus());
        return () => {
            document.body.style.overflow = previousOverflow;
            document.removeEventListener('keydown', handleKeyDown);
            trigger?.focus();
        };
    }, [mobileOpen]);

    const canReadErrors = useAdminCan('security.read');
    // Same query key as the page and the dashboard card; hidden tabs do not poll.
    const systemStatus = useQuery({ queryKey: ADMIN_SYSTEM_STATUS_KEY, queryFn: () => adminSystemStatusAPI.get(), enabled: canReadErrors && !isRecoveryRestricted, refetchInterval: 60_000 });
    // A monitor that is not reporting must not look like zero alerts.
    const monitorSilent = Boolean(systemStatus.data?.monitorStale);
    const unseenAlerts = monitorSilent ? '!' : (systemStatus.data?.unseen ?? 0);
    const navGroups = useMemo(() => {
        const overview: NavItem[] = [
            { to: '/admin', label: t('nav.dashboard'), icon: SquaresFour, exact: true },
            { to: '/admin/analytics', label: t('modules.analytics'), icon: ChartLineUp },
            { to: '/admin/activity', label: t('admin.activity.title'), icon: List },
            { to: '/admin/usage', label: t('admin.usage.title'), icon: ChartLineUp },
            { to: '/admin/ai-usage', label: t('admin.dashboard.aiUsage'), icon: ChartLineUp },
            { to: '/admin/support', label: t('feedback.support.inbox'), icon: ChatCircleText },
            // The error view needs security.read; the support role would only see a load failure.
            ...(canReadErrors ? [
                { to: '/admin/system', label: t('admin.systemStatus.title'), icon: Pulse, badge: unseenAlerts },
                { to: '/admin/errors', label: t('admin.errorReports.title'), icon: Bug },
            ] : []),
        ];
        const access: NavItem[] = [
            { to: '/admin/security', label: t('admin.security.title'), icon: ShieldCheck },
            { to: '/admin/users', label: t('admin.nav.godUsers'), icon: UsersThree },
        ];
        const tenants: NavItem[] = [
            { to: '/admin/registrations', label: t('admin.nav.registrations'), icon: UserPlus },
            { to: '/admin/tenants', label: t('admin.nav.tenants'), icon: List },
        ];
        const groups = isRecoveryRestricted
            ? [{ label: t('admin.security.navGroup'), items: access.filter((item) => item.to === '/admin/security') }]
            : [
                { label: t('nav.operations'), items: overview },
                { label: t('admin.security.navGroup'), items: access },
                { label: t('nav.management'), items: tenants },
            ];
        return groups.filter((group) => group.items.length > 0);
    }, [canReadErrors, isRecoveryRestricted, t, unseenAlerts]);

    const filteredItems = navGroups.flatMap((group) => group.items)
        .filter((item) => !search || foldForSearch(item.label).includes(foldForSearch(search)));

    const handleLogout = async () => {
        setLogoutPending(true);
        try {
            await adminAuthAPI.logout();
        } catch {
            // Best effort — local state is still cleared below.
        } finally {
            adminLogout();
            setLogoutPending(false);
        }
    };

    if (bootstrapping) {
        return (
            <div className="flex min-h-screen items-center justify-center bg-n-bg px-6 text-n-text">
                <div className="card flex w-full max-w-md items-center gap-4 p-6">
                    <span className="flex h-11 w-11 items-center justify-center rounded-full bg-n-accent/10 text-n-accent">
                        <Loader2 size={20} className="animate-spin" aria-hidden="true" />
                    </span>
                    <div>
                        <p className="text-sm font-semibold text-n-text">{t('admin.security.states.refreshingSessionTitle')}</p>
                        <p className="mt-1 text-sm text-n-muted">{t('admin.security.states.refreshingSessionBody')}</p>
                    </div>
                </div>
            </div>
        );
    }

    if (bootstrapError) {
        return (
            <div className="flex min-h-screen items-center justify-center bg-n-bg px-6 text-n-text">
                <div className="card w-full max-w-md p-6" role="alert">
                    <p className="text-sm font-semibold text-n-text">{bootstrapError}</p>
                    <p className="mt-2 text-sm text-n-muted">{t('admin.security.states.refreshingSessionBody')}</p>
                    <div className="mt-5 flex flex-wrap gap-3">
                        <Button
                            type="button"
                            onClick={() => {
                                initialSessionRef.current = false;
                                setBootstrapError(null);
                                setBootstrapping(true);
                                setBootstrapAttempt((attempt) => attempt + 1);
                            }}
                        >
                            {t('common.retry')}
                        </Button>
                        <Button type="button" variant="outline" onClick={() => navigate('/admin/login', { replace: true })}>
                            {t('auth.signIn')}
                        </Button>
                    </div>
                </div>
            </div>
        );
    }

    if (!isAdminAuthenticated) return <Navigate to="/admin/login" replace />;

    const initials = adminUser?.name
        ? adminUser.name.split(' ').map((part) => part[0]).slice(0, 2).join('').toUpperCase()
        : '·';
    const currentItem = navGroups.flatMap((group) => group.items).find((item) => isRouteActive(location.pathname, item));
    const roleLabel = adminUser?.role && ROLE_LABEL_KEYS[adminUser.role as AdminRole]
        ? t(ROLE_LABEL_KEYS[adminUser.role as AdminRole])
        : t('common.unknownUser');
    const recoveryBlockedRoute = isRecoveryRestricted && location.pathname !== '/admin/security';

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
                                        {active && (
                                            <motion.span
                                                layoutId={`admin-nav-fill-${mobile ? 'drawer' : 'rail'}`}
                                                transition={reduceMotion ? instant : seat}
                                                className="nav-fill"
                                                aria-hidden="true"
                                            />
                                        )}
                                        <Icon size={17} weight={active ? 'fill' : 'regular'} aria-hidden="true" />
                                        <span>{item.label}</span>
                                        {item.badge ? <span className="badge badge-danger ml-auto tabular-nums" aria-label={item.badge === '!' ? t('admin.systemStatus.monitorSilent') : `${t('admin.systemStatus.openAlerts')}: ${item.badge}`}>{item.badge}</span> : null}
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
            <aside className="fixed inset-y-0 left-0 z-40 hidden w-[248px] border-r border-n-hairline bg-n-bg lg:flex lg:flex-col">
                <div className="flex h-[var(--header-height)] items-center border-b border-n-hairline px-5">
                    <Link to="/admin" className="flex items-center gap-3" aria-label={t('nav.admin')}>
                        <span className="flex h-8 w-8 items-center justify-center rounded-btn bg-n-accent text-[rgb(var(--n-on-accent))]">
                            <NerythLogo size={21} aria-hidden="true" />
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
                <div className="border-t border-n-hairline p-3">
                    <div className="flex items-center gap-3 rounded-control bg-n-control px-3 py-2.5">
                        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-control border border-n-control-line bg-n-bg text-xs font-semibold text-n-accent">
                            {initials}
                        </span>
                        <div className="min-w-0 flex-1">
                            <p className="truncate text-xs font-semibold text-n-text">{adminUser?.name}</p>
                            <p className="truncate text-xs text-n-muted">{roleLabel}</p>
                        </div>
                        <button type="button" onClick={() => void handleLogout()} className="icon-button" aria-label={t('nav.logOut')} disabled={logoutPending}>
                            <SignOut size={16} aria-hidden="true" />
                        </button>
                    </div>
                </div>
            </aside>

            {mobileOpen && (
                <div className="fixed inset-0 z-50 lg:hidden" role="dialog" aria-modal="true" aria-labelledby="admin-mobile-menu-title">
                    <button type="button" className="absolute inset-0 bg-[rgb(var(--n-scrim)/0.46)]" onClick={() => setMobileOpen(false)} aria-label={t('common.close')} />
                    <aside ref={mobileMenuRef} id="admin-mobile-menu" className="relative flex h-full w-[min(86vw,320px)] flex-col border-r border-n-hairline bg-n-panel shadow-elevated">
                        <div className="flex h-[var(--header-height)] items-center justify-between border-b border-n-hairline px-5">
                            <Link to="/admin" className="flex items-center gap-3" onClick={() => setMobileOpen(false)}>
                                <span className="flex h-8 w-8 items-center justify-center rounded-btn bg-n-accent text-[rgb(var(--n-on-accent))]"><NerythLogo size={21} aria-hidden="true" /></span>
                                <span id="admin-mobile-menu-title" className="text-sm font-semibold text-n-text">Neryth</span>
                            </Link>
                            <button ref={mobileCloseRef} type="button" className="icon-button" onClick={() => setMobileOpen(false)} aria-label={t('common.close')}><X size={18} aria-hidden="true" /></button>
                        </div>
                        <div className="flex-1 overflow-y-auto px-3 py-6">{renderNav(true)}</div>
                    </aside>
                </div>
            )}

            <div className="lg:pl-[248px]">
                <header className="sticky top-0 z-30 border-b border-n-hairline bg-n-bg" style={{ minHeight: 'var(--header-height)' }}>
                    <div className="flex min-h-[var(--header-height)] items-center gap-3 px-4 sm:px-6 lg:px-8">
                        <button ref={mobileTriggerRef} type="button" className="icon-button lg:hidden" onClick={() => setMobileOpen(true)} aria-label={t('nav.expandMenu')} aria-expanded={mobileOpen} aria-controls="admin-mobile-menu">
                            <List size={20} aria-hidden="true" />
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
                                className="input w-full !pl-9 sm:w-[240px]"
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
                        {isRecoveryRestricted && (
                            <div className="hidden items-center gap-2 rounded-btn border border-n-warn/35 bg-n-warn/10 px-3 py-2 text-xs text-n-warn xl:flex">
                                <ShieldCheck size={15} aria-hidden="true" />
                                {t('admin.security.recovery.bannerLabel')}
                            </div>
                        )}
                        <div className="hidden items-center gap-2 md:flex">
                            <span className="flex h-8 w-8 items-center justify-center rounded-control border border-n-control-line bg-n-control text-xs font-semibold text-n-accent">{initials}</span>
                            <span className="hidden text-xs font-medium text-n-text xl:block">{adminUser?.name}</span>
                        </div>
                        <button type="button" className="icon-button md:hidden" onClick={() => void handleLogout()} aria-label={t('nav.logOut')} disabled={logoutPending}><SignOut size={17} aria-hidden="true" /></button>
                    </div>
                </header>

                <main className="mx-auto w-full max-w-[1560px] px-4 py-6 sm:px-6 lg:px-8 lg:py-8">
                    <div className="space-y-6">
                        {isRecoveryRestricted && (
                            <section className="rounded-card border border-n-warn/30 bg-n-warn/10 p-4 text-sm text-n-text-sub">
                                <div className="flex flex-col gap-3 md:flex-row md:items-start md:justify-between">
                                    <div className="space-y-1">
                                        <p className="font-semibold text-n-text">{t('admin.security.recovery.bannerTitle')}</p>
                                        <p>{t('admin.security.recovery.bannerBody')}</p>
                                    </div>
                                    <Button variant="outline" onClick={() => navigate('/admin/security')}>
                                        {t('admin.security.recovery.goToSecurity')}
                                    </Button>
                                </div>
                            </section>
                        )}

                        {recoveryBlockedRoute ? (
                            <section className="card p-6">
                                <div className="flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
                                    <div className="space-y-1">
                                        <p className="nav-section">{t('admin.security.navGroup')}</p>
                                        <h1 className="text-2xl font-semibold text-n-text">{t('admin.security.recovery.lockedTitle')}</h1>
                                        <p className="text-sm text-n-muted">{t('admin.security.recovery.lockedBody')}</p>
                                    </div>
                                    <Button leftIcon={<ShieldCheck size={16} aria-hidden="true" />} onClick={() => { setMobileOpen(false); navigate('/admin/security'); }}>
                                        {t('admin.security.recovery.goToSecurity')}
                                    </Button>
                                </div>
                            </section>
                        ) : (
                            <Outlet />
                        )}
                    </div>
                </main>
            </div>
            <AdminStepUpDialog />
        </div>
    );
}
