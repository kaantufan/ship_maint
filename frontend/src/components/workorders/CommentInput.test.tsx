import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    upload: vi.fn(),
    toast: { error: vi.fn(), success: vi.fn() },
}));

vi.mock('../../services/api', () => ({ documentsAPI: { uploadForWorkOrder: mocks.upload } }));
vi.mock('react-hot-toast', () => ({ default: mocks.toast }));
vi.mock('react-i18next', () => ({
    useTranslation: () => ({
        t: (key: string, opts?: Record<string, unknown>) => (opts?.name ? `${key}:${String(opts.name)}` : key),
    }),
}));

import { CommentInput } from './CommentInput';

const photo = (name: string, type = 'image/jpeg', size = 1024) => {
    const file = new File(['x'], name, { type });
    Object.defineProperty(file, 'size', { value: size });
    return file;
};

function renderInput(props: Partial<Parameters<typeof CommentInput>[0]> = {}) {
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    const socket = { emit: vi.fn() };
    render(
        <CommentInput
            workOrderId="wo-1"
            socket={socket as never}
            isConnected
            onSubmit={onSubmit}
            canAttach
            {...props}
        />,
    );
    return { onSubmit, socket };
}

const pick = async (...files: File[]) => {
    await act(async () => {
        fireEvent.change(screen.getByTestId('comment-photo-input'), { target: { files } });
    });
};

describe('CommentInput photos', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        URL.createObjectURL = vi.fn(() => 'blob:preview');
        URL.revokeObjectURL = vi.fn();
        mocks.upload.mockImplementation(async (_id: string, file: File) => ({
            data: { id: `doc-${file.name}`, fileName: file.name, malwareScanStatus: 'QUEUED' },
        }));
    });

    it('uploads each picked photo as a work-order document and sends only the document ids', async () => {
        const { onSubmit } = renderInput();
        await pick(photo('pump.jpg'), photo('seal.png', 'image/png'));

        expect(mocks.upload).toHaveBeenCalledTimes(2);
        expect(mocks.upload).toHaveBeenCalledWith('wo-1', expect.any(File));
        expect(screen.getByAltText('pump.jpg')).toHaveAttribute('src', 'blob:preview');

        fireEvent.click(screen.getByRole('button', { name: 'common.send' }));
        await waitFor(() => expect(onSubmit).toHaveBeenCalledWith('', [{ documentId: 'doc-pump.jpg' }, { documentId: 'doc-seal.png' }]));
        await waitFor(() => expect(screen.queryByAltText('pump.jpg')).not.toBeInTheDocument());
        expect(URL.revokeObjectURL).toHaveBeenCalledTimes(2);
    });

    it('rejects a wrong type or an oversized photo before uploading', async () => {
        renderInput();
        await pick(photo('notes.heic', 'image/heic'), photo('big.jpg', 'image/jpeg', 10 * 1024 * 1024 + 1));

        expect(mocks.upload).not.toHaveBeenCalled();
        expect(mocks.toast.error).toHaveBeenCalledWith('workOrders.commentPhotos.invalid:notes.heic');
        expect(mocks.toast.error).toHaveBeenCalledWith('workOrders.commentPhotos.tooLarge:big.jpg');
    });

    it.each([
        ['DOCUMENT_FILE_TOO_LARGE', 'workOrders.commentPhotos.tooLarge:pump.jpg'],
        ['INVALID_DOCUMENT_CONTENT', 'workOrders.commentPhotos.invalid:pump.jpg'],
        ['RATE_LIMIT_EXCEEDED', 'workOrders.commentPhotos.rateLimited:pump.jpg'],
        ['SUBSCRIPTION_STORAGE_LIMIT_REACHED', 'errors.SUBSCRIPTION_STORAGE_LIMIT_REACHED:pump.jpg'],
        [undefined, 'workOrders.commentPhotos.failed:pump.jpg'],
    ])('explains a failed upload (%s) and attaches nothing', async (code, message) => {
        mocks.upload.mockRejectedValue({ response: { data: { errorCode: code } } });
        renderInput();
        await pick(photo('pump.jpg'));

        expect(mocks.toast.error).toHaveBeenCalledWith(message);
        expect(screen.queryByAltText('pump.jpg')).not.toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'common.send' })).toBeDisabled();
    });

    it('blocks sending while a photo is still uploading', async () => {
        let finish!: (value: unknown) => void;
        mocks.upload.mockReturnValue(new Promise((resolve) => { finish = resolve; }));
        const { onSubmit } = renderInput();
        fireEvent.change(screen.getByRole('textbox'), { target: { value: 'see photo' } });
        await pick(photo('pump.jpg'));

        expect(screen.getByRole('status')).toHaveTextContent('workOrders.commentPhotos.uploading');
        const send = screen.getByRole('button', { name: 'common.send' });
        expect(send).toBeDisabled();
        fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Enter' });
        expect(onSubmit).not.toHaveBeenCalled();

        await act(async () => finish({ data: { id: 'doc-1', fileName: 'pump.jpg' } }));
        expect(send).not.toBeDisabled();
        fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Enter' });
        await waitFor(() => expect(onSubmit).toHaveBeenCalledWith('see photo', [{ documentId: 'doc-1' }]));
    });

    it('removes a photo from the draft and frees its preview', async () => {
        const { onSubmit } = renderInput();
        await pick(photo('pump.jpg'));
        fireEvent.click(screen.getByRole('button', { name: 'common.remove: pump.jpg' }));

        expect(screen.queryByAltText('pump.jpg')).not.toBeInTheDocument();
        expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:preview');
        expect(screen.getByRole('button', { name: 'common.send' })).toBeDisabled();
        expect(onSubmit).not.toHaveBeenCalled();
    });

    it('offers no photo button without upload rights', () => {
        renderInput({ canAttach: false });
        expect(screen.queryByRole('button', { name: 'workOrders_comments_addImage' })).not.toBeInTheDocument();
        expect(screen.queryByTestId('comment-photo-input')).not.toBeInTheDocument();
    });

    it('opens the picker from a touch-sized button and keeps text-only comments working', async () => {
        const { onSubmit, socket } = renderInput();
        const button = screen.getByRole('button', { name: 'workOrders_comments_addImage' });
        expect(button.className).toContain('min-h-11');
        const click = vi.spyOn(screen.getByTestId('comment-photo-input'), 'click');
        fireEvent.click(button);
        expect(click).toHaveBeenCalled();

        fireEvent.change(screen.getByRole('textbox'), { target: { value: ' hello ' } });
        expect(socket.emit).toHaveBeenCalledWith('comment:typing', { workOrderId: 'wo-1', isTyping: true });
        fireEvent.click(screen.getByRole('button', { name: 'common.send' }));
        await waitFor(() => expect(onSubmit).toHaveBeenCalledWith('hello', []));
    });
});
