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
    useMutation: vi.fn(),
    mutationCallIndex: 0,
    statusMutate: vi.fn(),
    deleteMutate: vi.fn(),
}));

vi.mock('@tanstack/react-query', () => ({
    useQuery: mocks.useQuery,
    useMutation: mocks.useMutation,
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
    default: ({
        isOpen,
        onConfirm,
    }: {
        isOpen: boolean;
        onConfirm: () => void;
    }) => isOpen
        ? <button aria-label="confirm-survey-delete" onClick={onConfirm}>confirm</button>
        : null,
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
        <MemoryRouter>
            <SurveyDetail />
        </MemoryRouter>,
    );
}

describe('SurveyDetail canonical workflow', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mocks.role = 'MANAGER';
        mocks.mutationCallIndex = 0;
        mocks.useMutation.mockImplementation(() => {
            const mutate = mocks.mutationCallIndex % 2 === 0
                ? mocks.statusMutate
                : mocks.deleteMutate;
            mocks.mutationCallIndex += 1;
            return { mutate, isPending: false };
        });
        mocks.useQuery.mockReturnValue({
            data: { data: survey },
            isLoading: false,
            isError: false,
        });
    });

    it('offers only person-set statuses; the due date decides scheduled, due soon and overdue', () => {
        renderPage();

        expect(screen.getByText('surveys.statusFollowsDueDate')).toBeInTheDocument();
        for (const status of ['SCHEDULED', 'DUE_SOON', 'OVERDUE']) {
            expect(screen.queryByRole('button', { name: `surveys.statuses.${status}` })).toBeNull();
        }
        for (const status of ['IN_PROGRESS', 'COMPLETED', 'POSTPONED']) {
            expect(screen.getByRole('button', { name: `surveys.statuses.${status}` })).toBeInTheDocument();
        }
        // Already following its date: nothing to go back to.
        expect(screen.queryByRole('button', { name: 'surveys.followDueDate' })).toBeNull();
    });

    it('returns a postponed survey to its due date', () => {
        mocks.useQuery.mockReturnValue({
            data: { data: { ...survey, status: SurveyStatus.POSTPONED } },
            isLoading: false,
            isError: false,
        });
        renderPage();

        fireEvent.click(screen.getByRole('button', { name: 'surveys.followDueDate' }));
        expect(mocks.statusMutate).toHaveBeenCalledWith('FOLLOW_DUE_DATE');
    });

    it('never offers to reopen a completed survey', () => {
        mocks.useQuery.mockReturnValue({
            data: { data: { ...survey, status: SurveyStatus.COMPLETED } },
            isLoading: false,
            isError: false,
        });
        renderPage();

        expect(screen.queryByRole('button', { name: 'surveys.followDueDate' })).toBeNull();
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
            <MemoryRouter>
                <SurveyDetail />
            </MemoryRouter>,
        );
        expect(screen.getByText('surveys.notFound')).toBeInTheDocument();
        expect(screen.getByRole('link', { name: 'surveys.backToList' }))
            .toHaveAttribute('href', '/surveys');
    });

    it('renders complete optional evidence and keeps status and deletion commands explicit', () => {
        const completedSurvey: Survey = {
            ...survey,
            status: SurveyStatus.COMPLETED,
            completedDate: '2030-03-02T00:00:00.000Z',
            actualCost: 1200,
            conditions: 'Class condition closed',
            notes: 'Verified by surveyor',
            documentUrl: 'https://manuals.example.test/report.pdf',
            findings: [{
                id: 'finding-1',
                description: 'Resolved finding',
                severity: 'minor',
                status: 'resolved',
            }],
        };
        mocks.useQuery.mockReturnValue({
            data: { data: completedSurvey },
            isLoading: false,
            isError: false,
        });

        renderPage();

        expect(screen.getByText('Class condition closed')).toBeInTheDocument();
        expect(screen.getByText('Verified by surveyor')).toBeInTheDocument();
        expect(screen.getByRole('link', { name: 'surveys.downloadReport' }))
            .toHaveAttribute('href', completedSurvey.documentUrl);
        expect(mocks.formatCurrency).toHaveBeenCalledWith(1200);
        expect(mocks.formatCurrency).toHaveBeenCalledWith(-50.5);
        expect(mocks.formatDateTime).toHaveBeenCalledWith(completedSurvey.completedDate);

        fireEvent.click(screen.getByRole('button', { name: 'surveys.statuses.IN_PROGRESS' }));
        expect(mocks.statusMutate).toHaveBeenCalledWith(SurveyStatus.IN_PROGRESS);

        fireEvent.click(screen.getByRole('button', { name: 'common.delete' }));
        fireEvent.click(screen.getByRole('button', { name: 'confirm-survey-delete' }));
        expect(mocks.deleteMutate).toHaveBeenCalledOnce();
    });

    it('renders a non-http documentUrl as plain text, never as a link (APP-03)', () => {
        mocks.useQuery.mockReturnValue({
            data: { data: { ...survey, documentUrl: 'javascript:alert(1)' } },
            isLoading: false,
            isError: false,
        });

        renderPage();

        expect(screen.queryByRole('link', { name: 'surveys.downloadReport' })).toBeNull();
        expect(screen.getByText('javascript:alert(1)')).toBeInTheDocument();
    });

    it('uses the shared locale-aware date and currency formatters', () => {
        renderPage();

        expect(mocks.formatDateTime).toHaveBeenCalledWith(survey.dueDate);
        expect(mocks.formatDateTime).toHaveBeenCalledWith(survey.createdAt);
        expect(mocks.formatCurrency).toHaveBeenCalledWith(survey.estimatedCost);
        expect(screen.getByText('currency:1250.5')).toBeInTheDocument();
    });

    it('renders normalized finding ownership, corrective work and clean closure evidence', () => {
        mocks.useQuery.mockReturnValue({
            data: {
                data: {
                    ...survey,
                    findingRecords: [{
                        id: 'evidence-finding-1',
                        description: 'Emergency lighting evidence missing',
                        severity: 'MAJOR',
                        status: 'CLOSED',
                        dueDate: '2030-02-10T00:00:00.000Z',
                        closedAt: '2030-02-09T00:00:00.000Z',
                        owner: { id: 'owner-1', name: 'Chief Engineer' },
                        correctiveWorkOrder: {
                            id: 'wo-1',
                            workOrderNumber: 'WO-2030-1',
                            title: 'Repair emergency lighting',
                            status: 'COMPLETED',
                        },
                        closureEvidenceDocument: {
                            id: 'doc-1',
                            title: 'Closure evidence',
                            fileName: 'closure.pdf',
                            malwareScanStatus: 'CLEAN',
                        },
                    }],
                },
            },
            isLoading: false,
            isError: false,
        });

        renderPage();

        expect(screen.getByText('common.classWorkflowDisclaimer')).toBeInTheDocument();
        expect(screen.getByText('Emergency lighting evidence missing')).toBeInTheDocument();
        expect(screen.getByText(/Chief Engineer/)).toBeInTheDocument();
        expect(screen.getByText(/WO-2030-1/)).toBeInTheDocument();
        expect(screen.getByText(/closure\.pdf/)).toBeInTheDocument();
        expect(screen.queryByTestId('findings-list')).not.toBeInTheDocument();
    });

    it('contains no duplicate edit modal or update mutation path', () => {
        const source = readFileSync('src/pages/SurveyDetail.tsx', 'utf8');

        expect(source).not.toMatch(/\bModal\b|useForm|isEditModalOpen|openEditModal/);
        expect(source).not.toMatch(/surveysAPI\.update\s*\(/);
        expect(source).toContain('navigate(`/surveys/${survey.id}/edit`)');
    });
});
