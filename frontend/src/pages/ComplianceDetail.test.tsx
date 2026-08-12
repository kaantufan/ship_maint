import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';

const mocks = vi.hoisted(() => ({
    mutate: vi.fn(),
    invalidateQueries: vi.fn(),
    complianceAPI: { updateCheck: vi.fn() },
    manualsAPI: { getAll: vi.fn() },
}));

const check = {
    id: 'check-1', requirement: 'Emergency steering evidence', evidence: null,
    status: 'compliant', assessedDate: null, assessedBy: null, nextReviewDate: null,
    documentUrl: null, evidenceDocumentId: null, notes: null, priority: 'critical',
};
const section = {
    id: 'section-1', sectionNo: '1.1', title: 'Steering', description: null,
    checks: [check], children: [], _count: { checks: 1, children: 0 },
};

vi.mock('react-router-dom', async (importOriginal) => {
    const actual = await importOriginal<typeof import('react-router-dom')>();
    return {
        ...actual,
        useParams: () => ({ id: 'framework-1' }),
        useSearchParams: () => [new URLSearchParams('facilityId=facility-1')],
        Link: ({ children }: { children: ReactNode }) => <a href="/compliance">{children}</a>,
    };
});
vi.mock('@tanstack/react-query', () => ({
    useQueryClient: () => ({ invalidateQueries: mocks.invalidateQueries }),
    useQuery: ({ queryKey }: { queryKey: unknown[] }) => {
        if (queryKey[0] === 'compliance-sections') return { data: { data: [section] }, isLoading: false };
        if (queryKey[0] === 'compliance-stats') return {
            data: { data: { totalChecks: 1, compliantChecks: 1, nonCompliantChecks: 0, compliancePercentage: 100 } },
            isLoading: false,
        };
        return {
            data: { data: [
                { id: 'document-clean', title: 'Approved Manual', fileName: 'approved.pdf', revision: 2, malwareScanStatus: 'CLEAN' },
                { id: 'document-dirty', title: 'Unsafe Manual', fileName: 'unsafe.pdf', revision: 1, malwareScanStatus: 'INFECTED' },
            ] },
            isLoading: false,
        };
    },
    useMutation: () => ({ mutate: mocks.mutate, isPending: false }),
}));
vi.mock('../services/api', () => ({ complianceAPI: mocks.complianceAPI, manualsAPI: mocks.manualsAPI }));
vi.mock('../store/facilityStore', () => ({
    useFacilityStore: (selector: (state: unknown) => unknown) => selector({ currentFacility: { id: 'facility-1', name: 'Vessel One' } }),
}));
vi.mock('../store/authStore', () => ({
    useAuthStore: (selector: (state: unknown) => unknown) => selector({ user: { role: 'MANAGER' } }),
    isAdmin: () => false,
}));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('react-hot-toast', () => ({ default: { success: vi.fn(), error: vi.fn() } }));
vi.mock('../components/Modal', () => ({
    default: ({ isOpen, children }: { isOpen: boolean; children: ReactNode }) => isOpen ? <div role="dialog">{children}</div> : null,
}));
vi.mock('../components/compliance/ComplianceProgressBar', () => ({ ComplianceProgressBar: () => <div>progress</div> }));

import ComplianceDetail from './ComplianceDetail';

describe('ComplianceDetail clean evidence binding', () => {
    beforeEach(() => vi.clearAllMocks());

    it('only offers clean manuals and submits document-bound evidence', () => {
        render(<ComplianceDetail />);

        expect(screen.getByRole('note')).toHaveTextContent('common.classWorkflowDisclaimer');
        fireEvent.click(screen.getAllByText('Steering')[1]);
        fireEvent.click(screen.getByText('Emergency steering evidence'));

        expect(screen.getByRole('dialog')).toBeInTheDocument();
        expect(screen.getByRole('option', { name: /Approved Manual/ })).toBeInTheDocument();
        expect(screen.queryByRole('option', { name: /Unsafe Manual/ })).not.toBeInTheDocument();
        const save = screen.getByRole('button', { name: /common.saveChanges/ });
        expect(save).toBeDisabled();

        fireEvent.change(screen.getAllByRole('combobox')[1], {
            target: { value: 'document-clean' },
        });
        const textareas = screen.getAllByRole('textbox');
        fireEvent.change(textareas[1], { target: { value: 'Steering test witnessed' } });
        expect(save).toBeEnabled();
        fireEvent.click(save);

        expect(mocks.mutate).toHaveBeenCalledWith({
            checkId: 'check-1',
            data: {
                status: 'compliant', notes: '', evidence: 'Steering test witnessed',
                evidenceDocumentId: 'document-clean',
            },
        });
    });
});
