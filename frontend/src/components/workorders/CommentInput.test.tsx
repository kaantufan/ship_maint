import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CommentInput } from './CommentInput';

function socket() {
    return { emit: vi.fn() } as any;
}

describe('CommentInput', () => {
    beforeEach(() => {
        vi.useFakeTimers();
        vi.stubGlobal('URL', {
            ...URL,
            createObjectURL: vi.fn((file: File) => `blob:${file.name}`),
            revokeObjectURL: vi.fn(),
        });
    });

    afterEach(() => {
        vi.useRealTimers();
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
    });

    it('debounces connected typing, preserves shift-enter, and submits trimmed content', async () => {
        const activeSocket = socket();
        const onSubmit = vi.fn().mockResolvedValue(undefined);
        const { unmount } = render(
            <CommentInput
                workOrderId="work-order-1"
                socket={activeSocket}
                isConnected
                onSubmit={onSubmit}
            />,
        );
        const textarea = screen.getByRole('textbox');
        fireEvent.change(textarea, { target: { value: '  Ready' } });
        expect(activeSocket.emit).toHaveBeenCalledWith('comment:typing', {
            workOrderId: 'work-order-1',
            isTyping: true,
        });
        fireEvent.change(textarea, { target: { value: '  Ready now  ' } });
        fireEvent.keyDown(textarea, { key: 'Enter', shiftKey: true });
        expect(onSubmit).not.toHaveBeenCalled();

        act(() => vi.advanceTimersByTime(1_000));
        expect(activeSocket.emit).toHaveBeenCalledWith('comment:typing', {
            workOrderId: 'work-order-1',
            isTyping: false,
        });

        fireEvent.keyDown(textarea, { key: 'Enter', shiftKey: false });
        await act(async () => {
            await Promise.resolve();
        });
        expect(onSubmit).toHaveBeenCalledWith('Ready now', []);
        expect((textarea as HTMLTextAreaElement).value).toBe('');

        fireEvent.change(textarea, { target: { value: 'typing on unmount' } });
        unmount();
        expect(activeSocket.emit).toHaveBeenLastCalledWith('comment:typing', {
            workOrderId: 'work-order-1',
            isTyping: false,
        });
    });

    it('blocks empty, disabled, and duplicate submissions and tolerates no socket', async () => {
        let resolveSubmit: (() => void) | undefined;
        const pending = new Promise<void>((resolve) => {
            resolveSubmit = resolve;
        });
        const onSubmit = vi.fn(() => pending);
        const { rerender } = render(
            <CommentInput
                workOrderId="work-order-1"
                socket={null}
                isConnected={false}
                onSubmit={onSubmit}
            />,
        );
        const textarea = screen.getByRole('textbox');
        fireEvent.keyDown(textarea, { key: 'Enter' });
        expect(onSubmit).not.toHaveBeenCalled();

        fireEvent.change(textarea, { target: { value: 'Submit once' } });
        const buttons = screen.getAllByRole('button');
        const submit = buttons[buttons.length - 1];
        fireEvent.click(submit);
        fireEvent.click(submit);
        expect(onSubmit).toHaveBeenCalledTimes(1);

        await act(async () => {
            resolveSubmit?.();
            await pending;
        });

        rerender(
            <CommentInput
                workOrderId="work-order-1"
                socket={null}
                isConnected={false}
                onSubmit={onSubmit}
                disabled
            />,
        );
        fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Blocked' } });
        const disabledButtons = screen.getAllByRole('button');
        fireEvent.click(disabledButtons[disabledButtons.length - 1]);
        expect(onSubmit).toHaveBeenCalledTimes(1);
    });

    it('selects, previews, removes, and submits image and file attachments', async () => {
        vi.useRealTimers();
        const onSubmit = vi.fn().mockResolvedValue(undefined);
        const originalCreateElement = document.createElement.bind(document);
        let fileInput: HTMLInputElement | undefined;
        const createElementSpy = vi.spyOn(document, 'createElement');

        render(
            <CommentInput
                workOrderId="work-order-1"
                socket={socket()}
                isConnected
                onSubmit={onSubmit}
            />,
        );
        createElementSpy.mockImplementation(((tagName: string, options?: ElementCreationOptions) => {
            const element = originalCreateElement(tagName, options);
            if (tagName.toLowerCase() === 'input') {
                fileInput = element as HTMLInputElement;
                fileInput.click = vi.fn();
            }
            return element;
        }) as typeof document.createElement);

        const buttons = screen.getAllByRole('button');
        fireEvent.click(buttons[0]);
        expect(fileInput?.type).toBe('file');
        expect(fileInput?.accept).toBe('image/*');
        expect(fileInput?.multiple).toBe(true);

        // A cancelled picker has no FileList and must remain a no-op.
        await act(async () => {
            await fileInput?.onchange?.({
                target: fileInput,
            } as unknown as Event);
        });

        const image = new File(['image'], 'engine.png', { type: 'image/png' });
        const text = new File(['notes'], 'inspection.txt', { type: 'text/plain' });
        Object.defineProperty(fileInput, 'files', {
            configurable: true,
            value: [image, text],
        });
        await act(async () => {
            await fileInput?.onchange?.({
                target: fileInput,
            } as unknown as Event);
        });

        expect(screen.getByAltText('engine.png')).toBeTruthy();
        expect(screen.getByText('inspection...')).toBeTruthy();
        const removeButtons = screen.getAllByRole('button').slice(0, 2);
        fireEvent.click(removeButtons[0]);
        expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:engine.png');

        const currentButtons = screen.getAllByRole('button');
        fireEvent.click(currentButtons[currentButtons.length - 1]);
        await waitFor(() => {
            expect(onSubmit).toHaveBeenCalledWith('', [{
                url: 'blob:inspection.txt',
                type: 'text/plain',
                name: 'inspection.txt',
            }]);
        });
    });
});
