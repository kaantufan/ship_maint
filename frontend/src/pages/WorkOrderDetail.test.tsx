import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { mockWorkOrdersAPI, mockDocumentsAPI, mockToast, mockNavigate } = vi.hoisted(() => ({
    mockWorkOrdersAPI: {
        getById: vi.fn(),
        getComments: vi.fn(),
    },
    mockDocumentsAPI: {
        openDownload: vi.fn(),
        uploadForWorkOrder: vi.fn(),
    },
    mockToast: { success: vi.fn(), error: vi.fn() },
    mockNavigate: vi.fn(),
}));

vi.mock('../services/api', () => ({
    workOrdersAPI: mockWorkOrdersAPI,
    documentsAPI: mockDocumentsAPI,
}));
vi.mock('react-hot-toast', () => ({ default: mockToast }));
vi.mock('react-i18next', () => ({
    useTranslation: () => ({
        t: (key: string, fallback?: unknown) => ({
            'manuals.download': 'Download',
            'common.downloadFailed': 'Download failed',
        } as Record<string, string>)[key] ?? (typeof fallback === 'string' ? fallback : key),
    }),
}));
vi.mock('react-router-dom', async (importOriginal) => ({
    ...(await importOriginal<typeof import('react-router-dom')>()),
    useParams: () => ({ id: 'wo-1' }),
    useNavigate: () => mockNavigate,
}));
vi.mock('../store/authStore', () => ({
    useAuthStore: () => ({ user: { id: 'viewer-1', role: 'VIEWER' } }),
    isAdmin: () => false,
    hasPermission: () => false,
}));
vi.mock('../hooks/useTerminology', () => ({
    useTerminology: () => ({ facility: 'Facility', system: 'System', part: 'Part' }),
}));
vi.mock('../hooks/useSocket', () => ({
    useSocket: () => ({ socket: null, isConnected: false }),
}));
vi.mock('../components/workorders/CommentPanel', () => ({
    CommentPanel: () => null,
}));
vi.mock('../components/workorders/CommentInput', () => ({
    CommentInput: () => null,
}));

import WorkOrderDetail from './WorkOrderDetail';

function renderWorkOrder() {
    const client = new QueryClient({
        defaultOptions: {
            queries: { retry: false, gcTime: Infinity },
            mutations: { retry: false },
        },
    });
    return render(
        <QueryClientProvider client={client}>
            <WorkOrderDetail />
        </QueryClientProvider>
    );
}

describe('WorkOrderDetail document downloads', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mockWorkOrdersAPI.getComments.mockResolvedValue({ data: { comments: [] } });
        mockWorkOrdersAPI.getById.mockResolvedValue({
            data: {
                id: 'wo-1',
                workOrderNumber: 'WO-001',
                title: 'Inspect pump',
                type: 'PLANNED',
                status: 'COMPLETED',
                priority: 'MEDIUM',
                checklist: [],
                documents: [{
                    id: 'doc-1',
                    fileName: 'inspection.pdf',
                    fileSize: 2048,
                    createdAt: '2026-07-11T10:00:00.000Z',
                }],
                createdAt: '2026-07-11T09:00:00.000Z',
            },
        });
        mockDocumentsAPI.openDownload.mockResolvedValue(undefined);
    });

    it('routes the document action through the authenticated popup service', async () => {
        renderWorkOrder();

        fireEvent.click(await screen.findByRole('button', { name: 'Download' }));

        expect(mockDocumentsAPI.openDownload).toHaveBeenCalledWith('doc-1');
        expect(screen.queryByRole('link', { name: 'Download' })).not.toBeInTheDocument();
    });

    it('surfaces a translated failure when the download preflight fails', async () => {
        mockDocumentsAPI.openDownload.mockRejectedValue(new Error('expired'));
        renderWorkOrder();

        fireEvent.click(await screen.findByRole('button', { name: 'Download' }));

        await waitFor(() => expect(mockToast.error).toHaveBeenCalledWith('Download failed'));
    });
});
