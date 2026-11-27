import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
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
  documentsAPI: { uploadForCertificate: vi.fn() },
  params: {} as Record<string, string>,
  toast: { success: vi.fn(), error: vi.fn() },
  currentFacility: { id: 'facility-current', name: 'Current Facility' } as null | { id: string; name: string },
  user: { id: 'manager-1', role: 'MANAGER', primaryFacilityId: 'facility-primary' } as Record<string, unknown>,
}));

vi.mock('react-router-dom', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react-router-dom')>()),
  useNavigate: () => mocks.navigate,
  useParams: () => mocks.params,
}));

vi.mock('../services/api', () => ({
  certificatesAPI: mocks.certificatesAPI,
  facilitiesAPI: mocks.facilitiesAPI,
  documentsAPI: mocks.documentsAPI,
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
    mocks.documentsAPI.uploadForCertificate.mockResolvedValue({ success: true });
    mocks.params = {};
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

  async function fillRequiredFields(user: ReturnType<typeof userEvent.setup>) {
    await screen.findByDisplayValue('Current Facility');
    await user.type(screen.getByPlaceholderText('certificates.namePlaceholder'), 'Safety Certificate');
    await user.type(screen.getByPlaceholderText('certificates.issuedByPlaceholder'), 'Port Authority');
    const dateInputs = document.querySelectorAll<HTMLInputElement>('input[type="date"]');
    await user.clear(dateInputs[1]);
    await user.type(dateInputs[1], '2030-01-01');
  }

  const fileInput = () => document.querySelector<HTMLInputElement>('input[type="file"]')!;
  const choose = (file: File) => fireEvent.change(fileInput(), { target: { files: [file] } });

  it('uploads the selected file to the new certificate and never writes a fake path into documentUrl', async () => {
    const user = userEvent.setup();
    renderPage();
    await fillRequiredFields(user);
    const file = new File(['%PDF-1.4'], 'smc.pdf', { type: 'application/pdf' });
    choose(file);
    expect(await screen.findByText('smc.pdf')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'common.save' }));

    await waitFor(() => expect(mocks.documentsAPI.uploadForCertificate).toHaveBeenCalledWith('certificate-1', file));
    expect(mocks.certificatesAPI.create).toHaveBeenCalledWith(expect.objectContaining({ documentUrl: '' }));
    expect(mocks.certificatesAPI.create.mock.invocationCallOrder[0])
      .toBeLessThan(mocks.documentsAPI.uploadForCertificate.mock.invocationCallOrder[0]);
    await waitFor(() => expect(mocks.navigate).toHaveBeenCalledWith('/certificates'));
    expect(mocks.toast.error).not.toHaveBeenCalled();
  });

  it('tells the user and opens the saved certificate when the upload fails', async () => {
    mocks.documentsAPI.uploadForCertificate.mockRejectedValue(new Error('storage down'));
    const user = userEvent.setup();
    renderPage();
    await fillRequiredFields(user);
    choose(new File(['%PDF-1.4'], 'smc.pdf', { type: 'application/pdf' }));

    await user.click(screen.getByRole('button', { name: 'common.save' }));

    await waitFor(() => expect(mocks.navigate).toHaveBeenCalledWith('/certificates/certificate-1'));
    expect(mocks.toast.error).toHaveBeenCalledWith('certificates.documentUploadFailed', expect.any(Object));
    expect(mocks.navigate).not.toHaveBeenCalledWith('/certificates');
  });

  it('includes the server reason in the failure message', async () => {
    mocks.documentsAPI.uploadForCertificate.mockRejectedValue({
      response: { data: { error: { code: 'SUBSCRIPTION_STORAGE_LIMIT_REACHED', message: 'Storage allowance exceeded' } } },
    });
    const user = userEvent.setup();
    renderPage();
    await fillRequiredFields(user);
    choose(new File(['%PDF-1.4'], 'smc.pdf', { type: 'application/pdf' }));

    await user.click(screen.getByRole('button', { name: 'common.save' }));

    await waitFor(() => expect(mocks.toast.error).toHaveBeenCalledWith(
      'certificates.documentUploadFailed Storage allowance exceeded',
      expect.any(Object),
    ));
  });

  it('does not attempt an upload when the certificate itself could not be created', async () => {
    mocks.certificatesAPI.create.mockRejectedValue({ response: { data: { error: { message: 'Facility is archived' } } } });
    const user = userEvent.setup();
    renderPage();
    await fillRequiredFields(user);
    choose(new File(['%PDF-1.4'], 'smc.pdf', { type: 'application/pdf' }));

    await user.click(screen.getByRole('button', { name: 'common.save' }));

    await waitFor(() => expect(mocks.toast.error).toHaveBeenCalledWith('Facility is archived'));
    expect(mocks.documentsAPI.uploadForCertificate).not.toHaveBeenCalled();
    expect(mocks.navigate).not.toHaveBeenCalled();
  });

  it('treats a chosen file as unsaved work for the leave confirmation', async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByDisplayValue('Current Facility');
    choose(new File(['%PDF-1.4'], 'smc.pdf', { type: 'application/pdf' }));
    await screen.findByText('smc.pdf');

    await user.click(screen.getByRole('button', { name: 'common.cancel' }));

    expect(screen.getByRole('dialog', { name: 'Unsaved changes' })).toBeInTheDocument();
    expect(mocks.navigate).not.toHaveBeenCalled();
  });

  it('leaves without a prompt when nothing was changed', async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByDisplayValue('Current Facility');

    await user.click(screen.getByRole('button', { name: 'common.cancel' }));

    expect(screen.queryByRole('dialog', { name: 'Unsaved changes' })).not.toBeInTheDocument();
    expect(mocks.navigate).toHaveBeenCalledWith('/certificates');
  });

  it('does not upload when no file was chosen', async () => {
    const user = userEvent.setup();
    renderPage();
    await fillRequiredFields(user);

    await user.click(screen.getByRole('button', { name: 'common.save' }));

    await waitFor(() => expect(mocks.navigate).toHaveBeenCalledWith('/certificates'));
    expect(mocks.documentsAPI.uploadForCertificate).not.toHaveBeenCalled();
  });

  it('lets the user drop a chosen file before saving', async () => {
    const user = userEvent.setup();
    renderPage();
    await fillRequiredFields(user);
    choose(new File(['%PDF-1.4'], 'smc.pdf', { type: 'application/pdf' }));
    await screen.findByText('smc.pdf');

    await user.click(screen.getByRole('button', { name: 'common.remove' }));
    await user.click(screen.getByRole('button', { name: 'common.save' }));

    await waitFor(() => expect(mocks.navigate).toHaveBeenCalledWith('/certificates'));
    expect(mocks.documentsAPI.uploadForCertificate).not.toHaveBeenCalled();
  });

  it.each([
    ['too large', new File([new Uint8Array(10 * 1024 * 1024 + 1)], 'big.pdf'), 'manuals.fileTooLarge'],
    ['unsupported type', new File(['x'], 'tool.exe'), 'certificates.fileTypeNotAllowed'],
  ])('refuses a %s file before it is attached', async (_name, file, messageKey) => {
    renderPage();
    await screen.findByDisplayValue('Current Facility');

    choose(file);

    expect(mocks.toast.error).toHaveBeenCalledWith(messageKey);
    expect(screen.queryByText(file.name)).not.toBeInTheDocument();
    expect(fileInput()).toBeInTheDocument();
  });

  it('keeps an existing legacy document link on edit and uploads the new file to the same certificate', async () => {
    mocks.params = { id: 'certificate-9' };
    mocks.user = { id: 'manager-1', role: 'MANAGER', rank: { permissions: ['CERTIFICATE_UPDATE'] } };
    mocks.certificatesAPI.getById.mockResolvedValue({
      data: {
        id: 'certificate-9', name: 'Load Line', certificateNo: '', category: 'statutory', issuedBy: 'Flag',
        classSociety: null, issuedDate: '2025-01-01T00:00:00Z', expiryDate: '2030-01-01T00:00:00Z',
        lastEndorsement: null, nextEndorsement: null, facilityId: 'facility-current', notes: '',
        documentUrl: 'https://docs.example.test/old.pdf',
      },
    });
    mocks.certificatesAPI.update.mockResolvedValue({ data: { id: 'certificate-9' } });
    const user = userEvent.setup();
    renderPage();
    expect(await screen.findByText('old.pdf')).toBeInTheDocument();
    const file = new File(['%PDF-1.4'], 'new.pdf', { type: 'application/pdf' });
    choose(file);
    await screen.findByText('new.pdf');

    await user.click(screen.getByRole('button', { name: 'common.save' }));

    await waitFor(() => expect(mocks.certificatesAPI.update).toHaveBeenCalledWith(
      'certificate-9',
      expect.objectContaining({ documentUrl: 'https://docs.example.test/old.pdf' }),
    ));
    await waitFor(() => expect(mocks.documentsAPI.uploadForCertificate).toHaveBeenCalledWith('certificate-9', file));
    expect(mocks.certificatesAPI.create).not.toHaveBeenCalled();
  });

  describe('in edit mode', () => {
    const certificate = (documentUrl: string) => ({
      data: {
        id: 'certificate-9', name: 'Load Line', certificateNo: '', category: 'statutory', issuedBy: 'Flag',
        classSociety: null, issuedDate: '2025-01-01T00:00:00Z', expiryDate: '2030-01-01T00:00:00Z',
        lastEndorsement: null, nextEndorsement: null, facilityId: 'facility-current', notes: '', documentUrl,
      },
    });

    beforeEach(() => {
      mocks.params = { id: 'certificate-9' };
      mocks.user = { id: 'manager-1', role: 'MANAGER', rank: { permissions: ['CERTIFICATE_UPDATE'] } };
      mocks.certificatesAPI.update.mockResolvedValue({ data: { id: 'certificate-9' } });
    });

    it('opens the saved certificate when the upload fails after an update', async () => {
      mocks.certificatesAPI.getById.mockResolvedValue(certificate(''));
      mocks.documentsAPI.uploadForCertificate.mockRejectedValue(new Error('storage down'));
      const user = userEvent.setup();
      renderPage();
      await screen.findByDisplayValue('Load Line');
      choose(new File(['%PDF-1.4'], 'new.pdf', { type: 'application/pdf' }));
      await screen.findByText('new.pdf');

      await user.click(screen.getByRole('button', { name: 'common.save' }));

      await waitFor(() => expect(mocks.navigate).toHaveBeenCalledWith('/certificates/certificate-9'));
      expect(mocks.toast.error).toHaveBeenCalledWith('certificates.documentUploadFailed', expect.any(Object));
      expect(mocks.navigate).not.toHaveBeenCalledWith('/certificates');
    });

    it('hides a never-uploaded placeholder path but keeps the stored value untouched on save', async () => {
      mocks.certificatesAPI.getById.mockResolvedValue(certificate('uploads/old-scan.pdf'));
      const user = userEvent.setup();
      renderPage();
      await screen.findByDisplayValue('Load Line');

      expect(screen.queryByText('old-scan.pdf')).not.toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: 'common.save' }));

      await waitFor(() => expect(mocks.certificatesAPI.update).toHaveBeenCalledWith(
        'certificate-9',
        expect.objectContaining({ documentUrl: 'uploads/old-scan.pdf' }),
      ));
    });
  });
});
