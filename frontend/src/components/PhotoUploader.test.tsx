import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

interface QueryOptions {
    enabled: boolean;
    queryFn: () => Promise<unknown>;
}

interface MutationOptions {
    mutationFn: (photoId: string) => Promise<unknown>;
    onSuccess: () => void;
    onError: () => void;
}

const {
    getPhotos,
    uploadPhotos,
    deletePhoto,
    invalidateQueries,
    toastSuccess,
    toastError,
    queryState,
    mutationState,
} = vi.hoisted(() => ({
    getPhotos: vi.fn(),
    uploadPhotos: vi.fn(),
    deletePhoto: vi.fn(),
    invalidateQueries: vi.fn(),
    toastSuccess: vi.fn(),
    toastError: vi.fn(),
    queryState: {
        data: undefined as unknown,
        isLoading: false,
    },
    mutationState: {
        isPending: false,
        options: undefined as MutationOptions | undefined,
    },
}));

vi.mock('@tanstack/react-query', () => ({
    useQueryClient: () => ({ invalidateQueries }),
    useQuery: (options: QueryOptions) => {
        if (options.enabled) void options.queryFn();
        return queryState;
    },
    useMutation: (options: MutationOptions) => {
        mutationState.options = options;
        return {
            isPending: mutationState.isPending,
            mutate: (photoId: string) => {
                void options.mutationFn(photoId)
                    .then(options.onSuccess)
                    .catch(options.onError);
            },
        };
    },
}));
vi.mock('../services/api', () => ({
    maintenanceAPI: { getPhotos, uploadPhotos, deletePhoto },
}));
vi.mock('react-hot-toast', () => ({
    default: { success: toastSuccess, error: toastError },
}));
vi.mock('react-i18next', () => ({
    useTranslation: () => ({
        t: (key: string, values?: Record<string, unknown>) => (
            values ? `${key}:${JSON.stringify(values)}` : key
        ),
    }),
}));
vi.mock('framer-motion', async () => {
    const React = await vi.importActual<typeof import('react')>('react');
    const make = (tag: 'div' | 'button' | 'img') => React.forwardRef<
        HTMLElement,
        Record<string, unknown>
    >(({ children, initial: _initial, animate: _animate, exit: _exit, layout: _layout,
        whileTap: _whileTap, ...props }, ref) => React.createElement(
        tag,
        { ...props, ref },
        children as React.ReactNode,
    ));
    return {
        motion: { div: make('div'), button: make('button'), img: make('img') },
        AnimatePresence: ({ children }: { children: React.ReactNode }) => children,
    };
});
vi.mock('./CameraCapture', () => ({
    default: ({ isOpen, onCapture, onClose }: {
        isOpen: boolean;
        onCapture: (file: File) => void;
        onClose: () => void;
    }) => isOpen ? (
        <div>
            <button
                type="button"
                onClick={() => onCapture(new File(['camera'], 'camera.jpg', {
                    type: 'image/jpeg',
                }))}
            >
                camera-capture
            </button>
            <button type="button" onClick={onClose}>camera-close</button>
        </div>
    ) : null,
}));

import PhotoUploader from './PhotoUploader';

function photo(id: string) {
    return {
        id,
        fileName: `${id}.jpg`,
        url: `/${id}.jpg`,
        createdAt: '2026-07-30T00:00:00.000Z',
    };
}

describe('PhotoUploader', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        queryState.data = { data: [] };
        queryState.isLoading = false;
        mutationState.isPending = false;
        mutationState.options = undefined;
        getPhotos.mockResolvedValue({ data: [] });
        uploadPhotos.mockResolvedValue({});
        deletePhoto.mockResolvedValue({});
    });

    it('loads photos through the record-scoped query and stays inert without an id', () => {
        const { rerender } = render(<PhotoUploader recordId="" />);
        expect(getPhotos).not.toHaveBeenCalled();

        queryState.isLoading = true;
        rerender(<PhotoUploader recordId="record-1" />);
        expect(getPhotos).toHaveBeenCalledWith('record-1');
        expect(document.querySelector('.animate-spin')).toBeTruthy();
    });

    it('previews, closes and deletes a photo with localized feedback', async () => {
        queryState.data = { data: [photo('photo-1')] };
        render(<PhotoUploader recordId="record-1" />);

        fireEvent.click(screen.getByAltText('photo-1.jpg'));
        expect(screen.getByAltText('photos.preview')).toHaveAttribute('src', '/photo-1.jpg');
        fireEvent.click(screen.getByRole('button', { name: 'common.close' }));
        expect(screen.queryByAltText('photos.preview')).toBeNull();

        fireEvent.click(screen.getByRole('button', { name: 'photos.preview' }));
        fireEvent.click(screen.getByAltText('photos.preview').parentElement as HTMLElement);
        expect(screen.queryByAltText('photos.preview')).toBeNull();

        fireEvent.click(screen.getByRole('button', { name: 'photos.delete' }));
        await waitFor(() => expect(deletePhoto).toHaveBeenCalledWith('record-1', 'photo-1'));
        expect(invalidateQueries).toHaveBeenCalledWith({
            queryKey: ['maintenance', 'record-1', 'photos'],
        });
        expect(toastSuccess).toHaveBeenCalledWith('photos.deleteSuccess');
    });

    it('reports delete errors and disables delete while pending or read-only', async () => {
        deletePhoto.mockRejectedValueOnce(new Error('delete failed'));
        queryState.data = { data: [photo('photo-1')] };
        const { rerender } = render(<PhotoUploader recordId="record-1" />);
        fireEvent.click(screen.getByRole('button', { name: 'photos.delete' }));
        await waitFor(() => expect(toastError).toHaveBeenCalledWith('photos.deleteError'));

        mutationState.isPending = true;
        rerender(<PhotoUploader recordId="record-1" />);
        expect(
            (screen.getByRole('button', { name: 'photos.delete' }) as HTMLButtonElement).disabled,
        ).toBe(true);

        mutationState.isPending = false;
        rerender(<PhotoUploader recordId="record-1" disabled />);
        expect(screen.queryByRole('button', { name: 'photos.delete' })).toBeNull();
        expect(screen.queryByText('photos.camera')).toBeNull();
        expect(screen.queryByText('photos.gallery')).toBeNull();
    });

    it('validates type, size and remaining slots before uploading valid files', async () => {
        queryState.data = { data: [photo('existing')] };
        render(<PhotoUploader recordId="record-1" maxPhotos={3} />);
        const input = document.querySelector('input[multiple]') as HTMLInputElement;
        const files = [
            new File(['text'], 'manual.txt', { type: 'text/plain' }),
            new File([new Uint8Array(10 * 1024 * 1024 + 1)], 'huge.jpg', {
                type: 'image/jpeg',
            }),
            new File(['a'], 'one.jpg', { type: 'image/jpeg' }),
            new File(['b'], 'two.png', { type: 'image/png' }),
            new File(['c'], 'three.webp', { type: 'image/webp' }),
        ];
        fireEvent.change(input, { target: { files } });

        await waitFor(() => expect(uploadPhotos).toHaveBeenCalledWith(
            'record-1',
            [files[2], files[3]],
        ));
        expect(toastError).toHaveBeenCalledWith(
            'photos.invalidType:{"name":"manual.txt"}',
        );
        expect(toastError).toHaveBeenCalledWith(
            'photos.tooLarge:{"name":"huge.jpg"}',
        );
        expect(toastError).toHaveBeenCalledWith('photos.addLimit:{"count":2}');
        expect(toastSuccess).toHaveBeenCalledWith(
            'photos.uploadCountSuccess:{"count":2}',
        );
    });

    it('ignores empty selections and reports gallery upload failures', async () => {
        uploadPhotos.mockRejectedValueOnce(new Error('offline'));
        render(<PhotoUploader recordId="record-1" />);
        const input = document.querySelector('input[multiple]') as HTMLInputElement;
        fireEvent.change(input, { target: { files: [] } });
        expect(uploadPhotos).not.toHaveBeenCalled();

        const file = new File(['a'], 'one.jpg', { type: 'image/jpeg' });
        fireEvent.change(input, { target: { files: [file] } });
        await waitFor(() => expect(toastError).toHaveBeenCalledWith('photos.uploadError'));
    });

    it('opens, closes and uploads live camera captures with success and failure feedback', async () => {
        const { rerender } = render(<PhotoUploader recordId="record-1" />);
        fireEvent.click(screen.getByText('photos.camera'));
        fireEvent.click(screen.getByText('camera-close'));
        expect(screen.queryByText('camera-capture')).toBeNull();

        fireEvent.click(screen.getByText('photos.camera'));
        fireEvent.click(screen.getByText('camera-capture'));
        await waitFor(() => expect(toastSuccess).toHaveBeenCalledWith(
            'photos.captureSuccess',
        ));

        uploadPhotos.mockRejectedValueOnce(new Error('camera offline'));
        rerender(<PhotoUploader recordId="record-1" />);
        fireEvent.click(screen.getByText('photos.camera'));
        fireEvent.click(screen.getByText('camera-capture'));
        await waitFor(() => expect(toastError).toHaveBeenCalledWith(
            'photos.captureError',
        ));
    });

    it('hides add controls after reaching the configured maximum', () => {
        queryState.data = { data: [photo('one'), photo('two')] };
        render(<PhotoUploader recordId="record-1" maxPhotos={2} />);
        expect(screen.getByText('2/2')).toBeTruthy();
        expect(screen.queryByText('photos.camera')).toBeNull();
        expect(screen.queryByText('photos.gallery')).toBeNull();
    });
});
