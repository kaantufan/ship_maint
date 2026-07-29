import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  navigate: vi.fn(),
  surveysAPI: { create: vi.fn(), update: vi.fn(), getById: vi.fn() },
  certificatesAPI: { getAll: vi.fn() },
  facilitiesAPI: { getAll: vi.fn() },
  toast: { success: vi.fn(), error: vi.fn() },
  currentFacility: { id: 'facility-current', name: 'Current Facility' } as null | { id: string; name: string },
}));

vi.mock('react-router-dom', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react-router-dom')>()),
  useNavigate: () => mocks.navigate,
  useParams: () => ({}),
}));

vi.mock('../services/api/surveys', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../services/api/surveys')>()),
  surveysAPI: mocks.surveysAPI,
}));

vi.mock('../services/api/certificates', () => ({ certificatesAPI: mocks.certificatesAPI }));
vi.mock('../services/api', () => ({ facilitiesAPI: mocks.facilitiesAPI }));

vi.mock('../store/authStore', () => ({
  useAuthStore: () => ({ user: { id: 'manager-1', role: 'MANAGER', primaryFacilityId: 'facility-primary' } }),
  isManager: () => true,
}));

vi.mock('../store/facilityStore', () => ({
  useFacilityStore: (selector: (state: { currentFacility: typeof mocks.currentFacility }) => unknown) =>
    selector({ currentFacility: mocks.currentFacility }),
}));

vi.mock('../hooks/useTerminology', () => ({ useTerminology: () => ({ facility: 'Facility' }) }));
vi.mock('framer-motion', () => ({
  motion: {
    div: ({ children, initial: _initial, animate: _animate, transition: _transition, ...props }: React.HTMLAttributes<HTMLDivElement> & {
      initial?: unknown;
      animate?: unknown;
      transition?: unknown;
    }) => <div {...props}>{children}</div>,
  },
}));

vi.mock('../components/surveys/FindingsList', () => ({
  FindingsList: ({ findings, onChange }: { findings: unknown[]; onChange: (value: unknown[]) => void }) => (
    <button type="button" onClick={() => onChange([...findings, { id: 'finding-1', description: 'Leak' }])}>
      Add finding
    </button>
  ),
}));

vi.mock('../components/ConfirmDialog', () => ({
  default: ({ isOpen, onConfirm, onClose, confirmText, cancelText }: {
    isOpen: boolean;
    onConfirm: () => void;
    onClose: () => void;
    confirmText: string;
    cancelText: string;
  }) => isOpen ? (
    <div role="dialog" aria-label="Unsaved changes">
      <button onClick={onConfirm}>{confirmText}</button>
      <button onClick={onClose}>{cancelText}</button>
    </div>
  ) : null,
}));

vi.mock('react-hot-toast', () => ({ default: mocks.toast }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

import SurveyCreate from './SurveyCreate';

function renderPage() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <SurveyCreate />
    </QueryClientProvider>,
  );
}

describe('SurveyCreate workflow', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.currentFacility = { id: 'facility-current', name: 'Current Facility' };
    mocks.facilitiesAPI.getAll.mockResolvedValue({
      data: [
        { id: 'facility-first', name: 'First Facility' },
        { id: 'facility-current', name: 'Current Facility' },
      ],
    });
    mocks.certificatesAPI.getAll.mockResolvedValue({ data: [] });
    mocks.surveysAPI.create.mockResolvedValue({ data: { id: 'survey-1' } });
  });

  it('defaults a new survey to the selected shared facility', async () => {
    renderPage();

    const facility = await screen.findByDisplayValue('Current Facility');
    expect(facility).toHaveValue('facility-current');
    await waitFor(() => expect(mocks.certificatesAPI.getAll).toHaveBeenCalledWith({ facilityId: 'facility-current' }));
  });

  it('announces required fields in a focused error summary', async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByDisplayValue('Current Facility');

    await user.click(screen.getByRole('button', { name: 'common.create' }));

    const summary = await screen.findByRole('alert');
    expect(summary).toHaveTextContent('surveys.dueDateRequired');
    expect(mocks.surveysAPI.create).not.toHaveBeenCalled();
  });

  it('marks finding edits dirty and defers navigation until discard is confirmed', async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByDisplayValue('Current Facility');

    await user.click(screen.getByRole('button', { name: 'Add finding' }));
    await user.click(screen.getByRole('button', { name: 'common.cancel' }));

    const dialog = screen.getByRole('dialog', { name: 'Unsaved changes' });
    expect(mocks.navigate).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole('button', { name: 'common.discardChanges' }));
    expect(mocks.navigate).toHaveBeenCalledWith('/surveys');
  });

  it('rejects an inverted survey window with an announced inline summary', async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByDisplayValue('Current Facility');
    const dateInputs = document.querySelectorAll<HTMLInputElement>('input[type="date"]');
    await user.type(dateInputs[0], '2030-01-15');
    await user.type(dateInputs[1], '2030-01-10');
    await user.type(dateInputs[2], '2030-01-09');

    await user.click(screen.getByRole('button', { name: 'common.create' }));

    const summary = await screen.findByRole('alert');
    expect(summary).toHaveTextContent('surveys.windowInvalid');
    await waitFor(() => expect(summary).toHaveFocus());
    expect(mocks.toast.error).toHaveBeenCalledWith('surveys.windowInvalid');
    expect(mocks.surveysAPI.create).not.toHaveBeenCalled();
  });

  it('submits the facility and findings and navigates after success', async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByDisplayValue('Current Facility');
    await user.type(document.querySelector<HTMLInputElement>('input[type="date"]')!, '2030-03-01');
    await user.click(screen.getByRole('button', { name: 'Add finding' }));

    await user.click(screen.getByRole('button', { name: 'common.create' }));

    await waitFor(() => expect(mocks.surveysAPI.create).toHaveBeenCalledWith(
      expect.objectContaining({
        surveyType: 'ANNUAL',
        classSociety: 'DNV',
        facilityId: 'facility-current',
        dueDate: '2030-03-01',
        findings: [{ id: 'finding-1', description: 'Leak' }],
      }),
    ));
    await waitFor(() => expect(mocks.navigate).toHaveBeenCalledWith('/surveys'));
  });
});
