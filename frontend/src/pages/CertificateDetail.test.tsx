import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';

const mocks = vi.hoisted(() => ({
    navigate: vi.fn(),
    invalidateQueries: vi.fn(),
    certificatesAPI: { getById: vi.fn(), delete: vi.fn() },
    documentsAPI: { uploadForCertificate: vi.fn(), delete: vi.fn(), openDownload: vi.fn() },
    toast: { success: vi.fn(), error: vi.fn() },
    canWrite: vi.fn(() => true),
    queryOptions: undefined as undefined | { refetchInterval: (query: unknown) => unknown },
}));

vi.mock('react-router-dom', async (importOriginal) => {
    const actual = await importOriginal<typeof import('react-router-dom')>();
    return { ...actual, useNavigate: () => mocks.navigate, useParams: () => ({ id: 'certificate-current' }) };
});
vi.mock('@tanstack/react-query', () => ({
    useQueryClient: () => ({ invalidateQueries: mocks.invalidateQueries }),
    useQuery: (options: { refetchInterval: (query: unknown) => unknown }) => {
        mocks.queryOptions = options;
        return { data: { data: certificate }, isLoading: false };
    },
}));
vi.mock('../services/api', () => ({ certificatesAPI: mocks.certificatesAPI, documentsAPI: mocks.documentsAPI }));
vi.mock('react-hot-toast', () => ({ default: mocks.toast }));
vi.mock('../store/authStore', () => ({
    useAuthStore: () => ({ user: { role: 'ADMIN' } }),
    canWriteWithPermission: () => mocks.canWrite(),
}));
vi.mock('../hooks/useTerminology', () => ({ useTerminology: () => ({ facility: 'Vessel' }) }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('framer-motion', () => ({ motion: new Proxy({}, { get: (_target, tag) => tag }) }));
vi.mock('../components/Modal', () => ({
    default: ({ isOpen, title, children }: { isOpen: boolean; title: string; children: React.ReactNode }) => (
        isOpen ? <div role="dialog" aria-label={title}>{children}</div> : null
    ),
}));
vi.mock('../components/certificates/ExpiryBadge', () => ({
    default: () => <span>expiry-badge</span>,
    CertificateStatusBadge: () => <span>status-badge</span>,
}));
vi.mock('../components/certificates/ClassSocietySelector', () => ({
    ClassSocietyBadge: () => <span>class-society</span>,
}));

import CertificateDetail from './CertificateDetail';

const certificate: Record<string, unknown> = {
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
    documents: [] as unknown[],
};

const attachedDocuments = [
    {
        id: 'doc-clean', title: null, fileName: 'smc-scan.pdf', fileType: 'application/pdf',
        fileSize: 2048, createdAt: '2026-02-02T00:00:00Z', malwareScanStatus: 'CLEAN',
    },
    {
        id: 'doc-pending', title: null, fileName: 'annex.pdf', fileType: 'application/pdf',
        fileSize: 1024, createdAt: '2026-02-01T00:00:00Z', malwareScanStatus: 'PENDING',
    },
];

describe('CertificateDetail renewal evidence', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mocks.canWrite.mockReturnValue(true);
        certificate.documents = [];
    });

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
        expect(screen.queryByText('javascript:alert(1)')).toBeNull();
        certificate.documentUrl = null as never;
    });

    it('does not present a never-uploaded legacy placeholder path as an attached file', () => {
        certificate.documentUrl = 'uploads/old-scan.pdf' as never;
        render(<CertificateDetail />);

        expect(screen.queryByText('old-scan.pdf')).toBeNull();
        expect(screen.queryByText('certificates.document')).toBeNull();
        certificate.documentUrl = null as never;
    });
});

describe('CertificateDetail attached documents', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mocks.canWrite.mockReturnValue(true);
        certificate.documents = attachedDocuments;
        mocks.documentsAPI.openDownload.mockResolvedValue(undefined);
        mocks.documentsAPI.delete.mockResolvedValue({ success: true });
        mocks.documentsAPI.uploadForCertificate.mockResolvedValue({ success: true });
    });

    const fileInput = () => document.querySelector<HTMLInputElement>('input[type="file"]')!;

    it('lists each document with size, date and its malware-scan state', () => {
        render(<CertificateDetail />);

        expect(screen.getByText('smc-scan.pdf')).toBeInTheDocument();
        expect(screen.getByText('annex.pdf')).toBeInTheDocument();
        expect(screen.getByText(/2 KB/)).toBeInTheDocument();
        expect(screen.getByText('manuals.malwareStatus.CLEAN')).toBeInTheDocument();
        expect(screen.getByText('manuals.malwareStatus.PENDING')).toBeInTheDocument();
    });

    it('downloads a clean document and blocks download until the scan passes', () => {
        render(<CertificateDetail />);
        const cleanDownload = screen.getByRole('button', { name: 'manuals.download smc-scan.pdf' });
        const pendingDownload = screen.getByRole('button', { name: 'manuals.download annex.pdf' });

        expect(pendingDownload).toBeDisabled();
        fireEvent.click(cleanDownload);

        expect(mocks.documentsAPI.openDownload).toHaveBeenCalledWith('doc-clean');
    });

    it('reports a failed download', async () => {
        mocks.documentsAPI.openDownload.mockRejectedValue(new Error('blocked'));
        render(<CertificateDetail />);

        fireEvent.click(screen.getByRole('button', { name: 'manuals.download smc-scan.pdf' }));

        await waitFor(() => expect(mocks.toast.error).toHaveBeenCalledWith('common.downloadFailed'));
    });

    it('deletes a document only after confirmation and refreshes the certificate', async () => {
        render(<CertificateDetail />);

        fireEvent.click(screen.getByRole('button', { name: 'common.delete smc-scan.pdf' }));
        expect(mocks.documentsAPI.delete).not.toHaveBeenCalled();
        const dialog = screen.getByRole('dialog', { name: 'certificates.documentDeleteTitle' });
        fireEvent.click(within(dialog).getByRole('button', { name: 'common.delete' }));

        await waitFor(() => expect(mocks.documentsAPI.delete).toHaveBeenCalledWith('doc-clean'));
        await waitFor(() => expect(mocks.toast.success).toHaveBeenCalledWith('certificates.documentDeleted'));
        expect(mocks.invalidateQueries).toHaveBeenCalledWith({ queryKey: ['certificate', 'certificate-current'] });
    });

    it('keeps the document and shows the server reason when deletion is refused', async () => {
        mocks.documentsAPI.delete.mockRejectedValue({ response: { data: { error: 'Cannot delete this document' } } });
        render(<CertificateDetail />);

        fireEvent.click(screen.getByRole('button', { name: 'common.delete smc-scan.pdf' }));
        fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'common.delete' }));

        await waitFor(() => expect(mocks.toast.error).toHaveBeenCalledWith('Cannot delete this document'));
        expect(mocks.toast.success).not.toHaveBeenCalled();
    });

    it('uploads a chosen file for the certificate and refreshes the list', async () => {
        render(<CertificateDetail />);
        const file = new File(['%PDF-1.4'], 'new.pdf', { type: 'application/pdf' });

        fireEvent.change(fileInput(), { target: { files: [file] } });

        await waitFor(() => expect(mocks.documentsAPI.uploadForCertificate).toHaveBeenCalledWith('certificate-current', file));
        await waitFor(() => expect(mocks.invalidateQueries).toHaveBeenCalledWith({ queryKey: ['certificate', 'certificate-current'] }));
        expect(mocks.toast.success).toHaveBeenCalledWith('workOrders.documents.uploadSuccess');
    });

    it('shows the server reason when the upload is refused', async () => {
        mocks.documentsAPI.uploadForCertificate.mockRejectedValue({
            response: { data: { error: { code: 'SUBSCRIPTION_STORAGE_LIMIT_REACHED', message: 'Storage allowance exceeded' } } },
        });
        render(<CertificateDetail />);

        fireEvent.change(fileInput(), { target: { files: [new File(['%PDF-1.4'], 'new.pdf')] } });

        await waitFor(() => expect(mocks.toast.error).toHaveBeenCalledWith('Storage allowance exceeded'));
    });

    it.each([
        ['an oversized file', new File([new Uint8Array(10 * 1024 * 1024 + 1)], 'big.pdf'), 'manuals.fileTooLarge'],
        ['an unsupported type', new File(['x'], 'tool.exe'), 'certificates.fileTypeNotAllowed'],
    ])('refuses %s without calling the API', (_name, file, messageKey) => {
        render(<CertificateDetail />);

        fireEvent.change(fileInput(), { target: { files: [file] } });

        expect(mocks.toast.error).toHaveBeenCalledWith(messageKey);
        expect(mocks.documentsAPI.uploadForCertificate).not.toHaveBeenCalled();
    });

    it('offers no add or delete action to a read-only user but still lists and downloads', () => {
        mocks.canWrite.mockReturnValue(false);
        render(<CertificateDetail />);

        expect(screen.getByText('smc-scan.pdf')).toBeInTheDocument();
        expect(screen.getAllByRole('button', { name: /^manuals\.download / })).toHaveLength(2);
        expect(screen.queryByRole('button', { name: 'workOrders.documents.add' })).toBeNull();
        expect(screen.queryByRole('button', { name: /^common\.delete / })).toBeNull();
        expect(document.querySelector('input[type="file"]')).toBeNull();
    });

    it('hides the documents card from a read-only user when nothing is attached', () => {
        mocks.canWrite.mockReturnValue(false);
        certificate.documents = [];
        render(<CertificateDetail />);

        expect(screen.queryByText('workOrders.documents.title')).toBeNull();
    });

    it('shows the empty state and the add action to an editor when nothing is attached', () => {
        certificate.documents = [];
        render(<CertificateDetail />);

        expect(screen.getByText('workOrders.documents.empty')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'workOrders.documents.add' })).toBeInTheDocument();
    });

    it('polls only while a scan is in flight, not for unscanned or failed documents', () => {
        render(<CertificateDetail />);
        const interval = mocks.queryOptions!.refetchInterval;
        const queryWith = (documents: Array<{ malwareScanStatus: string }> | undefined) => ({
            state: { data: { data: { documents } } },
        });

        expect(interval(queryWith([{ malwareScanStatus: 'CLEAN' }, { malwareScanStatus: 'PENDING' }]))).toBe(5000);
        expect(interval(queryWith([{ malwareScanStatus: 'NOT_SCANNED' }]))).toBe(false);
        expect(interval(queryWith([{ malwareScanStatus: 'FAILED' }]))).toBe(false);
        expect(interval(queryWith([{ malwareScanStatus: 'CLEAN' }, { malwareScanStatus: 'INFECTED' }]))).toBe(false);
        expect(interval(queryWith(undefined))).toBe(false);
    });
});
