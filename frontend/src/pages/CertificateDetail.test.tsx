import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const {
  getById,
  deleteCertificate,
  navigate,
  invalidateQueries,
  successToast,
  errorToast,
  routeState,
  queryState,
  permissionState,
  userState,
} = vi.hoisted(() => ({
  getById: vi.fn(),
  deleteCertificate: vi.fn(),
  navigate: vi.fn(),
  invalidateQueries: vi.fn(),
  successToast: vi.fn(),
  errorToast: vi.fn(),
  routeState: { id: 'certificate-1' as string | undefined },
  queryState: {
    data: undefined as unknown,
    isLoading: false,
  },
  permissionState: {
    admin: false,
    permissions: [] as string[],
  },
  userState: {
    user: { id: 'user-1', role: 'VIEWER' } as unknown,
  },
}));

vi.mock('react-router', () => ({
  useNavigate: () => navigate,
  useParams: () => routeState,
}));
vi.mock('@tanstack/react-query', () => ({
  useQueryClient: () => ({ invalidateQueries }),
  useQuery: (options: { queryFn: () => Promise<unknown> }) => {
    void options.queryFn();
    return queryState;
  },
}));
vi.mock('../services/api', () => ({
  certificatesAPI: {
    getById,
    delete: deleteCertificate,
  },
}));
vi.mock('../store/authStore', () => ({
  useAuthStore: () => ({ user: userState.user }),
  isAdmin: () => permissionState.admin,
  hasPermission: (_user: unknown, permission: string) => (
    permissionState.permissions.includes(permission)
  ),
}));
vi.mock('../hooks/useTerminology', () => ({
  useTerminology: () => ({ facility: 'Vessel' }),
}));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, values?: Record<string, unknown>) => (
      values ? `${key}:${JSON.stringify(values)}` : key
    ),
  }),
}));
vi.mock('react-hot-toast', () => ({
  default: {
    success: successToast,
    error: errorToast,
  },
}));
vi.mock('framer-motion', () => ({
  motion: {
    div: ({
      children,
      initial: _initial,
      animate: _animate,
      transition: _transition,
      ...props
    }: React.HTMLAttributes<HTMLDivElement> & {
      initial?: unknown;
      animate?: unknown;
      transition?: unknown;
    }) => <div {...props}>{children}</div>,
  },
}));
vi.mock('../components/Modal', () => ({
  default: ({
    isOpen,
    onClose,
    title,
    children,
  }: {
    isOpen: boolean;
    onClose: () => void;
    title: string;
    children: React.ReactNode;
  }) => isOpen ? (
    <div role="dialog" aria-label={title}>
      <button type="button" onClick={onClose}>modal-close</button>
      {children}
    </div>
  ) : null,
}));
vi.mock('../components/certificates/ExpiryBadge', () => ({
  default: ({ daysUntilExpiry }: { daysUntilExpiry: number }) => (
    <div>expiry-badge:{daysUntilExpiry}</div>
  ),
  CertificateStatusBadge: ({ status }: { status: string }) => (
    <div>status-badge:{status}</div>
  ),
}));
vi.mock('../components/certificates/ClassSocietySelector', () => ({
  ClassSocietyBadge: ({ value }: { value: string | null }) => (
    <div>society-badge:{value ?? 'none'}</div>
  ),
}));

import CertificateDetail from './CertificateDetail';

function certificate(overrides: Record<string, unknown> = {}) {
  return {
    id: 'certificate-1',
    name: 'Safety Construction Certificate',
    certificateNo: 'SC-2026-1',
    category: 'statutory',
    issuedBy: 'Flag Authority',
    classSociety: 'DNV',
    issuedDate: '2026-01-01T00:00:00.000Z',
    expiryDate: '2027-01-01T00:00:00.000Z',
    lastEndorsement: '2026-04-01T00:00:00.000Z',
    nextEndorsement: '2026-10-01T00:00:00.000Z',
    status: 'ACTIVE',
    documentUrl: 'https://files.example/certificates/safety.pdf',
    notes: 'Retain original onboard.',
    metadata: null,
    facility: {
      id: 'facility-1',
      name: 'MV Reliable',
      identifier: 'IMO 1234567',
      flag: 'TR',
    },
    calculatedStatus: 'ACTIVE',
    daysUntilExpiry: 120,
    needsUpdate: false,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-02-01T00:00:00.000Z',
    ...overrides,
  };
}

describe('CertificateDetail', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    routeState.id = 'certificate-1';
    queryState.data = undefined;
    queryState.isLoading = false;
    permissionState.admin = false;
    permissionState.permissions = [];
    getById.mockResolvedValue({});
    deleteCertificate.mockResolvedValue({});
  });

  it('renders loading and not-found navigation states', () => {
    queryState.isLoading = true;
    const loading = render(<CertificateDetail />);
    expect(loading.container.querySelector('.animate-spin')).toBeTruthy();
    loading.unmount();

    queryState.isLoading = false;
    render(<CertificateDetail />);
    fireEvent.click(screen.getByText('common.back'));
    expect(navigate).toHaveBeenCalledWith('/certificates');
  });

  it('renders complete expired certificate data and deletes it successfully', async () => {
    permissionState.admin = true;
    queryState.data = {
      data: certificate({
        daysUntilExpiry: -4,
        needsUpdate: true,
        status: 'EXPIRED',
      }),
    };
    render(<CertificateDetail />);

    expect(screen.getByText('certificates.statusMismatch')).toBeTruthy();
    expect(screen.getByText('certificates.expiredDesc:{"days":4}')).toBeTruthy();
    expect(screen.getByText('certificates.categoryLabels.statutory')).toBeTruthy();
    expect(screen.getByText('society-badge:DNV')).toBeTruthy();
    expect(screen.getByText('safety.pdf')).toBeTruthy();
    expect(screen.getByRole('link', { name: /certificates.viewDocument/ }))
      .toHaveAttribute('href', 'https://files.example/certificates/safety.pdf');

    fireEvent.click(screen.getByRole('button', { name: 'common.back' }));
    fireEvent.click(screen.getByText('common.edit'));
    expect(navigate).toHaveBeenCalledWith('/certificates');
    expect(navigate).toHaveBeenCalledWith('/certificates/certificate-1/edit');

    fireEvent.click(screen.getByText('common.delete'));
    expect(screen.getByRole('dialog', { name: 'certificates.deleteTitle' })).toBeTruthy();
    fireEvent.click(screen.getByText('common.cancel'));
    expect(screen.queryByRole('dialog')).toBeNull();

    fireEvent.click(screen.getByText('common.delete'));
    const deleteActions = screen.getAllByText('common.delete');
    fireEvent.click(deleteActions[deleteActions.length - 1]);

    await waitFor(() => expect(deleteCertificate).toHaveBeenCalledWith('certificate-1'));
    expect(successToast).toHaveBeenCalledWith('certificates.deleted');
    expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: ['certificates'] });
    expect(navigate).toHaveBeenCalledWith('/certificates');
  });

  it('shows expiring optional-empty fallback data and recovers from delete failure', async () => {
    permissionState.permissions = ['CERTIFICATE_UPDATE', 'CERTIFICATE_DELETE'];
    deleteCertificate.mockRejectedValue(new Error('delete failed'));
    queryState.data = {
      data: certificate({
        certificateNo: null,
        category: 'company_custom',
        classSociety: null,
        lastEndorsement: null,
        nextEndorsement: null,
        notes: null,
        documentUrl: null,
        daysUntilExpiry: 30,
        facility: {
          id: 'facility-1',
          name: 'MV Reliable',
          identifier: null,
          flag: null,
        },
      }),
    };
    render(<CertificateDetail />);

    expect(screen.getByText('certificates.expiringDesc:{"days":30}')).toBeTruthy();
    expect(screen.getByText('company_custom')).toBeTruthy();
    expect(screen.getByText('society-badge:none')).toBeTruthy();
    expect(screen.queryByText('certificates.document')).toBeNull();

    fireEvent.click(screen.getByText('common.delete'));
    const deleteActions = screen.getAllByText('common.delete');
    fireEvent.click(deleteActions[deleteActions.length - 1]);

    await waitFor(() => expect(errorToast).toHaveBeenCalledWith('certificates.deleteFailed'));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('renders a valid certificate without edit or delete controls', () => {
    queryState.data = { data: certificate({ daysUntilExpiry: 61 }) };
    render(<CertificateDetail />);

    expect(screen.getByText('expiry-badge:61')).toBeTruthy();
    expect(screen.queryByText('certificates.expiringAlert:{"count":1}')).toBeNull();
    expect(screen.queryByText('common.edit')).toBeNull();
    expect(screen.queryByText('common.delete')).toBeNull();
  });

  it('does not delete without a route id', () => {
    routeState.id = undefined;
    permissionState.admin = true;
    queryState.data = { data: certificate() };
    render(<CertificateDetail />);

    fireEvent.click(screen.getByText('common.delete'));
    const deleteActions = screen.getAllByText('common.delete');
    fireEvent.click(deleteActions[deleteActions.length - 1]);
    expect(deleteCertificate).not.toHaveBeenCalled();
  });
});
