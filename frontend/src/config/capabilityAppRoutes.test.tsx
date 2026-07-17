import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import { useAuthStore } from '../store/authStore';
import { useFacilityStore } from '../store/facilityStore';

const capabilityState = vi.hoisted(() => ({
    capabilities: {} as Record<string, boolean>,
    facilityId: 'facility-a' as string | null,
    isLoading: false,
    isFetching: false,
    isError: false,
    error: null as unknown,
    hasAuthoritativeSnapshot: false,
    authzEpoch: 'epoch-a',
    refetch: vi.fn(),
}));

const featureState = vi.hoisted(() => ({
    features: {
        FLEET: false,
        CERTIFICATES: false,
        SURVEYS: false,
        COMPLIANCE: false,
        SLA: false,
    } as Record<string, boolean>,
    isLoading: false,
    isFetching: false,
    isError: false,
    facilityId: 'facility-a' as string | null,
}));

const networkState = vi.hoisted(() => ({
    initialize: vi.fn(),
}));

vi.mock('../components/Layout', async () => {
    const { Outlet } = await vi.importActual<typeof import('react-router-dom')>('react-router-dom');
    return { default: () => React.createElement(Outlet) };
});

vi.mock('../hooks/useCapabilities', () => ({
    useCapabilities: () => capabilityState,
}));

vi.mock('../hooks/useFacilityFeatures', () => ({
    useFacilityFeatures: () => featureState,
}));

vi.mock('../store/networkStore', () => ({
    useNetworkStore: Object.assign(
        () => networkState,
        { getState: () => networkState },
    ),
}));

vi.mock('react-i18next', () => {
    const translate = (key: string, fallback?: unknown) => (
        typeof fallback === 'string' ? fallback : key
    );
    return {
        useTranslation: () => ({ t: translate }),
        withTranslation: () => (
            (Component: React.ComponentType<Record<string, unknown>>) => (
                (props: Record<string, unknown>) => React.createElement(Component, {
                    ...props,
                    t: translate,
                })
            )
        ),
        Trans: ({ children }: { children?: React.ReactNode }) => (
            React.createElement(React.Fragment, null, children)
        ),
    };
});

// Keep authorized feature-route assertions focused on the route guard. The
// production route still lazy-loads the real pages; these tiny page doubles
// prevent unrelated page queries from obscuring the App/RequireFeature
// contract under test.
vi.mock('../pages/FleetDashboard', () => ({
    default: () => <div data-testid="authorized-feature-page">fleet</div>,
}));
vi.mock('../pages/SLAs', () => ({
    default: () => <div data-testid="authorized-feature-page">sla</div>,
}));
vi.mock('../pages/Certificates', () => ({
    default: () => <div data-testid="authorized-feature-page">certificates</div>,
}));
vi.mock('../pages/CertificateCreate', () => ({
    default: () => <div data-testid="authorized-feature-page">certificate-create</div>,
}));
vi.mock('../pages/CertificateDetail', () => ({
    default: () => <div data-testid="authorized-feature-page">certificate-detail</div>,
}));
vi.mock('../pages/Surveys', () => ({
    default: () => <div data-testid="authorized-feature-page">surveys</div>,
}));
vi.mock('../pages/SurveyCreate', () => ({
    default: () => <div data-testid="authorized-feature-page">survey-create</div>,
}));
vi.mock('../pages/SurveyDetail', () => ({
    default: () => <div data-testid="authorized-feature-page">survey-detail</div>,
}));
vi.mock('../pages/Compliance', () => ({
    default: () => <div data-testid="authorized-feature-page">compliance</div>,
}));
vi.mock('../pages/ComplianceDetail', () => ({
    default: () => <div data-testid="authorized-feature-page">compliance-detail</div>,
}));
vi.mock('../pages/Login', () => ({ default: () => <div data-testid="login-page">login</div> }));
vi.mock('../pages/Register', () => ({ default: () => <div data-testid="register-page">register</div> }));
vi.mock('../pages/NotFound', () => ({ default: () => <div data-testid="not-found-page">not found</div> }));

import App from '../App';

/**
 * These are the tenant route-tree entry points that must never render a
 * protected page when the server snapshot is unavailable/denied.  The list
 * intentionally includes collection and detail URLs plus every
 * RequireFeature-backed module; it exercises the actual App route tree rather
 * than only calling registry predicates.
 */
const protectedRoutePaths = [
    '/',
    '/dashboard',
    '/fleet',
    '/facilities',
    '/facilities/facility-a',
    '/work-orders',
    '/work-orders/work-order-a',
    '/certificates',
    '/certificates/certificate-a',
    '/maintenance',
    '/inventory',
    '/suppliers',
    '/manuals',
    '/personnel',
    '/access-management',
    '/settings',
    '/reports',
    '/surveys',
    '/surveys/survey-a',
    '/compliance',
    '/compliance/framework-a',
    '/purchase-orders',
    '/material-requests',
    '/material-requests/request-a',
    '/purchase-orders/purchase-order-a',
    '/slas',
    '/checklists',
] as const;

const featureRouteCases = [
    { path: '/slas', feature: 'SLA', capability: 'sla.read', sector: 'DEFAULT' },
    { path: '/certificates', feature: 'CERTIFICATES', capability: 'certificates.read', sector: 'MARITIME' },
    { path: '/surveys', feature: 'SURVEYS', capability: 'surveys.read', sector: 'MARITIME' },
    { path: '/compliance', feature: 'COMPLIANCE', capability: 'compliance.read', sector: 'MARITIME' },
] as const;

const assetRouteSectors = [
    'DEFAULT', 'MARITIME', 'AVIATION', 'MANUFACTURING', 'FACILITY_MANAGEMENT',
    'TRANSPORTATION', 'ENERGY', 'TELECOMMUNICATIONS', 'AGRICULTURE',
    'CONSTRUCTION', 'WATER_WASTEWATER',
] as const;

function setDeniedPrincipal() {
    capabilityState.capabilities = {};
    capabilityState.facilityId = 'facility-a';
    capabilityState.isLoading = false;
    capabilityState.isFetching = false;
    capabilityState.isError = false;
    capabilityState.error = null;
    capabilityState.hasAuthoritativeSnapshot = false;
    capabilityState.authzEpoch = 'epoch-a';
    featureState.features = {
        FLEET: false,
        CERTIFICATES: false,
        SURVEYS: false,
        COMPLIANCE: false,
        SLA: false,
    };
    featureState.isLoading = false;
    featureState.isFetching = false;
    featureState.isError = false;
    featureState.facilityId = 'facility-a';
    useAuthStore.setState({
        token: 'token',
        refreshToken: null,
        isAuthenticated: true,
        user: {
            id: 'user-a',
            email: 'user-a@test.invalid',
            name: 'User A',
            role: 'REQUESTER',
            companyId: 'company-a',
            companyName: 'Company A',
            authzEpoch: 'epoch-a',
        },
    });
    useFacilityStore.setState({
        currentFacilityId: 'facility-a',
        currentFacility: {
            id: 'facility-a',
            name: 'Facility A',
            sector: 'DEFAULT',
            isActive: true,
            isDeleted: false,
        },
    });
}

beforeEach(() => {
    setDeniedPrincipal();
});

afterEach(() => {
    cleanup();
    window.history.pushState({}, '', '/');
});

describe('App route-tree capability fidelity', () => {
    it('redirects unauthenticated tenant entry points to the login route', async () => {
        useAuthStore.setState({ token: null, refreshToken: null, isAuthenticated: false, user: null });
        window.history.pushState({}, '', '/');
        render(<App />);

        expect(await screen.findByTestId('login-page')).toBeInTheDocument();
    });

    it('keeps public login/register and unknown routes on their explicit surfaces', async () => {
        window.history.pushState({}, '', '/register');
        const view = render(<App />);
        expect(await screen.findByTestId('register-page')).toBeInTheDocument();
        view.unmount();

        window.history.pushState({}, '', '/not-a-route');
        render(<App />);
        expect(await screen.findByTestId('not-found-page')).toBeInTheDocument();
    });

    it.each(protectedRoutePaths)(
        'renders the accessible denial state instead of the protected page for %s',
        async (path) => {
            window.history.pushState({}, '', path);
            render(<App />);

            expect(await screen.findByRole('alert')).toBeInTheDocument();
            expect(screen.queryByText('Dashboard')).not.toBeInTheDocument();
        },
    );

    it.each(featureRouteCases)(
        'allows only the matching canonical feature/capability pair at %s',
        async ({ path, feature, capability, sector }) => {
            capabilityState.capabilities = { [capability]: true };
            capabilityState.hasAuthoritativeSnapshot = true;
            featureState.features = {
                FLEET: false,
                CERTIFICATES: false,
                SURVEYS: false,
                COMPLIANCE: false,
                SLA: false,
                [feature]: true,
            };
            useFacilityStore.setState({
                currentFacilityId: 'facility-a',
                currentFacility: {
                    id: 'facility-a',
                    name: 'Facility A',
                    sector,
                    slaEnabled: feature === 'SLA',
                    isActive: true,
                    isDeleted: false,
                },
            });
            window.history.pushState({}, '', path);
            render(<App />);

            expect(await screen.findByTestId('authorized-feature-page')).toBeInTheDocument();
            expect(screen.queryByRole('alert')).not.toBeInTheDocument();
        },
    );

    it.each(assetRouteSectors)(
        'guards the /fleet compatibility route with facilities.read for %s',
        async (sector) => {
            capabilityState.capabilities = { 'facilities.read': true };
            capabilityState.hasAuthoritativeSnapshot = true;
            featureState.features.FLEET = false;
            useFacilityStore.setState({
                currentFacilityId: 'facility-a',
                currentFacility: {
                    id: 'facility-a',
                    name: 'Facility A',
                    sector,
                    isActive: true,
                    isDeleted: false,
                },
            });
            window.history.pushState({}, '', '/fleet');
            render(<App />);

            expect(await screen.findByTestId('authorized-feature-page')).toBeInTheDocument();
            expect(screen.queryByRole('alert')).not.toBeInTheDocument();
        },
    );

    it('does not accept legacy fleet.read for the /fleet compatibility route', async () => {
        capabilityState.capabilities = { 'fleet.read': true };
        capabilityState.hasAuthoritativeSnapshot = true;
        featureState.features.FLEET = true;
        window.history.pushState({}, '', '/fleet');
        render(<App />);

        expect(await screen.findByRole('alert')).toBeInTheDocument();
        expect(screen.queryByTestId('authorized-feature-page')).not.toBeInTheDocument();
    });

    it('requires a selected facility before entering the /fleet compatibility route', async () => {
        capabilityState.capabilities = { 'facilities.read': true };
        capabilityState.facilityId = null;
        capabilityState.hasAuthoritativeSnapshot = true;
        useFacilityStore.setState({ currentFacilityId: null, currentFacility: null });
        window.history.pushState({}, '', '/fleet');
        render(<App />);

        expect(await screen.findByRole('alert')).toBeInTheDocument();
        expect(screen.queryByTestId('authorized-feature-page')).not.toBeInTheDocument();
    });
});
