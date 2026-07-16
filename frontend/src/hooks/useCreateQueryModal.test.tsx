import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, useLocation, useNavigate } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useCreateQueryModal } from './useCreateQueryModal';

interface HarnessProps {
    enabled?: boolean;
    onOpen?: () => void;
    onClose?: () => void;
}

function Harness({ enabled, onOpen, onClose }: HarnessProps) {
    const location = useLocation();
    const navigate = useNavigate();
    const modal = useCreateQueryModal({ enabled, onOpen, onClose });

    return (
        <>
            <output data-testid="location">{location.pathname}{location.search}</output>
            <button onClick={modal.open}>Open locally</button>
            <button onClick={modal.close}>Close</button>
            <button onClick={() => navigate(-1)}>Back</button>
            <button onClick={() => navigate(1)}>Forward</button>
            {modal.isOpen && <div role="dialog">Create form</div>}
        </>
    );
}

describe('useCreateQueryModal', () => {
    const onOpen = vi.fn();
    const onClose = vi.fn();

    beforeEach(() => {
        vi.clearAllMocks();
    });

    it('opens from the deep link and removes only create=true on close', async () => {
        render(
            <MemoryRouter
                initialEntries={['/maintenance?create=true&facility=facility-1']}
                future={{ v7_startTransition: true, v7_relativeSplatPath: true }}
            >
                <Harness onOpen={onOpen} onClose={onClose} />
            </MemoryRouter>
        );

        expect(screen.getByRole('dialog')).toBeInTheDocument();
        await waitFor(() => expect(onOpen).toHaveBeenCalledTimes(1));

        fireEvent.click(screen.getByRole('button', { name: 'Close' }));

        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
        expect(screen.getByTestId('location')).toHaveTextContent('/maintenance?facility=facility-1');
        expect(onClose).toHaveBeenCalledTimes(1);
    });

    it('follows browser back and forward without reopening more than once per transition', async () => {
        render(
            <MemoryRouter
                initialEntries={['/facilities', '/facilities?create=true']}
                initialIndex={1}
                future={{ v7_startTransition: true, v7_relativeSplatPath: true }}
            >
                <Harness onOpen={onOpen} onClose={onClose} />
            </MemoryRouter>
        );

        expect(screen.getByRole('dialog')).toBeInTheDocument();
        await waitFor(() => expect(onOpen).toHaveBeenCalledTimes(1));

        fireEvent.click(screen.getByRole('button', { name: 'Back' }));
        await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
        expect(onClose).toHaveBeenCalledTimes(1);

        fireEvent.click(screen.getByRole('button', { name: 'Forward' }));
        await waitFor(() => expect(screen.getByRole('dialog')).toBeInTheDocument());
        expect(onOpen).toHaveBeenCalledTimes(2);
    });

    it('keeps regular button-driven opens independent from the URL', () => {
        render(
            <MemoryRouter
                initialEntries={['/personnel']}
                future={{ v7_startTransition: true, v7_relativeSplatPath: true }}
            >
                <Harness onOpen={onOpen} onClose={onClose} />
            </MemoryRouter>
        );

        fireEvent.click(screen.getByRole('button', { name: 'Open locally' }));
        expect(screen.getByRole('dialog')).toBeInTheDocument();
        expect(screen.getByTestId('location')).toHaveTextContent('/personnel');

        fireEvent.click(screen.getByRole('button', { name: 'Close' }));
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
        expect(screen.getByTestId('location')).toHaveTextContent('/personnel');
        expect(onOpen).not.toHaveBeenCalled();
        expect(onClose).toHaveBeenCalledTimes(1);
    });

    it('does not honor create=true when creation is disabled', () => {
        render(
            <MemoryRouter
                initialEntries={['/facilities?create=true']}
                future={{ v7_startTransition: true, v7_relativeSplatPath: true }}
            >
                <Harness enabled={false} onOpen={onOpen} onClose={onClose} />
            </MemoryRouter>
        );

        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
        expect(onOpen).not.toHaveBeenCalled();
    });
});
