import { BrowserRouter, Routes, Route, Navigate, useLocation } from 'react-router-dom';
import { AnimatePresence, motion } from 'framer-motion';
import { useEffect } from 'react';
import { useAuthStore, isAdmin } from './store/authStore';
import { useNetworkStore } from './store/networkStore';
import ErrorBoundary from './components/ErrorBoundary';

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
import Certificates from './pages/Certificates';
import Surveys from './pages/Surveys';
import FleetDashboard from './pages/FleetDashboard';
import Compliance from './pages/Compliance';
import Register from './pages/Register';
import Onboarding from './pages/Onboarding';
import Pricing from './pages/Pricing';
import EmailVerification from './pages/EmailVerification';
import ForgotPassword from './pages/ForgotPassword';
import ResetPassword from './pages/ResetPassword';
import DeviceManagement from './pages/DeviceManagement';
import Layout from './components/Layout';

// Admin Pages
import AdminLogin from './pages/admin/AdminLogin';
import AdminLayout from './pages/admin/AdminLayout';
import AdminDashboard from './pages/admin/AdminDashboard';
import TenantList from './pages/admin/TenantList';
import TenantCreate from './pages/admin/TenantCreate';
import TenantDetail from './pages/admin/TenantDetail';
import NotFound from './pages/NotFound';

// Page transition wrapper
const pageTransition = {
    initial: { opacity: 0, y: 10 },
    animate: { opacity: 1, y: 0, transition: { duration: 0.22, ease: [0.4, 0, 0.2, 1] as const } },
    exit: { opacity: 0, y: -6, transition: { duration: 0.18, ease: [0.4, 0, 0.2, 1] as const } },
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
                <Route path="/register" element={<AnimatedPage><Register /></AnimatedPage>} />
                <Route path="/verify-email" element={<AnimatedPage><EmailVerification /></AnimatedPage>} />
                <Route path="/forgot-password" element={<AnimatedPage><ForgotPassword /></AnimatedPage>} />
                <Route path="/reset-password" element={<AnimatedPage><ResetPassword /></AnimatedPage>} />
                <Route path="/onboarding" element={
                    <ProtectedRoute><AnimatedPage><Onboarding /></AnimatedPage></ProtectedRoute>
                } />

                <Route
                    path="/"
                    element={
                        <ProtectedRoute>
                            <Layout />
                        </ProtectedRoute>
                    }
                >
                    <Route index element={<AnimatedPage><Dashboard /></AnimatedPage>} />
                    <Route path="fleet" element={<AnimatedPage><FleetDashboard /></AnimatedPage>} />
                    <Route path="facilities" element={<AnimatedPage><Facilities /></AnimatedPage>} />
                    <Route path="facilities/:id" element={<AnimatedPage><FacilityDetail /></AnimatedPage>} />
                    <Route path="work-orders" element={<AnimatedPage><WorkOrders /></AnimatedPage>} />
                    <Route path="work-orders/:id" element={<AnimatedPage><WorkOrderDetail /></AnimatedPage>} />
                    <Route path="maintenance" element={<AnimatedPage><Maintenance /></AnimatedPage>} />
                    <Route path="certificates" element={<AnimatedPage><Certificates /></AnimatedPage>} />
                    <Route path="surveys" element={<AnimatedPage><Surveys /></AnimatedPage>} />
                    <Route path="compliance" element={<AnimatedPage><Compliance /></AnimatedPage>} />
                    <Route path="inventory" element={<AnimatedPage><Inventory /></AnimatedPage>} />
                    <Route path="suppliers" element={<AnimatedPage><Suppliers /></AnimatedPage>} />
                    <Route path="manuals" element={<AnimatedPage><Manuals /></AnimatedPage>} />
                    <Route path="personnel" element={<AdminRoute><AnimatedPage><Personnel /></AnimatedPage></AdminRoute>} />
                    <Route path="settings" element={<AdminRoute><AnimatedPage><SettingsPage /></AnimatedPage></AdminRoute>} />
                    <Route path="account" element={<AnimatedPage><MyAccount /></AnimatedPage>} />
                    <Route path="devices" element={<AnimatedPage><DeviceManagement /></AnimatedPage>} />
                    <Route path="pricing" element={<AnimatedPage><Pricing /></AnimatedPage>} />
                </Route>

                {/* Admin routes */}
                <Route path="/admin/login" element={<AnimatedPage><AdminLogin /></AnimatedPage>} />
                <Route path="/admin" element={<AdminLayout />}>
                    <Route index element={<AdminDashboard />} />
                    <Route path="tenants" element={<TenantList />} />
                    <Route path="tenants/new" element={<TenantCreate />} />
                    <Route path="tenants/:id" element={<TenantDetail />} />
                </Route>

                {/* 404 catch-all — must be last */}
                <Route path="*" element={<AnimatedPage><NotFound /></AnimatedPage>} />
            </Routes>
        </AnimatePresence>
    );
}

function App() {
    useEffect(() => {
        useNetworkStore.getState().initialize();
    }, []);

    return (
        <ErrorBoundary>
            <BrowserRouter>
                <AnimatedRoutes />
            </BrowserRouter>
        </ErrorBoundary>
    );
}

export default App;
