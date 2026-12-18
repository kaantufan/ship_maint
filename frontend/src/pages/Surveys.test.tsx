import { fireEvent, render, screen } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
    ClassSociety,
    SurveyStatus,
    SurveyType,
    type Survey,
} from '../services/api/surveys';

const mocks = vi.hoisted(() => ({
    navigate: vi.fn(),
    role: 'MANAGER',
    surveyData: [] as unknown[],
    useQuery: vi.fn(),
    useMutation: vi.fn(),
    deleteMutate: vi.fn(),
    statusMutate: vi.fn(),
    toastError: vi.fn(),
}));

vi.mock('react-hot-toast', () => ({ default: { success: vi.fn(), error: mocks.toastError } }));

vi.mock('@tanstack/react-query', () => ({
    useQuery: mocks.useQuery,
    useMutation: mocks.useMutation,
    useQueryClient: vi.fn(() => ({ invalidateQueries: vi.fn() })),
}));

vi.mock('react-router-dom', async (importOriginal) => ({
    ...(await importOriginal<typeof import('react-router-dom')>()),
    useNavigate: () => mocks.navigate,
}));

vi.mock('../store/authStore', () => ({
    useAuthStore: (selector: (state: { user: { role: string } }) => unknown) =>
        selector({ user: { role: mocks.role } }),
    isManager: (user: { role: string }) => ['SUPER_ADMIN', 'ADMIN', 'MANAGER'].includes(user.role),
}));

vi.mock('react-i18next', () => ({
    useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock('../lib/format', () => ({
    formatDateTime: (value: string) => value,
}));

vi.mock('../components/ConfirmDialog', () => ({
    default: () => null,
}));

vi.mock('framer-motion', () => ({
    motion: {
        div: ({ children, initial: _initial, animate: _animate, transition: _transition, ...props }: React.HTMLAttributes<HTMLDivElement> & {
            initial?: unknown;
            animate?: unknown;
            transition?: unknown;
        }) => <div {...props}>{children}</div>,
    },
}));

import Surveys from './Surveys';

const survey: Survey = {
    id: 'survey-1',
    surveyType: SurveyType.ANNUAL,
    description: 'Annual survey scope',
    classSociety: ClassSociety.DNV,
    surveyorName: 'Ada',
    surveyorEmail: 'ada@example.com',
    dueDate: '2030-03-01T00:00:00.000Z',
    windowStart: null,
    windowEnd: null,
    completedDate: null,
    status: SurveyStatus.SCHEDULED,
    findings: [{
        id: 'finding-1',
        description: 'Finding',
        severity: 'minor',
        status: 'open',
    }],
    conditions: null,
    estimatedCost: null,
    actualCost: null,
    notes: null,
    documentUrl: null,
    facilityId: 'facility-1',
    facility: { id: 'facility-1', name: 'Vessel One', identifier: 'V-1' },
    createdAt: '2029-01-01T12:00:00.000Z',
    updatedAt: '2029-01-02T12:00:00.000Z',
};

function renderPage() {
    return render(
        <MemoryRouter>
            <Surveys />
        </MemoryRouter>,
    );
}

describe('Surveys canonical workflow', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mocks.role = 'MANAGER';
        mocks.surveyData = [];
        mocks.useMutation
            .mockReturnValueOnce({ mutate: mocks.deleteMutate, isPending: false })
            .mockReturnValueOnce({ mutate: mocks.statusMutate, isPending: false });
        mocks.useQuery.mockReturnValue({
            data: { data: mocks.surveyData },
            isLoading: false,
            isError: false,
        });
    });

    it('shows the translated API refusal for a failed delete or status change, else the page fallback', () => {
        renderPage();
        const [deleteOptions, statusOptions] = mocks.useMutation.mock.calls.map(([options]) => options as { onError: (e: unknown) => void });

        deleteOptions.onError({ response: { status: 409, data: { error: 'Tamamlanmış bir sörvey yeniden açılamaz.' } } });
        statusOptions.onError({ response: { status: 500 } });

        expect(mocks.toastError).toHaveBeenNthCalledWith(1, 'Tamamlanmış bir sörvey yeniden açılamaz.');
        expect(mocks.toastError).toHaveBeenNthCalledWith(2, 'surveys.statusUpdateFailed');
    });

    it('navigates the list create action exactly to the dedicated route form', () => {
        renderPage();

        fireEvent.click(screen.getAllByRole('button', { name: 'surveys.create' })[0]);

        expect(mocks.navigate).toHaveBeenCalledTimes(1);
        expect(mocks.navigate).toHaveBeenCalledWith('/surveys/new');
    });

    it('does not expose the canonical create action to a capability-denied user', () => {
        mocks.role = 'VIEWER';

        renderPage();

        expect(screen.queryByRole('button', { name: 'surveys.create' })).not.toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'surveys.addFirst' })).not.toBeInTheDocument();
    });

    it('renders loading and error states without exposing stale list actions', () => {
        mocks.useQuery.mockReturnValueOnce({
            data: undefined,
            isLoading: true,
            isError: false,
        });
        const { rerender } = renderPage();
        expect(screen.queryByText('surveys.loadError')).not.toBeInTheDocument();

        mocks.useQuery.mockReturnValueOnce({
            data: undefined,
            isLoading: false,
            isError: true,
        });
        rerender(
            <MemoryRouter>
                <Surveys />
            </MemoryRouter>,
        );
        expect(screen.getByText('surveys.loadError')).toBeInTheDocument();
        expect(screen.getByText('surveys.loadErrorDesc')).toBeInTheDocument();
    });

    it('renders a survey row and keeps status, edit and delete actions distinct', () => {
        mocks.surveyData = [survey];
        mocks.useQuery.mockReturnValue({
            data: { data: mocks.surveyData },
            isLoading: false,
            isError: false,
        });

        renderPage();

        expect(screen.getByRole('link', { name: 'surveys.types.ANNUAL' }))
            .toHaveAttribute('href', '/surveys/survey-1');
        expect(screen.getByText('Annual survey scope')).toBeInTheDocument();
        expect(screen.getByText('Vessel One')).toBeInTheDocument();
        expect(screen.getByText('1 surveys.finding')).toBeInTheDocument();

        fireEvent.click(screen.getByRole('button', { name: 'surveys.markCompleted' }));
        expect(mocks.statusMutate).toHaveBeenCalledWith({
            id: 'survey-1',
            status: SurveyStatus.COMPLETED,
        });

        fireEvent.click(screen.getByRole('button', { name: 'common.edit' }));
        expect(mocks.navigate).toHaveBeenCalledWith('/surveys/survey-1/edit');

        fireEvent.click(screen.getByRole('button', { name: 'common.delete' }));
        expect(mocks.deleteMutate).not.toHaveBeenCalled();
    });

    it('applies and clears the complete filter set on the canonical list', () => {
        renderPage();

        fireEvent.click(screen.getByRole('button', { name: 'surveys.filter' }));
        fireEvent.change(screen.getByLabelText('surveys.status'), {
            target: { value: SurveyStatus.OVERDUE },
        });
        fireEvent.change(screen.getByLabelText('surveys.surveyType'), {
            target: { value: SurveyType.ANNUAL },
        });
        fireEvent.change(screen.getByLabelText('surveys.classSociety'), {
            target: { value: ClassSociety.DNV },
        });
        fireEvent.change(screen.getByLabelText('surveys.search'), {
            target: { value: 'annual' },
        });

        expect(screen.getByText('surveys.noSurveysFilterHint')).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'surveys.clearFilters' }));
        expect(screen.getByText('surveys.noSurveysHint')).toBeInTheDocument();
    });

    it('contains no duplicate create/edit modal or mutation path', () => {
        const source = readFileSync('src/pages/Surveys.tsx', 'utf8');

        expect(source).not.toMatch(/\bModal\b|useForm|isModalOpen|openModal/);
        expect(source).not.toMatch(/surveysAPI\.(?:create|update)\s*\(/);
        expect(source).toContain("navigate('/surveys/new')");
        expect(source).toContain('navigate(`/surveys/${survey.id}/edit`)');
    });
});
