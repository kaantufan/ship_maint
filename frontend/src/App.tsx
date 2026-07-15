import { BrowserRouter, Routes, Route, Navigate, useLocation } from 'react-router-dom';
// motion import removed — page transition disabled
import { lazy, Suspense, useEffect } from 'react';
import { useAuthStore, isAdmin, canManagePersonnel } from './store/authStore';
import { useNetworkStore } from './store/networkStore';
import ErrorBoundary from './components/ErrorBoundary';
import Layout from './components/Layout';
import RequireFeature from './components/RequireFeature';

// Eagerly loaded pages (auth entry points)
import Login from './pages/Login';
import Register from './pages/Register';
import NotFound from './pages/NotFound';

// Lazy-loaded pages (code-split)
const Dashboard = lazy(() => import('./pages/Dashboard'));
const Facilities = lazy(() => import('./pages/Facilities'));
const FacilityDetail = lazy(() => import('./pages/FacilityDetail'));
const Maintenance = lazy(() => import('./pages/Maintenance'));
const Personnel = lazy(() => import('./pages/Personnel'));
const MyAccount = lazy(() => import('./pages/MyAccount'));
const Inventory = lazy(() => import('./pages/Inventory'));
const Suppliers = lazy(() => import('./pages/Suppliers'));
const SettingsPage = lazy(() => import('./pages/Settings'));
const Manuals = lazy(() => import('./pages/Manuals'));
const WorkOrders = lazy(() => import('./pages/WorkOrders'));
const WorkOrderDetail = lazy(() => import('./pages/WorkOrderDetail'));
const Certificates = lazy(() => import('./pages/Certificates'));
const CertificateDetail = lazy(() => import('./pages/CertificateDetail'));
const CertificateCreate = lazy(() => import('./pages/CertificateCreate'));
const FleetDashboard = lazy(() => import('./pages/FleetDashboard'));
const Onboarding = lazy(() => import('./pages/Onboarding'));
const MyFacilities = lazy(() => import('./pages/MyFacilities'));
const FacilitySetup = lazy(() => import('./pages/FacilitySetup'));
const EmailVerification = lazy(() => import('./pages/EmailVerification'));
const ForgotPassword = lazy(() => import('./pages/ForgotPassword'));
const ResetPassword = lazy(() => import('./pages/ResetPassword'));
const DeviceManagement = lazy(() => import('./pages/DeviceManagement'));
const ScanRedirect = lazy(() => import('./pages/ScanRedirect'));
const Reports = lazy(() => import('./pages/Reports'));
const Surveys = lazy(() => import('./pages/Surveys'));
const SurveyDetail = lazy(() => import('./pages/SurveyDetail'));
const SurveyCreate = lazy(() => import('./pages/SurveyCreate'));
const Compliance = lazy(() => import('./pages/Compliance'));
const ComplianceDetail = lazy(() => import('./pages/ComplianceDetail'));
const PurchaseOrders = lazy(() => import('./pages/PurchaseOrders'));
const PurchaseOrderDetail = lazy(() => import('./pages/PurchaseOrderDetail'));
const PurchaseOrderCreate = lazy(() => import('./pages/PurchaseOrderCreate'));
// Faz 3 — Missing user-facing pages
const SLAs = lazy(() => import('./pages/SLAs'));
const Checklists = lazy(() => import('./pages/Checklists'));

// Admin Pages (lazy)
const AdminLogin = lazy(() => import('./pages/admin/AdminLogin'));
const AdminLayout = lazy(() => import('./pages/admin/AdminLayout'));
const UltraPremiumDashboard = lazy(() => import('./pages/admin/UltraPremiumDashboard'));
const TenantList = lazy(() => import('./pages/admin/TenantList'));
const TenantCreate = lazy(() => import('./pages/admin/TenantCreate'));
const AdminUsers = lazy(() => import('./pages/admin/AdminUsers'));
const TenantDetail = lazy(() => import('./pages/admin/TenantDetail'));
const AdminSecurity = lazy(() => import('./pages/admin/AdminSecurity'));
const AdminActivity = lazy(() => import('./pages/admin/AdminActivity'));
const AdminUsage = lazy(() => import('./pages/admin/AdminUsage'));
const AdminAiUsage = lazy(() => import('./pages/admin/AdminAiUsage'));
const Support = lazy(() => import('./pages/Support'));
const AdminSupport = lazy(() => import('./pages/admin/AdminSupport'));

// Host classification — used to split SPA into Tenant/Admin/Full surfaces.
// - admin.<APP_DOMAIN>     → admin SPA only (god dashboard, tenant management)
// - any other host         → tenant SPA only (normal users)
// - localhost / dev        → full SPA (both surfaces accessible for development)
type HostMode = 'admin' | 'tenant' | 'full';

function getHostMode(): HostMode {
    if (typeof window === 'undefined') return 'tenant';
    const h = window.location.hostname;
    if (h === 'localhost' || h === '127.0.0.1' || h.startsWith('192.168.')) return 'full';
    if (h.startsWith('admin.')) return 'admin';
    return 'tenant';
}

// Loading fallback for lazy pages
function PageLoader() {
    return (
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', minHeight: '60vh' }}>
            <div style={{
                width: 36, height: 36,
                border: '3px solid rgb(var(--n-accent) / 0.2)',
                borderTopColor: 'rgb(var(--n-accent))',
                borderRadius: '50%',
                animation: 'spin 0.8s linear infinite',
            }} />
            <style>{`@keyframes spin { to { transform: rotate(360deg); } }`}</style>
        </div>
    );
}

// Page transition wrapper — disabled (was causing stuck opacity animation)
function AnimatedPage({ children }: { children: React.ReactNode }) {
    return <>{children}</>;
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

// Personnel Manager Route — ADMIN / SUPER_ADMIN or rank with canManagePersonnel
function PersonnelManagerRoute({ children }: { children: React.ReactNode }) {
    const user = useAuthStore((state) => state.user);

    if (!canManagePersonnel(user)) {
        return <Navigate to="/" replace />;
    }

    return <>{children}</>;
}

function ViewerRoute({ children }: { children: React.ReactNode }) {
    const user = useAuthStore((state) => state.user);
    if (!user || user.role === 'REQUESTER') return <Navigate to="/" replace />;
    return <>{children}</>;
}

function TechnicianRoute({ children }: { children: React.ReactNode }) {
    const user = useAuthStore((state) => state.user);
    if (!user || user.role === 'REQUESTER' || user.role === 'VIEWER') {
        return <Navigate to="/purchase-orders" replace />;
    }
    return <>{children}</>;
}

function TenantRoutes() {
    const location = useLocation();
    return (
        <Routes location={location}>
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
                <Route path="dashboard" element={<AnimatedPage><Dashboard /></AnimatedPage>} />
                <Route path="fleet" element={<RequireFeature feature="FLEET"><AnimatedPage><FleetDashboard /></AnimatedPage></RequireFeature>} />
                <Route path="facilities" element={<AnimatedPage><Facilities /></AnimatedPage>} />
                <Route path="facilities/:id" element={<AnimatedPage><FacilityDetail /></AnimatedPage>} />
                <Route path="work-orders" element={<AnimatedPage><WorkOrders /></AnimatedPage>} />
                <Route path="work-orders/:id" element={<AnimatedPage><WorkOrderDetail /></AnimatedPage>} />
                <Route path="certificates" element={<RequireFeature feature="CERTIFICATES"><AnimatedPage><Certificates /></AnimatedPage></RequireFeature>} />
                <Route path="certificates/new" element={<RequireFeature feature="CERTIFICATES"><AnimatedPage><CertificateCreate /></AnimatedPage></RequireFeature>} />
                <Route path="certificates/:id" element={<RequireFeature feature="CERTIFICATES"><AnimatedPage><CertificateDetail /></AnimatedPage></RequireFeature>} />
                <Route path="certificates/:id/edit" element={<RequireFeature feature="CERTIFICATES"><AnimatedPage><CertificateCreate /></AnimatedPage></RequireFeature>} />
                <Route path="maintenance" element={<AnimatedPage><Maintenance /></AnimatedPage>} />
                <Route path="inventory" element={<AnimatedPage><Inventory /></AnimatedPage>} />
                <Route path="suppliers" element={<AnimatedPage><Suppliers /></AnimatedPage>} />
                <Route path="manuals" element={<AnimatedPage><Manuals /></AnimatedPage>} />
                <Route path="personnel" element={<PersonnelManagerRoute><AnimatedPage><Personnel /></AnimatedPage></PersonnelManagerRoute>} />
                <Route path="settings" element={<AdminRoute><AnimatedPage><SettingsPage /></AnimatedPage></AdminRoute>} />
                <Route path="account" element={<AnimatedPage><MyAccount /></AnimatedPage>} />
                <Route path="support" element={<AnimatedPage><Support /></AnimatedPage>} />
                <Route path="my-facilities" element={<AnimatedPage><MyFacilities /></AnimatedPage>} />
                <Route path="facility-setup" element={<AdminRoute><AnimatedPage><FacilitySetup /></AnimatedPage></AdminRoute>} />
                <Route path="devices" element={<AnimatedPage><DeviceManagement /></AnimatedPage>} />
                <Route path="scan/:entityType/:entityId" element={<AnimatedPage><ScanRedirect /></AnimatedPage>} />
                <Route path="reports" element={<ViewerRoute><AnimatedPage><Reports /></AnimatedPage></ViewerRoute>} />
                <Route path="surveys" element={<RequireFeature feature="SURVEYS"><AnimatedPage><Surveys /></AnimatedPage></RequireFeature>} />
                <Route path="surveys/new" element={<RequireFeature feature="SURVEYS"><AnimatedPage><SurveyCreate /></AnimatedPage></RequireFeature>} />
                <Route path="surveys/:id" element={<RequireFeature feature="SURVEYS"><AnimatedPage><SurveyDetail /></AnimatedPage></RequireFeature>} />
                <Route path="surveys/:id/edit" element={<RequireFeature feature="SURVEYS"><AnimatedPage><SurveyCreate /></AnimatedPage></RequireFeature>} />
                <Route path="compliance" element={<RequireFeature feature="COMPLIANCE"><AnimatedPage><Compliance /></AnimatedPage></RequireFeature>} />
                <Route path="compliance/:id" element={<RequireFeature feature="COMPLIANCE"><AnimatedPage><ComplianceDetail /></AnimatedPage></RequireFeature>} />
                <Route path="purchase-orders" element={<ViewerRoute><AnimatedPage><PurchaseOrders /></AnimatedPage></ViewerRoute>} />
                <Route path="purchase-orders/new" element={<TechnicianRoute><AnimatedPage><PurchaseOrderCreate /></AnimatedPage></TechnicianRoute>} />
                {/* v7.3 B4: '/create' used to fall through to ':id' → GET /api/purchase-orders/create → 500 + infinite spinner */}
                <Route path="purchase-orders/create" element={<Navigate to="/purchase-orders/new" replace />} />
                <Route path="purchase-orders/:id" element={<ViewerRoute><AnimatedPage><PurchaseOrderDetail /></AnimatedPage></ViewerRoute>} />
                {/* Faz 3 — A-07 SLAs, A-08 Checklists (admin-only write, read for all) */}
                <Route path="sla" element={<Navigate to="/slas" replace />} />
                <Route path="slas" element={<PersonnelManagerRoute><AnimatedPage><SLAs /></AnimatedPage></PersonnelManagerRoute>} />
                <Route path="checklists" element={<PersonnelManagerRoute><AnimatedPage><Checklists /></AnimatedPage></PersonnelManagerRoute>} />
            </Route>

            {/* On tenant host, /admin/* falls through to 404 (sızıntı kapalı) */}
            <Route path="*" element={<AnimatedPage><NotFound /></AnimatedPage>} />
        </Routes>
    );
}

function AdminRoutes() {
    const location = useLocation();
    return (
        <Routes location={location}>
            <Route path="/" element={<Navigate to="/admin/login" replace />} />
            {/* Tenant-style URLs on admin host → redirect to /admin/login to prevent UI confusion */}
            <Route path="/login" element={<Navigate to="/admin/login" replace />} />
            <Route path="/register" element={<Navigate to="/admin/login" replace />} />
            <Route path="/forgot-password" element={<Navigate to="/admin/login" replace />} />
            <Route path="/admin/login" element={<AnimatedPage><AdminLogin /></AnimatedPage>} />
            <Route path="/admin" element={<AdminLayout />}>
                <Route index element={<UltraPremiumDashboard />} />
                <Route path="analytics" element={<UltraPremiumDashboard />} />
                <Route path="activity" element={<AdminActivity />} />
                <Route path="usage" element={<AdminUsage />} />
                <Route path="ai-usage" element={<AdminAiUsage />} />
                <Route path="support" element={<AdminSupport />} />
                <Route path="tenants" element={<TenantList />} />
                <Route path="tenants/new" element={<TenantCreate />} />
                <Route path="users" element={<AdminUsers />} />
                <Route path="security" element={<AdminSecurity />} />
                <Route path="tenants/:id" element={<TenantDetail />} />
            </Route>
            <Route path="*" element={<AnimatedPage><NotFound /></AnimatedPage>} />
        </Routes>
    );
}

function FullRoutes() {
    // Dev/localhost only — combines both tenant and admin surfaces in a single Routes
    const location = useLocation();
    return (
        <Routes location={location}>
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
                <Route path="dashboard" element={<AnimatedPage><Dashboard /></AnimatedPage>} />
                <Route path="fleet" element={<RequireFeature feature="FLEET"><AnimatedPage><FleetDashboard /></AnimatedPage></RequireFeature>} />
                <Route path="facilities" element={<AnimatedPage><Facilities /></AnimatedPage>} />
                <Route path="facilities/:id" element={<AnimatedPage><FacilityDetail /></AnimatedPage>} />
                <Route path="work-orders" element={<AnimatedPage><WorkOrders /></AnimatedPage>} />
                <Route path="work-orders/:id" element={<AnimatedPage><WorkOrderDetail /></AnimatedPage>} />
                <Route path="certificates" element={<RequireFeature feature="CERTIFICATES"><AnimatedPage><Certificates /></AnimatedPage></RequireFeature>} />
                <Route path="certificates/new" element={<RequireFeature feature="CERTIFICATES"><AnimatedPage><CertificateCreate /></AnimatedPage></RequireFeature>} />
                <Route path="certificates/:id" element={<RequireFeature feature="CERTIFICATES"><AnimatedPage><CertificateDetail /></AnimatedPage></RequireFeature>} />
                <Route path="certificates/:id/edit" element={<RequireFeature feature="CERTIFICATES"><AnimatedPage><CertificateCreate /></AnimatedPage></RequireFeature>} />
                <Route path="maintenance" element={<AnimatedPage><Maintenance /></AnimatedPage>} />
                <Route path="inventory" element={<AnimatedPage><Inventory /></AnimatedPage>} />
                <Route path="suppliers" element={<AnimatedPage><Suppliers /></AnimatedPage>} />
                <Route path="manuals" element={<AnimatedPage><Manuals /></AnimatedPage>} />
                <Route path="personnel" element={<PersonnelManagerRoute><AnimatedPage><Personnel /></AnimatedPage></PersonnelManagerRoute>} />
                <Route path="settings" element={<AdminRoute><AnimatedPage><SettingsPage /></AnimatedPage></AdminRoute>} />
                <Route path="account" element={<AnimatedPage><MyAccount /></AnimatedPage>} />
                <Route path="support" element={<AnimatedPage><Support /></AnimatedPage>} />
                <Route path="my-facilities" element={<AnimatedPage><MyFacilities /></AnimatedPage>} />
                <Route path="facility-setup" element={<AdminRoute><AnimatedPage><FacilitySetup /></AnimatedPage></AdminRoute>} />
                <Route path="devices" element={<AnimatedPage><DeviceManagement /></AnimatedPage>} />
                <Route path="scan/:entityType/:entityId" element={<AnimatedPage><ScanRedirect /></AnimatedPage>} />
                <Route path="reports" element={<ViewerRoute><AnimatedPage><Reports /></AnimatedPage></ViewerRoute>} />
                <Route path="surveys" element={<RequireFeature feature="SURVEYS"><AnimatedPage><Surveys /></AnimatedPage></RequireFeature>} />
                <Route path="surveys/new" element={<RequireFeature feature="SURVEYS"><AnimatedPage><SurveyCreate /></AnimatedPage></RequireFeature>} />
                <Route path="surveys/:id" element={<RequireFeature feature="SURVEYS"><AnimatedPage><SurveyDetail /></AnimatedPage></RequireFeature>} />
                <Route path="surveys/:id/edit" element={<RequireFeature feature="SURVEYS"><AnimatedPage><SurveyCreate /></AnimatedPage></RequireFeature>} />
                <Route path="compliance" element={<RequireFeature feature="COMPLIANCE"><AnimatedPage><Compliance /></AnimatedPage></RequireFeature>} />
                <Route path="compliance/:id" element={<RequireFeature feature="COMPLIANCE"><AnimatedPage><ComplianceDetail /></AnimatedPage></RequireFeature>} />
                <Route path="purchase-orders" element={<ViewerRoute><AnimatedPage><PurchaseOrders /></AnimatedPage></ViewerRoute>} />
                <Route path="purchase-orders/new" element={<TechnicianRoute><AnimatedPage><PurchaseOrderCreate /></AnimatedPage></TechnicianRoute>} />
                {/* v7.3 B4: '/create' used to fall through to ':id' → GET /api/purchase-orders/create → 500 + infinite spinner */}
                <Route path="purchase-orders/create" element={<Navigate to="/purchase-orders/new" replace />} />
                <Route path="purchase-orders/:id" element={<ViewerRoute><AnimatedPage><PurchaseOrderDetail /></AnimatedPage></ViewerRoute>} />
                <Route path="sla" element={<Navigate to="/slas" replace />} />
                <Route path="slas" element={<PersonnelManagerRoute><AnimatedPage><SLAs /></AnimatedPage></PersonnelManagerRoute>} />
                <Route path="checklists" element={<PersonnelManagerRoute><AnimatedPage><Checklists /></AnimatedPage></PersonnelManagerRoute>} />
            </Route>

            <Route path="/admin/login" element={<AnimatedPage><AdminLogin /></AnimatedPage>} />
            <Route path="/admin" element={<AdminLayout />}>
                <Route index element={<UltraPremiumDashboard />} />
                <Route path="analytics" element={<UltraPremiumDashboard />} />
                <Route path="activity" element={<AdminActivity />} />
                <Route path="usage" element={<AdminUsage />} />
                <Route path="ai-usage" element={<AdminAiUsage />} />
                <Route path="support" element={<AdminSupport />} />
                <Route path="tenants" element={<TenantList />} />
                <Route path="tenants/new" element={<TenantCreate />} />
                <Route path="users" element={<AdminUsers />} />
                <Route path="security" element={<AdminSecurity />} />
                <Route path="tenants/:id" element={<TenantDetail />} />
            </Route>

            <Route path="*" element={<AnimatedPage><NotFound /></AnimatedPage>} />
        </Routes>
    );
}

function AnimatedRoutes() {
    const mode = getHostMode();
    return (
        <Suspense fallback={<PageLoader />}>
            {mode === 'admin' ? <AdminRoutes /> : mode === 'full' ? <FullRoutes /> : <TenantRoutes />}
        </Suspense>
    );
}

function App() {
    useEffect(() => {
        useNetworkStore.getState().initialize();
    }, []);

    return (
        <ErrorBoundary>
            <BrowserRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
                <AnimatedRoutes />
            </BrowserRouter>
        </ErrorBoundary>
    );
}

export default App;
