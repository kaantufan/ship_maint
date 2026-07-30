import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('framer-motion', async () => {
    const React = await vi.importActual<typeof import('react')>('react');
    const component = React.forwardRef<HTMLElement, Record<string, any>>(
        ({
            children,
            initial: _initial,
            animate: _animate,
            exit: _exit,
            transition: _transition,
            ...props
        }, ref) => React.createElement(
            props.src ? 'img' : 'div',
            { ...props, ref },
            children,
        ),
    );
    component.displayName = 'MotionElement';
    return {
        motion: { div: component, img: component },
        AnimatePresence: ({ children }: { children: unknown }) => children,
    };
});

import CameraCapture from './CameraCapture';

function stream() {
    const stop = vi.fn();
    return {
        value: { getTracks: () => [{ stop }] } as unknown as MediaStream,
        stop,
    };
}

describe('CameraCapture', () => {
    const getUserMedia = vi.fn();
    const play = vi.fn();
    const drawImage = vi.fn();
    const getContext = vi.fn();
    const toBlob = vi.fn();
    const toDataURL = vi.fn();

    beforeEach(() => {
        vi.resetAllMocks();
        vi.stubGlobal('navigator', {
            ...navigator,
            mediaDevices: { getUserMedia },
        });
        vi.spyOn(HTMLMediaElement.prototype, 'srcObject', 'set')
            .mockImplementation(() => undefined);
        vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(play);
        vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(getContext);
        vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(toBlob);
        vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockImplementation(toDataURL);
        getContext.mockReturnValue({ drawImage });
        toDataURL.mockReturnValue('data:image/jpeg;base64,captured');
    });

    afterEach(() => {
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
    });

    it('stays inert while closed', () => {
        const { container } = render(
            <CameraCapture isOpen={false} onCapture={vi.fn()} onClose={vi.fn()} />,
        );
        expect(container.firstChild).toBeNull();
        expect(getUserMedia).not.toHaveBeenCalled();
    });

    it('starts, switches, and closes camera streams safely', async () => {
        const first = stream();
        const second = stream();
        getUserMedia
            .mockResolvedValueOnce(first.value)
            .mockResolvedValueOnce(second.value);
        const onClose = vi.fn();
        render(
            <CameraCapture isOpen onCapture={vi.fn()} onClose={onClose} />,
        );

        await waitFor(() => expect(play).toHaveBeenCalledTimes(1));
        expect(getUserMedia).toHaveBeenCalledWith({
            video: {
                facingMode: 'environment',
                width: { ideal: 1920 },
                height: { ideal: 1080 },
            },
            audio: false,
        });

        const buttons = screen.getAllByRole('button');
        fireEvent.click(buttons[1]);
        await waitFor(() => expect(getUserMedia).toHaveBeenCalledTimes(2));
        expect(first.stop).toHaveBeenCalled();
        expect(getUserMedia).toHaveBeenLastCalledWith(
            expect.objectContaining({
                video: expect.objectContaining({ facingMode: 'user' }),
            }),
        );

        fireEvent.click(screen.getAllByRole('button')[0]);
        expect(second.stop).toHaveBeenCalled();
        expect(onClose).toHaveBeenCalledTimes(1);
    });

    it('captures, confirms, and retakes a JPEG', async () => {
        const first = stream();
        const second = stream();
        getUserMedia
            .mockResolvedValueOnce(first.value)
            .mockResolvedValueOnce(second.value);
        toBlob.mockImplementation((callback: BlobCallback) => {
            callback(new Blob(['jpeg'], { type: 'image/jpeg' }));
        });
        const onCapture = vi.fn();
        render(
            <CameraCapture isOpen onCapture={onCapture} onClose={vi.fn()} />,
        );
        await waitFor(() => expect(play).toHaveBeenCalled());

        const video = document.querySelector('video') as HTMLVideoElement;
        Object.defineProperty(video, 'videoWidth', { value: 1280 });
        Object.defineProperty(video, 'videoHeight', { value: 720 });
        const captureButton = screen.getAllByRole('button').slice(-1)[0];
        fireEvent.click(captureButton);
        await waitFor(() => expect(screen.getByAltText('Captured')).toBeTruthy());
        expect(drawImage).toHaveBeenCalledWith(video, 0, 0);

        fireEvent.click(screen.getByText('camera.usePhoto'));
        expect(onCapture).toHaveBeenCalledWith(expect.any(File));
        const file = onCapture.mock.calls[0][0] as File;
        expect(file.type).toBe('image/jpeg');
        expect(file.name).toMatch(/^photo_\d+\.jpg$/);

        // Capture again to cover retake and stream restart.
        getUserMedia.mockResolvedValueOnce(stream().value);
        await waitFor(() => expect(document.querySelector('video')).toBeTruthy());
        const currentVideo = document.querySelector('video') as HTMLVideoElement;
        Object.defineProperty(currentVideo, 'videoWidth', { value: 640 });
        Object.defineProperty(currentVideo, 'videoHeight', { value: 480 });
        fireEvent.click(screen.getAllByRole('button').slice(-1)[0]);
        await waitFor(() => expect(screen.getByText('camera.retake')).toBeTruthy());
        fireEvent.click(screen.getByText('camera.retake'));
        await waitFor(() => expect(getUserMedia.mock.calls.length).toBeGreaterThan(2));
    });

    it('does not capture without a drawing context or blob', async () => {
        const active = stream();
        getUserMedia.mockResolvedValue(active.value);
        getContext.mockReturnValue(null);
        render(
            <CameraCapture isOpen onCapture={vi.fn()} onClose={vi.fn()} />,
        );
        await waitFor(() => expect(play).toHaveBeenCalled());
        fireEvent.click(screen.getAllByRole('button').slice(-1)[0]);
        expect(screen.queryByAltText('Captured')).toBeNull();

        getContext.mockReturnValue({ drawImage });
        toBlob.mockImplementation((callback: BlobCallback) => callback(null));
        fireEvent.click(screen.getAllByRole('button').slice(-1)[0]);
        expect(screen.queryByAltText('Captured')).toBeNull();
    });

    it.each([
        [new DOMException('denied', 'NotAllowedError'), 'camera.permissionDenied'],
        [new DOMException('missing', 'NotFoundError'), 'camera.notFound'],
        [new DOMException('busy', 'NotReadableError'), 'camera.accessError'],
        [new Error('generic'), 'camera.accessError'],
    ])('maps camera failure %s and retries', async (failure, message) => {
        const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        getUserMedia.mockRejectedValueOnce(failure);
        const retryStream = stream();
        getUserMedia.mockResolvedValueOnce(retryStream.value);
        render(
            <CameraCapture isOpen onCapture={vi.fn()} onClose={vi.fn()} />,
        );
        expect(await screen.findByText(message)).toBeTruthy();
        fireEvent.click(screen.getByText('common.tryAgain'));
        await waitFor(() => expect(play).toHaveBeenCalledTimes(1));
        consoleError.mockRestore();
    });
});
