import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import NotificationBell, { safeNotificationPath } from './NotificationBell';

const { notificationsAPI, procurementInboxAPI, navigate } = vi.hoisted(() => ({
    notificationsAPI: {
        getUnreadCount: vi.fn(),
        getAll: vi.fn(),
        markAsRead: vi.fn(),
        markAllRead: vi.fn(),
        delete: vi.fn(),
        authorizeAction: vi.fn(),
    },
    procurementInboxAPI: { count: vi.fn() },
    navigate: vi.fn(),
}));

vi.mock('../services/api', () => ({ notificationsAPI, procurementInboxAPI }));
vi.mock('../hooks/useCapabilities', () => ({ useCapabilities: () => ({ can: (key: string) => key === 'procurement.approve' }) }));
vi.mock('../store/authStore', () => ({
    useAuthStore: (selector: (state: { user: { id: string; authzEpoch: string } }) => unknown) => selector({
        user: { id: 'user-1', authzEpoch: 'epoch-1' },
    }),
}));
vi.mock('react-router-dom', async () => {
    const actual = await vi.importActual<typeof import('react-router-dom')>('react-router-dom');
    return { ...actual, useNavigate: () => navigate };
});

function renderBell() {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    return render(<QueryClientProvider client={client}><NotificationBell /></QueryClientProvider>);
}

describe('NotificationBell', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        notificationsAPI.getUnreadCount.mockResolvedValue({ data: { count: 1 } });
        notificationsAPI.getAll.mockResolvedValue({
            data: [{ id: 'n-1', type: 'MATERIAL_REQUEST_SUBMITTED', title: 'Approval needed', message: 'A part was requested', isRead: false, createdAt: new Date().toISOString(), metadata: { actionUrl: '/material-requests/r-1' } }],
            unreadCount: 1,
        });
        notificationsAPI.markAsRead.mockResolvedValue({ success: true });
        notificationsAPI.authorizeAction.mockResolvedValue({
            data: { actionUrl: '/material-requests/r-1' },
        });
        procurementInboxAPI.count.mockResolvedValue({ data: { count: 2 } });
    });

    it('rejects external and protocol-relative notification URLs', () => {
        expect(safeNotificationPath('/purchase-orders/1')).toBe('/purchase-orders/1');
        expect(safeNotificationPath('//evil.example/path')).toBeNull();
        expect(safeNotificationPath('https://evil.example/path')).toBeNull();
        expect(safeNotificationPath(null)).toBeNull();
    });

    it('marks an unread notification and follows its safe relative action URL', async () => {
        renderBell();
        fireEvent.click(await screen.findByRole('button', { name: /notifications/i }));
        expect(await screen.findByRole('button', { name: /approval needed/i })).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: /approval needed/i }));
        await waitFor(() => expect(notificationsAPI.authorizeAction).toHaveBeenCalledWith('n-1'));
        await waitFor(() => expect(notificationsAPI.markAsRead).toHaveBeenCalledWith('n-1'));
        await waitFor(() => expect(navigate).toHaveBeenCalledWith('/material-requests/r-1'));
    });

    it('does not navigate when action-time token, role or facility authorization is revoked', async () => {
        notificationsAPI.authorizeAction.mockRejectedValueOnce(new Error('forbidden'));
        renderBell();
        fireEvent.click(await screen.findByRole('button', { name: /notifications/i }));
        fireEvent.click(await screen.findByRole('button', { name: /approval needed/i }));

        await waitFor(() => expect(notificationsAPI.authorizeAction).toHaveBeenCalledWith('n-1'));
        expect(navigate).not.toHaveBeenCalled();
    });

    it('marks a notification without navigating to a hostile server action URL', async () => {
        notificationsAPI.getAll.mockResolvedValue({
            data: [{
                id: 'n-hostile',
                type: 'SYSTEM_ALERT',
                title: 'System alert',
                message: 'Unsafe destination',
                isRead: false,
                createdAt: new Date().toISOString(),
                actionUrl: '/%252f%252fevil.example/work-orders',
            }],
            unreadCount: 1,
        });

        renderBell();
        fireEvent.click(await screen.findByRole('button', { name: /notifications/i }));
        fireEvent.click(await screen.findByRole('button', { name: /system alert/i }));

        await waitFor(() => expect(notificationsAPI.markAsRead).toHaveBeenCalledWith('n-hostile'));
        expect(navigate).not.toHaveBeenCalled();
    });

    it('renders the approval inbox CTA after the principal-scoped count resolves', async () => {
        renderBell();
        fireEvent.click(await screen.findByRole('button', { name: /notifications/i }));

        expect(await screen.findByRole('button', { name: /pending approvals/i })).toBeInTheDocument();
        expect(procurementInboxAPI.count).toHaveBeenCalledTimes(1);
    });

    it('keeps a stable notifications name and restores focus after Escape', async () => {
        renderBell();
        const bell = await screen.findByRole('button', { name: /notifications/i });
        bell.focus();
        fireEvent.click(bell);
        expect(await screen.findByRole('dialog', { name: /notifications/i })).toBeInTheDocument();

        fireEvent.keyDown(document, { key: 'Escape' });

        await waitFor(() => expect(screen.queryByRole('dialog', { name: /notifications/i })).not.toBeInTheDocument());
        expect(screen.getByRole('button', { name: /notifications/i })).toHaveFocus();
    });
});
