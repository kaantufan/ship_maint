import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';

const { mockNotificationsAPI } = vi.hoisted(() => ({
    mockNotificationsAPI: {
        getUnreadCount: vi.fn(),
        getAll: vi.fn(),
        markAsRead: vi.fn(),
        markAllRead: vi.fn(),
        delete: vi.fn(),
    },
}));

vi.mock('../services/api', () => ({ notificationsAPI: mockNotificationsAPI }));
vi.mock('../hooks/useScrollDirection', () => ({
    useScrollDirection: () => 'up',
}));
vi.mock('../hooks/useTerminology', () => ({
    useTerminology: () => ({
        dashboard: 'Gösterge Paneli',
        workOrders: 'İş Emirleri',
        facilities: 'Tesisler',
        maintenance: 'Bakım',
        fleet: 'Filo',
        inventory: 'Envanter',
        suppliers: 'Tedarikçiler',
        manuals: 'Kılavuzlar',
    }),
}));
vi.mock('../utils/pwa', () => ({ hapticFeedback: vi.fn() }));
vi.mock('react-i18next', () => ({
    initReactI18next: { type: '3rdParty', init: vi.fn() },
    useTranslation: () => ({
        t: (key: string) => ({
            'nav.mobileNavAria': 'Mobil alt gezinme',
            'nav.more': 'Daha Fazla',
            'notifications.title': 'Bildirimler',
            'notifications.unread': 'Okunmamış',
        } as Record<string, string>)[key] ?? key,
    }),
}));

import BottomNav from './BottomNav';
import NotificationBell from './NotificationBell';

function renderNotificationBell() {
    const client = new QueryClient({
        defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    return render(
        <QueryClientProvider client={client}>
            <NotificationBell />
        </QueryClientProvider>,
    );
}

describe('mobile chrome localization', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mockNotificationsAPI.getAll.mockResolvedValue({ data: [] });
    });

    it('uses translated accessible and visible labels in the bottom navigation', () => {
        render(
            <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
                <BottomNav />
            </MemoryRouter>,
        );

        expect(screen.getByRole('navigation', { name: 'Mobil alt gezinme' })).toBeInTheDocument();
        const more = screen.getByRole('button', { name: 'Daha Fazla' });
        expect(more).toHaveTextContent('Daha Fazla');
        expect(more).toHaveAttribute('aria-expanded', 'false');
        expect(screen.queryByText('More')).not.toBeInTheDocument();
    });

    it('uses the accessible accent token for the active mobile navigation label', () => {
        render(
            <MemoryRouter initialEntries={['/']} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
                <BottomNav capabilities={{ 'work-orders.read': true }} />
            </MemoryRouter>,
        );

        const dashboard = screen.getByRole('link', { name: 'Gösterge Paneli' });
        expect(dashboard).toHaveClass('text-n-accent');
        expect(dashboard).not.toHaveClass('text-n-accent-light');
        expect(screen.getByText('Gösterge Paneli')).toHaveClass('text-n-accent');
    });

    it('uses the translated notification title when there are no unread items', async () => {
        mockNotificationsAPI.getUnreadCount.mockResolvedValue({ data: { count: 0 } });
        renderNotificationBell();

        expect(await screen.findByRole('button', { name: 'Bildirimler' })).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'Open notifications' })).not.toBeInTheDocument();
    });

    it('localizes the unread notification count label', async () => {
        mockNotificationsAPI.getUnreadCount.mockResolvedValue({ data: { count: 3 } });
        renderNotificationBell();

        expect(await screen.findByRole('button', { name: 'Bildirimler — 3 Okunmamış' })).toBeInTheDocument();
    });
});
