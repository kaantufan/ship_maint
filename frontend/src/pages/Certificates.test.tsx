import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

interface QueryOptions {
    queryKey: unknown[];
    queryFn: () => Promise<unknown>;
}

const {
    navigate,
    getCertificates,
    getStats,
    getFacilities,
    checkExpiry,
    toastSuccess,
    toastError,
    queryState,
    authState,
    adminState,
    permissionState,
} = vi.hoisted(() => ({
    navigate: vi.fn(),
    getCertificates: vi.fn(),
    getStats: vi.fn(),
    getFacilities: vi.fn(),
    checkExpiry: vi.fn(),
    toastSuccess: vi.fn(),
    toastError: vi.fn(),
    queryState: {
        certificates: { data: undefined as unknown, isLoading: false },
        stats: { data: undefined as unknown },
        facilities: { data: undefined as unknown },
    },
    authState: { user: { id: 'admin-1', role: 'ADMIN' } as unknown },
    adminState: { value: true },
    permissionState: { value: true },
}));

vi.mock('react-router', () => ({ useNavigate: () => navigate }));
vi.mock('@tanstack/react-query', () => ({
    useQuery: (options: QueryOptions) => {
        void options.queryFn();
        const key = JSON.stringify(options.queryKey);
        if (key.includes('stats')) return queryState.stats;
        if (key.includes('facilities')) return queryState.facilities;
        return queryState.certificates;
    },
}));
vi.mock('../services/api', () => ({
    certificatesAPI: {
        getAll: getCertificates,
        getStats,
        checkExpiry,
    },
    facilitiesAPI: { getAll: getFacilities },
}));
vi.mock('../store/authStore', () => ({
    useAuthStore: () => ({ user: authState.user }),
    isAdmin: () => adminState.value,
    hasPermission: () => permissionState.value,
}));
vi.mock('../hooks/useTerminology', () => ({
    useTerminology: () => ({ facility: 'Vessel', facilities: 'Vessels' }),
}));
vi.mock('react-i18next', () => ({
    useTranslation: () => ({
        t: (key: string, values?: Record<string, unknown>) => (
            values ? `${key}:${JSON.stringify(values)}` : key
        ),
    }),
}));
vi.mock('react-hot-toast', () => ({
    default: { success: toastSuccess, error: toastError },
}));
vi.mock('../components/SearchInput', () => ({
    default: ({ value, onChange, placeholder }: {
        value: string;
        onChange: (value: string) => void;
        placeholder: string;
    }) => (
        <input
            aria-label={placeholder}
            value={value}
            onChange={event => onChange(event.target.value)}
        />
    ),
}));
vi.mock('../components/HintButton', () => ({ default: () => <span>hint</span> }));
vi.mock('../components/EmptyState', () => ({
    default: ({ title, description, action }: {
        title: string;
        description: string;
        action?: { label: string; onClick: () => void };
    }) => (
        <div>
            <h2>{title}</h2>
            <p>{description}</p>
            {action && <button type="button" onClick={action.onClick}>{action.label}</button>}
        </div>
    ),
}));
vi.mock('../components/DataTable', () => ({
    default: ({ columns, data, onRowClick }: {
        columns: Array<{
            key: string;
            title: string;
            render?: (row: Record<string, unknown>) => React.ReactNode;
        }>;
        data: Array<Record<string, unknown>>;
        onRowClick: (row: Record<string, unknown>) => void;
    }) => (
        <div>
            {data.map(row => (
                <div key={String(row.id)}>
                    {columns.map(column => (
                        <div key={column.key}>
                            {column.render ? column.render(row) : String(row[column.key] ?? '')}
                        </div>
                    ))}
                    <button type="button" onClick={() => onRowClick(row)}>
                        row:{String(row.id)}
                    </button>
                </div>
            ))}
        </div>
    ),
}));
vi.mock('../components/certificates/ExpiryBadge', () => ({
    default: ({ daysUntilExpiry }: { daysUntilExpiry: number }) => (
        <span>expiry:{daysUntilExpiry}</span>
    ),
    CertificateStatusBadge: ({ status }: { status: string }) => (
        <span>certificate-status:{status}</span>
    ),
}));
vi.mock('../components/certificates/ClassSocietySelector', () => ({
    ClassSocietyBadge: ({ value }: { value: string | null }) => (
        <span>class:{value ?? 'none'}</span>
    ),
}));

import Certificates from './Certificates';

function certificate(overrides: Record<string, unknown> = {}) {
    return {
        id: 'cert-1',
        name: 'Safety Construction',
        certificateNo: 'CERT-001',
        category: 'STATUTORY',
        issuedBy: 'Authority',
        classSociety: 'DNV',
        issuedDate: '2026-01-01T00:00:00.000Z',
        expiryDate: '2027-01-01T00:00:00.000Z',
        lastEndorsement: null,
        nextEndorsement: null,
        status: 'ACTIVE',
        documentUrl: null,
        notes: null,
        facility: { id: 'facility-1', name: 'Vessel Alpha', identifier: 'IMO-1' },
        calculatedStatus: 'ACTIVE',
        daysUntilExpiry: 155,
        needsUpdate: false,
        createdAt: '2026-01-01T00:00:00.000Z',
        ...overrides,
    };
}

describe('Certificates', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        adminState.value = true;
        permissionState.value = true;
        queryState.certificates = {
            data: {
                data: [
                    certificate(),
                    certificate({
                        id: 'cert-2',
                        name: 'Sparse Certificate',
                        certificateNo: null,
                        classSociety: null,
                        expiryDate: null,
                        facility: undefined,
                        status: 'SUSPENDED',
                        daysUntilExpiry: -2,
                    }),
                ],
            },
            isLoading: false,
        };
        queryState.stats = {
            data: {
                data: { total: 2, active: 1, expiringSoon: 1, expired: 1 },
            },
        };
        queryState.facilities = {
            data: { data: [{ id: 'facility-1', name: 'Vessel Alpha' }] },
        };
        getCertificates.mockResolvedValue({});
        getStats.mockResolvedValue({});
        getFacilities.mockResolvedValue({});
        checkExpiry.mockResolvedValue({ updatedCount: 2 });
    });

    it('renders records and stats, filters queries, checks expiry and navigates', async () => {
        render(<Certificates />);

        expect(screen.getByText('Safety Construction')).toBeTruthy();
        expect(screen.getByText('CERT-001')).toBeTruthy();
        expect(screen.getByText('class:none')).toBeTruthy();
        expect(screen.getAllByText('-').length).toBeGreaterThan(0);
        expect(screen.getByText('certificates.expiringAlert:{"count":1}')).toBeTruthy();
        expect(screen.getByText('certificates.expiredAlert:{"count":1}')).toBeTruthy();

        fireEvent.change(screen.getByLabelText('certificates.searchPlaceholder'), {
            target: { value: 'safety' },
        });
        const selects = screen.getAllByRole('combobox');
        fireEvent.change(selects[0], { target: { value: 'ACTIVE' } });
        fireEvent.change(selects[1], { target: { value: 'facility-1' } });
        await waitFor(() => expect(getCertificates).toHaveBeenCalledWith({
            status: 'ACTIVE',
            facilityId: 'facility-1',
            search: 'safety',
            limit: 50,
        }));
        expect(getStats).toHaveBeenCalledWith('facility-1');

        fireEvent.click(screen.getByText('certificates.checkExpiry'));
        await waitFor(() => expect(toastSuccess).toHaveBeenCalledWith(
            'certificates.expiryUpdated:{"count":2}',
        ));
        fireEvent.click(screen.getByText('certificates.create'));
        fireEvent.click(screen.getByText('row:cert-1'));
        expect(navigate).toHaveBeenCalledWith('/certificates/new');
        expect(navigate).toHaveBeenCalledWith('/certificates/cert-1');
    });

    it('reports expiry refresh failures', async () => {
        checkExpiry.mockRejectedValueOnce(new Error('offline'));
        render(<Certificates />);
        fireEvent.click(screen.getByText('certificates.checkExpiry'));
        await waitFor(() => expect(toastError).toHaveBeenCalledWith(
            'certificates.checkExpiryFailed',
        ));
    });

    it('renders loading and permission-aware empty states', () => {
        queryState.certificates = { data: { data: [] }, isLoading: true };
        const { rerender } = render(<Certificates />);
        expect(document.querySelector('.animate-spin')).toBeTruthy();

        queryState.certificates = { data: { data: [] }, isLoading: false };
        queryState.stats = { data: undefined };
        queryState.facilities = { data: undefined };
        adminState.value = false;
        permissionState.value = false;
        rerender(<Certificates />);
        expect(screen.getByText('certificates.noCertificates')).toBeTruthy();
        expect(screen.queryByText('certificates.create')).toBeNull();
        expect(screen.queryByText('certificates.checkExpiry')).toBeNull();
    });

    it('offers empty-state creation to permitted non-admin users', () => {
        queryState.certificates = { data: undefined, isLoading: false };
        queryState.stats = { data: undefined };
        adminState.value = false;
        permissionState.value = true;
        render(<Certificates />);
        const createActions = screen.getAllByText('certificates.create');
        fireEvent.click(createActions[createActions.length - 1]);
        expect(navigate).toHaveBeenCalledWith('/certificates/new');
    });
});
