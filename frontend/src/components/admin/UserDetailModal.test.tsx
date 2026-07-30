import { fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { getUserDetails, queryState, toastSuccess } = vi.hoisted(() => ({
    getUserDetails: vi.fn(),
    queryState: {
        data: undefined as unknown,
        isLoading: true,
    },
    toastSuccess: vi.fn(),
}));

vi.mock('@tanstack/react-query', () => ({
    useQuery: vi.fn(({ enabled, queryFn }: { enabled: boolean; queryFn: () => unknown }) => {
        if (enabled) void queryFn();
        return queryState;
    }),
}));

vi.mock('../../services/adminApi', () => ({
    analyticsAPI: { getUserDetails },
}));

vi.mock('react-i18next', () => ({
    useTranslation: () => ({
        t: (key: string, values?: Record<string, unknown>) => (
            values ? `${key}:${JSON.stringify(values)}` : key
        ),
    }),
}));

vi.mock('react-hot-toast', () => ({
    default: { success: toastSuccess },
}));

import UserDetailModal from './UserDetailModal';

function workOrder(
    id: string,
    title: string,
    status: string,
    priority: string,
    dueDate?: string,
) {
    return {
        id,
        title,
        status,
        priority,
        facilityId: id === 'missing-facility' ? undefined : `facility-${id}`,
        companyId: 'company-1',
        createdAt: `2026-07-${String(Number(id.replace(/\D/g, '') || 1)).padStart(2, '0')}T10:00:00.000Z`,
        dueDate,
    };
}

function details(overrides: Record<string, unknown> = {}) {
    const future = '2099-01-01T00:00:00.000Z';
    const past = '2020-01-01T00:00:00.000Z';
    return {
        user: {
            id: 'user-42',
            name: 'Ada Lovelace',
            email: 'ada@example.com',
            role: 'ADMIN',
            status: 'APPROVED',
            createdAt: '2026-01-01T00:00:00.000Z',
            lastLoginAt: new Date().toISOString(),
        },
        companies: [{
            id: 'company-1',
            name: 'Neryth Maritime',
            userRole: 'ADMIN',
            enrolledAt: '2026-01-01T00:00:00.000Z',
        }],
        stats: {
            totalWorksCreated: 6,
            totalWorksAssigned: 7,
            completedWorks: 2,
            completionRate: 55.4,
            averageResponseTime: 12,
            activityScore: 88,
        },
        assignedWorks: [
            workOrder('1', 'Open pump', 'OPEN', 'HIGH', future),
            workOrder('2', 'Late valve', 'IN_PROGRESS', 'CRITICAL', past),
            workOrder('3', 'Done motor', 'COMPLETED', 'MEDIUM', past),
            workOrder('4', 'Cancelled fan', 'CANCELLED', 'LOW'),
            workOrder('missing-facility', 'Unknown task', 'UNKNOWN', 'UNKNOWN', future),
            workOrder('6', 'Draft task', 'DRAFT', 'MEDIUM', future),
        ],
        createdWorks: [workOrder('7', 'Created task', 'OPEN', 'LOW', future)],
        completedWorks: [workOrder('8', 'Completed task', 'COMPLETED', 'HIGH', past)],
        activityLogs: [
            { id: 'a1', action: 'WORK_ORDER_CREATED', description: 'Created', createdAt: past },
            { id: 'a2', action: 'WORK_ORDER_COMPLETED', description: 'Completed', createdAt: past },
            { id: 'a3', action: 'LOGIN', description: 'Signed in', createdAt: past },
            { id: 'a4', action: 'MAINTENANCE_RECORD', description: 'Recorded', createdAt: past },
            { id: 'a5', action: 'OTHER', description: 'Other', createdAt: past },
        ],
        activityGraph: [
            { date: '2026-07-01T00:00:00.000Z', count: 10 },
            { date: '2026-07-02T00:00:00.000Z', count: 5 },
            { date: '2026-07-03T00:00:00.000Z', count: 1 },
            { date: '2026-07-04T00:00:00.000Z', count: 0 },
        ],
        ...overrides,
    };
}

describe('UserDetailModal', () => {
    beforeEach(() => {
        getUserDetails.mockReset();
        getUserDetails.mockResolvedValue(undefined);
        toastSuccess.mockReset();
        queryState.data = undefined;
        queryState.isLoading = true;
    });

    it('loads details through the canonical admin analytics client', () => {
        render(<UserDetailModal userId="user-42" isOpen onClose={vi.fn()} />);

        expect(getUserDetails).toHaveBeenCalledOnce();
        expect(getUserDetails).toHaveBeenCalledWith('user-42');
        expect(document.querySelectorAll('.animate-pulse').length).toBeGreaterThanOrEqual(6);
    });

    it('does not request or render details while the modal is closed', () => {
        render(<UserDetailModal userId="user-42" isOpen={false} onClose={vi.fn()} />);

        expect(getUserDetails).not.toHaveBeenCalled();
        expect(screen.queryByRole('dialog')).toBeNull();
    });

    it('renders rich user data and exercises work filters, tabs, search, sorting and paging', async () => {
        queryState.data = details();
        queryState.isLoading = false;
        render(<UserDetailModal userId="user-42" isOpen onClose={vi.fn()} />);

        expect((await screen.findAllByText('Ada Lovelace')).length).toBeGreaterThan(0);
        expect(screen.getByText('Neryth Maritime')).toBeTruthy();
        expect(screen.getByText('status.OVERDUE')).toBeTruthy();
        expect(screen.getByText('Other')).toBeTruthy();

        const dialog = screen.getByRole('dialog');
        const selects = within(dialog).getAllByRole('combobox');
        fireEvent.change(selects[0], { target: { value: 'OPEN' } });
        expect(screen.getByText('Open pump')).toBeTruthy();
        expect(screen.queryByText('Late valve')).toBeNull();

        fireEvent.change(selects[0], { target: { value: 'ALL' } });
        fireEvent.change(selects[1], { target: { value: 'LOW' } });
        expect(screen.getByText('Cancelled fan')).toBeTruthy();
        fireEvent.change(selects[1], { target: { value: 'ALL' } });

        const search = screen.getByPlaceholderText('workOrders.searchPlaceholder');
        fireEvent.change(search, { target: { value: 'late' } });
        expect(screen.getByText('Late valve')).toBeTruthy();
        fireEvent.change(search, { target: { value: 'does-not-exist' } });
        expect(screen.getByText('admin.userDetail.noWorksForSearch')).toBeTruthy();
        fireEvent.change(search, { target: { value: '' } });

        fireEvent.click(screen.getByText('admin.userDetail.colWorkOrderTitle'));
        fireEvent.click(screen.getByText('admin.userDetail.colWorkOrderTitle'));
        fireEvent.click(screen.getByText('common.status'));
        fireEvent.click(screen.getByText('workOrders.priority'));
        fireEvent.click(screen.getByText('workOrders.createdAt'));

        const paginationButtons = within(dialog).getAllByRole('button').filter(
            button => button.querySelector('svg') && !button.textContent,
        );
        const enabledPagination = paginationButtons.filter(button => !button.hasAttribute('disabled'));
        if (enabledPagination.length > 0) {
            fireEvent.click(enabledPagination[enabledPagination.length - 1]);
            const nowEnabled = paginationButtons.filter(button => !button.hasAttribute('disabled'));
            fireEvent.click(nowEnabled[0]);
        }

        fireEvent.click(screen.getByRole('tab', { name: 'workOrders.completed' }));
        expect(screen.getByText('Completed task')).toBeTruthy();
        fireEvent.click(screen.getByRole('tab', { name: 'admin.userDetail.tabAll' }));
        expect(screen.getByText('Created task')).toBeTruthy();
        fireEvent.click(screen.getByRole('tab', { name: 'admin.userDetail.tabAssigned' }));

        fireEvent.click(screen.getByText('admin.userDetail.exportData'));
        expect(toastSuccess).toHaveBeenCalledWith('admin.userDetail.exportSuccess');
    });

    it('renders offline, pending, empty and missing optional states and closes from every exit', async () => {
        const onClose = vi.fn();
        queryState.data = details({
            user: {
                id: 'user-43',
                name: 'Grace Hopper',
                email: 'grace@example.com',
                role: 'VIEWER',
                status: 'PENDING',
                createdAt: '2026-01-01T00:00:00.000Z',
                lastLoginAt: null,
            },
            companies: [],
            stats: undefined,
            assignedWorks: [],
            createdWorks: [],
            completedWorks: [],
            activityLogs: [],
            activityGraph: [],
        });
        queryState.isLoading = false;
        render(<UserDetailModal userId="user-43" isOpen onClose={onClose} />);

        expect((await screen.findAllByText('Grace Hopper')).length).toBeGreaterThan(0);
        expect(screen.getByText('admin.userDetail.noWorks')).toBeTruthy();
        expect(screen.getByText('admin.userDetail.noActivity')).toBeTruthy();
        expect(screen.queryByText('admin.userDetail.lastSeen')).toBeNull();

        fireEvent.click(screen.getByText('common.close'));
        expect(onClose).toHaveBeenCalledTimes(1);

        fireEvent.click(screen.getByRole('button', { name: 'common.closeDialog' }));
        expect(onClose).toHaveBeenCalledTimes(2);
    });

    it('renders no content when the API returns no user', async () => {
        queryState.data = details({ user: undefined });
        queryState.isLoading = false;
        render(<UserDetailModal userId="" isOpen onClose={vi.fn()} />);

        expect(getUserDetails).not.toHaveBeenCalled();
        expect(await screen.findByRole('dialog')).toBeTruthy();
        expect(screen.queryByText('Ada Lovelace')).toBeNull();
    });
});
