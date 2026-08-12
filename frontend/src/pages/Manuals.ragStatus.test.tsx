import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { mockManualsAPI, mockFacilitiesAPI, mockToast } = vi.hoisted(() => ({
    mockManualsAPI: {
        getAll: vi.fn(),
        upload: vi.fn(),
        delete: vi.fn(),
        openDownload: vi.fn(),
        getRagStatus: vi.fn(),
        retryRagIndex: vi.fn(),
    },
    mockFacilitiesAPI: { getAll: vi.fn() },
    mockToast: { success: vi.fn(), error: vi.fn() },
}));

vi.mock('../services/api', () => ({
    manualsAPI: mockManualsAPI,
    facilitiesAPI: mockFacilitiesAPI,
}));
vi.mock('react-hot-toast', () => ({ default: mockToast }));
vi.mock('react-i18next', () => ({
    useTranslation: () => ({
        t: (key: string) => ({
            'manuals.download': 'Download',
            'manuals.rag.retry': 'Retry indexing',
            'manuals.rag.retryQueued': 'Retry queued',
            'manuals.rag.retryFailed': 'Retry failed',
            'manuals.rag.status.QUEUED': 'Queued',
            'manuals.rag.status.PROCESSING': 'Indexing',
            'manuals.rag.status.READY': 'Ready',
            'manuals.rag.status.FAILED': 'Indexing failed',
            'manuals.rag.error.QUEUE_UNAVAILABLE': 'Queue unavailable',
            'manuals.rag.error.UNKNOWN': 'Indexing did not complete',
        } as Record<string, string>)[key] ?? key,
    }),
}));
vi.mock('../hooks/useTerminology', () => ({
    useTerminology: () => ({ facility: 'Facility', system: 'System' }),
}));

import Manuals, { getManualUploadSuccessKey } from './Manuals';

function manual(
    id: string,
    ragStatus: 'NOT_INDEXED' | 'QUEUED' | 'PROCESSING' | 'READY' | 'FAILED',
) {
    return {
        id,
        title: `Manual ${id}`,
        description: null,
        fileName: `${id}.pdf`,
        fileType: 'application/pdf',
        fileSize: 1024,
        category: 'TECHNICAL_MANUAL',
        facilityId: 'facility-1',
        facility: { id: 'facility-1', name: 'Vessel A' },
        createdAt: '2026-07-29T08:00:00.000Z',
        malwareScanStatus: 'CLEAN',
        malwareScanErrorCode: null,
        malwareScannedAt: '2026-07-29T08:30:00.000Z',
        revision: 1,
        ragStatus,
        ragLastAttemptErrorCode: ragStatus === 'FAILED' ? 'QUEUE_UNAVAILABLE' : null,
        ragChunkCount: ragStatus === 'READY' ? 10 : 0,
        ragPageCount: ragStatus === 'READY' ? 20 : null,
        ragQueuedAt: ragStatus === 'QUEUED' ? '2026-07-29T09:00:00.000Z' : null,
        ragStartedAt: null,
        ragIndexedAt: ragStatus === 'READY' ? '2026-07-29T09:05:00.000Z' : null,
        ragLastAttemptAt: '2026-07-29T09:00:00.000Z',
        ragAttemptCount: 1,
        ragIsStale: false,
    };
}

function renderManuals() {
    const client = new QueryClient({
        defaultOptions: {
            queries: { retry: false, gcTime: Infinity },
            mutations: { retry: false },
        },
    });
    return render(
        <QueryClientProvider client={client}>
            <Manuals />
        </QueryClientProvider>
    );
}

describe('Manuals durable RAG status UI', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        vi.useFakeTimers({ shouldAdvanceTime: true });
        mockFacilitiesAPI.getAll.mockResolvedValue({ data: [] });
        mockManualsAPI.openDownload.mockResolvedValue(undefined);
        mockManualsAPI.retryRagIndex.mockResolvedValue({
            success: true,
            data: { documentId: 'manual-1', status: 'QUEUED' },
        });
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it.each([
        ['QUEUED', 'manuals.uploaded'],
        ['PROCESSING', 'manuals.uploaded'],
        ['READY', 'manuals.uploadedReady'],
        ['FAILED', 'manuals.uploadedIndexFailed'],
        ['NOT_INDEXED', 'manuals.uploadedStorageOnly'],
    ] as const)(
        'maps a %s upload result to a truthful toast',
        (ragStatus, expectedKey) => {
            expect(getManualUploadSuccessKey({ ragStatus })).toBe(expectedKey);
        },
    );

    it('polls the list only while a document is queued and never issues N+1 status calls', async () => {
        mockManualsAPI.getAll
            .mockResolvedValueOnce({
                success: true,
                data: [manual('manual-1', 'QUEUED'), manual('manual-2', 'QUEUED')],
            })
            .mockResolvedValue({
                success: true,
                data: [manual('manual-1', 'READY'), manual('manual-2', 'READY')],
            });
        renderManuals();

        expect(await screen.findAllByText('Queued')).toHaveLength(2);
        expect(mockManualsAPI.getAll).toHaveBeenCalledTimes(1);
        expect(mockManualsAPI.getRagStatus).not.toHaveBeenCalled();

        await act(async () => {
            await vi.advanceTimersByTimeAsync(2600);
        });
        await waitFor(() => expect(mockManualsAPI.getAll).toHaveBeenCalledTimes(2));
        expect(mockManualsAPI.getRagStatus).not.toHaveBeenCalled();

        await act(async () => {
            await vi.advanceTimersByTimeAsync(3000);
        });
        expect(mockManualsAPI.getAll).toHaveBeenCalledTimes(2);
    });

    it('offers a localized retry for retryable failures', async () => {
        mockManualsAPI.getAll.mockResolvedValue({
            success: true,
            data: [manual('manual-1', 'FAILED')],
        });
        renderManuals();

        fireEvent.click(await screen.findByRole('button', { name: 'Retry indexing' }));

        await waitFor(() => {
            expect(mockManualsAPI.retryRagIndex).toHaveBeenCalledWith('manual-1');
            expect(mockToast.success).toHaveBeenCalledWith('Retry queued');
        });
    });

    it('stops polling and offers retry when an active attempt is stale', async () => {
        const stale = {
            ...manual('manual-1', 'PROCESSING'),
            ragIsStale: true,
            ragStartedAt: new Date(Date.now() - 31 * 60 * 1000).toISOString(),
        };
        mockManualsAPI.getAll.mockResolvedValue({
            success: true,
            data: [stale],
        });
        renderManuals();

        expect(await screen.findByRole('button', { name: 'Retry indexing' }))
            .toBeInTheDocument();
        await act(async () => {
            await vi.advanceTimersByTimeAsync(3000);
        });
        expect(mockManualsAPI.getAll).toHaveBeenCalledTimes(1);
        expect(mockManualsAPI.getRagStatus).not.toHaveBeenCalled();
    });
});
