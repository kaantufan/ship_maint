import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import type { AdminSystemStatus as StatusData, AdminSystemStatusCheck } from '../../services/adminApi';

const mocks = vi.hoisted(() => ({
    t: (key: string, values?: Record<string, unknown>) => (values ? `${key}:${JSON.stringify(values)}` : key),
    adminSystemStatusAPI: { get: vi.fn(), markSeen: vi.fn() },
}));

vi.mock('../../services/adminApi', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../../services/adminApi')>();
    return { ADMIN_SYSTEM_STATUS_KEY: actual.ADMIN_SYSTEM_STATUS_KEY, adminSystemStatusAPI: mocks.adminSystemStatusAPI };
});
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: mocks.t, i18n: { language: 'en' } }) }));

import AdminSystemStatus from './AdminSystemStatus';

const NOW = Date.now();
const ago = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();

function check(key: string, patch: Partial<AdminSystemStatusCheck> = {}): AdminSystemStatusCheck {
    return {
        key, group: 'host', status: 'OK', stale: false, parts: {}, values: {}, openedAt: null, lastSeenAt: null, lastOkAt: ago(1),
        lastCheckedAt: ago(1), occurrences: 0, reopenCount: 0, seenAt: null, resolvedAt: null, ...patch,
    };
}

function status(patch: Partial<StatusData> = {}): StatusData {
    return { overall: 'OK', monitorStale: false, lastCheckedAt: ago(1), unseen: 0, checks: [check('host-access'), check('host-tls')], ...patch };
}

function renderPage(ui: ReactNode = <AdminSystemStatus />) {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    return render(<QueryClientProvider client={client}><MemoryRouter>{ui}</MemoryRouter></QueryClientProvider>);
}

beforeEach(() => {
    vi.resetAllMocks();
    mocks.adminSystemStatusAPI.markSeen.mockResolvedValue(undefined);
});

describe('admin system status page', () => {
    it('says everything passed, with the level written out, when all checks are fresh and OK', async () => {
        mocks.adminSystemStatusAPI.get.mockResolvedValue(status());
        renderPage();

        const banner = await screen.findByRole('status');
        expect(banner).toHaveTextContent('admin.systemStatus.levels.OK');
        expect(banner).toHaveTextContent('admin.systemStatus.banner.ok');
        expect(screen.getByText('admin.systemStatus.noAlerts')).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'admin.systemStatus.markAllSeen' })).toBeNull();
    });

    it('never shows an unchecked or stale check as OK', async () => {
        mocks.adminSystemStatusAPI.get.mockResolvedValue(status({
            checks: [check('host-access'), check('host-tls', { status: 'UNCHECKED', stale: true, lastOkAt: null, lastCheckedAt: null }), check('host-backup', { stale: true })],
        }));
        renderPage();

        const list = within(await screen.findByLabelText('admin.systemStatus.sections.checks'));
        expect(list.getAllByText('admin.systemStatus.levels.UNCHECKED')).toHaveLength(2);
        expect(list.getAllByText('admin.systemStatus.levels.OK')).toHaveLength(1);
        expect(screen.getByRole('status')).toHaveTextContent('admin.systemStatus.banner.warn:{"count":2}');
        expect(list.getAllByText(/admin.systemStatus.never/).length).toBeGreaterThan(0);
    });

    it('lists failing alerts first with their failing parts and numbers, and marks one seen', async () => {
        mocks.adminSystemStatusAPI.get.mockResolvedValue(status({
            overall: 'FAIL',
            unseen: 2,
            checks: [
                check('host-queues', { status: 'WARN', parts: { bullmq: 'WARN', scheduler: 'OK' }, openedAt: ago(30), lastSeenAt: ago(1), occurrences: 6 }),
                check('host-resources', { status: 'FAIL', parts: { disk: 'FAIL', memory: 'OK' }, values: { disk: 93, memory: 40 }, openedAt: ago(10), lastSeenAt: ago(1), occurrences: 2, reopenCount: 1 }),
                check('host-containers', { status: 'FAIL', parts: { worker: 'FAIL', db: 'OK' }, seenAt: ago(1) }),
            ],
        }));
        renderPage();

        const alerts = within(await screen.findByLabelText('admin.systemStatus.sections.alerts'));
        const rows = alerts.getAllByRole('listitem');
        expect(rows).toHaveLength(3);
        expect(rows[0]).toHaveTextContent('admin.systemStatus.levels.FAIL');
        expect(rows[1]).toHaveTextContent('admin.systemStatus.levels.FAIL');
        expect(rows[2]).toHaveTextContent('admin.systemStatus.levels.WARN');
        const disk = rows.find((row) => row.textContent?.includes('host-resources'))!;
        expect(disk).toHaveTextContent('admin.systemStatus.parts.disk (93%)');
        expect(disk).not.toHaveTextContent('admin.systemStatus.parts.memory');
        expect(disk).toHaveTextContent('admin.systemStatus.reopened:{"count":1}');
        // Container names are identifiers and are shown as they are; a seen row has no button.
        const containers = rows.find((row) => row.textContent?.includes('host-containers'))!;
        expect(containers).toHaveTextContent('worker');
        expect(within(containers).queryByRole('button')).toBeNull();
        expect(containers).toHaveTextContent('admin.systemStatus.seen');
        expect(screen.getByRole('status')).toHaveTextContent('admin.systemStatus.banner.fail:{"count":2}');

        fireEvent.click(within(disk).getByRole('button', { name: 'admin.systemStatus.markSeen' }));
        await waitFor(() => expect(mocks.adminSystemStatusAPI.markSeen).toHaveBeenCalledWith(['host-resources']));
        await waitFor(() => expect(mocks.adminSystemStatusAPI.get).toHaveBeenCalledTimes(2));
    });

    it('marks everything seen in one call', async () => {
        mocks.adminSystemStatusAPI.get.mockResolvedValue(status({ unseen: 1, checks: [check('host-tls', { status: 'WARN', parts: { tls: 'WARN' } })] }));
        renderPage();

        fireEvent.click(await screen.findByRole('button', { name: 'admin.systemStatus.markAllSeen' }));
        await waitFor(() => expect(mocks.adminSystemStatusAPI.markSeen).toHaveBeenCalledWith(undefined));
    });

    it('shows a retryable message when marking fails', async () => {
        mocks.adminSystemStatusAPI.get.mockResolvedValue(status({ unseen: 1, checks: [check('host-tls', { status: 'WARN', parts: { tls: 'WARN' } })] }));
        mocks.adminSystemStatusAPI.markSeen.mockRejectedValue(new Error('offline'));
        renderPage();

        fireEvent.click(await screen.findByRole('button', { name: 'admin.systemStatus.markAllSeen' }));
        expect(await screen.findByText('admin.systemStatus.markFailed')).toBeInTheDocument();
    });

    it('shows app error and AI figures as sentences and links the error count to the error reports', async () => {
        mocks.adminSystemStatusAPI.get.mockResolvedValue(status({
            checks: [
                check('app-errors', { group: 'app', status: 'FAIL', values: { count15m: 12 } }),
                check('app-ai', { group: 'external', status: 'WARN', values: { calls30m: 10, failed30m: 6 } }),
            ],
        }));
        renderPage();

        const alerts = within(await screen.findByLabelText('admin.systemStatus.sections.alerts'));
        expect(alerts.getByText('admin.systemStatus.errorCount:{"count":12}')).toBeInTheDocument();
        expect(alerts.getByText('admin.systemStatus.aiCalls:{"failed":6,"calls":10}')).toBeInTheDocument();
        expect(alerts.getByRole('link', { name: 'admin.systemStatus.openErrorReports' })).toHaveAttribute('href', '/admin/errors');
    });

    it('lists checks resolved in the last 7 days and hides older ones', async () => {
        mocks.adminSystemStatusAPI.get.mockResolvedValue(status({
            checks: [
                check('host-tls', { resolvedAt: ago(60), reopenCount: 2 }),
                check('host-backup', { resolvedAt: new Date(NOW - 8 * 24 * 3_600_000).toISOString() }),
            ],
        }));
        renderPage();

        const resolved = within(await screen.findByLabelText('admin.systemStatus.sections.resolved'));
        expect(resolved.getAllByRole('listitem')).toHaveLength(1);
        expect(resolved.getByText('admin.systemStatus.checks.host-tls')).toBeInTheDocument();
    });

    it('turns the banner red and says so when the monitor stopped writing, or never wrote', async () => {
        mocks.adminSystemStatusAPI.get.mockResolvedValue(status({ overall: 'FAIL', monitorStale: true, lastCheckedAt: ago(40) }));
        renderPage();
        const banner = await screen.findByRole('status');
        expect(banner).toHaveTextContent('admin.systemStatus.levels.FAIL');
        expect(banner).toHaveTextContent('admin.systemStatus.banner.stale:{"minutes":40}');
    });

    it('says the monitor never wrote when there is no result at all', async () => {
        mocks.adminSystemStatusAPI.get.mockResolvedValue(status({ overall: 'FAIL', monitorStale: true, lastCheckedAt: null, checks: [check('host-tls', { status: 'UNCHECKED', stale: true, lastOkAt: null, lastCheckedAt: null })] }));
        renderPage();
        expect(await screen.findByRole('status')).toHaveTextContent('admin.systemStatus.banner.never');
    });

    it('shows a retryable error when the status cannot be loaded', async () => {
        mocks.adminSystemStatusAPI.get.mockRejectedValueOnce(new Error('offline')).mockResolvedValue(status());
        renderPage();

        const alert = await screen.findByRole('alert');
        expect(alert).toHaveTextContent('admin.systemStatus.loadFailed');
        fireEvent.click(within(alert).getByRole('button', { name: 'common.retry' }));
        expect(await screen.findByText('admin.systemStatus.noAlerts')).toBeInTheDocument();
    });
});
