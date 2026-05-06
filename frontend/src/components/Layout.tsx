import { Outlet, NavLink, useNavigate, Link } from 'react-router-dom';
import { AnimatePresence, motion } from 'framer-motion';
import { useAuthStore, getRankDisplayName, isAdmin, canManagePersonnel } from '../store/authStore';
import { useTerminology } from '../hooks/useTerminology';
import { useTranslation } from 'react-i18next';
import { useAdminStore } from '../store/adminStore';
import { useNetworkStore } from '../store/networkStore';
import { useFacilityStore, type Sector } from '../store/facilityStore';
import {
    SquaresFour as LayoutDashboard,
    Buildings as Building2,
    ClipboardText as ClipboardList,
    ListChecks,
    Users,
    SignOut as LogOut,
    User,
    List as Menu,
    X,
    Package,
    Truck,
    GearSix as Settings,
    BookOpenText as BookOpen,
    CaretDoubleLeft as ChevronsLeft,
    CaretDoubleRight as ChevronsRight,
    CaretDown as ChevronDown,
    Boat as Ship,
    Monitor,
    Command,
    FileText,
    Notepad as ClipboardCheck,
    Clock,
} from '@phosphor-icons/react';
import { useState, useEffect, useRef } from 'react';
import { useQuery } from '@tanstack/react-query';
import { authAPI } from '../services/api';
import { queryKeys } from '../services/queryKeys';
import NotificationBell from './NotificationBell';
import ThemeToggle from './ThemeToggle';
import Breadcrumbs from './Breadcrumbs';
import TrialBanner from './TrialBanner';
import BottomNav from './BottomNav';
import OfflineBanner from './OfflineBanner';
import UpdatePrompt from './UpdatePrompt';
import InstallPrompt from './InstallPrompt';
import CommandPalette from './CommandPalette';
import { requestPersistentStorage } from '../utils/pwa';
import { useBranding } from '../hooks/useBranding';
import NerythLogo from './NerythLogo';
import FeedbackWidget from './FeedbackWidget';
import FacilitySwitcher from './FacilitySwitcher';
import ChatLauncher from './chat/ChatLauncher';
import OnboardingTour from './onboarding/OnboardingTour';
import HelpButton from './onboarding/HelpButton';
import BottomTabBar from "./BottomTabBar";
import QRScanButton from "./QRScanButton";

/* ── Navigation sections ── */
const personnelNavigation = [
    { name: 'personnel', href: '/personnel', icon: Users },
];
const settingsNavigation = [
    { name: 'settings', href: '/settings', icon: Settings },
];

export default function Layout() {
    const { user, logout } = useAuthStore();
    const t = useTerminology();
    const { t: i18t } = useTranslation();
    const { impersonation, stopImpersonation } = useAdminStore();
    const { initialize } = useNetworkStore();
    const { branding } = useBranding();
    const navigate = useNavigate();
    const currentFacility = useFacilityStore((s) => s.currentFacility);

    // Fleet only makes sense for sectors that operate moving/distributed assets.
    // Stationary sectors (manufacturing, energy, facility mgmt, agriculture, etc.) hide it.
    const FLEET_SECTORS: Sector[] = ['MARITIME', 'AVIATION', 'TRANSPORTATION'];
    const showFleet = !!currentFacility?.sector && FLEET_SECTORS.includes(currentFacility.sector);

    /* Operations */
    const operationsNav: NavItemType[] = [
        { name: t.dashboard, href: '/', icon: LayoutDashboard },
        { name: t.workOrders, href: '/work-orders', icon: ListChecks },
        { name: t.maintenance, href: '/maintenance', icon: ClipboardList },
        { name: i18t('sla.title') || 'SLA', href: '/slas', icon: Clock },
        { name: i18t('checklists.title') || 'Checklists', href: '/checklists', icon: ClipboardCheck },
    ];
    /* Reference */
    const referenceNav: NavItemType[] = [
        { name: t.manuals, href: '/manuals', icon: BookOpen },
        { name: t.certificates, href: '/certificates', icon: FileText },
        { name: i18t('nav.surveys') || 'Surveys', href: '/surveys', icon: ClipboardCheck },
        { name: i18t('compliance.title') || 'Compliance', href: '/compliance', icon: FileText },
    ];
    /* Insights — B-06 */
    const insightsNav: NavItemType[] = [
        { name: i18t('reports.title') || 'Reports', href: '/reports', icon: FileText },
    ];
    /* Assets — Fleet only for sectors that operate fleets; otherwise hide /fleet entirely.
       Facilities is shown in all sectors except Maritime where terminology overlaps. */
    const assetsNav: NavItemType[] = [
        ...(showFleet ? [{ name: t.fleet, href: '/fleet', icon: Ship }] : []),
        ...((!showFleet || t.facilities !== t.fleet)
            ? [{ name: t.facilities, href: '/facilities', icon: Building2, dataTour: 'facilities-nav' }]
            : []),
        { name: t.inventory, href: '/inventory', icon: Package },
        { name: t.suppliers, href: '/suppliers', icon: Truck },
        { name: i18t('purchaseOrders.title') || 'Purchase Orders', href: '/purchase-orders', icon: ClipboardList },
    ];

    const [sidebarOpen, setSidebarOpen] = useState(false);
    const [collapsed, setCollapsed] = useState(() => {
        return localStorage.getItem('sidebar-collapsed') === 'true';
    });
    const [profileOpen, setProfileOpen] = useState(false);
    const profileRef = useRef<HTMLDivElement>(null);

    const { data: meData } = useQuery({
        queryKey: queryKeys.auth.me(),
        queryFn: authAPI.me,
        staleTime: 5 * 60 * 1000,
    });
    const companyInfo = meData?.data?.company;

    useEffect(() => {
        initialize();
        requestPersistentStorage();
    }, []);

    useEffect(() => {
        localStorage.setItem('sidebar-collapsed', String(collapsed));
    }, [collapsed]);

    useEffect(() => {
        const handler = (e: MouseEvent) => {
            if (profileRef.current && !profileRef.current.contains(e.target as Node)) {
                setProfileOpen(false);
            }
        };
        document.addEventListener('mousedown', handler);
        return () => document.removeEventListener('mousedown', handler);
    }, []);

    const handleLogout = async () => {
        // BUG-5 fix: Call backend logout BEFORE clearing local state so the
        // server can revoke the refresh token AND mark the access token as
        // revoked. Without this, a leaked access token stays valid for up to
        // 15 minutes after the user clicks "Log Out".
        try {
            await authAPI.logout();
        } catch {
            // Swallow network errors — user wants out, log them out locally either way
        }
        logout();
        // Belt-and-suspenders: nuke persisted Zustand slice so a stale
        // `{ user, isAuthenticated: true }` cannot survive in localStorage.
        try {
            localStorage.removeItem('auth-storage');
        } catch {}
        navigate('/login');
    };

    const getRoleDisplay = () => {
        if (!user) return '';
        if (isAdmin(user)) return t.systemAdmin;
        return getRankDisplayName(user.rank) || t.personnel;
    };

    const sidebarWidth = collapsed ? 'w-[72px]' : 'w-[256px]';
    const contentMargin = collapsed ? 'md:ml-[72px]' : 'md:ml-[256px]';

    /* ── Sidebar nav item renderer — Glow Pill Active State ── */
    interface NavItemType { name: string; href: string; icon: any; dataTour?: string }
    const NavItem = ({ item }: { item: NavItemType }) => (
        <NavLink
            key={item.name}
            to={item.href}
            end={item.href === '/'}
            data-tour={item.dataTour}
            className={({ isActive }) => `
                group flex items-center gap-3 rounded-xl transition-all duration-200 relative
                ${collapsed ? 'justify-center px-2 py-2.5' : 'px-3 py-2.5'}
                ${isActive
                    ? 'text-n-accent font-bold'
                    : 'text-n-muted hover:text-n-text'}
            `}
            onClick={() => setSidebarOpen(false)}
            title={collapsed ? item.name : undefined}
        >
            {({ isActive }) => (
                <>
                    {/* Active pill background */}
                    {isActive && (
                        <motion.div
                            layoutId="sidebar-pill"
                            className="absolute inset-0 rounded-xl"
                            style={{
                                background: 'rgb(var(--n-accent) / 0.16)',
                                boxShadow: '0 0 18px rgb(var(--n-accent) / 0.2)',
                            }}
                            transition={{ duration: 0.22, ease: [0.4, 0, 0.2, 1] }}
                        />
                    )}
                    {/* Hover background */}
                    {!isActive && (
                        <span className="absolute inset-0 rounded-xl opacity-0 group-hover:opacity-100 transition-opacity duration-200"
                            style={{ background: 'rgb(var(--n-panel-alt) / 0.45)' }} />
                    )}
                    {/* Left indicator */}
                    {isActive && (
                        <span
                            className="absolute left-0 top-1/2 -translate-y-1/2 w-[3px] h-5 rounded-r-full"
                            style={{
                                background: 'linear-gradient(180deg, rgb(var(--n-accent-light)), rgb(var(--n-accent)))',
                                boxShadow: '0 0 8px rgb(var(--n-accent) / 0.5)',
                            }}
                        />
                    )}
                    <item.icon
                        className={`relative w-[18px] h-[18px] flex-shrink-0 transition-colors duration-200 ${isActive ? 'text-n-accent-light' : 'group-hover:text-sidebar-text-active'
                            }`}
                        weight="duotone"
                    />
                    {!collapsed && (
                        <span className={`relative font-medium text-[13px] tracking-tight ${isActive ? 'text-n-accent' : ''
                            }`}>
                            {item.name}
                        </span>
                    )}
                </>
            )}
        </NavLink>
    );

    /* ── Section label ── */
    const SectionLabel = ({ label }: { label: string }) => {
        if (collapsed) return <div className="pt-3 mt-3" style={{ borderTop: '1px solid rgb(var(--n-border) / 0.24)' }} />;
        return (
            <p className="px-3 pt-4 pb-1.5 text-[10px] font-semibold uppercase tracking-[0.14em]"
                style={{ color: 'rgb(var(--n-muted) / 0.6)' }}>
                {label}
            </p>
        );
    };

    return (
        <div className="min-h-[100dvh] overflow-x-hidden relative">
            {/* Solid theme background — no video/animation */}
            <div className="fixed inset-0 z-[-1] bg-n-bg pointer-events-none transition-colors duration-500" />

            {/* ===== PWA: Offline banner ===== */}
            <OfflineBanner />

            {/* ===== Impersonation banner ===== */}
            {impersonation.isImpersonating && (
                <div className="fixed top-0 left-0 right-0 z-[60] text-white text-center py-2 text-sm font-medium"
                    style={{ background: 'linear-gradient(135deg, rgb(var(--n-accent-light)), rgb(var(--n-accent)))' }}>
                    Impersonating: {impersonation.impersonatedCompanyName}
                    <button
                        onClick={() => { stopImpersonation(); logout(); navigate('/admin'); }}
                        className="ml-4 px-2.5 py-0.5 bg-white/20 text-white rounded-lg text-xs hover:bg-white/30 transition-colors"
                    >
                        Exit Impersonation
                    </button>
                </div>
            )}

            {/* ===== Mobile backdrop ===== */}
            <AnimatePresence>
                {sidebarOpen && (
                    <motion.div
                        initial={{ opacity: 0 }}
                        animate={{ opacity: 1 }}
                        exit={{ opacity: 0 }}
                        transition={{ duration: 0.22 }}
                        className="fixed inset-0 z-40 md:hidden"
                        style={{ background: 'rgb(var(--n-bg-0) / 0.80)' }}
                        onClick={() => setSidebarOpen(false)}
                    />
                )}
            </AnimatePresence>

            {/* ===== SIDEBAR — Deep Navy + Steel-blue Wave ===== */}
            <aside
                className={`
                    fixed top-0 left-0 z-50 h-full flex flex-col
                    bg-n-panel/95 dark:bg-n-panel/96
                    transition-[width,transform] duration-280 ease-cinematic
                    sidebar-border-r overflow-hidden
                    ${collapsed ? 'sidebar-collapsed' : 'sidebar-expanded'}
                    ${sidebarWidth}
                    ${sidebarOpen ? 'translate-x-0' : '-translate-x-full'}
                    md:translate-x-0
                    shadow-sidebar
                `}
            >
                {/* Wave layer removed for video background */}
                {/* Logo */}
                <div
                    className={`relative z-10 flex items-center h-14 flex-shrink-0 ${collapsed ? 'justify-center px-2' : 'px-4'}`}
                    style={{ borderBottom: '1px solid rgb(var(--n-border) / 0.28)' }}
                >
                    {!collapsed ? (
                        <div className="flex items-center gap-3 flex-1 min-w-0">
                            <div className="w-8 h-8 rounded-xl flex items-center justify-center flex-shrink-0"
                                style={{ background: 'rgb(var(--n-accent))', boxShadow: '0 0 14px rgb(var(--n-accent) / 0.4)' }}>
                                {branding.logoUrl ? (
                                    <img src={branding.logoUrl} alt={branding.appTitle} className="w-5 h-5 object-contain" />
                                ) : (
                                    <NerythLogo size={20} />
                                )}
                            </div>
                            <div className="min-w-0">
                                <span className="text-sm font-semibold text-n-text tracking-tight block">{branding.appTitle}</span>
                                <span className="text-[10px] block -mt-0.5 truncate text-n-muted">{t.maintenanceSystem}</span>
                            </div>
                        </div>
                    ) : (
                        <div className="w-9 h-9 rounded-xl flex items-center justify-center"
                            style={{ background: 'rgb(var(--n-accent))', boxShadow: '0 0 14px rgb(var(--n-accent) / 0.4)' }}>
                            {branding.logoUrl ? (
                                <img src={branding.logoUrl} alt={branding.appTitle} className="w-5 h-5 object-contain" />
                            ) : (
                                <NerythLogo size={20} />
                            )}
                        </div>
                    )}
                    <button
                        className="text-n-muted p-1.5 rounded-lg md:hidden ml-2 hover:text-n-accent hover:bg-n-panel-alt/50 transition-colors"
                        onClick={() => setSidebarOpen(false)}
                        aria-label={i18t('common.close')}
                    >
                        <X className="w-5 h-5" />
                    </button>
                </div>

                {/* Navigation */}
                <nav className="relative z-10 flex-1 min-h-0 overflow-y-auto sidebar-scroll p-2 space-y-0.5 mt-1">
                    {/* Operations */}
                    {!collapsed && (
                        <p className="px-3 pt-1 pb-1.5 text-[10px] font-semibold uppercase tracking-[0.14em]"
                            style={{ color: 'rgb(var(--n-muted) / 0.6)' }}>
                            {t.mainMenu}
                        </p>
                    )}
                    {operationsNav.map(item => <NavItem key={item.href} item={item} />)}

                    {/* Assets */}
                    <SectionLabel label={i18t('nav.assets')} />
                    {assetsNav.map(item => <NavItem key={item.href} item={item} />)}

                    {/* Reference */}
                    <SectionLabel label={i18t('nav.reference')} />
                    {referenceNav.map(item => <NavItem key={item.href} item={item} />)}

                    <SectionLabel label={i18t('nav.insights')} />
                    {insightsNav.map(item => <NavItem key={item.href} item={item} />)}

                    {/* Management — Personnel (visible to managers) + Settings (admin only) */}
                    {user && (isAdmin(user) || canManagePersonnel(user)) && (
                        <>
                            <SectionLabel label={t.management} />
                            {[
                                ...(canManagePersonnel(user) ? personnelNavigation : []),
                                ...(isAdmin(user) ? settingsNavigation : [])
                            ].map(item => (
                                <NavLink
                                    key={item.name}
                                    to={item.href}
                                    className={({ isActive }) => `
                                        group flex items-center gap-3 rounded-xl transition-all duration-200 relative
                                        ${collapsed ? 'justify-center px-2 py-2.5' : 'px-3 py-2.5'}
                                        ${isActive ? 'text-n-accent font-bold' : 'text-n-muted hover:text-n-text'}
                                    `}
                                    onClick={() => setSidebarOpen(false)}
                                    title={collapsed ? t[item.name as keyof typeof t] : undefined}
                                >
                                    {({ isActive }) => (
                                        <>
                                            {isActive && (
                                                <motion.div
                                                    layoutId="sidebar-pill"
                                                    className="absolute inset-0 rounded-xl"
                                                    style={{
                                                        background: 'rgb(var(--n-accent) / 0.16)',
                                                        boxShadow: '0 0 18px rgb(var(--n-accent) / 0.2)',
                                                    }}
                                                    transition={{ duration: 0.22, ease: [0.4, 0, 0.2, 1] }}
                                                />
                                            )}
                                            {isActive && (
                                                <span
                                                    className="absolute left-0 top-1/2 -translate-y-1/2 w-[3px] h-5 rounded-r-full"
                                                    style={{
                                                        background: 'linear-gradient(180deg, rgb(var(--n-accent-light)), rgb(var(--n-accent)))',
                                                        boxShadow: '0 0 8px rgb(var(--n-accent) / 0.5)',
                                                    }}
                                                />
                                            )}
                                            <item.icon className={`relative w-[18px] h-[18px] flex-shrink-0 transition-colors duration-200 ${isActive ? 'text-n-accent-light' : 'group-hover:text-sidebar-text-active'}`} weight="duotone" />
                                            {!collapsed && (
                                                <span className={`relative font-medium text-[13px] ${isActive ? 'text-n-accent' : ''}`}>
                                                    {t[item.name as keyof typeof t]}
                                                </span>
                                            )}
                                        </>
                                    )}
                                </NavLink>
                            ))}
                        </>
                    )}
                </nav>

                {/* Collapse toggle — desktop only */}
                <div className="relative z-10 hidden md:block flex-shrink-0" style={{ borderTop: '1px solid rgb(var(--n-border) / 0.24)' }}>
                        <button
                            onClick={() => setCollapsed(!collapsed)}
                            className={`w-full flex items-center gap-3 px-3 py-3 text-n-muted hover:text-n-text transition-all duration-200 hover:bg-n-panel-alt/50 ${collapsed ? 'justify-center' : ''}`}
                            title={collapsed ? t.expandMenu : t.collapseMenu}
                            aria-label={collapsed ? t.expandMenu : t.collapseMenu}
                        >
                        {collapsed ? (
                            <ChevronsRight className="w-[18px] h-[18px]" />
                        ) : (
                            <>
                                <ChevronsLeft className="w-[18px] h-[18px]" />
                                <span className="text-[13px] font-medium">{t.collapseMenu}</span>
                            </>
                        )}
                    </button>
                </div>

                {/* User section */}
                <div className={`relative z-10 flex-shrink-0 ${collapsed ? 'p-2' : 'p-2'}`}
                    style={{ borderTop: '1px solid rgb(var(--n-border) / 0.24)' }}>
                    <Link
                        to="/account"
                        className={`flex items-center gap-3 rounded-xl hover:bg-white/5 transition-all duration-200 ${collapsed ? 'justify-center p-2' : 'px-3 py-2.5'}`}
                        onClick={() => setSidebarOpen(false)}
                        title={collapsed ? user?.name : undefined}
                    >
                        <div className="w-8 h-8 rounded-xl flex items-center justify-center flex-shrink-0 text-white text-xs font-bold"
                            style={{ background: 'rgb(var(--n-accent))' }}>
                            {user?.name?.charAt(0)?.toUpperCase() || 'U'}
                        </div>
                        {!collapsed && (
                            <div className="flex-1 min-w-0">
                                <p className="text-sm font-medium text-n-text truncate">{user?.name}</p>
                                <p className="text-[11px] text-n-muted truncate">{getRoleDisplay()}</p>
                            </div>
                        )}
                    </Link>
                        <button
                            onClick={handleLogout}
                            className={`flex items-center gap-3 w-full mt-0.5 text-n-muted hover:bg-n-crit/10 hover:text-n-crit rounded-xl transition-all duration-200 ${collapsed ? 'justify-center p-2' : 'px-3 py-2.5'}`}
                            title={collapsed ? i18t('nav.logOut') : undefined}
                            aria-label={i18t('nav.logOut')}
                        >
                        <LogOut className="w-[18px] h-[18px]" />
                        {!collapsed && <span className="font-medium text-[13px]">{i18t('nav.logOut')}</span>}
                    </button>
                </div>
            </aside>

            {/* ===== MAIN CONTENT ===== */}
            <div className={`transition-all duration-280 ${contentMargin}`}>
                {/* Trial banner */}
                <TrialBanner
                    trialEndsAt={companyInfo?.trialEndsAt}
                    status={companyInfo?.status}
                />

                {/* ── Top header bar — Glass (theme-aware) ── */}
                <header className="sticky top-0 z-30 h-14 header-glass">
                    <div className="h-full flex items-center px-4 lg:px-6 gap-4">
                        {/* Mobile menu */}
                        <button
                            className="p-2 -ml-1 text-n-muted hover:text-n-text hover:bg-n-panel/50 rounded-xl md:hidden transition-all duration-200"
                            onClick={() => setSidebarOpen(true)}
                            aria-label={i18t('nav.operations')}
                        >
                            <Menu className="w-5 h-5" />
                        </button>

                        {/* Breadcrumbs */}
                        <div className="hidden sm:block">
                            <Breadcrumbs />
                        </div>

                        {/* Facility Switcher */}
                        <div className="hidden md:block">
                            <FacilitySwitcher />
                        </div>

                        <div className="flex-1" />

                        {/* Right section */}
                        <div className="flex items-center gap-2">
                            <HelpButton variant="header" />

                            <ThemeToggle collapsed />

                            {/* Command Palette Trigger */}
                            <button
                                onClick={() => {
                                    // Dispatch custom event to open command palette
                                    const event = new KeyboardEvent('keydown', {
                                        ctrlKey: true,
                                        key: 'k',
                                    });
                                    window.dispatchEvent(event);
                                }}
                                className="hidden md:flex items-center gap-1.5 px-2 py-1.5 rounded-lg text-n-muted hover:text-n-text hover:bg-n-panel-alt/50 transition-all duration-200"
                                title="Command Palette (Ctrl+K)"
                            >
                                <Command className="w-4 h-4" />
                                <span className="text-xs font-medium">Ctrl K</span>
                            </button>

                            <QRScanButton onScan={(code) => console.log("QR:", code)} />
                            <NotificationBell />

                            {/* Profile dropdown — Glass */}
                            <div className="relative hidden sm:block" ref={profileRef}>
                                <button
                                    onClick={() => setProfileOpen(!profileOpen)}
                                    className="flex items-center gap-2.5 pl-3 pr-2 py-1.5 rounded-xl transition-all duration-200"
                                    style={{ background: profileOpen ? 'rgb(var(--n-accent) / 0.12)' : 'transparent' }}
                                    onMouseEnter={e => { if (!profileOpen) (e.currentTarget as HTMLButtonElement).style.background = 'rgb(var(--n-panel-alt) / 0.45)'; }}
                                    onMouseLeave={e => { if (!profileOpen) (e.currentTarget as HTMLButtonElement).style.background = 'transparent'; }}
                                >
                                    <div className="w-7 h-7 rounded-xl flex items-center justify-center text-white text-xs font-bold flex-shrink-0"
                                        style={{ background: 'rgb(var(--n-accent))' }}>
                                        {user?.name?.charAt(0)?.toUpperCase() || 'U'}
                                    </div>
                                    <div className="text-left hidden md:block min-w-0">
                                        <p className="text-sm font-medium text-n-text leading-none truncate">{user?.name}</p>
                                        <p className="text-[11px] text-n-muted leading-none mt-0.5 truncate">{user?.companyName}</p>
                                    </div>
                                    <ChevronDown size={14} className={`text-n-muted transition-transform duration-200 ${profileOpen ? 'rotate-180' : ''}`} />
                                </button>

                                <AnimatePresence>
                                    {profileOpen && (
                                        <motion.div
                                            initial={{ opacity: 0, y: 6 }}
                                            animate={{ opacity: 1, y: 0 }}
                                            exit={{ opacity: 0, y: 6 }}
                                            transition={{ duration: 0.16, ease: [0.4, 0, 0.2, 1] }}
                                            className="absolute right-0 top-full mt-2 w-56 max-w-[calc(100vw-2rem)] rounded-xl overflow-hidden shadow-dropdown dropdown-glass"
                                        >
                                            <div className="p-3 divider">
                                                <p className="text-sm font-medium text-n-text">{user?.name}</p>
                                                <p className="text-xs text-n-muted">{getRoleDisplay()}</p>
                                            </div>
                                            <div className="p-1.5">
                                                <Link
                                                    to="/account"
                                                    className="flex items-center gap-2.5 px-3 py-2 rounded-lg text-sm text-n-text-sub hover:bg-n-panel-alt/70 hover:text-n-text transition-colors duration-180"
                                                    onClick={() => setProfileOpen(false)}
                                                >
                                                    <User size={15} />
                                                    {i18t('nav.myAccount')}
                                                </Link>
                                                <Link
                                                    to="/devices"
                                                    className="flex items-center gap-2.5 px-3 py-2 rounded-lg text-sm text-n-text-sub hover:bg-n-panel-alt/70 hover:text-n-text transition-colors duration-180"
                                                    onClick={() => setProfileOpen(false)}
                                                >
                                                    <Monitor size={15} />
                                                    {i18t('nav.devices')}
                                                </Link>
                                                <button
                                                    onClick={handleLogout}
                                                    className="flex items-center gap-2.5 px-3 py-2 rounded-lg text-sm text-n-crit hover:bg-n-crit/10 w-full transition-colors duration-180"
                                                >
                                                    <LogOut size={15} />
                                                    {i18t('nav.logOut')}
                                                </button>
                                            </div>
                                        </motion.div>
                                    )}
                                </AnimatePresence>
                            </div>
                        </div>
                    </div>
                </header>

                {/* Page content */}
                <main className="p-4 lg:p-6 xl:p-8 pb-24 lg:pb-8">
                    <Outlet />
                </main>
            </div>

            {/* ===== PWA: Bottom Navigation (mobile only) ===== */}
            <BottomNav />

            {/* ===== PWA: Update + Install Prompts ===== */}
            <UpdatePrompt />
            <InstallPrompt />

            {/* ===== AI Chat Launcher ===== */}
            <ChatLauncher />

            {/* ===== Feedback Widget ===== */}
            <FeedbackWidget />

            {/* ===== Onboarding Tour (first-time users only) ===== */}
            <OnboardingTour />
            <BottomTabBar />

            {/* ===== Command Palette ===== */}
            <CommandPalette />
        </div>
    );
}
