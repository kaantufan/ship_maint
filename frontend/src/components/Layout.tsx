import { Outlet, NavLink, useNavigate, Link } from 'react-router-dom';
import { AnimatePresence, motion } from 'framer-motion';
import { useAuthStore, getRankDisplayName, isAdmin, isRoleAtLeast } from '../store/authStore';
import { useTerminology } from '../hooks/useTerminology';
import { useTranslation } from 'react-i18next';
import { useAdminStore } from '../store/adminStore';
import { useFacilityStore } from '../store/facilityStore';
import {
    SignOut as LogOut,
    User,
    List as Menu,
    X,
    CaretDoubleLeft as ChevronsLeft,
    CaretDoubleRight as ChevronsRight,
    CaretDown as ChevronDown,
    Shield,
    MagnifyingGlass,
    CreditCard,
} from '@phosphor-icons/react';
import { useState, useEffect, useRef } from 'react';
import { useQuery } from '@tanstack/react-query';
import toast from 'react-hot-toast';
import { authAPI } from '../services/api';
import { queryKeys } from '../services/queryKeys';
import { parseScanCode, resolveScanPath } from '../lib/scanResolver';
import NotificationBell from './NotificationBell';
import ThemeToggle from './ThemeToggle';
import Breadcrumbs from './Breadcrumbs';
import TrialBanner from './TrialBanner';
import BottomNav from './BottomNav';
import OfflineBanner from './OfflineBanner';
import SyncIndicator, { useSyncStatus } from './SyncIndicator';
import UpdatePrompt from './UpdatePrompt';
import InstallPrompt from './InstallPrompt';
import CommandPalette from './CommandPalette';
import { requestPersistentStorage } from '../utils/pwa';
import { useBranding } from '../hooks/useBranding';
import NerythLogo from './NerythLogo';
import FeedbackWidget from './FeedbackWidget';
import FacilitySwitcher from './FacilitySwitcher';
import ChatLauncher from './chat/ChatLauncher';
import AssistantDock from './AssistantDock';
import { runtimeFeatures } from '../config/runtimeFeatures';
import ShortcutHelpModal from './ShortcutHelpModal';
import OnboardingTour from './onboarding/OnboardingTour';
import HelpButton from './onboarding/HelpButton';
import QRScanButton from "./QRScanButton";
import { getSidebarItemsForSector, type SidebarItemDef } from "../config/sidebarRegistry";
import { useCapabilities } from '../hooks/useCapabilities';
import { seat, instant, menuMotion, useReducedMotion } from '../lib/motion';

const DESKTOP_MEDIA_QUERY = '(min-width: 768px)';
const IS_MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/i.test(navigator.platform);

/* ── Navigation sections ── */
export default function Layout() {
    const { user, logout, updateUser } = useAuthStore();
    const t = useTerminology();
    const { t: i18t } = useTranslation();
    const { impersonation, stopImpersonation } = useAdminStore();
    const { branding } = useBranding();
    const navigate = useNavigate();
    const currentFacility = useFacilityStore((s) => s.currentFacility);
    const capabilitySnapshot = useCapabilities();
    const reduceMotion = useReducedMotion();
    const sync = useSyncStatus();

    // V7.1 — Sidebar registry-driven (config/sidebarRegistry.ts)
    // Sektör görünürlüğü ve sıralaması registry'den gelir.
    const sector = currentFacility?.sector;
    const resolveLabel = (it: SidebarItemDef): string => {
        if (it.labelSource.type === 'term') {
            return (t as any)[it.labelSource.key] ?? it.labelSource.key;
        }
        return i18t(it.labelSource.key) || it.labelSource.fallback;
    };
    const itemsToNav = (items: SidebarItemDef[]): NavItemType[] => items.map((it) => ({
        name: resolveLabel(it),
        href: it.href,
        icon: it.icon,
        dataTour: it.dataTour,
    }));
    const modules = {
        slaEnabled: currentFacility?.slaEnabled === true,
        facilityId: capabilitySnapshot.facilityId,
        // The capability hook returns an all-false map while the actor/facility
        // snapshot is loading or errored. Passing it unconditionally keeps the
        // navigation fail-closed; no role-based fallback is used in the shell.
        capabilities: capabilitySnapshot.capabilities,
    };
    const operationsNav: NavItemType[] = itemsToNav(getSidebarItemsForSector(sector, 'OPERATIONS', user, modules));
    const assetsNav: NavItemType[] = itemsToNav(getSidebarItemsForSector(sector, 'ASSETS', user, modules));
    const referenceNav: NavItemType[] = itemsToNav(getSidebarItemsForSector(sector, 'REFERENCE', user, modules));
    const insightsNav: NavItemType[] = itemsToNav(getSidebarItemsForSector(sector, 'INSIGHTS', user, modules));
    const managementNav: NavItemType[] = itemsToNav(getSidebarItemsForSector(sector, 'MANAGEMENT', user, modules));
    const canViewSubscription = isRoleAtLeast(user, 'ADMIN');
    const subscriptionNav: NavItemType = {
        name: i18t('nav.subscription'),
        href: '/settings/subscription',
        icon: CreditCard,
    };

    const [sidebarOpen, setSidebarOpen] = useState(false);
    const [isDesktop, setIsDesktop] = useState(() => {
        if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return true;
        return window.matchMedia(DESKTOP_MEDIA_QUERY).matches;
    });
    const [collapsed, setCollapsed] = useState(() => {
        return localStorage.getItem('sidebar-collapsed') === 'true';
    });
    const [profileOpen, setProfileOpen] = useState(false);
    const profileRef = useRef<HTMLDivElement>(null);
    const sidebarRef = useRef<HTMLElement>(null);
    const sidebarTriggerRef = useRef<HTMLButtonElement>(null);
    const sidebarCloseRef = useRef<HTMLButtonElement>(null);
    const wasSidebarOpenRef = useRef(false);

    const { data: meData } = useQuery({
        queryKey: queryKeys.auth.me(),
        queryFn: authAPI.me,
        staleTime: 5 * 60 * 1000,
    });
    useEffect(() => {
        const current = meData?.data;
        if (!current) return;
        updateUser({
            ...current,
            companyName: current.company?.name,
            terminology: current.company?.terminology,
        });
    }, [meData, updateUser]);
    const companyInfo = meData?.data?.company;

    useEffect(() => {
        requestPersistentStorage();
    }, []);

    useEffect(() => {
        localStorage.setItem('sidebar-collapsed', String(collapsed));
    }, [collapsed]);

    useEffect(() => {
        if (typeof window.matchMedia !== 'function') return;

        const mediaQuery = window.matchMedia(DESKTOP_MEDIA_QUERY);
        const handleViewportChange = (event: MediaQueryListEvent | MediaQueryList) => {
            setIsDesktop(event.matches);
            if (event.matches) setSidebarOpen(false);
        };

        handleViewportChange(mediaQuery);
        mediaQuery.addEventListener('change', handleViewportChange);
        return () => mediaQuery.removeEventListener('change', handleViewportChange);
    }, []);

    useEffect(() => {
        const sidebar = sidebarRef.current;
        if (!sidebar) return;

        // CSS moves the closed mobile drawer off-canvas, but it remains in the
        // accessibility tree unless it is explicitly made non-interactive.
        sidebar.toggleAttribute('inert', !isDesktop && !sidebarOpen);
    }, [isDesktop, sidebarOpen]);

    useEffect(() => {
        if (isDesktop) {
            wasSidebarOpenRef.current = false;
            return;
        }

        if (sidebarOpen) {
            sidebarCloseRef.current?.focus({ preventScroll: true });
        } else if (wasSidebarOpenRef.current) {
            sidebarTriggerRef.current?.focus({ preventScroll: true });
        }

        wasSidebarOpenRef.current = sidebarOpen;
    }, [isDesktop, sidebarOpen]);

    useEffect(() => {
        if (isDesktop || !sidebarOpen) return;

        const handleEscape = (event: KeyboardEvent) => {
            if (event.key !== 'Escape') return;
            event.preventDefault();
            setSidebarOpen(false);
        };

        document.addEventListener('keydown', handleEscape);
        return () => document.removeEventListener('keydown', handleEscape);
    }, [isDesktop, sidebarOpen]);

    useEffect(() => {
        const handler = (e: MouseEvent) => {
            if (profileRef.current && !profileRef.current.contains(e.target as Node)) {
                setProfileOpen(false);
            }
        };
        document.addEventListener('mousedown', handler);
        return () => document.removeEventListener('mousedown', handler);
    }, []);

    // A11Y-08: Escape closes the profile menu and returns focus to its trigger.
    useEffect(() => {
        if (!profileOpen) return undefined;
        const onKeyDown = (e: KeyboardEvent) => {
            if (e.key !== 'Escape') return;
            setProfileOpen(false);
            profileRef.current?.querySelector<HTMLButtonElement>('button[aria-haspopup]')?.focus();
        };
        document.addEventListener('keydown', onKeyDown);
        return () => document.removeEventListener('keydown', onKeyDown);
    }, [profileOpen]);

    const handleLogout = async () => {
        // BUG-5 fix: Call backend logout BEFORE clearing local state so the
        // server can revoke the refresh token AND mark the access token as
        // revoked. Without this, a leaked access token stays valid for up to
        // 15 minutes after the user clicks "Log Out".
        try {
            await authAPI.logout();
        } catch {
            // Durable revocation is a server-side security decision. Preserve
            // the local session if the server cannot confirm it so the UI never
            // claims that a still-valid remote session ended.
            toast.error(i18t('auth.logoutUnconfirmed'));
            return;
        }
        logout();
        // Belt-and-suspenders: nuke persisted Zustand slice so a stale
        // `{ user, isAuthenticated: true }` cannot survive in localStorage.
        try {
            localStorage.removeItem('auth-storage');
        } catch {
            // Private browsing can make localStorage unavailable.
        }
        navigate('/login');
    };

    const handleQrScan = async (code: string) => {
        const parsed = parseScanCode(code);
        if (!parsed) {
            toast.error(i18t('scan.invalid'));
            return;
        }
        try {
            navigate(await resolveScanPath(parsed.entityType, parsed.entityId));
        } catch {
            toast.error(i18t('scan.notFound'));
        }
    };

    const getRoleDisplay = () => {
        if (!user) return '';
        if (isAdmin(user)) return t.systemAdmin;
        return getRankDisplayName(user.rank) || t.personnel;
    };

    const sidebarWidth = collapsed ? 'w-[76px]' : 'w-[248px]';
    const contentMargin = collapsed ? 'md:ml-[76px]' : 'md:ml-[248px]';

    /* ── Sidebar nav item renderer — neutral row, accent icon when active ── */
    interface NavItemType { name: string; href: string; icon: any; dataTour?: string }
    // Called as a function (not mounted as a component) so the shared active fill survives re-renders.
    // The icon lane is the same width folded or open (!ps-[20px] centres the icon in the 76px rail);
    // the label fades instead of unmounting, so the destination keeps its name.
    const renderNavItem = (item: NavItemType) => (
        <NavLink
            key={item.href}
            to={item.href}
            // '/settings' must not stay active on '/settings/subscription' (its own row): two shared fills would fight.
            end={item.href === '/' || item.href === '/settings'}
            data-tour={item.dataTour}
            className={({ isActive }) => `nav-item !ps-[20px] ${isActive ? 'is-active' : ''}`}
            onClick={() => setSidebarOpen(false)}
            title={collapsed ? item.name : undefined}
        >
            {({ isActive }) => (
                <>
                    {isActive && (
                        <motion.span
                            layoutId="nav-fill"
                            transition={reduceMotion ? instant : seat}
                            className="nav-fill"
                            aria-hidden="true"
                        />
                    )}
                    <item.icon
                        className="w-[18px] h-[18px] flex-shrink-0"
                        weight="regular"
                    />
                    <span className="nav-label truncate" data-folded={collapsed || undefined}>{item.name}</span>
                </>
            )}
        </NavLink>
    );

    /* ── Section label ── */
    const SectionLabel = ({ label }: { label: string }) => {
        if (collapsed) return <div className="mt-3 border-t border-n-hairline pt-3" />;
        return <p className="nav-section px-3 pt-4 pb-1.5">{label}</p>;
    };

    return (
        <div className="min-h-[100dvh] overflow-x-hidden relative">
            <a
                href="#main-content"
                className="sr-only focus:not-sr-only focus:fixed focus:start-4 focus:top-4 focus:z-[100] focus:rounded-control focus:bg-n-accent focus:px-4 focus:py-3 focus:text-[rgb(var(--n-on-accent))]"
            >
                {i18t('common.skipToContent')}
            </a>
            {/* Solid theme background — no video/animation */}
            <div className="fixed inset-0 z-[-1] bg-n-bg pointer-events-none transition-colors duration-500" />

            {/* ===== PWA: Offline banner ===== */}
            <OfflineBanner />

            {/* ===== Impersonation banner ===== */}
            {impersonation.isImpersonating && (
                <div className="fixed top-0 left-0 right-0 z-[60] bg-n-accent text-[rgb(var(--n-on-accent))] text-center py-2 text-sm font-medium">
                    {i18t('layout.impersonating', { name: impersonation.impersonatedCompanyName })}
                    <button
                        onClick={() => { stopImpersonation(); logout(); navigate('/admin'); }}
                        className="ml-4 px-2.5 py-0.5 bg-white/20 text-white rounded-lg text-xs hover:bg-white/30 transition-colors"
                    >
                        {i18t('auth.exitImpersonation')}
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
                        className="fixed inset-0 z-40 bg-[rgb(var(--n-scrim)/0.46)] md:hidden"
                        onClick={() => setSidebarOpen(false)}
                        aria-hidden="true"
                    />
                )}
            </AnimatePresence>

            {/* ===== SIDEBAR — Deep Navy + Steel-blue Wave ===== */}
            <aside
                ref={sidebarRef}
                id="primary-navigation-drawer"
                aria-hidden={isDesktop ? undefined : !sidebarOpen}
                className={`
                    rail fixed top-0 left-0 z-50 h-full flex flex-col
                    transition-[width,transform] duration-280 ease-cinematic
                    sidebar-border-r overflow-hidden
                    ${collapsed ? 'sidebar-collapsed' : 'sidebar-expanded'}
                    ${sidebarWidth}
                    ${sidebarOpen ? 'translate-x-0' : '-translate-x-full'}
                    md:translate-x-0
                `}
            >
                {/* Wave layer removed for video background */}
                {/* Logo */}
                <div
                    className={`relative z-10 flex items-center h-16 flex-shrink-0 border-b border-n-hairline ${collapsed ? 'justify-center px-2' : 'px-5'}`}
                >
                    {!collapsed ? (
                        <div className="flex items-center gap-3 flex-1 min-w-0">
                            <div className="w-8 h-8 rounded-control flex items-center justify-center flex-shrink-0 text-[rgb(var(--n-on-accent))]"
                                style={{ background: 'rgb(var(--n-accent))' }}>
                                {branding.logoUrl ? (
                                    <img src={branding.logoUrl} alt={branding.appTitle} className="w-5 h-5 object-contain" />
                                ) : (
                                    <NerythLogo size={20} />
                                )}
                            </div>
                            <div className="min-w-0">
                                <span className="font-display text-[17px] leading-none font-semibold text-n-text uppercase tracking-[0.16em] block truncate">{branding.appTitle}</span>
                                {/* Wraps onto a second line (never a half sentence); the folded rail shows only the mark. */}
                                <span className="mt-1 block text-xs leading-4 text-n-muted line-clamp-2 break-words">{t.maintenanceSystem}</span>
                            </div>
                        </div>
                    ) : (
                        <div className="w-9 h-9 rounded-control flex items-center justify-center text-[rgb(var(--n-on-accent))]"
                            style={{ background: 'rgb(var(--n-accent))' }}>
                            {branding.logoUrl ? (
                                <img src={branding.logoUrl} alt={branding.appTitle} className="w-5 h-5 object-contain" />
                            ) : (
                                <NerythLogo size={20} />
                            )}
                        </div>
                    )}
                    <button
                        ref={sidebarCloseRef}
                        className="min-h-11 min-w-11 flex items-center justify-center text-n-muted p-1.5 rounded-control md:hidden ml-2 hover:text-n-text hover:bg-n-hover transition-colors"
                        onClick={() => setSidebarOpen(false)}
                        aria-label={i18t('common.close')}
                    >
                        <X className="w-5 h-5" />
                    </button>
                </div>

                {/* Navigation */}
                <nav aria-label={i18t('nav.primary')} className="relative z-10 flex-1 min-h-0 overflow-y-auto sidebar-scroll sidebar-scroll-fade p-2 pb-7 space-y-1 mt-1">
                    {/* Operations */}
                    {!collapsed && (
                        <p className="nav-section px-3 pt-1 pb-1.5">{t.mainMenu}</p>
                    )}
                    {operationsNav.map(renderNavItem)}

                    {/* Assets */}
                    <SectionLabel label={i18t('nav.assets')} />
                    {assetsNav.map(renderNavItem)}

                    {/* Reference */}
                    <SectionLabel label={i18t('nav.reference')} />
                    {referenceNav.map(renderNavItem)}

                    <SectionLabel label={i18t('nav.insights')} />
                    {insightsNav.map(renderNavItem)}

                    {/* Management — projected from the same capability registry as every other surface. */}
                    {(managementNav.length > 0 || canViewSubscription) && (
                        <>
                            <SectionLabel label={t.management} />
                            {managementNav.map(renderNavItem)}
                            {canViewSubscription && renderNavItem(subscriptionNav)}
                        </>
                    )}
                </nav>

                {/* Collapse toggle — desktop only */}
                <div className="relative z-10 hidden md:block flex-shrink-0 border-t border-n-hairline">
                        <button
                            onClick={() => setCollapsed(!collapsed)}
                            className={`min-h-11 w-full flex items-center gap-3 px-3 py-3 text-n-muted hover:text-n-text transition-all duration-200 hover:bg-n-hover ${collapsed ? 'justify-center' : ''}`}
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

                {/* User section — logout sits in the same row to keep the footer short */}
                <div className={`relative z-10 flex-shrink-0 p-2 flex border-t border-n-hairline ${collapsed ? 'flex-col items-center' : 'items-center gap-1'}`}>
                    <Link
                        to="/account"
                        className={`flex min-w-0 items-center gap-3 rounded-control hover:bg-n-hover transition-all duration-200 ${collapsed ? 'justify-center p-2' : 'flex-1 px-3 py-2'}`}
                        onClick={() => setSidebarOpen(false)}
                        title={collapsed ? user?.name : undefined}
                    >
                        <div className="w-8 h-8 rounded-control flex items-center justify-center flex-shrink-0 text-[rgb(var(--n-on-accent))] text-xs font-bold"
                            style={{ background: 'rgb(var(--n-accent))' }}>
                            {user?.name?.charAt(0)?.toUpperCase() || 'U'}
                        </div>
                        {!collapsed && (
                            <div className="flex-1 min-w-0">
                                <p className="text-sm font-medium text-n-text truncate">{user?.name}</p>
                                <p className="text-xs text-n-muted truncate">{getRoleDisplay()}</p>
                            </div>
                        )}
                    </Link>
                    <button
                        onClick={handleLogout}
                        className="min-h-11 min-w-11 flex flex-shrink-0 items-center justify-center text-n-muted hover:bg-n-crit/10 hover:text-n-crit rounded-control transition-all duration-200"
                        title={i18t('nav.logOut')}
                        aria-label={i18t('nav.logOut')}
                    >
                        <LogOut className="w-[18px] h-[18px]" />
                    </button>
                </div>
            </aside>

            {/* ===== MAIN CONTENT ===== */}
            <div className={`transition-all duration-280 ${contentMargin}`}>
                {/* Trial banner */}
                <TrialBanner
                    trialEndsAt={companyInfo?.trialEndsAt}
                    plan={companyInfo?.plan}
                    status={companyInfo?.status}
                />

                {/* ── Top header bar — Glass (theme-aware) ── */}
                <header className="sticky top-0 z-30 h-16 header-glass">
                    <div className="h-full flex items-center px-4 md:px-3 lg:px-6 gap-2 md:gap-1 lg:gap-4">
                        {/* Mobile menu */}
                        <button
                            ref={sidebarTriggerRef}
                            className="min-h-11 min-w-11 flex items-center justify-center p-2 -ml-1 text-n-muted hover:text-n-text hover:bg-n-hover rounded-control md:hidden transition-all duration-200"
                            onClick={() => setSidebarOpen(true)}
                            aria-label={i18t('nav.operations')}
                            aria-controls="primary-navigation-drawer"
                            aria-expanded={sidebarOpen}
                        >
                            <Menu className="w-5 h-5" />
                        </button>

                        {/* Breadcrumbs */}
                        {/* Never squeezed: it is whole or absent. From 1440 px up; while the sync words show (offline, syncing, not saved)
                            only from 1536 px, where the bar has the room for both. */}
                        <div className={`hidden flex-shrink-0 whitespace-nowrap min-[1440px]:block${sync.active ? ' max-[1535px]:hidden' : ''}`}>
                            <Breadcrumbs />
                        </div>

                        {/* Facility Switcher */}
                        {/* min-w-0: when the bar is tight the facility name gives way (ellipsis) before anything overflows. */}
                        <div className="hidden min-w-0 md:block">
                            <FacilitySwitcher />
                        </div>
                        {/* Phones: compact current-facility chip that opens the facility picker page */}
                        {currentFacility && (
                            <Link
                                to="/my-facilities"
                                className="md:hidden flex min-h-11 min-w-0 max-w-[9rem] items-center rounded-control px-2 text-xs font-medium text-n-text-sub hover:bg-n-hover"
                                title={currentFacility.name}
                            >
                                <span className="truncate">{currentFacility.name}</span>
                            </Link>
                        )}

                        {/* Search: the command palette, as a wide field (Ctrl/Cmd K) */}
                        <button
                            type="button"
                            onClick={() => {
                                // Dispatch custom event to open command palette
                                const event = new KeyboardEvent('keydown', {
                                    ctrlKey: true,
                                    key: 'k',
                                });
                                window.dispatchEvent(event);
                            }}
                            className="searchbar hidden md:flex"
                            title={i18t('layout.commandPaletteTitle')}
                            aria-label={i18t('commandPalette.placeholder')}
                        >
                            <MagnifyingGlass className="h-[18px] w-[18px] flex-shrink-0" aria-hidden="true" />
                            {/* Below 1280 px only the icon button shows (44 px target); field text and key hint need the room. */}
                            <span className="hidden min-w-0 flex-1 truncate text-start text-sm xl:block">{i18t('commandPalette.placeholder')}</span>
                            <kbd className="kbd">{IS_MAC ? '\u2318K' : 'Ctrl K'}</kbd>
                        </button>

                        <div className="flex-1" />

                        {/* Right section */}
                        <div className="flex flex-shrink-0 items-center gap-1 lg:gap-2">
                            {/* Only phones and 1280 px+ have room for the tour button; on a phone it steps aside while
                                the sync words (offline, syncing, not saved) need the room. */}
                            <div className={`${sync.active ? 'max-md:hidden ' : ''}md:hidden xl:block`}>
                                <HelpButton variant="header" />
                            </div>

                            <SyncIndicator />

                            <ThemeToggle collapsed />

                            <QRScanButton onScan={handleQrScan} />
                            <NotificationBell />

                            {/* Profile dropdown — Glass */}
                            <div className="relative hidden sm:block" ref={profileRef}>
                                <button
                                    type="button"
                                    onClick={() => setProfileOpen(!profileOpen)}
                                    aria-haspopup="true"
                                    aria-expanded={profileOpen}
                                    aria-label={user?.name ? `${i18t('nav.myAccount')}: ${user.name}` : i18t('nav.myAccount')}
                                    className={`min-h-11 flex items-center gap-2.5 pl-3 pr-2 py-1.5 max-lg:min-w-11 max-lg:gap-0 max-lg:px-2 rounded-control transition-all duration-200 hover:bg-n-hover ${profileOpen ? 'bg-n-control' : ''}`}
                                >
                                    <div className="w-7 h-7 rounded-control flex items-center justify-center text-[rgb(var(--n-on-accent))] text-xs font-bold flex-shrink-0"
                                        style={{ background: 'rgb(var(--n-accent))' }}>
                                        {user?.name?.charAt(0)?.toUpperCase() || 'U'}
                                    </div>
                                    <ChevronDown size={14} className={`text-n-muted max-lg:hidden transition-transform duration-200 ${profileOpen ? 'rotate-180' : ''}`} />
                                </button>

                                <AnimatePresence>
                                    {profileOpen && (
                                        <motion.div
                                            {...menuMotion(reduceMotion, 'top right')}
                                            className="absolute right-0 top-full mt-2 w-56 max-w-[calc(100vw-2rem)] rounded-container overflow-hidden dropdown-glass"
                                        >
                                            <div className="border-b border-n-hairline p-3">
                                                <p className="text-sm font-medium text-n-text">{user?.name}</p>
                                                <p className="text-xs text-n-muted">{getRoleDisplay()}</p>
                                            </div>
                                            <div className="p-1.5">
                                                <Link
                                                    to="/account"
                                                    className="flex items-center gap-2.5 px-3 py-2 rounded-control text-sm text-n-text-sub hover:bg-n-hover hover:text-n-text transition-colors duration-180"
                                                    onClick={() => setProfileOpen(false)}
                                                >
                                                    <User size={15} />
                                                    {i18t('nav.myAccount')}
                                                </Link>
                                                <Link
                                                    to="/devices"
                                                    className="flex items-center gap-2.5 px-3 py-2 rounded-control text-sm text-n-text-sub hover:bg-n-hover hover:text-n-text transition-colors duration-180"
                                                    onClick={() => setProfileOpen(false)}
                                                >
                                                    <Shield size={15} />
                                                    {i18t('nav.devices')}
                                                </Link>
                                                <button
                                                    onClick={handleLogout}
                                                    className="flex items-center gap-2.5 px-3 py-2 rounded-control text-sm text-n-crit hover:bg-n-crit/10 w-full transition-colors duration-180"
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
                <main id="main-content" tabIndex={-1} className="bg-n-bg p-4 lg:p-6 xl:p-8 pb-24">
                    <Outlet />
                </main>
            </div>

            {/* ===== PWA: Bottom Navigation (mobile only) ===== */}
            <BottomNav capabilities={modules.capabilities} />

            {/* ===== PWA: Update + Install Prompts ===== */}
            <UpdatePrompt />
            <InstallPrompt />

            {/* ===== Assistant Dock (v7.4 A9: single FAB → AI chat / feedback) ===== */}
            {runtimeFeatures.ai ? (
                <>
                    <ChatLauncher hideTrigger />
                    <FeedbackWidget hideTrigger />
                    <AssistantDock />
                </>
            ) : (
                <FeedbackWidget />
            )}

            {/* ===== Onboarding Tour (first-time users only) ===== */}
            <OnboardingTour />

            {/* ===== Command Palette ===== */}
            <CommandPalette capabilities={modules.capabilities} />
            <ShortcutHelpModal />
        </div>
    );
}
