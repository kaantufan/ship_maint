import { Outlet, NavLink, useNavigate, Link } from 'react-router-dom';
import { AnimatePresence, motion } from 'framer-motion';
import { useAuthStore, getRankDisplayName, isAdmin } from '../store/authStore';
import { useNetworkStore } from '../store/networkStore';
import {
    LayoutDashboard,
    Ship,
    ClipboardList,
    Users,
    LogOut,
    User,
    Menu,
    X,
    Cloud,
    CloudOff,
    Loader2,
    Anchor
} from 'lucide-react';
import { useState, useEffect } from 'react';

const navigation = [
    { name: 'Dashboard', href: '/', icon: LayoutDashboard },
    { name: 'Vessels', href: '/vessels', icon: Ship },
    { name: 'Maintenance', href: '/maintenance', icon: ClipboardList },
];

const adminNavigation = [
    { name: 'Personnel', href: '/personnel', icon: Users },
];

const sidebarVariants = {
    closed: { x: '-100%', transition: { type: 'spring' as const, stiffness: 400, damping: 40 } },
    open: { x: 0, transition: { type: 'spring' as const, stiffness: 400, damping: 40 } },
};

const backdropVariants = {
    closed: { opacity: 0 },
    open: { opacity: 1 },
};

export default function Layout() {
    const { user, logout } = useAuthStore();
    const { isOnline, isElectron, syncState, pendingSyncCount, triggerSync, initialize } = useNetworkStore();
    const navigate = useNavigate();
    const [sidebarOpen, setSidebarOpen] = useState(false);

    useEffect(() => {
        initialize();
    }, []);

    const handleLogout = () => {
        logout();
        navigate('/login');
    };

    const getRoleDisplay = () => {
        if (!user) return '';
        if (isAdmin(user)) return 'System Admin';
        return getRankDisplayName(user.rank) || 'Personnel';
    };

    return (
        <div className="min-h-screen bg-gray-50/50 dark:bg-gray-900">
            {/* Sidebar backdrop */}
            <AnimatePresence>
                {sidebarOpen && (
                    <motion.div
                        variants={backdropVariants}
                        initial="closed"
                        animate="open"
                        exit="closed"
                        transition={{ duration: 0.2 }}
                        className="fixed inset-0 z-40 bg-black/40 backdrop-blur-sm"
                        onClick={() => setSidebarOpen(false)}
                    />
                )}
            </AnimatePresence>

            {/* Sidebar */}
            <AnimatePresence>
                {sidebarOpen && (
                    <motion.aside
                        variants={sidebarVariants}
                        initial="closed"
                        animate="open"
                        exit="closed"
                        className="fixed top-0 left-0 z-50 h-full w-72 bg-gradient-to-b from-maritime-900 via-maritime-900 to-maritime-950 shadow-2xl"
                    >
                        {/* Logo */}
                        <div className="flex items-center justify-between h-16 px-5 border-b border-white/10">
                            <div className="flex items-center gap-3">
                                <div className="w-9 h-9 rounded-xl bg-white/10 flex items-center justify-center">
                                    <Anchor className="w-5 h-5 text-maritime-300" />
                                </div>
                                <div>
                                    <span className="text-base font-bold text-white tracking-tight">ShipMaint</span>
                                    <span className="text-[10px] text-maritime-400 block -mt-0.5">Management System</span>
                                </div>
                            </div>
                            <button
                                className="text-white/70 p-1.5 hover:bg-white/10 rounded-lg transition-all duration-200"
                                onClick={() => setSidebarOpen(false)}
                            >
                                <X className="w-5 h-5" />
                            </button>
                        </div>

                        {/* Navigation */}
                        <nav className="p-3 space-y-1 mt-2">
                            {navigation.map((item) => (
                                <NavLink
                                    key={item.name}
                                    to={item.href}
                                    end={item.href === '/'}
                                    className={({ isActive }) => `
                                        flex items-center gap-3 px-4 py-2.5 rounded-xl transition-all duration-200
                                        ${isActive
                                            ? 'bg-white/15 text-white shadow-sm'
                                            : 'text-maritime-300 hover:bg-white/8 hover:text-white'}
                                    `}
                                    onClick={() => setSidebarOpen(false)}
                                >
                                    <item.icon className="w-[18px] h-[18px]" />
                                    <span className="font-medium text-sm">{item.name}</span>
                                </NavLink>
                            ))}

                            {user && isAdmin(user) && (
                                <>
                                    <div className="pt-5 pb-2 px-4">
                                        <p className="text-[10px] font-semibold text-maritime-500 uppercase tracking-[0.1em]">Administration</p>
                                    </div>
                                    {adminNavigation.map((item) => (
                                        <NavLink
                                            key={item.name}
                                            to={item.href}
                                            className={({ isActive }) => `
                                                flex items-center gap-3 px-4 py-2.5 rounded-xl transition-all duration-200
                                                ${isActive
                                                    ? 'bg-white/15 text-white shadow-sm'
                                                    : 'text-maritime-300 hover:bg-white/8 hover:text-white'}
                                            `}
                                            onClick={() => setSidebarOpen(false)}
                                        >
                                            <item.icon className="w-[18px] h-[18px]" />
                                            <span className="font-medium text-sm">{item.name}</span>
                                        </NavLink>
                                    ))}
                                </>
                            )}
                        </nav>

                        {/* User section */}
                        <div className="absolute bottom-0 left-0 right-0 p-4 border-t border-white/10 bg-maritime-950/50">
                            <Link
                                to="/account"
                                className="flex items-center gap-3 px-3 py-2.5 rounded-xl hover:bg-white/8 transition-all duration-200"
                                onClick={() => setSidebarOpen(false)}
                            >
                                <div className="w-9 h-9 rounded-xl bg-gradient-to-br from-maritime-400 to-maritime-600 flex items-center justify-center flex-shrink-0 shadow-sm">
                                    <User className="w-4 h-4 text-white" />
                                </div>
                                <div className="flex-1 min-w-0">
                                    <p className="text-sm font-medium text-white truncate">{user?.name}</p>
                                    <p className="text-[11px] text-maritime-400 truncate">{getRoleDisplay()}</p>
                                </div>
                            </Link>
                            <button
                                onClick={handleLogout}
                                className="flex items-center gap-3 w-full px-3 py-2.5 mt-1 text-maritime-400 hover:bg-red-500/10 hover:text-red-400 rounded-xl transition-all duration-200"
                            >
                                <LogOut className="w-[18px] h-[18px]" />
                                <span className="font-medium text-sm">Sign Out</span>
                            </button>
                        </div>
                    </motion.aside>
                )}
            </AnimatePresence>

            {/* Main content */}
            <div>
                {/* Top bar — glass effect */}
                <header className="sticky top-0 z-30 h-16 glass flex items-center px-4 lg:px-6">
                    <button
                        className="p-2 -ml-1 text-gray-500 hover:text-gray-800 dark:hover:text-gray-200 hover:bg-gray-100/80 dark:hover:bg-gray-700/50 rounded-xl transition-all duration-200"
                        onClick={() => setSidebarOpen(true)}
                    >
                        <Menu className="w-5 h-5" />
                    </button>
                    <div className="flex items-center gap-2.5 ml-3">
                        <div className="w-8 h-8 rounded-lg bg-gradient-to-br from-maritime-500 to-maritime-700 flex items-center justify-center shadow-sm">
                            <Anchor className="w-4 h-4 text-white" />
                        </div>
                        <span className="text-base font-semibold text-gray-900 dark:text-white hidden sm:block tracking-tight">Ship Maintenance</span>
                    </div>
                    <div className="flex-1" />
                    <div className="flex items-center gap-3">
                        {/* Sync / Network Status */}
                        {isElectron && (
                            <div className="flex items-center gap-2">
                                {pendingSyncCount > 0 && (
                                    <span className="text-xs bg-amber-50 text-amber-700 ring-1 ring-amber-600/10 px-2.5 py-1 rounded-lg font-medium">
                                        {pendingSyncCount} pending
                                    </span>
                                )}
                                {syncState === 'syncing' ? (
                                    <div className="flex items-center gap-1.5 text-primary-500" title="Syncing...">
                                        <Loader2 className="w-4 h-4 animate-spin" />
                                        <span className="text-xs font-medium hidden sm:block">Syncing</span>
                                    </div>
                                ) : isOnline ? (
                                    <button
                                        onClick={triggerSync}
                                        className="flex items-center gap-1.5 text-emerald-500 hover:text-emerald-600 transition-colors"
                                        title="Online — Click to sync"
                                    >
                                        <Cloud className="w-4 h-4" />
                                        <span className="text-xs font-medium hidden sm:block">Online</span>
                                    </button>
                                ) : (
                                    <div className="flex items-center gap-1.5 text-amber-500" title="Offline — Changes saved locally">
                                        <CloudOff className="w-4 h-4" />
                                        <span className="text-xs font-medium hidden sm:block">Offline</span>
                                    </div>
                                )}
                            </div>
                        )}
                        <div className="h-5 w-px bg-gray-200 dark:bg-gray-700 hidden sm:block" />
                        <span className="text-sm text-gray-500 dark:text-gray-400 font-medium hidden sm:block">
                            {user?.companyName || 'SMTS'}
                        </span>
                    </div>
                </header>

                {/* Page content */}
                <main className="p-4 lg:p-6 max-w-[1440px] mx-auto">
                    <Outlet />
                </main>
            </div>
        </div>
    );
}
