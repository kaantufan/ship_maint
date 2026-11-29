import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { format } from 'date-fns';

const mocks = vi.hoisted(() => ({
    navigate: vi.fn(),
    invalidateQueries: vi.fn(),
    certificatesAPI: { getById: vi.fn(), delete: vi.fn(), renew: vi.fn() },
    toast: { success: vi.fn(), error: vi.fn() },
    canRenew: true,
}));

vi.mock('react-router-dom', async (importOriginal) => {
    const actual = await importOriginal<typeof import('react-router-dom')>();
    return { ...actual, useNavigate: () => mocks.navigate, useParams: () => ({ id: 'certificate-current' }) };
});
vi.mock('@tanstack/react-query', () => ({
    useQueryClient: () => ({ invalidateQueries: mocks.invalidateQueries }),
    useQuery: () => ({ data: { data: certificate }, isLoading: false }),
}));
vi.mock('../services/api', () => ({ certificatesAPI: mocks.certificatesAPI }));
vi.mock('../store/authStore', () => ({
    useAuthStore: () => ({ user: { role: 'ADMIN' } }),
    canWriteWithPermission: () => true,
    isRoleAtLeast: () => mocks.canRenew,
    hasPermission: () => true,
}));
vi.mock('react-hot-toast', () => ({ default: mocks.toast }));
vi.mock('../hooks/useTerminology', () => ({ useTerminology: () => ({ facility: 'Vessel' }) }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('framer-motion', () => ({ motion: new Proxy({}, { get: (_target, tag) => tag }) }));
vi.mock('../components/Modal', () => ({
    default: ({ isOpen, children }: { isOpen: boolean; children: React.ReactNode }) => isOpen ? <div>{children}</div> : null,
}));
vi.mock('../components/certificates/ExpiryBadge', () => ({
    default: () => <span>expiry-badge</span>,
    CertificateStatusBadge: () => <span>status-badge</span>,
}));
vi.mock('../components/certificates/ClassSocietySelector', () => ({
    ClassSocietyBadge: () => <span>class-society</span>,
}));

import CertificateDetail from './CertificateDetail';

const certificate = {
    id: 'certificate-current', name: 'Safety Certificate', certificateNo: 'CERT-100',
    category: 'statutory', issuedBy: 'Flag State', classSociety: 'DNV',
    issuedDate: '2025-01-01T00:00:00Z', expiryDate: '2027-01-01T00:00:00Z',
    lastEndorsement: null, nextEndorsement: null, status: 'active', documentUrl: null,
    notes: null, metadata: null, facility: { id: 'facility-1', name: 'Vessel One', identifier: null, flag: null },
    calculatedStatus: 'active', daysUntilExpiry: 100, needsUpdate: false,
    createdAt: '2025-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z',
    previousCertificate: {
        id: 'certificate-previous', certificateNo: null, issuedDate: '2024-01-01T00:00:00Z',
        expiryDate: '2025-01-01T00:00:00Z', status: 'expired',
    },
    renewedCertificate: {
        id: 'certificate-renewed', certificateNo: 'CERT-101', issuedDate: '2027-01-02T00:00:00Z',
        expiryDate: '2028-01-02T00:00:00Z', status: 'active',
    },
};

describe('CertificateDetail renewal evidence', () => {
    beforeEach(() => vi.clearAllMocks());

    it('renders the workflow disclaimer and navigable previous/renewed certificate chain', () => {
        render(<CertificateDetail />);

        expect(screen.getByRole('note')).toHaveTextContent('common.classWorkflowDisclaimer');
        expect(screen.getByText('certificates.renewed')).toBeInTheDocument();

        fireEvent.click(screen.getByRole('button', { name: /Safety Certificate/ }));
        expect(mocks.navigate).toHaveBeenCalledWith('/certificates/certificate-previous');

        fireEvent.click(screen.getByRole('button', { name: /CERT-101/ }));
        expect(mocks.navigate).toHaveBeenCalledWith('/certificates/certificate-renewed');
    });

    it('links only http(s) documents and shows other schemes as plain text (APP-03)', () => {
        certificate.documentUrl = 'https://docs.example.test/cert.pdf' as never;
        const { unmount } = render(<CertificateDetail />);
        const link = screen.getByRole('link', { name: /certificates\.viewDocument/ });
        expect(link).toHaveAttribute('href', 'https://docs.example.test/cert.pdf');
        expect(link).toHaveAttribute('rel', 'noopener noreferrer');
        unmount();

        certificate.documentUrl = 'javascript:alert(1)' as never;
        render(<CertificateDetail />);
        expect(screen.queryByRole('link', { name: /certificates\.viewDocument/ })).toBeNull();
        expect(screen.getAllByText('javascript:alert(1)').length).toBeGreaterThan(0);
        certificate.documentUrl = null as never;
    });
});

describe('CertificateDetail renewal', () => {
    const current = { ...certificate, renewedCertificate: null, previousCertificate: null, status: 'EXPIRING_SOON' };

    beforeEach(() => {
        vi.clearAllMocks();
        mocks.canRenew = true;
        Object.assign(certificate, current);
    });

    // The modal's submit button shares the header button's label; it comes last in the page.
    const submit = () => {
        const buttons = screen.getAllByRole('button', { name: 'certificates.renew' });
        fireEvent.click(buttons[buttons.length - 1]);
    };
    const open = () => {
        render(<CertificateDetail />);
        fireEvent.click(screen.getByRole('button', { name: /certificates\.renew$/ }));
    };

    it('renews through the backend endpoint and opens the new certificate', async () => {
        mocks.certificatesAPI.renew.mockResolvedValue({ data: { id: 'certificate-next' } });
        open();
        expect(screen.getByLabelText(/certificates\.issuedDate/)).toHaveValue(format(new Date(), 'yyyy-MM-dd'));
        fireEvent.change(screen.getByLabelText(/certificates\.issuedDate/), { target: { value: '2026-12-01' } });
        fireEvent.change(screen.getByLabelText(/certificates\.expiryDate/), { target: { value: '2031-12-01' } });
        fireEvent.change(screen.getByLabelText('certificates.certificateNo'), { target: { value: ' CERT-200 ' } });
        expect(screen.getByLabelText('certificates.issuedBy')).toHaveValue('Flag State');
        submit();

        await waitFor(() => expect(mocks.navigate).toHaveBeenCalledWith('/certificates/certificate-next'));
        expect(mocks.certificatesAPI.renew).toHaveBeenCalledWith('certificate-current', {
            issuedDate: '2026-12-01',
            expiryDate: '2031-12-01',
            certificateNo: 'CERT-200',
            issuedBy: 'Flag State',
            notes: undefined,
        });
        expect(mocks.invalidateQueries).toHaveBeenCalledWith({ queryKey: ['certificates'] });
        expect(mocks.toast.success).toHaveBeenCalledWith('certificates.renewSuccess');
    });

    it('stops an expiry date that is not after the issue date before calling the server', () => {
        open();
        fireEvent.change(screen.getByLabelText(/certificates\.issuedDate/), { target: { value: '2026-12-01' } });
        fireEvent.change(screen.getByLabelText(/certificates\.expiryDate/), { target: { value: '2026-12-01' } });
        submit();

        expect(mocks.toast.error).toHaveBeenCalledWith('certificates.expiryBeforeIssue');
        expect(mocks.certificatesAPI.renew).not.toHaveBeenCalled();
    });

    it('shows the server reason when the renewal is refused', async () => {
        mocks.certificatesAPI.renew.mockRejectedValue({ response: { data: { error: { code: 'CERTIFICATE_RENEWAL_CONFLICT' } } } });
        open();
        fireEvent.change(screen.getByLabelText(/certificates\.expiryDate/), { target: { value: '2099-01-01' } });
        submit();

        await waitFor(() => expect(mocks.toast.error).toHaveBeenCalledWith(['errors.CERTIFICATE_RENEWAL_CONFLICT', 'certificates.renewFailed']));
        expect(mocks.navigate).not.toHaveBeenCalled();
    });

    it('hides Renew from users the endpoint rejects and on a certificate already renewed', () => {
        mocks.canRenew = false;
        const { unmount } = render(<CertificateDetail />);
        expect(screen.queryByRole('button', { name: /certificates\.renew$/ })).toBeNull();
        unmount();

        mocks.canRenew = true;
        Object.assign(certificate, { status: 'RENEWED' });
        render(<CertificateDetail />);
        expect(screen.queryByRole('button', { name: /certificates\.renew$/ })).toBeNull();
    });
});
