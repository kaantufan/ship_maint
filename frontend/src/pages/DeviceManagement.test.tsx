import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

interface QueryOptions {
    queryFn: () => Promise<unknown>;
}

interface MutationOptions {
    mutationFn: (id: string) => Promise<unknown>;
    onSuccess: () => void;
    onError: (error: unknown) => void;
}

const {
    list,
    forceRemove,
    invalidateQueries,
    toastSuccess,
    toastError,
    queryState,
    mutationState,
} = vi.hoisted(() => ({
    list: vi.fn(),
    forceRemove: vi.fn(),
    invalidateQueries: vi.fn(),
    toastSuccess: vi.fn(),
    toastError: vi.fn(),
    queryState: {
        data: undefined as unknown,
        isLoading: false,
    },
    mutationState: {
        isPending: false,
        options: undefined as MutationOptions | undefined,
    },
}));

vi.mock('@tanstack/react-query', () => ({
    useQueryClient: () => ({ invalidateQueries }),
    useQuery: (options: QueryOptions) => {
        void options.queryFn();
        return queryState;
    },
    useMutation: (options: MutationOptions) => {
        mutationState.options = options;
        return {
            isPending: mutationState.isPending,
            mutate: (id: string) => {
                void options.mutationFn(id).then(options.onSuccess).catch(options.onError);
            },
        };
    },
}));
vi.mock('../services/api', () => ({ devicesAPI: { list, forceRemove } }));
vi.mock('react-hot-toast', () => ({
    default: { success: toastSuccess, error: toastError },
}));
vi.mock('react-i18next', () => ({
    useTranslation: () => ({
        t: (key: string, values?: Record<string, unknown>) => (
            values ? `${key}:${JSON.stringify(values)}` : key
        ),
    }),
}));
vi.mock('../components/ConfirmDialog', () => ({
    default: ({ isOpen, onClose, onConfirm, title, message, confirmText }: {
        isOpen: boolean;
        onClose: () => void;
        onConfirm: () => void;
        title: string;
        message: string;
        confirmText: string;
    }) => isOpen ? (
        <div role="dialog" aria-label={title}>
            <p>{message}</p>
            <button type="button" onClick={onConfirm}>{confirmText}</button>
            <button type="button" onClick={onClose}>cancel-device-remove</button>
        </div>
    ) : null,
}));

import DeviceManagement from './DeviceManagement';

function device(
    id: string,
    type: string,
    lastActiveAt: string,
    isCurrent = false,
    lastIpAddress = '',
) {
    return {
        id,
        deviceName: `Device ${id}`,
        deviceType: type,
        browser: null,
        os: null,
        ipAddress: `10.0.0.${id}`,
        lastIpAddress,
        lastActiveAt,
        createdAt: '2026-01-01T00:00:00.000Z',
        isCurrent,
    };
}

describe('DeviceManagement', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        vi.spyOn(Date, 'now').mockReturnValue(
            new Date('2026-07-30T10:00:00.000Z').getTime(),
        );
        queryState.data = { data: [] };
        queryState.isLoading = false;
        mutationState.isPending = false;
        list.mockResolvedValue({ data: [] });
        forceRemove.mockResolvedValue({});
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('renders loading and empty device states', () => {
        queryState.isLoading = true;
        const { rerender } = render(<DeviceManagement />);
        expect(list).toHaveBeenCalled();
        expect(document.querySelector('.animate-spin')).toBeTruthy();

        queryState.isLoading = false;
        rerender(<DeviceManagement />);
        expect(screen.getByText('devices.noDevices')).toBeTruthy();
        expect(screen.getByText('devices.emptyHint')).toBeTruthy();
    });

    it('renders device types, current state, IP fallback and every time range', () => {
        queryState.data = {
            data: [
                device('1', 'mobile', '2026-07-30T09:59:30.000Z', true, '192.0.2.1'),
                device('2', 'tablet', '2026-07-30T09:45:00.000Z'),
                device('3', 'desktop', '2026-07-30T07:00:00.000Z'),
                device('4', 'unknown', '2026-07-27T10:00:00.000Z'),
                device('5', 'desktop', '2026-05-01T10:00:00.000Z'),
            ],
        };
        render(<DeviceManagement />);

        expect(screen.getByText('devices.currentDevice')).toBeTruthy();
        expect(screen.getByText('192.0.2.1')).toBeTruthy();
        expect(screen.getByText('10.0.0.2')).toBeTruthy();
        expect(screen.getByText('workOrders_comments_justNow')).toBeTruthy();
        expect(screen.getByText('common_time_minutesAgo:{"count":15}')).toBeTruthy();
        expect(screen.getByText('workOrders_comments_hoursAgo:{"count":3}')).toBeTruthy();
        expect(screen.getByText('workOrders_comments_daysAgo:{"count":3}')).toBeTruthy();
        expect(screen.getByText('May 1')).toBeTruthy();
        expect(screen.getAllByTitle('devices.removeDevice')).toHaveLength(4);
    });

    it('opens, cancels and confirms device removal with query invalidation', async () => {
        queryState.data = {
            data: [device('1', 'desktop', '2026-07-30T09:00:00.000Z')],
        };
        render(<DeviceManagement />);
        fireEvent.click(screen.getByTitle('devices.removeDevice'));
        expect(screen.getByRole('dialog', { name: 'devices.revokeSession' })).toBeTruthy();
        fireEvent.click(screen.getByText('cancel-device-remove'));
        expect(screen.queryByRole('dialog')).toBeNull();

        fireEvent.click(screen.getByTitle('devices.removeDevice'));
        fireEvent.click(screen.getByText('common.delete'));
        await waitFor(() => expect(forceRemove).toHaveBeenCalledWith('1'));
        expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: ['devices'] });
        expect(toastSuccess).toHaveBeenCalledWith('devices.removed');
        expect(screen.queryByRole('dialog')).toBeNull();
    });

    it('reports canonical and fallback removal errors and pending state', async () => {
        forceRemove
            .mockRejectedValueOnce({ response: { data: { error: 'Session protected' } } })
            .mockRejectedValueOnce(new Error('offline'));
        queryState.data = {
            data: [device('1', 'desktop', '2026-07-30T09:00:00.000Z')],
        };
        const { rerender } = render(<DeviceManagement />);
        fireEvent.click(screen.getByTitle('devices.removeDevice'));
        fireEvent.click(screen.getByText('common.delete'));
        await waitFor(() => expect(toastError).toHaveBeenCalledWith('Session protected'));

        fireEvent.click(screen.getByTitle('devices.removeDevice'));
        fireEvent.click(screen.getByText('common.delete'));
        await waitFor(() => expect(toastError).toHaveBeenCalledWith('devices.removeFailed'));

        mutationState.isPending = true;
        rerender(<DeviceManagement />);
        expect(screen.getByText('devices.title')).toBeTruthy();
    });
});
