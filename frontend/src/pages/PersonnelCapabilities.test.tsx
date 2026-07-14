import { beforeEach, describe, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';

const { mockApi, mockSelection, mockShowUndo } = vi.hoisted(() => ({
    mockApi: {
        personnel: {
            getAll: vi.fn(),
            create: vi.fn(),
            update: vi.fn(),
            delete: vi.fn(),
            inlineUpdate: vi.fn(),
            resetPassword: vi.fn(),
            bulkDelete: vi.fn(),
            resendConfirmation: vi.fn(),
            approve: vi.fn(),
        },
        ranks: { getAll: vi.fn() },
        facilities: { getAll: vi.fn() },
        parts: { getAll: vi.fn() },
    },
    mockSelection: {
        isSelectionMode: false,
        selectedIds: [] as string[],
        setSelectionMode: vi.fn(),
        toggleSelection: vi.fn(),
        isSelected: vi.fn(() => false),
        hasSelection: vi.fn(() => false),
        clearSelection: vi.fn(),
    },
    mockShowUndo: vi.fn(),
}));

vi.mock('../services/api', () => ({
    personnelAPI: mockApi.personnel,
    ranksAPI: mockApi.ranks,
    facilitiesAPI: mockApi.facilities,
    partsAPI: mockApi.parts,
}));
vi.mock('../hooks/useTerminology', () => ({
    useTerminology: () => ({ facility: 'Facility', facilities: 'Facilities' }),
}));
vi.mock('../hooks/useUndoToast', () => ({ useUndoToast: () => ({ showUndo: mockShowUndo }) }));
vi.mock('../store/selectionStore', () => ({
    useSelectionStore: Object.assign(
        () => mockSelection,
        { getState: () => mockSelection },
    ),
}));
vi.mock('react-i18next', () => ({
    useTranslation: () => ({
        t: (key: string) => ({
            'personnel.title': 'Personnel',
            'personnel.create': 'Create personnel',
            'personnel.tipDoubleClick': 'Use the Edit button',
            'personnel.active': 'Active',
            'personnel.pending': 'Pending',
            'personnel.unverified': 'Unverified',
            'personnel.approve': 'Approve',
            'personnel.resendConfirmation': 'Resend confirmation',
            'personnel.resetPassword': 'Reset password',
            'personnel.editPersonnel': 'Edit personnel',
            'personnel.newPersonnel': 'New personnel',
            'personnel.fullName': 'Full name',
            'personnel.role': 'Role',
            'personnel.rank': 'Rank',
            'personnel.facilityAssignments': 'Facility assignments',
            'personnel.deletePersonnel': 'Delete personnel',
            'personnel.deletePersonnelConfirm': 'Delete this personnel?',
            'personnel.roleTECHNICIAN': 'Technician',
            'personnel.roleMANAGER': 'Manager',
            'personnel.roleADMIN': 'Admin',
            'personnel.roleVIEWER': 'Viewer',
            'personnel.roleREQUESTER': 'Requester',
            'register.fullNamePlaceholder': 'Full name',
            'common.email': 'Email',
            'common.edit': 'Edit',
            'common.delete': 'Delete',
            'common.update': 'Update',
            'common.add': 'Add',
            'common.cancel': 'Cancel',
            'bulkActions.selectMultiple': 'Select multiple',
            'bulkActions.exitSelection': 'Exit selection',
            'bulkActions.deleteSelected': 'Delete selected',
            'bulkActions.selected': 'Selected',
            'bulkActions.cancel': 'Cancel selection',
            'undo.deleting': 'Deleting',
            'roles.TECHNICIAN': 'Technician',
        } as Record<string, string>)[key] ?? key,
    }),
}));

import Personnel from './Personnel';
import { useAuthStore, type User } from '../store/authStore';
import { appQueryClient } from '../services/queryClient';
import { queryKeys } from '../services/queryKeys';

const targetPersonnel = {
    id: 'person-1',
    name: 'Ada Lovelace',
    email: 'ada@neryth.test',
    role: 'TECHNICIAN',
    rankId: 'rank-target',
    rank: { id: 'rank-target', name: 'Technician', level: 4 },
    status: 'PENDING',
    emailVerified: false,
    facilityAssignments: [{ facilityId: 'facility-a', facility: { id: 'facility-a', name: 'Facility A' } }],
};

function makeUser(role: User['role']): User {
    return {
        id: 'actor-1',
        email: 'actor@neryth.test',
        name: 'Actor',
        role,
        companyId: 'company-1',
        companyName: 'Neryth',
        rank: role === 'MANAGER'
            ? {
                id: 'rank-manager',
                name: 'Personnel Lead',
                level: 2,
                canApprove: false,
                canManagePersonnel: true,
                maxManageableLevel: 5,
            }
            : null,
    };
}

function renderPage(client = new QueryClient({
        defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    })) {
    return render(
        <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
            <QueryClientProvider client={client}>
                <Personnel />
            </QueryClientProvider>
        </MemoryRouter>,
    );
}

describe('Personnel capability-aware controls', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        appQueryClient.clear();
        mockSelection.isSelectionMode = false;
        mockSelection.selectedIds = [];
        mockSelection.isSelected.mockReturnValue(false);
        mockSelection.hasSelection.mockReturnValue(false);
        mockApi.personnel.getAll.mockResolvedValue({ data: [targetPersonnel] });
        mockApi.personnel.update.mockResolvedValue({ data: targetPersonnel });
        mockApi.ranks.getAll.mockResolvedValue({
            data: [{ id: 'rank-target', name: 'Technician', level: 4, permissions: [] }],
        });
        mockApi.facilities.getAll.mockResolvedValue({
            data: [
                { id: 'facility-a', name: 'Facility A' },
                { id: 'facility-b', name: 'Facility B' },
            ],
        });
        mockApi.parts.getAll.mockResolvedValue({ data: [] });
        useAuthStore.setState({
            token: 'token',
            refreshToken: 'refresh',
            isAuthenticated: true,
            user: makeUser('ADMIN'),
        });
    });

    it('limits a rank personnel manager to operational edit fields and actions', async () => {
        useAuthStore.setState({ user: makeUser('MANAGER') });
        const user = userEvent.setup();
        renderPage();

        const editButton = await screen.findByRole('button', { name: 'Edit: Ada Lovelace' });
        expect(mockApi.ranks.getAll).not.toHaveBeenCalled();
        expect(screen.queryByRole('button', { name: 'Create personnel' })).not.toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'Delete: Ada Lovelace' })).not.toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'Reset password' })).not.toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'Approve' })).not.toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'Resend confirmation' })).not.toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'Select multiple' })).not.toBeInTheDocument();

        await user.click(editButton);
        expect(await screen.findByRole('dialog', { name: 'Edit personnel' })).toBeInTheDocument();
        expect(screen.queryByPlaceholderText('user@example.com')).not.toBeInTheDocument();
        expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
        expect(screen.queryByText('Rank', { selector: 'label' })).not.toBeInTheDocument();

        const nameInput = screen.getByPlaceholderText('Full name');
        fireEvent.change(nameInput, { target: { value: 'Grace Hopper' } });
        await user.click(screen.getByRole('checkbox', { name: 'Facility B' }));
        await user.click(screen.getByRole('button', { name: 'Update' }));

        await waitFor(() => {
            expect(mockApi.personnel.update).toHaveBeenCalledWith('person-1', {
                name: 'Grace Hopper',
                facilityIds: ['facility-a', 'facility-b'],
                partIds: [],
            });
        });
    });

    it('keeps tenant admin controls and the full update contract', async () => {
        const user = userEvent.setup();
        renderPage();

        const editButton = await screen.findByRole('button', { name: 'Edit: Ada Lovelace' });
        expect(mockApi.ranks.getAll).toHaveBeenCalledOnce();
        expect(screen.getByRole('button', { name: 'Create personnel' })).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Delete: Ada Lovelace' })).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Reset password' })).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Approve' })).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Resend confirmation' })).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Select multiple' })).toBeInTheDocument();

        await user.click(editButton);
        expect(await screen.findByRole('dialog', { name: 'Edit personnel' })).toBeInTheDocument();
        expect(screen.getByPlaceholderText('user@example.com')).toHaveValue('ada@neryth.test');
        expect(screen.getByRole('combobox')).toHaveValue('TECHNICIAN');
        expect(screen.getByText('Rank', { selector: 'label' })).toBeInTheDocument();

        await user.click(screen.getByRole('button', { name: 'Update' }));

        await waitFor(() => {
            expect(mockApi.personnel.update).toHaveBeenCalledWith('person-1', {
                name: 'Ada Lovelace',
                email: 'ada@neryth.test',
                rankId: 'rank-target',
                role: 'TECHNICIAN',
                facilityIds: ['facility-a'],
                partIds: [],
            });
        });
    });

    it('clears admin-origin modal and selection state on live demotion', async () => {
        mockSelection.isSelectionMode = true;
        mockSelection.selectedIds = ['person-1'];
        mockSelection.isSelected.mockReturnValue(true);
        mockSelection.hasSelection.mockReturnValue(true);
        const user = userEvent.setup();
        appQueryClient.setQueryData(queryKeys.personnel.all(), { data: [targetPersonnel] });
        renderPage(appQueryClient);

        const editButton = await screen.findByRole('button', { name: 'Edit: Ada Lovelace' });
        await user.click(editButton);
        expect(await screen.findByRole('dialog', { name: 'Edit personnel' })).toBeInTheDocument();

        await user.click(screen.getByRole('button', { name: 'Delete selected' }));
        expect(await screen.findByText('Deleting')).toBeInTheDocument();
        expect(mockShowUndo).toHaveBeenCalledTimes(1);
        const pendingBulkDelete = mockShowUndo.mock.calls[0][0];

        mockApi.personnel.getAll.mockReturnValue(new Promise(() => undefined));
        act(() => {
            useAuthStore.getState().updateUser(makeUser('MANAGER'));
        });

        await waitFor(() => {
            expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
            expect(screen.queryByText('Deleting')).not.toBeInTheDocument();
        });
        expect(mockSelection.clearSelection).toHaveBeenCalled();
        expect(mockSelection.setSelectionMode).toHaveBeenCalledWith(false);
        expect(appQueryClient.getQueryData(queryKeys.personnel.all())).toBeUndefined();

        await act(async () => {
            await pendingBulkDelete.onConfirm();
        });
        expect(mockApi.personnel.bulkDelete).not.toHaveBeenCalled();

        act(() => {
            useAuthStore.setState({ user: makeUser('ADMIN') });
            appQueryClient.setQueryData(queryKeys.personnel.all(), { data: [targetPersonnel] });
        });

        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
        expect(screen.queryByText('Deleting')).not.toBeInTheDocument();

        await user.click(await screen.findByRole('button', { name: 'Delete: Ada Lovelace' }));
        expect(await screen.findByRole('dialog', { name: 'Delete personnel' })).toBeInTheDocument();

        act(() => {
            useAuthStore.getState().updateUser(makeUser('MANAGER'));
        });
        await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

        act(() => {
            useAuthStore.setState({ user: makeUser('ADMIN') });
        });
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
});
