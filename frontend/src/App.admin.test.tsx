import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';

const network = vi.hoisted(() => ({ initialize: vi.fn(), cleanup: vi.fn() }));

vi.mock('./store/networkStore', () => ({
    useNetworkStore: Object.assign(
        () => network,
        { getState: () => network },
    ),
}));
vi.mock('./components/ErrorBoundary', () => ({ default: ({ children }: { children: React.ReactNode }) => <>{children}</> }));
vi.mock('./components/Layout', () => ({ default: () => null }));
vi.mock('./components/RequireFeature', () => ({ default: ({ children }: { children: React.ReactNode }) => <>{children}</> }));
vi.mock('./components/RequireCapability', () => ({
    default: ({ children }: { children: React.ReactNode }) => <>{children}</>,
    RequireNavigation: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
vi.mock('./pages/Login', () => ({ default: () => <div data-testid="login">login</div> }));
vi.mock('./pages/Register', () => ({ default: () => <div data-testid="register">register</div> }));
vi.mock('./pages/NotFound', () => ({ default: () => <div data-testid="not-found">not found</div> }));
vi.mock('./pages/admin/AdminLogin', () => ({ default: () => <div data-testid="admin-login">admin login</div> }));
vi.mock('./pages/admin/AdminLayout', async () => {
    const { Outlet } = await vi.importActual<typeof import('react-router-dom')>('react-router-dom');
    return { default: () => <div data-testid="admin-layout"><Outlet /></div> };
});
vi.mock('./pages/admin/UltraPremiumDashboard', () => ({ default: () => <div data-testid="admin-dashboard">dashboard</div> }));
vi.mock('./pages/admin/TenantList', () => ({ default: () => <div data-testid="tenant-list">tenants</div> }));
vi.mock('./pages/admin/TenantCreate', () => ({ default: () => <div data-testid="tenant-create">tenant create</div> }));
vi.mock('./pages/admin/AdminUsers', () => ({ default: () => <div data-testid="admin-users">users</div> }));
vi.mock('./pages/admin/AdminRegistrations', () => ({ default: () => <div data-testid="admin-registrations">registrations</div> }));
vi.mock('./pages/admin/TenantDetail', () => ({ default: () => <div data-testid="tenant-detail">tenant detail</div> }));

import App from './App';

function useHostname(hostname: string) {
    const originalWindow = window;
    const testWindow = Object.create(originalWindow) as Window;
    const originalLocation = originalWindow.location;
    Object.defineProperty(testWindow, 'location', {
        configurable: true,
        value: { ...originalLocation, hostname },
    });
    vi.stubGlobal('window', testWindow);
    return () => vi.stubGlobal('window', originalWindow);
}

describe('App host surfaces', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        network.initialize.mockReturnValue(network.cleanup);
        window.history.pushState({}, '', '/');
    });

    afterEach(() => {
        cleanup();
        vi.unstubAllGlobals();
        window.history.pushState({}, '', '/');
    });

    it('routes admin hosts to the isolated admin surface and redirects tenant paths', async () => {
        const restoreWindow = useHostname('admin.neryth.test');
        window.history.pushState({}, '', '/admin/login');
        render(<App />);
        expect(await screen.findByTestId('admin-login')).toBeInTheDocument();
        expect(network.initialize).toHaveBeenCalledTimes(1);

        cleanup();
        window.history.pushState({}, '', '/admin/tenants');
        render(<App />);
        expect(await screen.findByTestId('tenant-list')).toBeInTheDocument();

        cleanup();
        window.history.pushState({}, '', '/admin/registrations');
        render(<App />);
        expect(await screen.findByTestId('admin-registrations')).toBeInTheDocument();

        cleanup();
        window.history.pushState({}, '', '/login');
        render(<App />);
        expect(await screen.findByTestId('admin-login')).toBeInTheDocument();

        restoreWindow();
    });

    it('keeps unknown admin URLs on the not-found surface', async () => {
        useHostname('admin.neryth.test');
        window.history.pushState({}, '', '/not-a-route');
        render(<App />);
        expect(await screen.findByTestId('not-found')).toBeInTheDocument();
    });

    it('exposes registration monitoring on the combined localhost surface', async () => {
        useHostname('127.0.0.1');
        window.history.pushState({}, '', '/admin/registrations');
        render(<App />);

        expect(await screen.findByTestId('admin-registrations')).toBeInTheDocument();
    });

    it('selects the tenant route tree on a non-admin host', async () => {
        useHostname('app.neryth.test');
        window.history.pushState({}, '', '/login');
        render(<App />);
        expect(await screen.findByTestId('login')).toBeInTheDocument();
    });

    it('balances the single root network lease across StrictMode setup and cleanup', () => {
        useHostname('app.neryth.test');
        window.history.pushState({}, '', '/login');
        const view = render(<React.StrictMode><App /></React.StrictMode>);

        expect(network.initialize).toHaveBeenCalledTimes(2);
        expect(network.cleanup).toHaveBeenCalledTimes(1);
        view.unmount();
        expect(network.cleanup).toHaveBeenCalledTimes(2);
    });
});
