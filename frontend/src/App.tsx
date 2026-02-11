import { BrowserRouter, Routes, Route, Navigate, useLocation } from 'react-router-dom';
import { AnimatePresence, motion } from 'framer-motion';
import { useEffect } from 'react';
import { useAuthStore, isAdmin } from './store/authStore';
import { useNetworkStore } from './store/networkStore';

// Pages
import Login from './pages/Login';
import Dashboard from './pages/Dashboard';
import Facilities from './pages/Facilities';
import FacilityDetail from './pages/FacilityDetail';
import Maintenance from './pages/Maintenance';
import Personnel from './pages/Personnel';
import MyAccount from './pages/MyAccount';
import Inventory from './pages/Inventory';
import Suppliers from './pages/Suppliers';
import SettingsPage from './pages/Settings';
import Manuals from './pages/Manuals';
import WorkOrders from './pages/WorkOrders';
import WorkOrderDetail from './pages/WorkOrderDetail';
import Layout from './components/Layout';

// Admin Pages
import AdminLogin from './pages/admin/AdminLogin';
import AdminLayout from './pages/admin/AdminLayout';
import AdminDashboard from './pages/admin/AdminDashboard';
import TenantList from './pages/admin/TenantList';
import TenantCreate from './pages/admin/TenantCreate';
import TenantDetail from './pages/admin/TenantDetail';

// Page transition wrapper
const pageTransition = {
    initial: { opacity: 0, y: 10 },
    animate: { opacity: 1, y: 0, transition: { duration: 0.25, ease: [0.25, 0.46, 0.45, 0.94] as const } },
    exit: { opacity: 0, y: -6, transition: { duration: 0.15, ease: [0.25, 0.46, 0.45, 0.94] as const } },
};

function AnimatedPage({ children }: { children: React.ReactNode }) {
    return (
        <motion.div
            variants={pageTransition}
            initial="initial"
            animate="animate"
            exit="exit"
        >
            {children}
        </motion.div>
    );
}

// Protected Route component
function ProtectedRoute({ children }: { children: React.ReactNode }) {
    const isAuthenticated = useAuthStore((state) => state.isAuthenticated);

    if (!isAuthenticated) {
        return <Navigate to="/login" replace />;
    }

    return <>{children}</>;
}

// Admin-only Route component
function AdminRoute({ children }: { children: React.ReactNode }) {
    const user = useAuthStore((state) => state.user);

    if (!isAdmin(user)) {
        return <Navigate to="/" replace />;
    }

    return <>{children}</>;
}

function AnimatedRoutes() {
    const location = useLocation();

    return (
        <AnimatePresence mode="wait">
            <Routes location={location} key={location.pathname}>
                <Route path="/login" element={<AnimatedPage><Login /></AnimatedPage>} />

                <Route
                    path="/"
                    element={
                        <ProtectedRoute>
                            <Layout />
                        </ProtectedRoute>
                    }
                >
                    <Route index element={<AnimatedPage><Dashboard /></AnimatedPage>} />
                    <Route path="facilities" element={<AnimatedPage><Facilities /></AnimatedPage>} />
                    <Route path="facilities/:id" element={<AnimatedPage><FacilityDetail /></AnimatedPage>} />
                    <Route path="work-orders" element={<AnimatedPage><WorkOrders /></AnimatedPage>} />
                    <Route path="work-orders/:id" element={<AnimatedPage><WorkOrderDetail /></AnimatedPage>} />
                    <Route path="maintenance" element={<AnimatedPage><Maintenance /></AnimatedPage>} />
                    <Route path="inventory" element={<AnimatedPage><Inventory /></AnimatedPage>} />
                    <Route path="suppliers" element={<AnimatedPage><Suppliers /></AnimatedPage>} />
                    <Route path="manuals" element={<AnimatedPage><Manuals /></AnimatedPage>} />
                    <Route path="personnel" element={<AdminRoute><AnimatedPage><Personnel /></AnimatedPage></AdminRoute>} />
                    <Route path="settings" element={<AdminRoute><AnimatedPage><SettingsPage /></AnimatedPage></AdminRoute>} />
                    <Route path="account" element={<AnimatedPage><MyAccount /></AnimatedPage>} />
                </Route>

                <Route path="*" element={<Navigate to="/" replace />} />

                {/* Admin routes */}
                <Route path="/admin/login" element={<AnimatedPage><AdminLogin /></AnimatedPage>} />
                <Route path="/admin" element={<AdminLayout />}>
                    <Route index element={<AdminDashboard />} />
                    <Route path="tenants" element={<TenantList />} />
                    <Route path="tenants/new" element={<TenantCreate />} />
                    <Route path="tenants/:id" element={<TenantDetail />} />
                </Route>
            </Routes>
        </AnimatePresence>
    );
}

function App() {
    useEffect(() => {
        useNetworkStore.getState().initialize();
    }, []);

    return (
        <BrowserRouter>
            <AnimatedRoutes />
        </BrowserRouter>
    );
}

export default App;
