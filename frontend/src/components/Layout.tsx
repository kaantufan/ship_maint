import { Outlet, NavLink, useNavigate, Link } from 'react-router-dom';
import { AnimatePresence, motion } from 'framer-motion';
import { useAuthStore, getRankDisplayName, isAdmin } from '../store/authStore';
import { useAdminStore } from '../store/adminStore';
import { useNetworkStore } from '../store/networkStore';
import {
    LayoutDashboard,
    Building2,
    ClipboardList,
    ListChecks,
    Users,
    LogOut,
    User,
    Menu,
    X,
    Package,
    Truck,
    Settings,
    BookOpen,
    Anchor,
    ChevronsLeft,
    ChevronsRight,
    ChevronDown,
} from 'lucide-react';
import { useState, useEffect, useRef } from 'react';
import NotificationBell from './NotificationBell';
import ThemeToggle from './ThemeToggle';
import Breadcrumbs from './Breadcrumbs';

const navigation = [
    { name: 'Dashboard', href: '/', icon: LayoutDashboard },
    { name: 'Tesisler', href: '/facilities', icon: Building2 },
    { name: 'İş Emirleri', href: '/work-orders', icon: ListChecks },
    { name: 'Bakım', href: '/maintenance', icon: ClipboardList },
    { name: 'Envanter', href: '/inventory', icon: Package },
    { name: 'Tedarikçiler', href: '/suppliers', icon: Truck },
    { name: 'Kılavuzlar', href: '/manuals', icon: BookOpen },
];

const adminNavigation = [
    { name: 'Personel', href: '/personnel', icon: Users },
    { name: 'Ayarlar', href: '/settings', icon: Settings },
];

export default function Layout() {
    const { user, logout } = useAuthStore();
    const { impersonation, stopImpersonation } = useAdminStore();
    const { initialize } = useNetworkStore();
    const navigate = useNavigate();
    const [sidebarOpen, setSidebarOpen] = useState(false);
    const [collapsed, setCollapsed] = useState(() => {
        return localStorage.getItem('sidebar-collapsed') === 'true';
    });
    const [profileOpen, setProfileOpen] = useState(false);
    const profileRef = useRef<HTMLDivElement>(null);

    useEffect(() => {
        initialize();
    }, []);

    useEffect(() => {
        localStorage.setItem('sidebar-collapsed', String(collapsed));
    }, [collapsed]);

    // Close profile dropdown on outside click
    useEffect(() => {
        const handler = (e: MouseEvent) => {
            if (profileRef.current && !profileRef.current.contains(e.target as Node)) {
                setProfileOpen(false);
            }
        };
        document.addEventListener('mousedown', handler);
        return () => document.removeEventListener('mousedown', handler);
    }, []);

    const handleLogout = () => {
        logout();
        navigate('/login');
    };

    const getRoleDisplay = () => {
        if (!user) return '';
        if (isAdmin(user)) return 'Sistem Yöneticisi';
        return getRankDisplayName(user.rank) || 'Personel';
    };

    const sidebarWidth = collapsed ? 'w-20' : 'w-[280px]';
    const contentMargin = collapsed ? 'lg:ml-20' : 'lg:ml-[280px]';

    return (
        <div className="min-h-screen bg-surface-50 dark:bg-zinc-950">
            {/* ===== IMPERSONATION BANNER ===== */}
            {impersonation.isImpersonating && (
                <div className="fixed top-0 left-0 right-0 z-[60] bg-yellow-500 text-yellow-900 text-center py-1.5 text-sm font-medium">
                    Impersonating: {impersonation.impersonatedCompanyName}
                    <button
                        onClick={() => {
                            stopImpersonation();
                            logout();
                            navigate('/admin');
                        }}
                        className="ml-4 px-2 py-0.5 bg-yellow-700 text-yellow-100 rounded text-xs hover:bg-yellow-800"
                    >
                        Exit Impersonation
                    </button>
                </div>
            )}

            {/* ===== MOBILE BACKDROP ===== */}
            <AnimatePresence>
                {sidebarOpen && (
                    <motion.div
                        initial={{ opacity: 0 }}
                        animate={{ opacity: 1 }}
                        exit={{ opacity: 0 }}
                        transition={{ duration: 0.2 }}
                        className="fixed inset-0 z-40 bg-black/50 backdrop-blur-sm lg:hidden"
                        onClick={() => setSidebarOpen(false)}
                    />
                )}
            </AnimatePresence>

            {/* ===== SIDEBAR ===== */}
            <aside
                className={`
                    fixed top-0 left-0 z-50 h-full bg-sidebar 
                    transition-all duration-300 ease-in-out
                    ${sidebarWidth}
                    ${sidebarOpen ? 'translate-x-0' : '-translate-x-full'}
                    lg:translate-x-0
                    border-r border-zinc-800
                `}
            >
                {/* Logo */}
                <div className={`flex items-center h-16 border-b border-zinc-800 ${collapsed ? 'justify-center px-2' : 'px-5'}`}>
                    {!collapsed && (
                        <div className="flex items-center gap-3 flex-1 min-w-0">
                            <div className="w-9 h-9 rounded-lg bg-primary-700 flex items-center justify-center flex-shrink-0">
                                <Anchor className="w-5 h-5 text-white" />
                            </div>
                            <div className="min-w-0">
                                <span className="text-base font-semibold text-white tracking-tight block">ShipMaint</span>
                                <span className="text-[10px] text-sidebar-text block -mt-0.5 truncate">Bakım Yönetim Sistemi</span>
                            </div>
                        </div>
                    )}
                    {collapsed && (
                        <div className="w-10 h-10 rounded-lg bg-primary-700 flex items-center justify-center">
                            <Anchor className="w-5 h-5 text-white" />
                        </div>
                    )}
                    {/* Mobile close */}
                    <button
                        className="text-white/70 p-1.5 hover:bg-white/10 rounded-lg lg:hidden ml-2"
                        onClick={() => setSidebarOpen(false)}
                    >
                        <X className="w-5 h-5" />
                    </button>
                </div>

                {/* Navigation */}
                <nav className="flex-1 overflow-y-auto sidebar-scroll p-3 space-y-1 mt-1">
                    {/* Main section label */}
                    {!collapsed && (
                        <p className="px-3 pt-1 pb-2 text-[10px] font-semibold text-sidebar-text/50 uppercase tracking-[0.12em]">
                            Ana Menü
                        </p>
                    )}
                    {navigation.map((item) => (
                        <NavLink
                            key={item.name}
                            to={item.href}
                            end={item.href === '/'}
                            className={({ isActive }) => `
                                group flex items-center gap-3 rounded-lg transition-all duration-200 relative
                                ${collapsed ? 'justify-center px-2 py-2.5' : 'px-3 py-2.5'}
                                ${isActive
                                    ? 'bg-zinc-800/80 text-white'
                                    : 'text-sidebar-text hover:bg-zinc-800/50 hover:text-white'}
                            `}
                            onClick={() => setSidebarOpen(false)}
                            title={collapsed ? item.name : undefined}
                        >
                            {({ isActive }) => (
                                <>
                                    {isActive && (
                                        <motion.div
                                            layoutId="sidebar-indicator"
                                            className="absolute left-0 top-1/2 -translate-y-1/2 w-1 h-8 bg-primary-500 rounded-full"
                                            transition={{ type: 'spring', stiffness: 500, damping: 35 }}
                                        />
                                    )}
                                    <item.icon className={`w-[18px] h-[18px] flex-shrink-0 ${isActive ? 'text-primary-400' : ''}`} strokeWidth={1.8} />
                                    {!collapsed && (
                                        <span className="font-medium text-[13px]">{item.name}</span>
                                    )}
                                </>
                            )}
                        </NavLink>
                    ))}

                    {/* Admin section */}
                    {user && isAdmin(user) && (
                        <>
                            {!collapsed && (
                                <p className="px-3 pt-5 pb-2 text-[10px] font-semibold text-sidebar-text/50 uppercase tracking-[0.12em]">
                                    Yönetim
                                </p>
                            )}
                            {collapsed && <div className="pt-3 border-t border-zinc-800 mt-3" />}
                            {adminNavigation.map((item) => (
                                <NavLink
                                    key={item.name}
                                    to={item.href}
                                    className={({ isActive }) => `
                                        group flex items-center gap-3 rounded-lg transition-all duration-200 relative
                                        ${collapsed ? 'justify-center px-2 py-2.5' : 'px-3 py-2.5'}
                                        ${isActive
                                            ? 'bg-zinc-800/80 text-white'
                                            : 'text-sidebar-text hover:bg-zinc-800/50 hover:text-white'}
                                    `}
                                    onClick={() => setSidebarOpen(false)}
                                    title={collapsed ? item.name : undefined}
                                >
                                    {({ isActive }) => (
                                        <>
                                            {isActive && (
                                                <motion.div
                                                    layoutId="sidebar-indicator"
                                                    className="absolute left-0 top-1/2 -translate-y-1/2 w-1 h-8 bg-primary-500 rounded-full"
                                                    transition={{ type: 'spring', stiffness: 500, damping: 35 }}
                                                />
                                            )}
                                            <item.icon className={`w-[18px] h-[18px] flex-shrink-0 ${isActive ? 'text-primary-400' : ''}`} strokeWidth={1.8} />
                                            {!collapsed && (
                                                <span className="font-medium text-[13px]">{item.name}</span>
                                            )}
                                        </>
                                    )}
                                </NavLink>
                            ))}
                        </>
                    )}
                </nav>

                {/* Collapse toggle — desktop only */}
                <div className="hidden lg:block border-t border-zinc-800">
                    <button
                        onClick={() => setCollapsed(!collapsed)}
                        className={`w-full flex items-center gap-3 px-3 py-3 text-sidebar-text hover:text-white hover:bg-zinc-800/50 transition-all duration-200 ${collapsed ? 'justify-center' : ''}`}
                        title={collapsed ? 'Menüyü genişlet' : 'Menüyü daralt'}
                    >
                        {collapsed ? (
                            <ChevronsRight className="w-[18px] h-[18px]" />
                        ) : (
                            <>
                                <ChevronsLeft className="w-[18px] h-[18px]" />
                                <span className="text-[13px] font-medium">Menüyü Daralt</span>
                            </>
                        )}
                    </button>
                </div>

                {/* User section */}
                <div className={`border-t border-zinc-800 ${collapsed ? 'p-2' : 'p-3'}`}>
                    <Link
                        to="/account"
                        className={`flex items-center gap-3 rounded-lg hover:bg-zinc-800/50 transition-all duration-200 ${collapsed ? 'justify-center p-2' : 'px-3 py-2.5'}`}
                        onClick={() => setSidebarOpen(false)}
                        title={collapsed ? user?.name : undefined}
                    >
                        <div className="w-8 h-8 rounded-lg bg-primary-700 flex items-center justify-center flex-shrink-0 text-white text-xs font-bold">
                            {user?.name?.charAt(0)?.toUpperCase() || 'U'}
                        </div>
                        {!collapsed && (
                            <div className="flex-1 min-w-0">
                                <p className="text-sm font-medium text-white truncate">{user?.name}</p>
                                <p className="text-[11px] text-sidebar-text truncate">{getRoleDisplay()}</p>
                            </div>
                        )}
                    </Link>
                    <button
                        onClick={handleLogout}
                        className={`flex items-center gap-3 w-full mt-1 text-sidebar-text hover:bg-red-500/10 hover:text-red-400 rounded-lg transition-all duration-200 ${collapsed ? 'justify-center p-2' : 'px-3 py-2.5'}`}
                        title={collapsed ? 'Çıkış' : undefined}
                    >
                        <LogOut className="w-[18px] h-[18px]" />
                        {!collapsed && <span className="font-medium text-[13px]">Çıkış Yap</span>}
                    </button>
                </div>
            </aside>

            {/* ===== MAIN CONTENT ===== */}
            <div className={`transition-all duration-300 ${contentMargin}`}>
                {/* Top header */}
                <header className="sticky top-0 z-30 h-16 glass">
                    <div className="h-full flex items-center px-4 lg:px-6 gap-4">
                        {/* Mobile menu button */}
                        <button
                            className="p-2 -ml-1 text-stone-500 hover:text-stone-800 dark:hover:text-stone-200 hover:bg-stone-100 dark:hover:bg-zinc-700/50 rounded-lg lg:hidden"
                            onClick={() => setSidebarOpen(true)}
                        >
                            <Menu className="w-5 h-5" />
                        </button>

                        {/* Breadcrumbs */}
                        <div className="hidden sm:block">
                            <Breadcrumbs />
                        </div>

                        <div className="flex-1" />

                        {/* Right section */}
                        <div className="flex items-center gap-2">
                            <ThemeToggle collapsed />
                            <NotificationBell />

                            {/* Profile dropdown */}
                            <div className="relative hidden sm:block" ref={profileRef}>
                                <button
                                    onClick={() => setProfileOpen(!profileOpen)}
                                    className="flex items-center gap-2.5 pl-3 pr-2 py-1.5 rounded-lg hover:bg-stone-100 dark:hover:bg-zinc-800 transition-all duration-200"
                                >
                                    <div className="w-7 h-7 rounded-lg bg-primary-700 flex items-center justify-center text-white text-xs font-bold">
                                        {user?.name?.charAt(0)?.toUpperCase() || 'U'}
                                    </div>
                                    <div className="text-left hidden md:block">
                                        <p className="text-sm font-medium text-stone-900 dark:text-white leading-none">{user?.name}</p>
                                        <p className="text-[11px] text-stone-500 dark:text-stone-400 leading-none mt-0.5">{user?.companyName}</p>
                                    </div>
                                    <ChevronDown size={14} className={`text-stone-400 transition-transform duration-200 ${profileOpen ? 'rotate-180' : ''}`} />
                                </button>

                                <AnimatePresence>
                                    {profileOpen && (
                                        <motion.div
                                            initial={{ opacity: 0, y: 4, scale: 0.97 }}
                                            animate={{ opacity: 1, y: 0, scale: 1 }}
                                            exit={{ opacity: 0, y: 4, scale: 0.97 }}
                                            transition={{ duration: 0.15 }}
                                            className="absolute right-0 top-full mt-2 w-56 bg-white dark:bg-zinc-800 rounded-lg shadow-dropdown border border-stone-200 dark:border-zinc-700 overflow-hidden"
                                        >
                                            <div className="p-3 border-b border-stone-100 dark:border-zinc-700">
                                                <p className="text-sm font-medium text-stone-900 dark:text-white">{user?.name}</p>
                                                <p className="text-xs text-stone-500 dark:text-stone-400">{getRoleDisplay()}</p>
                                            </div>
                                            <div className="p-1.5">
                                                <Link
                                                    to="/account"
                                                    className="flex items-center gap-2.5 px-3 py-2 rounded-md text-sm text-stone-700 dark:text-stone-300 hover:bg-stone-50 dark:hover:bg-zinc-700/50"
                                                    onClick={() => setProfileOpen(false)}
                                                >
                                                    <User size={15} />
                                                    Hesabım
                                                </Link>
                                                <button
                                                    onClick={handleLogout}
                                                    className="flex items-center gap-2.5 px-3 py-2 rounded-md text-sm text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-500/10 w-full"
                                                >
                                                    <LogOut size={15} />
                                                    Çıkış Yap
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
                <main className="p-4 lg:p-6 xl:p-8">
                    <Outlet />
                </main>
            </div>
        </div>
    );
}
