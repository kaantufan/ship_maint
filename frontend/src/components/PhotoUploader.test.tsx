import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { mockMaintenanceAPI, mockToast } = vi.hoisted(() => ({
    mockMaintenanceAPI: { getPhotos: vi.fn(), uploadPhotos: vi.fn(), deletePhoto: vi.fn() },
    mockToast: { success: vi.fn(), error: vi.fn() },
}));

vi.mock('../services/api', () => ({ maintenanceAPI: mockMaintenanceAPI }));
vi.mock('react-hot-toast', () => ({ default: mockToast }));
vi.mock('./CameraCapture', () => ({ default: () => null }));
vi.mock('react-i18next', () => ({
    useTranslation: () => ({ t: (key: string) => key }),
}));

import PhotoUploader from './PhotoUploader';

const photo = { id: 'photo-1', fileName: 'seal.jpg', url: 'https://cdn.neryth.test/seal.jpg', createdAt: '2026-01-01T00:00:00Z' };

function renderUploader(props: Partial<React.ComponentProps<typeof PhotoUploader>> = {}) {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    return render(
        <QueryClientProvider client={client}>
            <PhotoUploader recordId="record-1" {...props} />
        </QueryClientProvider>,
    );
}

describe('PhotoUploader accessibility and preview', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mockMaintenanceAPI.getPhotos.mockResolvedValue({ data: [photo] });
        mockMaintenanceAPI.deletePhoto.mockResolvedValue({});
    });

    it('names the preview and delete controls after the photo they act on', async () => {
        renderUploader();

        expect(await screen.findByRole('button', { name: 'common.preview: seal.jpg' })).toHaveAttribute('type', 'button');
        expect(screen.getByRole('button', { name: 'common.delete: seal.jpg' })).toHaveAttribute('type', 'button');
    });

    it('opens the full-screen preview as a labelled modal dialog and closes it with its close button', async () => {
        renderUploader();

        fireEvent.click(await screen.findByRole('button', { name: 'common.preview: seal.jpg' }));

        const dialog = await screen.findByRole('dialog', { name: 'common.preview' });
        expect(dialog).toHaveAttribute('aria-modal', 'true');
        expect(within(dialog).getByRole('img', { name: 'common.preview' })).toHaveAttribute('src', photo.url);

        fireEvent.click(within(dialog).getByRole('button', { name: 'common.close' }));
        await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    });

    it('closes the preview with Escape so keyboard users are not trapped', async () => {
        renderUploader();
        fireEvent.click(await screen.findByRole('button', { name: 'common.preview: seal.jpg' }));
        await screen.findByRole('dialog', { name: 'common.preview' });

        fireEvent.keyDown(document, { key: 'Enter' });
        expect(screen.getByRole('dialog', { name: 'common.preview' })).toBeInTheDocument();

        fireEvent.keyDown(document, { key: 'Escape' });
        await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    });

    it('deletes the photo through its named delete control', async () => {
        renderUploader();

        fireEvent.click(await screen.findByRole('button', { name: 'common.delete: seal.jpg' }));

        await waitFor(() => expect(mockMaintenanceAPI.deletePhoto).toHaveBeenCalledWith('record-1', 'photo-1'));
    });

    it('offers no delete control when the uploader is read-only', async () => {
        renderUploader({ disabled: true });

        await screen.findByRole('button', { name: 'common.preview: seal.jpg' });
        expect(screen.queryByRole('button', { name: 'common.delete: seal.jpg' })).not.toBeInTheDocument();
    });
});
