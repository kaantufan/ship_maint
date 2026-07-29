import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ClassSociety, SurveyStatus, SurveyType, type Survey } from '../services/api/surveys';

const survey: Survey = {
    id: 'survey-1',
    surveyType: SurveyType.ANNUAL,
    description: 'Annual scope',
    classSociety: ClassSociety.DNV,
    surveyorName: 'Ada',
    surveyorEmail: 'ada@example.com',
    dueDate: '2030-03-01T00:00:00.000Z',
    windowStart: '2030-02-20T00:00:00.000Z',
    windowEnd: '2030-03-05T00:00:00.000Z',
    completedDate: null,
    status: SurveyStatus.SCHEDULED,
    findings: [],
    conditions: null,
    estimatedCost: 1250.5,
    actualCost: null,
    notes: null,
    documentUrl: null,
    facilityId: 'facility-1',
    facility: { id: 'facility-1', name: 'Vessel One', identifier: 'V-1' },
    createdAt: '2029-01-01T12:00:00.000Z',
    updatedAt: '2029-01-02T12:00:00.000Z',
};

const mocks = vi.hoisted(() => ({
    navigate: vi.fn(),
    role: 'MANAGER',
    formatCurrency: vi.fn((value: number) => `currency:${value}`),
    formatDateTime: vi.fn((value: string) => `date:${value}`),
    useQuery: vi.fn(),
}));

vi.mock('@tanstack/react-query', () => ({
    useQuery: mocks.useQuery,
    useMutation: vi.fn(() => ({ mutate: vi.fn(), isPending: false })),
    useQueryClient: vi.fn(() => ({ invalidateQueries: vi.fn() })),
}));

vi.mock('react-router-dom', async (importOriginal) => ({
    ...(await importOriginal<typeof import('react-router-dom')>()),
    useNavigate: () => mocks.navigate,
    useParams: () => ({ id: 'survey-1' }),
}));

vi.mock('../store/authStore', () => ({
    useAuthStore: (selector: (state: { user: { role: string } }) => unknown) =>
        selector({ user: { role: mocks.role } }),
    isManager: (user: { role: string }) => ['SUPER_ADMIN', 'ADMIN', 'MANAGER'].includes(user.role),
}));

vi.mock('../lib/format', () => ({
    formatCurrency: mocks.formatCurrency,
    formatDateTime: mocks.formatDateTime,
}));

vi.mock('../components/surveys/FindingsList', () => ({
    FindingsList: () => <div data-testid="findings-list" />,
}));

vi.mock('../components/ConfirmDialog', () => ({
    default: () => null,
}));

vi.mock('react-i18next', () => ({
    useTranslation: () => ({ t: (key: string) => key }),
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

import SurveyDetail from './SurveyDetail';

function renderPage() {
    return render(
        <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
            <SurveyDetail />
        </MemoryRouter>,
    );
}

describe('SurveyDetail canonical workflow', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mocks.role = 'MANAGER';
        mocks.useQuery.mockReturnValue({
            data: { data: survey },
            isLoading: false,
            isError: false,
        });
    });

    it('navigates edit exactly to the dedicated route form', () => {
        renderPage();

        fireEvent.click(screen.getByRole('button', { name: 'common.edit' }));

        expect(mocks.navigate).toHaveBeenCalledTimes(1);
        expect(mocks.navigate).toHaveBeenCalledWith('/surveys/survey-1/edit');
    });

    it('does not expose the canonical edit action to a capability-denied user', () => {
        mocks.role = 'VIEWER';

        renderPage();

        expect(screen.queryByRole('button', { name: 'common.edit' })).not.toBeInTheDocument();
    });

    it('renders loading and not-found states without stale survey controls', () => {
        mocks.useQuery.mockReturnValueOnce({
            data: undefined,
            isLoading: true,
            isError: false,
        });
        const { rerender } = renderPage();
        expect(screen.queryByText('surveys.notFound')).not.toBeInTheDocument();

        mocks.useQuery.mockReturnValueOnce({
            data: undefined,
            isLoading: false,
            isError: true,
        });
        rerender(
            <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
                <SurveyDetail />
            </MemoryRouter>,
        );
        expect(screen.getByText('surveys.notFound')).toBeInTheDocument();
        expect(screen.getByRole('link', { name: 'surveys.backToList' }))
            .toHaveAttribute('href', '/surveys');
    });

    it('uses the shared locale-aware date and currency formatters', () => {
        renderPage();

        expect(mocks.formatDateTime).toHaveBeenCalledWith(survey.dueDate);
        expect(mocks.formatDateTime).toHaveBeenCalledWith(survey.createdAt);
        expect(mocks.formatCurrency).toHaveBeenCalledWith(survey.estimatedCost);
        expect(screen.getByText('currency:1250.5')).toBeInTheDocument();
    });

    it('contains no duplicate edit modal or update mutation path', () => {
        const source = readFileSync('src/pages/SurveyDetail.tsx', 'utf8');

        expect(source).not.toMatch(/\bModal\b|useForm|isEditModalOpen|openEditModal/);
        expect(source).not.toMatch(/surveysAPI\.update\s*\(/);
        expect(source).toContain('navigate(`/surveys/${survey.id}/edit`)');
    });
});
