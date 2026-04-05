import { Outlet, Link, useLocation, Navigate } from 'react-router-dom';
import { useAdminStore } from '../../store/adminStore';

export default function AdminLayout() {
    const { isAdminAuthenticated, adminUser, adminLogout, impersonation } = useAdminStore();
    const location = useLocation();

    if (!isAdminAuthenticated) {
        return <Navigate to="/admin/login" replace />;
    }

    const navItems = [
        { to: '/admin', label: 'Dashboard', icon: '📊' },
        { to: '/admin/analytics', label: 'Analytics', icon: '📈' },
        { to: '/admin/tenants', label: 'Tenants', icon: '🏢' },
    ];

    const isActive = (path: string) => {
        if (path === '/admin') return location.pathname === '/admin';
        return location.pathname.startsWith(path);
    };

    return (
        <div className="min-h-screen bg-n-bg">
            {/* Top bar */}
            <header className="bg-n-bg-deep border-b border-n-border">
                <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
                    <div className="flex items-center justify-between h-14">
                        <div className="flex items-center gap-6">
                            <Link to="/admin" className="flex items-center gap-2">
                                <div className="w-8 h-8 bg-n-accent rounded-lg flex items-center justify-center">
                                    <svg className="w-4 h-4 text-white" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12l2 2 4-4m5.618-4.016A11.955 11.955 0 0112 2.944a11.955 11.955 0 01-8.618 3.04A12.02 12.02 0 003 9c0 5.591 3.824 10.29 9 11.622 5.176-1.332 9-6.03 9-11.622 0-1.042-.133-2.052-.382-3.016z" />
                                    </svg>
                                </div>
                                <span className="text-n-text font-semibold text-sm">Platform Admin</span>
                            </Link>

                            <nav className="flex gap-1">
                                {navItems.map((item) => (
                                    <Link
                                        key={item.to}
                                        to={item.to}
                                        className={`px-3 py-1.5 rounded-lg text-sm transition-colors duration-200 ease-maritime ${
                                            isActive(item.to)
                                                ? 'bg-n-panel text-n-text'
                                                : 'text-n-muted hover:text-n-text hover:bg-n-panel-alt'
                                        }`}
                                    >
                                        <span className="mr-1.5">{item.icon}</span>
                                        {item.label}
                                    </Link>
                                ))}
                            </nav>
                        </div>

                        <div className="flex items-center gap-4">
                            {impersonation.isImpersonating && (
                                <div className="px-3 py-1 bg-n-warn/20 border border-n-warn/30 rounded-lg text-n-warn text-xs">
                                    Impersonating: {impersonation.impersonatedCompanyName}
                                </div>
                            )}
                            <span className="text-sm text-n-muted">{adminUser?.name}</span>
                            <button
                                onClick={adminLogout}
                                className="text-sm text-n-muted hover:text-n-text transition-colors duration-200 ease-maritime"
                            >
                                Logout
                            </button>
                        </div>
                    </div>
                </div>
            </header>

            {/* Content */}
            <main className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-6">
                <Outlet />
            </main>
        </div>
    );
}
