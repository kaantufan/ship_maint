import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';

const mocks = vi.hoisted(() => ({
  navigate: vi.fn(),
  certificatesAPI: {
    create: vi.fn(),
    update: vi.fn(),
    getById: vi.fn(),
  },
  facilitiesAPI: { getAll: vi.fn() },
  toast: { success: vi.fn(), error: vi.fn() },
  currentFacility: { id: 'facility-current', name: 'Current Facility' } as null | { id: string; name: string },
  user: { id: 'manager-1', role: 'MANAGER', primaryFacilityId: 'facility-primary' } as Record<string, unknown>,
}));

vi.mock('react-router-dom', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react-router-dom')>()),
  useNavigate: () => mocks.navigate,
  useParams: () => ({}),
}));

vi.mock('../services/api', () => ({
  certificatesAPI: mocks.certificatesAPI,
  facilitiesAPI: mocks.facilitiesAPI,
}));

vi.mock('../store/authStore', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../store/authStore')>()),
  useAuthStore: () => ({ user: mocks.user }),
}));

vi.mock('../store/facilityStore', () => ({
  useFacilityStore: (selector: (state: { currentFacility: typeof mocks.currentFacility }) => unknown) =>
    selector({ currentFacility: mocks.currentFacility }),
}));

vi.mock('../hooks/useTerminology', () => ({
  useTerminology: () => ({ facility: 'Facility' }),
}));

vi.mock('../components/certificates/ClassSocietySelector', () => ({
  ClassSocietySelect: ({ value, onChange }: { value: string | null; onChange: (value: string) => void }) => (
    <select aria-label="Class society" value={value ?? ''} onChange={(event) => onChange(event.target.value)}>
      <option value="">None</option>
      <option value="DNV">DNV</option>
    </select>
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

import CertificateCreate from './CertificateCreate';

function renderPage() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <CertificateCreate />
    </QueryClientProvider>,
  );
}

describe('CertificateCreate workflow', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.currentFacility = { id: 'facility-current', name: 'Current Facility' };
    mocks.user = { id: 'manager-1', role: 'MANAGER', primaryFacilityId: 'facility-primary', rank: { permissions: ['CERTIFICATE_CREATE'] } };
    mocks.facilitiesAPI.getAll.mockResolvedValue({
      data: [
        { id: 'facility-first', name: 'First Facility' },
        { id: 'facility-current', name: 'Current Facility' },
      ],
    });
    mocks.certificatesAPI.create.mockResolvedValue({ data: { id: 'certificate-1' } });
  });

  it('denies the create form to a VIEWER even when the rank carries CERTIFICATE_CREATE', () => {
    mocks.user = { id: 'viewer-1', role: 'VIEWER', rank: { permissions: ['CERTIFICATE_CREATE'] } };
    render(
      <MemoryRouter>
        <QueryClientProvider client={new QueryClient()}>
          <CertificateCreate />
        </QueryClientProvider>
      </MemoryRouter>,
    );

    expect(screen.getByRole('heading', { name: 'errors.unauthorized' })).toBeInTheDocument();
    expect(mocks.certificatesAPI.create).not.toHaveBeenCalled();
  });

  it('defaults the form to the selected shared facility', async () => {
    renderPage();

    const facility = await screen.findByDisplayValue('Current Facility');
    expect(facility).toHaveValue('facility-current');
  });

  it('announces required-field errors and keeps focus on the error summary', async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByDisplayValue('Current Facility');

    await user.click(screen.getByRole('button', { name: 'common.save' }));

    const summary = await screen.findByRole('alert');
    expect(summary).toHaveTextContent('certificates.nameRequired');
    expect(summary).toHaveTextContent('certificates.issuedByRequired');
    expect(summary).toHaveTextContent('certificates.expiryDate');
    expect(mocks.certificatesAPI.create).not.toHaveBeenCalled();
  });

  it('guards dirty navigation and creates a valid certificate after confirmation is cancelled', async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByDisplayValue('Current Facility');

    await user.type(screen.getByPlaceholderText('certificates.namePlaceholder'), 'Safety Certificate');
    await user.click(screen.getByRole('button', { name: 'common.cancel' }));

    const dialog = screen.getByRole('dialog', { name: 'Unsaved changes' });
    expect(mocks.navigate).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole('button', { name: 'common.stayOnPage' }));
    expect(screen.queryByRole('dialog', { name: 'Unsaved changes' })).not.toBeInTheDocument();

    await user.type(screen.getByPlaceholderText('certificates.issuedByPlaceholder'), 'Port Authority');
    const dateInputs = document.querySelectorAll<HTMLInputElement>('input[type="date"]');
    await user.clear(dateInputs[1]);
    await user.type(dateInputs[1], '2030-01-01');
    await user.click(screen.getByRole('button', { name: 'common.save' }));

    await waitFor(() => expect(mocks.certificatesAPI.create).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'Safety Certificate',
        issuedBy: 'Port Authority',
        facilityId: 'facility-current',
        expiryDate: '2030-01-01',
      }),
    ));
    await waitFor(() => expect(mocks.navigate).toHaveBeenCalledWith('/certificates'));
  });
});
