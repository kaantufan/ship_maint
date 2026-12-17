import { BrowserRouter, Routes, Route, Navigate, useLocation } from 'react-router-dom';
// motion import removed — page transition disabled
import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { isRoleAtLeast, useAuthStore } from './store/authStore';
import { useNetworkStore } from './store/networkStore';
import ErrorBoundary from './components/ErrorBoundary';
import Layout from './components/Layout';
import RequireFeature from './components/RequireFeature';
import RequireCapability, { RequireNavigation } from './components/RequireCapability';
import AccessDenied from './components/AccessDenied';
import { CAPABILITY_KEYS, isModuleHidden } from './config/capabilityRegistry';
import {
    bootstrapSessionFromCookies,
    isSessionRefusal,
    refreshAndHydrateSession,
} from './services/sessionRefresh';

// Eagerly loaded pages (auth entry points)
import Login from './pages/Login';
const WorkspaceSelect = lazy(() => import('./pages/WorkspaceSelect'));
import Register from './pages/Register';
import NotFound from './pages/NotFound';

// Lazy-loaded pages (code-split)
const Dashboard = lazy(() => import('./pages/Dashboard'));
const Facilities = lazy(() => import('./pages/Facilities'));
const FacilityDetail = lazy(() => import('./pages/FacilityDetail'));
const RunningHoursEntry = lazy(() => import('./pages/RunningHoursEntry'));
const Maintenance = lazy(() => import('./pages/Maintenance'));
const Personnel = lazy(() => import('./pages/Personnel'));
const AccessManagement = lazy(() => import('./pages/AccessManagement'));
const MyAccount = lazy(() => import('./pages/MyAccount'));
const Inventory = lazy(() => import('./pages/Inventory'));
const Suppliers = lazy(() => import('./pages/Suppliers'));
const SettingsPage = lazy(() => import('./pages/Settings'));
const Manuals = lazy(() => import('./pages/Manuals'));
const WorkOrders = lazy(() => import('./pages/WorkOrders'));
const WorkOrderDetail = lazy(() => import('./pages/WorkOrderDetail'));
const ShiftHandover = lazy(() => import('./pages/ShiftHandover'));
const Certificates = lazy(() => import('./pages/Certificates'));
const CertificateDetail = lazy(() => import('./pages/CertificateDetail'));
const CertificateCreate = lazy(() => import('./pages/CertificateCreate'));
const FleetDashboard = lazy(() => import('./pages/FleetDashboard'));
const Onboarding = lazy(() => import('./pages/Onboarding'));
const MyFacilities = lazy(() => import('./pages/MyFacilities'));
const FacilitySetup = lazy(() => import('./pages/FacilitySetup'));
const VerifyEmailResult = lazy(() => import('./pages/VerifyEmailResult'));
const Subscription = lazy(() => import('./pages/Subscription'));
const SubscriptionManage = lazy(() => import('./pages/SubscriptionManage'));
const ForgotPassword = lazy(() => import('./pages/ForgotPassword'));
const ResetPassword = lazy(() => import('./pages/ResetPassword'));
const DeviceReset = lazy(() => import('./pages/DeviceReset'));
const ImpersonationHandoff = lazy(() => import('./pages/ImpersonationHandoff'));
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
const MaterialRequests = lazy(() => import('./pages/MaterialRequests'));
const MaterialRequestDetail = lazy(() => import('./pages/MaterialRequestDetail'));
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
const AdminRegistrations = lazy(() => import('./pages/admin/AdminRegistrations'));
const TenantDetail = lazy(() => import('./pages/admin/TenantDetail'));
const AdminSecurity = lazy(() => import('./pages/admin/AdminSecurity'));
const AdminActivity = lazy(() => import('./pages/admin/AdminActivity'));
const AdminUsage = lazy(() => import('./pages/admin/AdminUsage'));
const AdminAiUsage = lazy(() => import('./pages/admin/AdminAiUsage'));
const Support = lazy(() => import('./pages/Support'));
const AdminSupport = lazy(() => import('./pages/admin/AdminSupport'));
const AdminErrors = lazy(() => import('./pages/admin/AdminErrors'));
const AdminSystemStatus = lazy(() => import('./pages/admin/AdminSystemStatus'));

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
export function PageLoader() {
    const { t } = useTranslation();
    const loadingLabel = t('common.loading');
    return (
        <main
            id="app-loading-main"
            aria-busy="true"
            aria-labelledby="app-loading-title"
            style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', minHeight: '60vh' }}
        >
            <h1 id="app-loading-title" className="sr-only">{loadingLabel}</h1>
            <div role="status" aria-label={loadingLabel} aria-live="polite">
                <div aria-hidden="true" style={{
                    width: 36, height: 36,
                    border: '3px solid rgb(var(--n-accent) / 0.2)',
                    borderTopColor: 'rgb(var(--n-accent))',
                    borderRadius: '50%',
                    animation: 'spin 0.8s linear infinite',
                }} />
            </div>
            <style>{`@keyframes spin { to { transform: rotate(360deg); } }`}</style>
        </main>
    );
}

// Page transition wrapper — disabled (was causing stuck opacity animation)
function AnimatedPage({ children }: { children: React.ReactNode }) {
    return <>{children}</>;
}

// Protected Route component
function useAuthPersistenceHydrated(): boolean {
    const [hydrated, setHydrated] = useState(() => useAuthStore.persist.hasHydrated());

    useEffect(() => {
        const unsubscribeHydrate = useAuthStore.persist.onHydrate(() => setHydrated(false));
        const unsubscribeFinish = useAuthStore.persist.onFinishHydration(() => setHydrated(true));

        // Hydration may finish between the initial render and effect setup.
        // Re-read the authoritative persist state after both listeners exist.
        setHydrated(useAuthStore.persist.hasHydrated());

        return () => {
            unsubscribeHydrate();
            unsubscribeFinish();
        };
    }, []);

    return hydrated;
}

export function ProtectedRoute({ children }: { children: React.ReactNode }) {
    const persistenceHydrated = useAuthPersistenceHydrated();
    const isAuthenticated = useAuthStore((state) => state.isAuthenticated);
    const user = useAuthStore((state) => state.user);
    const token = useAuthStore((state) => state.token);
    const anonymousBootstrapStarted = useRef(false);
    const [anonymousBootstrapFailed, setAnonymousBootstrapFailed] = useState(false);
    // A remembered sign-in that the server refused on reload or in a new tab: Login says the session ended.
    const persistedSessionRefused = useRef(false);
    const location = useLocation();

    useEffect(() => {
        if (!persistenceHydrated || !isAuthenticated || !user || token) return;
        void refreshAndHydrateSession().catch((error: unknown) => {
            if (isSessionRefusal(error)) persistedSessionRefused.current = true;
            const current = useAuthStore.getState();
            if (
                current.isAuthenticated
                && current.user?.id === user.id
                && current.user.companyId === user.companyId
                && !current.token
            ) {
                // A superseding tab may already have installed a newer token;
                // never clear it. If the same persisted identity still has no
                // server session, fail closed instead of spinning forever.
                current.logout();
            }
        });
    }, [isAuthenticated, persistenceHydrated, token, user]);

    useEffect(() => {
        if (
            !persistenceHydrated
            || isAuthenticated
            || user
            || token
            || anonymousBootstrapStarted.current
        ) return;

        // The `started` guard is ref-scoped, so it survives the effect re-runs that
        // StrictMode and dependency changes trigger. Gating the failure handler on a
        // per-run `active` flag therefore swallowed the rejection of the only
        // bootstrap attempt and left every protected route on an endless loader
        // instead of redirecting an expired session to /login.
        anonymousBootstrapStarted.current = true;
        void bootstrapSessionFromCookies().catch(() => {
            setAnonymousBootstrapFailed(true);
        });
    }, [isAuthenticated, persistenceHydrated, token, user]);

    if (!persistenceHydrated) return <PageLoader />;

    if (!isAuthenticated || !user) {
        return anonymousBootstrapFailed
            ? <Navigate to="/login" replace state={{ from: location, reason: persistedSessionRefused.current ? 'expired' : undefined }} />
            : <PageLoader />;
    }

    if (!token) return <PageLoader />;

    return <>{children}</>;
}

/**
 * Local page state (draft comments, open dialogs, chat streams) is scoped to a
 * single authorization snapshot. A principal/scope change therefore remounts
 * the complete authenticated shell instead of letting privileged state survive
 * behind freshly hidden controls.
 */
function SessionBoundLayout() {
    const sessionEpoch = useAuthStore((state) => state.sessionEpoch);
    return <Layout key={sessionEpoch} />;
}

/**
 * Keep both dashboard entry URLs behind the canonical dashboard capability.
 * The root route is the primary entry point, while `/dashboard` remains a
 * supported deep link; neither may bypass the same server-authoritative
 * facility/actor snapshot used by the shell navigation.
 */
function DashboardRoute({ children }: { children: React.ReactNode }) {
    return <RequireNavigation navigationId="dashboard">{children}</RequireNavigation>;
}

/** Preserve legacy asset deep links without maintaining a second UI route. */
export function LegacyFleetRedirect() {
    const location = useLocation();
    return (
        <Navigate
            to={{ pathname: '/assets', search: location.search, hash: location.hash }}
            replace
        />
    );
}

// Admin-only Route component
function AdminRoute({ children }: { children: React.ReactNode }) {
    return <RequireNavigation navigationId="settings">{children}</RequireNavigation>;
}

/** Tenant account lifecycle is stricter than platform/admin UI: exact ADMIN only. */
function TenantAccessRoute({ children }: { children: React.ReactNode }) {
    return <RequireNavigation navigationId="access-management">{children}</RequireNavigation>;
}

/** Company-wide commercial and activity aggregates are restricted to tenant admins. */
function SubscriptionRoute({ children }: { children: React.ReactNode }) {
    const user = useAuthStore((state) => state.user);
    if (!isRoleAtLeast(user, 'ADMIN')) return <Navigate to="/" replace />;
    return <>{children}</>;
}

/** Shift reads are VIEWER+ on the API (shiftHandoverService SHIFT_READ_ROLES); REQUESTER would only see a load error. */
function ShiftHandoverRoute({ children }: { children: React.ReactNode }) {
    const user = useAuthStore((state) => state.user);
    if (!isRoleAtLeast(user, 'VIEWER')) return <AccessDenied />;
    return <RequireNavigation navigationId="work-orders">{children}</RequireNavigation>;
}

// Personnel Manager Route — ADMIN / SUPER_ADMIN or rank with canManagePersonnel
function PersonnelManagerRoute({ children }: { children: React.ReactNode }) {
    return <RequireNavigation navigationId="personnel">{children}</RequireNavigation>;
}

function TechnicianRoute({ children }: { children: React.ReactNode }) {
    return <RequireCapability navigationId="purchase-orders" capability={CAPABILITY_KEYS.PROCUREMENT_CREATE}>{children}</RequireCapability>;
}

export function TenantRoutes() {
    const location = useLocation();
    return (
        <Routes location={location}>
            <Route path="/login" element={<AnimatedPage><Login /></AnimatedPage>} />
            <Route path="/select-workspace" element={<AnimatedPage><WorkspaceSelect /></AnimatedPage>} />
            <Route path="/register" element={<AnimatedPage><Register /></AnimatedPage>} />
            <Route path="/verify-email" element={<AnimatedPage><VerifyEmailResult /></AnimatedPage>} />
            <Route path="/forgot-password" element={<AnimatedPage><ForgotPassword /></AnimatedPage>} />
            <Route path="/reset-password" element={<AnimatedPage><ResetPassword /></AnimatedPage>} />
            <Route path="/device-reset" element={<AnimatedPage><DeviceReset /></AnimatedPage>} />
            <Route path="/impersonate" element={<ImpersonationHandoff />} />
            <Route path="/onboarding" element={
                <ProtectedRoute><AnimatedPage><Onboarding /></AnimatedPage></ProtectedRoute>
            } />

            <Route
                path="/"
                element={
                    <ProtectedRoute>
                        <SessionBoundLayout />
                    </ProtectedRoute>
                }
            >
                <Route index element={<DashboardRoute><AnimatedPage><Dashboard /></AnimatedPage></DashboardRoute>} />
                <Route path="dashboard" element={<DashboardRoute><AnimatedPage><Dashboard /></AnimatedPage></DashboardRoute>} />
                <Route path="assets" element={<RequireNavigation navigationId="fleet"><AnimatedPage><FleetDashboard /></AnimatedPage></RequireNavigation>} />
                <Route path="fleet" element={<LegacyFleetRedirect />} />
                <Route path="facilities" element={<RequireNavigation navigationId="facilities"><AnimatedPage><Facilities /></AnimatedPage></RequireNavigation>} />
                <Route path="facilities/:id" element={<RequireNavigation navigationId="facilities"><AnimatedPage><FacilityDetail /></AnimatedPage></RequireNavigation>} />
                <Route path="facilities/:id/running-hours" element={<RequireNavigation navigationId="facilities"><AnimatedPage><RunningHoursEntry /></AnimatedPage></RequireNavigation>} />
                <Route path="work-orders" element={<RequireNavigation navigationId="work-orders"><AnimatedPage><WorkOrders /></AnimatedPage></RequireNavigation>} />
                <Route path="work-orders/:id" element={<RequireNavigation navigationId="work-orders"><AnimatedPage><WorkOrderDetail /></AnimatedPage></RequireNavigation>} />
                {!isModuleHidden('shift-handover') && <Route path="shift-handover" element={<ShiftHandoverRoute><AnimatedPage><ShiftHandover /></AnimatedPage></ShiftHandoverRoute>} />}
                <Route path="certificates" element={<RequireFeature feature="CERTIFICATES"><AnimatedPage><Certificates /></AnimatedPage></RequireFeature>} />
                <Route path="certificates/new" element={<RequireFeature feature="CERTIFICATES"><AnimatedPage><CertificateCreate /></AnimatedPage></RequireFeature>} />
                <Route path="certificates/:id" element={<RequireFeature feature="CERTIFICATES"><AnimatedPage><CertificateDetail /></AnimatedPage></RequireFeature>} />
                <Route path="certificates/:id/edit" element={<RequireFeature feature="CERTIFICATES"><AnimatedPage><CertificateCreate /></AnimatedPage></RequireFeature>} />
                <Route path="maintenance" element={<RequireNavigation navigationId="maintenance"><AnimatedPage><Maintenance /></AnimatedPage></RequireNavigation>} />
                <Route path="inventory" element={<RequireNavigation navigationId="inventory"><AnimatedPage><Inventory /></AnimatedPage></RequireNavigation>} />
                <Route path="suppliers" element={<RequireNavigation navigationId="suppliers"><AnimatedPage><Suppliers /></AnimatedPage></RequireNavigation>} />
                <Route path="manuals" element={<RequireNavigation navigationId="manuals"><AnimatedPage><Manuals /></AnimatedPage></RequireNavigation>} />
                <Route path="personnel" element={<PersonnelManagerRoute><AnimatedPage><Personnel /></AnimatedPage></PersonnelManagerRoute>} />
                <Route path="access-management" element={<TenantAccessRoute><AnimatedPage><AccessManagement /></AnimatedPage></TenantAccessRoute>} />
                <Route path="settings" element={<AdminRoute><AnimatedPage><SettingsPage /></AnimatedPage></AdminRoute>} />
                <Route path="settings/subscription" element={<SubscriptionRoute><AnimatedPage><Subscription /></AnimatedPage></SubscriptionRoute>} />
                <Route path="settings/subscription/manage" element={<Navigate to="/settings/subscription/unavailable" replace />} />
                <Route path="settings/subscription/unavailable" element={<SubscriptionRoute><AnimatedPage><SubscriptionManage /></AnimatedPage></SubscriptionRoute>} />
                <Route path="account" element={<AnimatedPage><MyAccount /></AnimatedPage>} />
                <Route path="support" element={<AnimatedPage><Support /></AnimatedPage>} />
                <Route path="my-facilities" element={<AnimatedPage><MyFacilities /></AnimatedPage>} />
                <Route path="facility-setup" element={<AdminRoute><AnimatedPage><FacilitySetup /></AnimatedPage></AdminRoute>} />
                <Route path="devices" element={<AnimatedPage><DeviceManagement /></AnimatedPage>} />
                <Route path="scan/:entityType/:entityId" element={<AnimatedPage><ScanRedirect /></AnimatedPage>} />
                <Route path="reports" element={<RequireNavigation navigationId="reports"><AnimatedPage><Reports /></AnimatedPage></RequireNavigation>} />
                <Route path="surveys" element={<RequireFeature feature="SURVEYS"><AnimatedPage><Surveys /></AnimatedPage></RequireFeature>} />
                <Route path="surveys/new" element={<RequireFeature feature="SURVEYS"><AnimatedPage><SurveyCreate /></AnimatedPage></RequireFeature>} />
                <Route path="surveys/:id" element={<RequireFeature feature="SURVEYS"><AnimatedPage><SurveyDetail /></AnimatedPage></RequireFeature>} />
                <Route path="surveys/:id/edit" element={<RequireFeature feature="SURVEYS"><AnimatedPage><SurveyCreate /></AnimatedPage></RequireFeature>} />
                {!isModuleHidden('compliance') && <Route path="compliance" element={<RequireFeature feature="COMPLIANCE"><AnimatedPage><Compliance /></AnimatedPage></RequireFeature>} />}
                {!isModuleHidden('compliance') && <Route path="compliance/:id" element={<RequireFeature feature="COMPLIANCE"><AnimatedPage><ComplianceDetail /></AnimatedPage></RequireFeature>} />}
                <Route path="purchase-orders" element={<RequireNavigation navigationId="purchase-orders"><AnimatedPage><PurchaseOrders /></AnimatedPage></RequireNavigation>} />
                <Route path="material-requests" element={<RequireNavigation navigationId="material-requests"><AnimatedPage><MaterialRequests /></AnimatedPage></RequireNavigation>} />
                <Route path="material-requests/:id" element={<RequireNavigation navigationId="material-requests"><AnimatedPage><MaterialRequestDetail /></AnimatedPage></RequireNavigation>} />
                <Route path="purchase-orders/new" element={<TechnicianRoute><AnimatedPage><PurchaseOrderCreate /></AnimatedPage></TechnicianRoute>} />
                {/* v7.3 B4: '/create' used to fall through to ':id' → GET /api/purchase-orders/create → 500 + infinite spinner */}
                <Route path="purchase-orders/create" element={<Navigate to="/purchase-orders/new" replace />} />
                <Route path="purchase-orders/:id" element={<RequireNavigation navigationId="purchase-orders"><AnimatedPage><PurchaseOrderDetail /></AnimatedPage></RequireNavigation>} />
                {/* Faz 3 — A-07 SLAs, A-08 Checklists (admin-only write, read for all) */}
                {!isModuleHidden('sla') && <Route path="sla" element={<Navigate to="/slas" replace />} />}
                {/* SLA status is readable by assigned managers; configuration
                    affordances stay exact-ADMIN inside the page. */}
                {!isModuleHidden('sla') && <Route path="slas" element={<RequireFeature feature="SLA"><AnimatedPage><SLAs /></AnimatedPage></RequireFeature>} />}
                {!isModuleHidden('checklists') && <Route path="checklists" element={<RequireNavigation navigationId="checklists"><AnimatedPage><Checklists /></AnimatedPage></RequireNavigation>} />}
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
                <Route path="errors" element={<AdminErrors />} />
                <Route path="system" element={<AdminSystemStatus />} />
                <Route path="tenants" element={<TenantList />} />
                <Route path="tenants/new" element={<TenantCreate />} />
                <Route path="users" element={<AdminUsers />} />
                <Route path="registrations" element={<AdminRegistrations />} />
                <Route path="security" element={<AdminSecurity />} />
                <Route path="tenants/:id" element={<TenantDetail />} />
            </Route>
            <Route path="*" element={<AnimatedPage><NotFound /></AnimatedPage>} />
        </Routes>
    );
}

export function FullRoutes() {
    // Dev/localhost only — combines both tenant and admin surfaces in a single Routes
    const location = useLocation();
    return (
        <Routes location={location}>
            <Route path="/login" element={<AnimatedPage><Login /></AnimatedPage>} />
            <Route path="/select-workspace" element={<AnimatedPage><WorkspaceSelect /></AnimatedPage>} />
            <Route path="/register" element={<AnimatedPage><Register /></AnimatedPage>} />
            <Route path="/verify-email" element={<AnimatedPage><VerifyEmailResult /></AnimatedPage>} />
            <Route path="/forgot-password" element={<AnimatedPage><ForgotPassword /></AnimatedPage>} />
            <Route path="/reset-password" element={<AnimatedPage><ResetPassword /></AnimatedPage>} />
            <Route path="/device-reset" element={<AnimatedPage><DeviceReset /></AnimatedPage>} />
            <Route path="/impersonate" element={<ImpersonationHandoff />} />
            <Route path="/onboarding" element={
                <ProtectedRoute><AnimatedPage><Onboarding /></AnimatedPage></ProtectedRoute>
            } />

            <Route
                path="/"
                element={
                    <ProtectedRoute>
                        <SessionBoundLayout />
                    </ProtectedRoute>
                }
            >
                <Route index element={<DashboardRoute><AnimatedPage><Dashboard /></AnimatedPage></DashboardRoute>} />
                <Route path="dashboard" element={<DashboardRoute><AnimatedPage><Dashboard /></AnimatedPage></DashboardRoute>} />
                <Route path="assets" element={<RequireNavigation navigationId="fleet"><AnimatedPage><FleetDashboard /></AnimatedPage></RequireNavigation>} />
                <Route path="fleet" element={<LegacyFleetRedirect />} />
                <Route path="facilities" element={<RequireNavigation navigationId="facilities"><AnimatedPage><Facilities /></AnimatedPage></RequireNavigation>} />
                <Route path="facilities/:id" element={<RequireNavigation navigationId="facilities"><AnimatedPage><FacilityDetail /></AnimatedPage></RequireNavigation>} />
                <Route path="facilities/:id/running-hours" element={<RequireNavigation navigationId="facilities"><AnimatedPage><RunningHoursEntry /></AnimatedPage></RequireNavigation>} />
                <Route path="work-orders" element={<RequireNavigation navigationId="work-orders"><AnimatedPage><WorkOrders /></AnimatedPage></RequireNavigation>} />
                <Route path="work-orders/:id" element={<RequireNavigation navigationId="work-orders"><AnimatedPage><WorkOrderDetail /></AnimatedPage></RequireNavigation>} />
                {!isModuleHidden('shift-handover') && <Route path="shift-handover" element={<ShiftHandoverRoute><AnimatedPage><ShiftHandover /></AnimatedPage></ShiftHandoverRoute>} />}
                <Route path="certificates" element={<RequireFeature feature="CERTIFICATES"><AnimatedPage><Certificates /></AnimatedPage></RequireFeature>} />
                <Route path="certificates/new" element={<RequireFeature feature="CERTIFICATES"><AnimatedPage><CertificateCreate /></AnimatedPage></RequireFeature>} />
                <Route path="certificates/:id" element={<RequireFeature feature="CERTIFICATES"><AnimatedPage><CertificateDetail /></AnimatedPage></RequireFeature>} />
                <Route path="certificates/:id/edit" element={<RequireFeature feature="CERTIFICATES"><AnimatedPage><CertificateCreate /></AnimatedPage></RequireFeature>} />
                <Route path="maintenance" element={<RequireNavigation navigationId="maintenance"><AnimatedPage><Maintenance /></AnimatedPage></RequireNavigation>} />
                <Route path="inventory" element={<RequireNavigation navigationId="inventory"><AnimatedPage><Inventory /></AnimatedPage></RequireNavigation>} />
                <Route path="suppliers" element={<RequireNavigation navigationId="suppliers"><AnimatedPage><Suppliers /></AnimatedPage></RequireNavigation>} />
                <Route path="manuals" element={<RequireNavigation navigationId="manuals"><AnimatedPage><Manuals /></AnimatedPage></RequireNavigation>} />
                <Route path="personnel" element={<PersonnelManagerRoute><AnimatedPage><Personnel /></AnimatedPage></PersonnelManagerRoute>} />
                <Route path="access-management" element={<TenantAccessRoute><AnimatedPage><AccessManagement /></AnimatedPage></TenantAccessRoute>} />
                <Route path="settings" element={<AdminRoute><AnimatedPage><SettingsPage /></AnimatedPage></AdminRoute>} />
                <Route path="settings/subscription" element={<SubscriptionRoute><AnimatedPage><Subscription /></AnimatedPage></SubscriptionRoute>} />
                <Route path="settings/subscription/manage" element={<Navigate to="/settings/subscription/unavailable" replace />} />
                <Route path="settings/subscription/unavailable" element={<SubscriptionRoute><AnimatedPage><SubscriptionManage /></AnimatedPage></SubscriptionRoute>} />
                <Route path="account" element={<AnimatedPage><MyAccount /></AnimatedPage>} />
                <Route path="support" element={<AnimatedPage><Support /></AnimatedPage>} />
                <Route path="my-facilities" element={<AnimatedPage><MyFacilities /></AnimatedPage>} />
                <Route path="facility-setup" element={<AdminRoute><AnimatedPage><FacilitySetup /></AnimatedPage></AdminRoute>} />
                <Route path="devices" element={<AnimatedPage><DeviceManagement /></AnimatedPage>} />
                <Route path="scan/:entityType/:entityId" element={<AnimatedPage><ScanRedirect /></AnimatedPage>} />
                <Route path="reports" element={<RequireNavigation navigationId="reports"><AnimatedPage><Reports /></AnimatedPage></RequireNavigation>} />
                <Route path="surveys" element={<RequireFeature feature="SURVEYS"><AnimatedPage><Surveys /></AnimatedPage></RequireFeature>} />
                <Route path="surveys/new" element={<RequireFeature feature="SURVEYS"><AnimatedPage><SurveyCreate /></AnimatedPage></RequireFeature>} />
                <Route path="surveys/:id" element={<RequireFeature feature="SURVEYS"><AnimatedPage><SurveyDetail /></AnimatedPage></RequireFeature>} />
                <Route path="surveys/:id/edit" element={<RequireFeature feature="SURVEYS"><AnimatedPage><SurveyCreate /></AnimatedPage></RequireFeature>} />
                {!isModuleHidden('compliance') && <Route path="compliance" element={<RequireFeature feature="COMPLIANCE"><AnimatedPage><Compliance /></AnimatedPage></RequireFeature>} />}
                {!isModuleHidden('compliance') && <Route path="compliance/:id" element={<RequireFeature feature="COMPLIANCE"><AnimatedPage><ComplianceDetail /></AnimatedPage></RequireFeature>} />}
                <Route path="purchase-orders" element={<RequireNavigation navigationId="purchase-orders"><AnimatedPage><PurchaseOrders /></AnimatedPage></RequireNavigation>} />
                <Route path="material-requests" element={<RequireNavigation navigationId="material-requests"><AnimatedPage><MaterialRequests /></AnimatedPage></RequireNavigation>} />
                <Route path="material-requests/:id" element={<RequireNavigation navigationId="material-requests"><AnimatedPage><MaterialRequestDetail /></AnimatedPage></RequireNavigation>} />
                <Route path="purchase-orders/new" element={<TechnicianRoute><AnimatedPage><PurchaseOrderCreate /></AnimatedPage></TechnicianRoute>} />
                {/* v7.3 B4: '/create' used to fall through to ':id' → GET /api/purchase-orders/create → 500 + infinite spinner */}
                <Route path="purchase-orders/create" element={<Navigate to="/purchase-orders/new" replace />} />
                <Route path="purchase-orders/:id" element={<RequireNavigation navigationId="purchase-orders"><AnimatedPage><PurchaseOrderDetail /></AnimatedPage></RequireNavigation>} />
                {!isModuleHidden('sla') && <Route path="sla" element={<Navigate to="/slas" replace />} />}
                {!isModuleHidden('sla') && <Route path="slas" element={<RequireFeature feature="SLA"><AnimatedPage><SLAs /></AnimatedPage></RequireFeature>} />}
                {!isModuleHidden('checklists') && <Route path="checklists" element={<RequireNavigation navigationId="checklists"><AnimatedPage><Checklists /></AnimatedPage></RequireNavigation>} />}
            </Route>

            <Route path="/admin/login" element={<AnimatedPage><AdminLogin /></AnimatedPage>} />
            <Route path="/admin" element={<AdminLayout />}>
                <Route index element={<UltraPremiumDashboard />} />
                <Route path="analytics" element={<UltraPremiumDashboard />} />
                <Route path="activity" element={<AdminActivity />} />
                <Route path="usage" element={<AdminUsage />} />
                <Route path="ai-usage" element={<AdminAiUsage />} />
                <Route path="support" element={<AdminSupport />} />
                <Route path="errors" element={<AdminErrors />} />
                <Route path="system" element={<AdminSystemStatus />} />
                <Route path="tenants" element={<TenantList />} />
                <Route path="tenants/new" element={<TenantCreate />} />
                <Route path="users" element={<AdminUsers />} />
                <Route path="registrations" element={<AdminRegistrations />} />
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
    useLayoutEffect(() => useNetworkStore.getState().initialize(), []);

    return (
        <ErrorBoundary>
            <BrowserRouter>
                <AnimatedRoutes />
            </BrowserRouter>
        </ErrorBoundary>
    );
}

export default App;
