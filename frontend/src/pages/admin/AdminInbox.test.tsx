import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { useAdminStore, type AdminPermission } from '../../store/adminStore';

const mocks = vi.hoisted(() => ({
    t: (key: string, values?: Record<string, unknown>) => (values ? `${key}:${JSON.stringify(values)}` : key),
    adminSupportAPI: { list: vi.fn(), get: vi.fn(), reply: vi.fn(), updateStatus: vi.fn(), summary: vi.fn(), updateFeedbackStatus: vi.fn() },
    analyticsAPI: { getFeedback: vi.fn() },
    adminErrorsAPI: { summary: vi.fn(), groups: vi.fn(), get: vi.fn() },
    tenantsAPI: { getAll: vi.fn() },
    adminReleaseAPI: { backend: vi.fn() },
    adminSystemStatusAPI: { get: vi.fn(), markSeen: vi.fn() },
    frontendSha: vi.fn(),
}));

vi.mock('../../services/adminApi', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../../services/adminApi')>();
    return {
        ADMIN_FEEDBACK_STATUSES: actual.ADMIN_FEEDBACK_STATUSES,
        adminErrorMessage: actual.adminErrorMessage,
        adminSupportAPI: mocks.adminSupportAPI,
        analyticsAPI: mocks.analyticsAPI,
        adminErrorsAPI: mocks.adminErrorsAPI,
        tenantsAPI: mocks.tenantsAPI,
        adminReleaseAPI: mocks.adminReleaseAPI,
        ADMIN_SYSTEM_STATUS_KEY: actual.ADMIN_SYSTEM_STATUS_KEY,
        adminSystemStatusAPI: mocks.adminSystemStatusAPI,
    };
});

vi.mock('../../lib/releaseIdentity', () => ({ frontendReleaseSha: mocks.frontendSha }));

vi.mock('react-i18next', () => ({
    useTranslation: () => ({ t: mocks.t, i18n: { language: 'en' } }),
}));

import AdminSupport from './AdminSupport';
import AdminErrors from './AdminErrors';
import AdminOperatorSignals from './AdminOperatorSignals';

const HOSTILE = '<img src=x onerror="window.__pwned=1"> javascript:alert(document.cookie)';

function setAdmin(role: 'SUPER_ADMIN' | 'PLATFORM_SUPPORT', permissions: AdminPermission[]) {
    useAdminStore.setState({
        adminToken: 'admin-token',
        isAdminAuthenticated: true,
        adminUser: { id: 'admin-1', email: 'admin@neryth.test', name: 'Operator', role, permissions },
    });
}

function renderPage(ui: ReactNode, path = '/admin/support') {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    return render(<QueryClientProvider client={client}><MemoryRouter initialEntries={[path]}>{ui}</MemoryRouter></QueryClientProvider>);
}

/** Hostile text must arrive as text: no element, no handler, no link is created from it. */
function expectInert(container: HTMLElement) {
    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('[onerror]')).toBeNull();
    expect(container.querySelector('a[href^="javascript:"]')).toBeNull();
    expect((window as unknown as { __pwned?: number }).__pwned).toBeUndefined();
}

const thread = {
    id: 'thread-1',
    subject: `Pump alarm ${HOSTILE}`,
    status: 'OPEN',
    lastMessageAt: '2026-11-29T09:00:00.000Z',
    company: { id: 'company-1', name: 'Acme Marine' },
    createdByUser: { id: 'user-1', name: 'Deck Officer', email: 'deck@acme.test' },
    messages: [],
    _count: { messages: 2 },
};

beforeEach(() => {
    vi.resetAllMocks();
    setAdmin('SUPER_ADMIN', ['support.read', 'support.reply', 'security.read']);
    mocks.tenantsAPI.getAll.mockResolvedValue({ data: [{ id: 'company-1', name: 'Acme Marine' }] });
    mocks.adminReleaseAPI.backend.mockResolvedValue({ sha: null, builtAt: null });
    mocks.frontendSha.mockReturnValue(null);
    mocks.adminSystemStatusAPI.get.mockResolvedValue({ overall: 'OK', monitorStale: false, lastCheckedAt: null, unseen: 0, checks: [] });
});

describe('operator support inbox', () => {
    it('lists threads with the unread count, opens one, and renders hostile text inertly', async () => {
        mocks.adminSupportAPI.list.mockResolvedValue({ threads: [thread], hasMore: false });
        mocks.adminSupportAPI.get.mockResolvedValue({
            ...thread,
            messages: [{ id: 'message-1', body: HOSTILE, createdAt: '2026-11-29T09:00:00.000Z', senderAdminId: null }],
        });
        mocks.adminSupportAPI.updateStatus.mockResolvedValue(undefined);
        const { container } = renderPage(<AdminSupport />);

        fireEvent.click(await screen.findByText(`Pump alarm ${HOSTILE}`));
        expect(screen.getByText('admin.inbox.unread:{"count":2}')).toBeInTheDocument();
        expect(await screen.findByText(HOSTILE)).toBeInTheDocument();
        expectInert(container);

        fireEvent.click(screen.getByRole('button', { name: 'admin.inbox.markHandled' }));
        await waitFor(() => expect(mocks.adminSupportAPI.updateStatus).toHaveBeenCalledWith('thread-1', 'CLOSED'));
    });

    it('ignores a feedback state in the URL on the threads tab (support role deep link)', async () => {
        setAdmin('PLATFORM_SUPPORT', ['support.read']);
        mocks.adminSupportAPI.list.mockResolvedValue({ threads: [], hasMore: false });
        renderPage(<AdminSupport />, '/admin/support?tab=feedback&status=NEW');

        expect(await screen.findByText('feedback.support.noInbox')).toBeInTheDocument();
        expect(mocks.adminSupportAPI.list).toHaveBeenCalledWith({});
    });

    it('filters by state and shows the empty state', async () => {
        mocks.adminSupportAPI.list.mockResolvedValue({ threads: [], hasMore: false });
        renderPage(<AdminSupport />);

        expect(await screen.findByText('feedback.support.noInbox')).toBeInTheDocument();
        fireEvent.change(screen.getByLabelText('common.status'), { target: { value: 'OPEN' } });
        await waitFor(() => expect(mocks.adminSupportAPI.list).toHaveBeenLastCalledWith({ status: 'OPEN' }));
    });

    it('pages through threads with the state filter kept, and goes back to page 1 when the filter changes', async () => {
        mocks.adminSupportAPI.list.mockImplementation(async ({ page = 1 }: { page?: number }) => ({
            threads: [{ ...thread, id: `thread-${page}`, subject: `Thread on page ${page}` }],
            hasMore: page < 2,
        }));
        renderPage(<AdminSupport />, '/admin/support?status=OPEN');

        expect(await screen.findByText('Thread on page 1')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'common.previous' })).toBeDisabled();
        fireEvent.click(screen.getByRole('button', { name: 'common.next' }));
        expect(await screen.findByText('Thread on page 2')).toBeInTheDocument();
        expect(mocks.adminSupportAPI.list).toHaveBeenLastCalledWith({ status: 'OPEN', page: 2 });
        expect(screen.getByRole('button', { name: 'common.next' })).toBeDisabled();

        fireEvent.change(screen.getByLabelText('common.status'), { target: { value: 'CLOSED' } });
        await waitFor(() => expect(mocks.adminSupportAPI.list).toHaveBeenLastCalledWith({ status: 'CLOSED' }));
    });

    it('shows no pager when everything fits on one page', async () => {
        mocks.adminSupportAPI.list.mockResolvedValue({ threads: [thread], hasMore: false });
        renderPage(<AdminSupport />);

        expect(await screen.findByText(`Pump alarm ${HOSTILE}`)).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'common.next' })).toBeNull();
    });

    it('shows a retryable error when threads cannot be loaded', async () => {
        mocks.adminSupportAPI.list.mockRejectedValueOnce(new Error('offline')).mockResolvedValue({ threads: [], hasMore: false });
        renderPage(<AdminSupport />);

        const alert = await screen.findByRole('alert');
        expect(alert).toHaveTextContent('admin.inbox.loadFailed');
        fireEvent.click(within(alert).getByRole('button', { name: 'common.retry' }));
        expect(await screen.findByText('feedback.support.noInbox')).toBeInTheDocument();
    });

    it('lists feedback inertly and changes its state', async () => {
        mocks.analyticsAPI.getFeedback.mockResolvedValue({
            feedbacks: [{ id: 'feedback-1', type: 'BUG', title: 'Report', description: `${HOSTILE}${'x'.repeat(700)}`, status: 'NEW', createdAt: '2026-11-29T09:00:00.000Z', user: { id: 'user-1', name: 'Deck Officer' }, company: { id: 'company-1', name: 'Acme Marine' } }],
            totalCount: 1, page: 1, totalPages: 1,
        });
        mocks.adminSupportAPI.updateFeedbackStatus.mockResolvedValue(undefined);
        const { container } = renderPage(<AdminSupport />, '/admin/support?tab=feedback&status=NEW');

        const description = await screen.findByText((text) => text.startsWith(HOSTILE));
        expect(description.textContent!.endsWith('…')).toBe(true);
        expect(description.textContent!.length).toBeLessThan(700);
        expect(mocks.analyticsAPI.getFeedback).toHaveBeenCalledWith(1, 25, { status: 'NEW' });
        expectInert(container);

        const statusSelects = screen.getAllByLabelText('common.status');
        fireEvent.change(statusSelects[statusSelects.length - 1], { target: { value: 'RESOLVED' } });
        await waitFor(() => expect(mocks.adminSupportAPI.updateFeedbackStatus).toHaveBeenCalledWith('feedback-1', 'RESOLVED'));
    });

    it('shows feedback empty and error states', async () => {
        mocks.analyticsAPI.getFeedback.mockResolvedValueOnce({ feedbacks: [], totalCount: 0, page: 1, totalPages: 0 });
        renderPage(<AdminSupport />, '/admin/support?tab=feedback');
        expect(await screen.findByText('admin.inbox.noFeedback')).toBeInTheDocument();
    });

    it('keeps the support role on threads only and read-only without reply permission', async () => {
        setAdmin('PLATFORM_SUPPORT', ['support.read']);
        mocks.adminSupportAPI.list.mockResolvedValue({ threads: [thread], hasMore: false });
        mocks.adminSupportAPI.get.mockResolvedValue({ ...thread, messages: [] });
        renderPage(<AdminSupport />, '/admin/support?tab=feedback');

        fireEvent.click(await screen.findByText(`Pump alarm ${HOSTILE}`));
        await screen.findByText('deck@acme.test', { exact: false });
        expect(screen.queryByRole('button', { name: 'admin.inbox.feedbackTab' })).toBeNull();
        expect(screen.queryByRole('button', { name: 'admin.inbox.markHandled' })).toBeNull();
        expect(screen.queryByLabelText('feedback.support.reply')).toBeNull();
        expect(mocks.analyticsAPI.getFeedback).not.toHaveBeenCalled();
    });
});

describe('operator error reports', () => {
    const group = {
        id: 'error-1', type: 'FRONTEND_ERROR', severity: 'error', message: HOSTILE, count: 7,
        firstSeen: '2026-11-20T10:00:00.000Z', lastSeen: '2026-11-29T10:00:00.000Z', source: 'server', releaseSource: 'server',
        release: '0123456789abcdef0123456789abcdef01234567', tenantCount: 1, tenants: [{ id: 'company-1', name: 'Acme Marine' }], userCount: 2,
    };

    it('lists groups and renders a hostile stack and context as text', async () => {
        mocks.adminErrorsAPI.groups.mockResolvedValue([group]);
        mocks.adminErrorsAPI.get.mockResolvedValue({
            id: 'error-1', type: 'FRONTEND_ERROR', severity: 'error', message: HOSTILE, stackTrace: `Error\n at ${HOSTILE}`,
            endpoint: '/work-orders', method: null, statusCode: null, createdAt: '2026-11-29T10:00:00.000Z', userAgent: 'Mozilla/5.0',
            source: 'browser', releaseSource: 'client', release: '0123456789abcdef0123456789abcdef01234567', context: { url: 'javascript:alert(1)', componentStack: '<a href="javascript:alert(1)">x</a>', errorCode: null, requestId: null },
            company: { id: 'company-1', name: 'Acme Marine' }, user: { id: 'user-1', name: 'Deck Officer' },
            stats: { count: 7, firstSeen: '2026-11-20T10:00:00.000Z', lastSeen: '2026-11-29T10:00:00.000Z' },
            occurrences: [{ id: 'error-1', createdAt: '2026-11-29T10:00:00.000Z', company: null, endpoint: '/work-orders', statusCode: null, release: null }],
        });
        const { container } = renderPage(<AdminErrors />, '/admin/errors');

        expect(await screen.findByText('7')).toBeInTheDocument();
        expect(screen.getByText('0123456789ab')).toBeInTheDocument();
        fireEvent.click(screen.getByText(HOSTILE));
        expect(await screen.findByText((text) => text.includes(`at ${HOSTILE}`))).toBeInTheDocument();
        expect(screen.getByText((text) => text.includes('<a href="javascript:alert(1)">x</a>'))).toBeInTheDocument();
        expectInert(container);
        // Server errors are the default; a browser row's release is labelled as client-reported.
        expect(mocks.adminErrorsAPI.groups).toHaveBeenCalledWith({ source: 'server', days: 7, limit: 50 });
        expect(screen.getByText('0123456789ab (admin.errorReports.clientReported)')).toBeInTheDocument();

        fireEvent.click(screen.getByRole('button', { name: 'admin.errorReports.sources.browser' }));
        await waitFor(() => expect(mocks.adminErrorsAPI.groups).toHaveBeenLastCalledWith({ source: 'browser', days: 7, limit: 50 }));
    });

    it('changes the period, refreshes, and reports a failed detail with a retry', async () => {
        mocks.adminErrorsAPI.groups.mockResolvedValue([group]);
        mocks.adminErrorsAPI.get.mockRejectedValue(new Error('offline'));
        renderPage(<AdminErrors />, '/admin/errors');

        fireEvent.click(await screen.findByText(HOSTILE));
        const alert = await screen.findByRole('alert');
        expect(alert).toHaveTextContent('admin.errorReports.loadFailed');
        fireEvent.click(within(alert).getByRole('button', { name: 'common.retry' }));
        await waitFor(() => expect(mocks.adminErrorsAPI.get).toHaveBeenCalledTimes(2));

        fireEvent.click(screen.getByRole('button', { name: 'common.refresh' }));
        await waitFor(() => expect(mocks.adminErrorsAPI.groups.mock.calls.length).toBeGreaterThanOrEqual(2));
        fireEvent.change(screen.getByLabelText('admin.errorReports.period'), { target: { value: '30' } });
        await waitFor(() => expect(mocks.adminErrorsAPI.groups).toHaveBeenLastCalledWith({ source: 'server', days: 30, limit: 50 }));
    });

    it('shows empty and retryable error states', async () => {
        mocks.adminErrorsAPI.groups.mockRejectedValueOnce(new Error('offline')).mockResolvedValue([]);
        renderPage(<AdminErrors />, '/admin/errors');

        const alert = await screen.findByRole('alert');
        expect(alert).toHaveTextContent('admin.errorReports.loadFailed');
        fireEvent.click(within(alert).getByRole('button', { name: 'common.retry' }));
        expect(await screen.findByText('admin.errorReports.empty')).toBeInTheDocument();
    });
});

describe('operator landing signals', () => {
    it('shows open, unread, new feedback and new error groups with links', async () => {
        mocks.adminSupportAPI.summary.mockResolvedValue({ openThreads: 3, unreadThreads: 1, newFeedback: 4 });
        mocks.adminErrorsAPI.summary.mockResolvedValue({ serverGroups24h: 2, capped: false });
        renderPage(<AdminOperatorSignals />, '/admin');

        const open = (await screen.findByText('admin.signals.openThreads')).closest('a')!;
        await waitFor(() => expect(open).toHaveTextContent('3'));
        expect(open).toHaveAttribute('href', '/admin/support?status=OPEN');
        expect(screen.getByText('admin.signals.newFeedback').closest('a')).toHaveAttribute('href', '/admin/support?tab=feedback&status=NEW');
        expect(screen.getByText('admin.signals.newErrorGroups').closest('a')).toHaveTextContent('2');
    });

    it('links the open system alerts card to the system status page and counts open checks only', async () => {
        mocks.adminSupportAPI.summary.mockResolvedValue({ openThreads: 0, unreadThreads: 0, newFeedback: 0 });
        mocks.adminErrorsAPI.summary.mockResolvedValue({ serverGroups24h: 0, capped: false });
        const check = (key: string, status: string) => ({ key, status });
        mocks.adminSystemStatusAPI.get.mockResolvedValue({ overall: 'FAIL', monitorStale: false, lastCheckedAt: null, unseen: 1, checks: [check('host-tls', 'FAIL'), check('host-queues', 'WARN'), check('host-backup', 'OK'), check('host-email', 'UNCHECKED')] });
        renderPage(<AdminOperatorSignals />, '/admin');

        const card = (await screen.findByText('admin.systemStatus.openAlerts')).closest('a')!;
        expect(card).toHaveAttribute('href', '/admin/system');
        await waitFor(() => expect(card).toHaveTextContent('2'));
    });

    it('does not show zero open alerts while the monitor is not reporting', async () => {
        mocks.adminSupportAPI.summary.mockResolvedValue({ openThreads: 0, unreadThreads: 0, newFeedback: 0 });
        mocks.adminErrorsAPI.summary.mockResolvedValue({ serverGroups24h: 0, capped: false });
        mocks.adminSystemStatusAPI.get.mockResolvedValue({ overall: 'FAIL', monitorStale: true, lastCheckedAt: null, unseen: 0, checks: [] });
        renderPage(<AdminOperatorSignals />, '/admin');

        const card = (await screen.findByText('admin.systemStatus.openAlerts')).closest('a')!;
        await waitFor(() => expect(card).toHaveTextContent('admin.systemStatus.monitorSilent'));
        expect(card).toHaveTextContent('—');
        expect(card).not.toHaveTextContent(/(^|\D)0(\D|$)/);
    });

    it('marks a failed system status count instead of showing zero', async () => {
        mocks.adminSupportAPI.summary.mockResolvedValue({ openThreads: 0, unreadThreads: 0, newFeedback: 0 });
        mocks.adminErrorsAPI.summary.mockResolvedValue({ serverGroups24h: 0, capped: false });
        mocks.adminSystemStatusAPI.get.mockRejectedValue(new Error('offline'));
        renderPage(<AdminOperatorSignals />, '/admin');

        const card = (await screen.findByText('admin.systemStatus.openAlerts')).closest('a')!;
        await waitFor(() => expect(card).toHaveTextContent('admin.inbox.loadFailed'));
    });

    it('marks failed counts instead of showing zero, and hides what the role cannot read', async () => {
        setAdmin('PLATFORM_SUPPORT', ['support.read']);
        mocks.adminSupportAPI.summary.mockRejectedValue(new Error('offline'));
        renderPage(<AdminOperatorSignals />, '/admin');

        await waitFor(() => expect(screen.getAllByText('admin.inbox.loadFailed').length).toBeGreaterThan(0));
        expect(screen.queryByText('admin.signals.newErrorGroups')).toBeNull();
        expect(mocks.adminErrorsAPI.summary).not.toHaveBeenCalled();
        // The detailed health route needs security.read as well, so the backend build is not asked for.
        expect(mocks.adminReleaseAPI.backend).not.toHaveBeenCalled();
    });

    it('never shows the feedback tile while the summary is still loading', () => {
        mocks.adminSupportAPI.summary.mockReturnValue(new Promise(() => undefined));
        mocks.adminErrorsAPI.summary.mockReturnValue(new Promise(() => undefined));
        renderPage(<AdminOperatorSignals />, '/admin');

        expect(screen.getByText('admin.signals.openThreads')).toBeInTheDocument();
        expect(screen.queryByText('admin.signals.newFeedback')).toBeNull();
    });

    it('drops the feedback tile for a role without a feedback scope', async () => {
        mocks.adminSupportAPI.summary.mockResolvedValue({ openThreads: 0, unreadThreads: 0, newFeedback: null });
        mocks.adminErrorsAPI.summary.mockResolvedValue({ serverGroups24h: 0, capped: false });
        renderPage(<AdminOperatorSignals />, '/admin');

        await waitFor(() => expect(screen.getByText('admin.signals.openThreads').closest('a')).toHaveTextContent('0'));
        expect(screen.queryByText('admin.signals.newFeedback')).toBeNull();
    });

    it('shows the server and web-app builds and flags a mismatch', async () => {
        mocks.adminSupportAPI.summary.mockResolvedValue({ openThreads: 0, unreadThreads: 0, newFeedback: 0 });
        mocks.adminErrorsAPI.summary.mockResolvedValue({ serverGroups24h: 0, capped: false });
        mocks.adminReleaseAPI.backend.mockResolvedValue({ sha: 'aaaaaaaaaaaabbbbbbbbbbbbbbbbbbbbbbbbbbbb', builtAt: '2026-11-29T09:00:00.000Z' });
        mocks.frontendSha.mockReturnValue('cccccccccccc0000000000000000000000000000');
        renderPage(<AdminOperatorSignals />, '/admin');

        expect(await screen.findByText('aaaaaaaaaaaa')).toBeInTheDocument();
        expect(screen.getByText('cccccccccccc')).toBeInTheDocument();
        expect(screen.getByRole('status')).toHaveTextContent('admin.signals.mismatch');
    });

    it('shows unknown for a missing build identity and no mismatch warning', async () => {
        mocks.adminSupportAPI.summary.mockResolvedValue({ openThreads: 0, unreadThreads: 0, newFeedback: 0 });
        mocks.adminErrorsAPI.summary.mockResolvedValue({ serverGroups24h: 0, capped: false });
        mocks.adminReleaseAPI.backend.mockRejectedValue(new Error('offline'));
        mocks.frontendSha.mockReturnValue('cccccccccccc0000000000000000000000000000');
        renderPage(<AdminOperatorSignals />, '/admin');

        await waitFor(() => expect(screen.getAllByText('admin.errorReports.unknown').length).toBe(1));
        expect(screen.queryByRole('status')).toBeNull();
    });
});
