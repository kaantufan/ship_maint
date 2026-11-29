import { beforeEach, describe, expect, it, vi } from 'vitest';

const { mockApi } = vi.hoisted(() => ({ mockApi: { get: vi.fn(), post: vi.fn() } }));

vi.mock('../client', () => ({ default: mockApi }));

import { equipmentImportAPI } from './equipmentImport';

const file = new File(['a;b'], 'equipment.csv', { type: 'text/csv' });

beforeEach(() => {
    mockApi.get.mockReset().mockResolvedValue({ data: { data: { summary: { rows: 1 } } } });
    mockApi.post.mockReset().mockResolvedValue({ data: { data: { ok: true } } });
});

describe('equipmentImportAPI', () => {
    it('sends the preview as multipart with the locale before the file', async () => {
        expect(await equipmentImportAPI.preview('facility-1', file, 'tr')).toEqual({ ok: true });
        const [url, form, config] = mockApi.post.mock.calls[0];
        expect(url).toBe('/facilities/facility-1/equipment-import/preview');
        expect([...(form as FormData).keys()]).toEqual(['locale', 'file']);
        expect((form as FormData).get('locale')).toBe('tr');
        expect(config).toEqual({ headers: { 'Content-Type': 'multipart/form-data' } });
    });

    it('sends the import with the confirmed choice', async () => {
        await equipmentImportAPI.import('facility-1', file, { locale: 'tr', fileSha256: 'sha', duplicates: 'skip', operationId: 'op-1' });
        const [url, form] = mockApi.post.mock.calls[0];
        expect(url).toBe('/facilities/facility-1/equipment-import');
        expect(Object.fromEntries([...(form as FormData).entries()].filter(([key]) => key !== 'file'))).toEqual({
            locale: 'tr', fileSha256: 'sha', duplicates: 'skip', operationId: 'op-1',
        });
        expect([...(form as FormData).keys()].pop()).toBe('file');
    });

    it('previews and runs a copy', async () => {
        expect(await equipmentImportAPI.copyPreview('facility-1', 'facility-2')).toEqual({ summary: { rows: 1 } });
        expect(mockApi.get).toHaveBeenCalledWith('/facilities/facility-1/equipment-copy/preview', { params: { sourceFacilityId: 'facility-2' } });
        await equipmentImportAPI.copy('facility-1', { sourceFacilityId: 'facility-2', duplicates: 'import', operationId: 'op-2' });
        expect(mockApi.post).toHaveBeenCalledWith('/facilities/facility-1/equipment-copy', { sourceFacilityId: 'facility-2', duplicates: 'import', operationId: 'op-2' });
    });
});
