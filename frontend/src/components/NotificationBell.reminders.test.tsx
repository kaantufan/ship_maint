import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const { notificationsAPI, procurementInboxAPI } = vi.hoisted(() => ({
    notificationsAPI: {
        getUnreadCount: vi.fn(),
        getAll: vi.fn(),
        markAsRead: vi.fn(),
        markAllRead: vi.fn(),
        delete: vi.fn(),
        authorizeAction: vi.fn(),
    },
    procurementInboxAPI: { count: vi.fn() },
}));

vi.mock('../services/api', () => ({ notificationsAPI, procurementInboxAPI }));
vi.mock('../hooks/useCapabilities', () => ({ useCapabilities: () => ({ can: () => false }) }));
vi.mock('../store/authStore', () => ({
    useAuthStore: (selector: (state: { user: { id: string } }) => unknown) => selector({ user: { id: 'user-1' } }),
}));
vi.mock('../lib/format', () => ({
    formatDate: (value: string | null) => `fmt(${value})`,
    formatNumber: (value: number) => `num(${value})`,
}));
// Real templates for the placeholder tests: a missing value stays as "{{name}}", like i18next does.
const TEMPLATES: Record<string, string> = {
    'notifications.events.lowStock.title': 'Low stock: {{item}}',
    'notifications.events.lowStock.message': '{{item}} is at {{stock}}',
    'notifications.events.maintenanceOverdue.title': 'Overdue: {{part}}',
    'notifications.events.maintenanceOverdue.message': '{{part}} is {{days}} days overdue',
};
// Stand-in translator: shows which key and values were used, so the test needs no locale bundle.
vi.mock('react-i18next', () => ({
    useTranslation: () => ({
        t: (key: string, values?: Record<string, unknown>) => (TEMPLATES[key]
            ? TEMPLATES[key].replace(/\{\{(\w+)\}\}/g, (match, name: string) => (values?.[name] === undefined ? match : String(values[name])))
            : values
                ? `${key}[${['name', 'facility', 'days', 'date', 'part', 'hours', 'number'].map((name) => values[name]).filter((value) => value !== undefined).join('|')}]`
                : key),
        // Event keys exist, except the message of an event whose stored message holds only names.
        // auth.logout.* exists too: a real key outside the two notification subtrees.
        i18n: {
            exists: (key: string) => key.startsWith('notifications.reminders.')
                || key.startsWith('auth.logout.')
                || (key.startsWith('notifications.events.') && key !== 'notifications.events.workOrderAssigned.message'),
        },
    }),
}));

import i18next from 'i18next';
import NotificationBell from './NotificationBell';

function reminder(overrides: Record<string, unknown> = {}) {
    return {
        id: 'n-1',
        type: 'CERTIFICATE_EXPIRED',
        title: 'Certificate expired: IOPP',
        message: 'IOPP (Vessel One) expired on 2026-11-20.',
        isRead: true,
        createdAt: new Date().toISOString(),
        metadata: {
            actionUrl: '/certificates/c-1',
            i18nKey: 'notifications.reminders.certificateExpired',
            i18nParams: { name: 'IOPP', facility: 'Vessel One', days: -9, date: '2026-11-20T00:00:00.000Z' },
        },
        ...overrides,
    };
}

async function openBell(items: unknown[]) {
    notificationsAPI.getAll.mockResolvedValue({ data: items, unreadCount: 0 });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={client}><NotificationBell /></QueryClientProvider>);
    fireEvent.click(await screen.findByRole('button', { name: /notifications/i }));
}

describe('NotificationBell reminder text', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        notificationsAPI.getUnreadCount.mockResolvedValue({ data: { count: 0 } });
        procurementInboxAPI.count.mockResolvedValue({ data: { count: 0 } });
    });

    it('renders a reminder from its translation key and values instead of the stored English', async () => {
        await openBell([reminder()]);

        expect(await screen.findByText('notifications.reminders.certificateExpired.title[IOPP|Vessel One|num(-9)|fmt(2026-11-20T00:00:00.000Z)]'))
            .toBeInTheDocument();
        expect(screen.getByText('notifications.reminders.certificateExpired.message[IOPP|Vessel One|num(-9)|fmt(2026-11-20T00:00:00.000Z)]'))
            .toBeInTheDocument();
        expect(screen.queryByText('Certificate expired: IOPP')).not.toBeInTheDocument();
    });

    it('names a survey without a description by its translated type', async () => {
        await openBell([reminder({
            type: 'SURVEY_OVERDUE',
            metadata: {
                i18nKey: 'notifications.reminders.surveyOverdue',
                i18nParams: { name: 'ANNUAL', surveyType: 'ANNUAL', facility: 'Vessel One', days: -2, date: '2026-11-27T00:00:00.000Z' },
            },
        })]);

        expect(await screen.findByText(/^notifications\.reminders\.surveyOverdue\.title\[surveys\./)).toBeInTheDocument();
    });

    it('keeps the stored text for other notifications and for keys outside the reminder set', async () => {
        await openBell([
            reminder({ id: 'n-2', title: 'Approval needed', message: 'A part was requested', metadata: { actionUrl: '/material-requests/r-1' } }),
            // auth.logout.title exists, so only the prefix guard keeps it out.
            reminder({ id: 'n-3', title: 'Stored title', message: 'Stored message', metadata: { i18nKey: 'auth.logout', i18nParams: {} } }),
        ]);

        expect(await screen.findByText('Approval needed')).toBeInTheDocument();
        expect(screen.getByText('A part was requested')).toBeInTheDocument();
        expect(screen.getByText('Stored title')).toBeInTheDocument();
        expect(screen.getByText('Stored message')).toBeInTheDocument();
    });
});

describe('NotificationBell event text', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        notificationsAPI.getUnreadCount.mockResolvedValue({ data: { count: 0 } });
        procurementInboxAPI.count.mockResolvedValue({ data: { count: 0 } });
    });

    it('renders an event from its key, with numbers in the reader format and non-text values dropped', async () => {
        await openBell([reminder({
            type: 'RUNNING_HOURS_OVERDUE',
            title: 'Hours Overdue: Main engine',
            message: 'Main engine running hours maintenance is 12 hours overdue (Vessel One -> Propulsion)',
            metadata: {
                partId: 'p-1',
                i18nKey: 'notifications.events.runningHoursOverdue',
                i18nParams: { part: 'Main engine', facility: 'Vessel One', hours: 1200, name: { nested: true } },
            },
        })]);

        expect(await screen.findByText('notifications.events.runningHoursOverdue.title[Vessel One|fmt(null)|Main engine|num(1200)]'))
            .toBeInTheDocument();
        expect(screen.getByText('notifications.events.runningHoursOverdue.message[Vessel One|fmt(null)|Main engine|num(1200)]'))
            .toBeInTheDocument();
        expect(screen.queryByText(/Hours Overdue/)).not.toBeInTheDocument();
    });

    it('translates only the title when the event has no message key, keeping the stored message', async () => {
        await openBell([reminder({
            type: 'WORK_ORDER_ASSIGNED',
            title: 'Work Order Assigned to You',
            message: 'WO-0042 - Replace fuel filter',
            metadata: { workOrderId: 'wo-1', i18nKey: 'notifications.events.workOrderAssigned', i18nParams: {} },
        })]);

        expect(await screen.findByText('notifications.events.workOrderAssigned.title[fmt(null)]')).toBeInTheDocument();
        expect(screen.getByText('WO-0042 - Replace fuel filter')).toBeInTheDocument();
        expect(screen.queryByText('Work Order Assigned to You')).not.toBeInTheDocument();
    });
});

describe('NotificationBell placeholder safety', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        notificationsAPI.getUnreadCount.mockResolvedValue({ data: { count: 0 } });
        procurementInboxAPI.count.mockResolvedValue({ data: { count: 0 } });
    });

    it('relies on i18next leaving a missing value as its placeholder', async () => {
        const probe = i18next.createInstance();
        await probe.init({ lng: 'en', resources: { en: { translation: { probe: 'Due in {{hours}} hours' } } } });
        expect(probe.t('probe', {})).toBe('Due in {{hours}} hours');
    });

    it('shows the stored text when a param the text needs was not stored', async () => {
        await openBell([reminder({
            type: 'LOW_STOCK',
            title: 'Low Stock Warning',
            message: 'Filter stock is at 1 (minimum 2)',
            metadata: { i18nKey: 'notifications.events.lowStock', i18nParams: { item: 'Filter' } },
        })]);

        expect(await screen.findByText('Low Stock Warning')).toBeInTheDocument();
        expect(screen.getByText('Filter stock is at 1 (minimum 2)')).toBeInTheDocument();
        expect(screen.queryByText(/\{\{/)).not.toBeInTheDocument();
    });

    it('shows the stored text when a number param is not finite', async () => {
        await openBell([reminder({
            type: 'MAINTENANCE_OVERDUE',
            title: 'Overdue: Pump',
            message: 'Pump maintenance is 3 days overdue (Vessel -> Cooling)',
            metadata: { i18nKey: 'notifications.events.maintenanceOverdue', i18nParams: { part: 'Pump', days: Number.NaN } },
        })]);

        expect(await screen.findByText('Overdue: Pump')).toBeInTheDocument();
        expect(screen.getByText('Pump maintenance is 3 days overdue (Vessel -> Cooling)')).toBeInTheDocument();
        expect(screen.queryByText(/\{\{/)).not.toBeInTheDocument();
    });

    it('translates when every param is present', async () => {
        await openBell([reminder({
            type: 'LOW_STOCK',
            title: 'Low Stock Warning',
            message: 'Filter stock is at 1 (minimum 2)',
            metadata: { i18nKey: 'notifications.events.lowStock', i18nParams: { item: 'Filter', stock: '1' } },
        })]);

        expect(await screen.findByText('Low stock: Filter')).toBeInTheDocument();
        expect(screen.getByText('Filter is at 1')).toBeInTheDocument();
    });
});

