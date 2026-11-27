import { beforeEach, describe, expect, it, vi } from 'vitest';

const { mockApi } = vi.hoisted(() => ({
    mockApi: {
        get: vi.fn(),
        post: vi.fn(),
        put: vi.fn(),
        delete: vi.fn(),
    },
}));

vi.mock('../client', () => ({
    default: mockApi,
    API_BASE_URL: '/api',
}));

import {
    documentsAPI,
    DownloadWindowBlockedError,
    manualsAPI,
} from './documents';

function createPopup() {
    return {
        opener: window,
        location: { replace: vi.fn() },
        close: vi.fn(),
    };
}

describe('authenticated document downloads', () => {
    beforeEach(() => {
        vi.restoreAllMocks();
        Object.values(mockApi).forEach((request) => request.mockReset());
    });

    it('opens a popup synchronously, preflights through the shared client, then navigates it', async () => {
        let finishPreflight!: () => void;
        mockApi.get.mockReturnValue(new Promise<void>((resolve) => {
            finishPreflight = resolve;
        }));
        const popup = createPopup();
        const openSpy = vi.spyOn(window, 'open').mockReturnValue(popup as unknown as Window);

        const download = documentsAPI.openDownload('doc/with spaces');

        expect(openSpy).toHaveBeenCalledWith('about:blank', '_blank');
        expect(popup.opener).toBeNull();
        expect(mockApi.get).toHaveBeenCalledWith('/auth/me', {
            headers: { 'Cache-Control': 'no-cache' },
        });
        expect(popup.location.replace).not.toHaveBeenCalled();

        finishPreflight();
        await download;

        expect(popup.location.replace).toHaveBeenCalledWith(
            '/api/documents/doc%2Fwith%20spaces/download'
        );
        expect(popup.close).not.toHaveBeenCalled();
    });

    it('keeps local manual downloads as browser navigation after the preflight', async () => {
        mockApi.get.mockResolvedValue({ data: { success: true } });
        const popup = createPopup();
        vi.spyOn(window, 'open').mockReturnValue(popup as unknown as Window);

        await manualsAPI.openDownload('manual-1');

        expect(popup.location.replace).toHaveBeenCalledWith('/api/manuals/manual-1/download');
    });

    it('closes the blank popup and propagates a failed refresh or authorization preflight', async () => {
        const failure = new Error('session expired');
        mockApi.get.mockRejectedValue(failure);
        const popup = createPopup();
        vi.spyOn(window, 'open').mockReturnValue(popup as unknown as Window);

        await expect(documentsAPI.openDownload('doc-1')).rejects.toBe(failure);

        expect(popup.close).toHaveBeenCalledOnce();
        expect(popup.location.replace).not.toHaveBeenCalled();
    });

    it('fails without issuing a request when the browser blocks the popup', async () => {
        vi.spyOn(window, 'open').mockReturnValue(null);

        await expect(manualsAPI.openDownload('manual-1'))
            .rejects.toBeInstanceOf(DownloadWindowBlockedError);

        expect(mockApi.get).not.toHaveBeenCalled();
    });

    it('covers document upload and delete requests through the shared client', async () => {
        const file = new File(['document'], 'report.pdf', { type: 'application/pdf' });
        mockApi.post.mockResolvedValueOnce({ data: { id: 'doc-1' } });
        mockApi.delete.mockResolvedValueOnce({ data: { success: true } });

        await expect(documentsAPI.upload('maintenance-1', file))
            .resolves.toEqual({ id: 'doc-1' });
        const [, uploadBody, uploadConfig] = mockApi.post.mock.calls[0];
        expect(mockApi.post).toHaveBeenCalledWith(
            '/documents/upload/maintenance-1',
            expect.any(FormData),
            { headers: { 'Content-Type': 'multipart/form-data' } }
        );
        expect((uploadBody as FormData).get('file')).toBe(file);
        expect(uploadConfig).toEqual({ headers: { 'Content-Type': 'multipart/form-data' } });

        await expect(documentsAPI.delete('doc-1')).resolves.toEqual({ success: true });
        expect(mockApi.delete).toHaveBeenCalledWith('/documents/doc-1');
    });

    it('supports existing maintenance FormData and work-order uploads', async () => {
        const maintenanceBody = new FormData();
        maintenanceBody.set('maintenanceRecordId', 'maintenance-2');
        const file = new File(['work order'], 'wo.pdf', { type: 'application/pdf' });
        mockApi.post
            .mockResolvedValueOnce({ data: { id: 'doc-2' } })
            .mockResolvedValueOnce({ data: { id: 'doc-3' } });

        await documentsAPI.upload(maintenanceBody);
        expect(mockApi.post).toHaveBeenNthCalledWith(
            1,
            '/documents/upload/maintenance-2',
            maintenanceBody,
            { headers: { 'Content-Type': 'multipart/form-data' } }
        );

        await documentsAPI.uploadForWorkOrder('wo-1', file);
        const [, workOrderBody] = mockApi.post.mock.calls[1];
        expect(mockApi.post).toHaveBeenNthCalledWith(
            2,
            '/documents/upload/wo/wo-1',
            expect.any(FormData),
            { headers: { 'Content-Type': 'multipart/form-data' } }
        );
        expect((workOrderBody as FormData).get('file')).toBe(file);
    });

    it('uploads a certificate document as multipart under the encoded certificate id', async () => {
        const file = new File(['scan'], 'smc.pdf', { type: 'application/pdf' });
        mockApi.post.mockResolvedValueOnce({ data: { success: true, data: { id: 'doc-4' } } });

        await expect(documentsAPI.uploadForCertificate('cert/1', file))
            .resolves.toEqual({ success: true, data: { id: 'doc-4' } });

        const [url, body, config] = mockApi.post.mock.calls[0];
        expect(url).toBe('/documents/upload/certificate/cert%2F1');
        expect((body as FormData).get('file')).toBe(file);
        expect(config).toEqual({ headers: { 'Content-Type': 'multipart/form-data' } });
    });

    it('routes manual list, upload, update and delete operations through the shared client', async () => {
        const body = new FormData();
        mockApi.get.mockResolvedValueOnce({ data: { data: [] } });
        mockApi.post.mockResolvedValueOnce({ data: { id: 'manual-1' } });
        mockApi.put.mockResolvedValueOnce({ data: { id: 'manual-1', title: 'Updated' } });
        mockApi.delete.mockResolvedValueOnce({ data: { success: true } });

        await expect(manualsAPI.getAll({ category: 'GENERAL' }))
            .resolves.toEqual({ data: [] });
        expect(mockApi.get).toHaveBeenCalledWith('/manuals', {
            params: { category: 'GENERAL' },
        });

        await manualsAPI.upload(body);
        expect(mockApi.post).toHaveBeenCalledWith('/manuals', body, {
            headers: { 'Content-Type': 'multipart/form-data' },
        });

        await manualsAPI.update('manual-1', { title: 'Updated' });
        expect(mockApi.put).toHaveBeenCalledWith('/manuals/manual-1', { title: 'Updated' });

        await manualsAPI.delete('manual-1');
        expect(mockApi.delete).toHaveBeenCalledWith('/manuals/manual-1');
    });

    it('uses one list projection and explicit retry/status endpoints for durable RAG state', async () => {
        const projection = {
            success: true,
            data: {
                documentId: 'manual-1',
                status: 'QUEUED',
                lastAttemptErrorCode: null,
                chunkCount: 0,
                pageCount: null,
                queuedAt: '2026-07-29T09:00:00.000Z',
                startedAt: null,
                indexedAt: null,
                lastAttemptAt: '2026-07-29T09:00:00.000Z',
                attemptCount: 2,
                isStale: false,
            },
        };
        mockApi.get.mockResolvedValueOnce({ data: projection });
        mockApi.post.mockResolvedValueOnce({ data: projection });

        const statusResult = await manualsAPI.getRagStatus('manual/1');
        expect(statusResult).toEqual(projection);
        expect(Object.keys(statusResult.data).sort()).toEqual([
            'attemptCount',
            'chunkCount',
            'documentId',
            'indexedAt',
            'isStale',
            'lastAttemptAt',
            'lastAttemptErrorCode',
            'pageCount',
            'queuedAt',
            'startedAt',
            'status',
        ]);
        expect(mockApi.get).toHaveBeenCalledWith('/manuals/manual%2F1/rag-status');

        const retryResult = await manualsAPI.retryRagIndex('manual/1');
        expect(retryResult).toEqual(projection);
        expect(Object.keys(retryResult.data).sort())
            .toEqual(Object.keys(statusResult.data).sort());
        expect(mockApi.post).toHaveBeenCalledWith('/manuals/manual%2F1/rag-retry');
    });
});
