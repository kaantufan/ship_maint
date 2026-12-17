/**
 * Modal.test.tsx — B6 regression suite
 *
 * Verifies the core behavioural contract of Modal.tsx after the B6 fix:
 *
 *  (1) Auto-focus prioritises form controls over an earlier DOM button.
 *  (2) Typing in a modal input does NOT move focus away (no re-focus side-effect).
 *  (3) Escape key fires onClose (Effect B keydown listener still works).
 *  (4) Tab cycles within the modal (focus trap).
 *
 * Note on auto-focus: the real-DOM auto-focus (requestAnimationFrame inside
 * Effect A) requires a live browser RAF queue that happy-dom does not provide
 * without explicit control. Rather than fighting RAF timing, the tests that assert
 * "focus stays on input while typing" explicitly focus the input first — which
 * is what Effect A would do in a real browser.  The selector-order test below
 * directly asserts the querySelector result from the component code, giving us
 * a tight behavioural test of the fix without depending on selector-list quirks.
 */
import React, { useState, forwardRef } from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import Modal from './Modal';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

// Render portal inline (happy-dom has no real body portal attachment).
vi.mock('react-dom', async (importOriginal) => {
    const actual = await importOriginal<typeof import('react-dom')>();
    return {
        ...actual,
        createPortal: (node: React.ReactNode) => node,
    };
});

// framer-motion — stub with ref forwarding so modalRef.current resolves.
vi.mock('framer-motion', () => {
    type MotionDivProps = React.HTMLAttributes<HTMLDivElement> & {
        initial?: unknown; animate?: unknown; exit?: unknown;
        transition?: unknown; whileTap?: unknown; children?: React.ReactNode;
    };
    const MotionDiv = forwardRef<HTMLDivElement, MotionDivProps>(
        function MotionDiv({ children, initial, animate, exit, transition, whileTap, ...domProps }, ref) {
            void initial; void animate; void exit; void transition; void whileTap;
            return React.createElement('div', { ...domProps, ref }, children);
        }
    );
    MotionDiv.displayName = 'MotionDiv';

    type MotionButtonProps = React.ButtonHTMLAttributes<HTMLButtonElement> & {
        initial?: unknown; animate?: unknown; exit?: unknown;
        transition?: unknown; whileTap?: unknown; children?: React.ReactNode;
    };
    const MotionButton = forwardRef<HTMLButtonElement, MotionButtonProps>(
        function MotionButton({ children, initial, animate, exit, transition, whileTap, ...domProps }, ref) {
            void initial; void animate; void exit; void transition; void whileTap;
            return React.createElement('button', { ...domProps, ref }, children);
        }
    );
    MotionButton.displayName = 'MotionButton';

    return {
        motion: { div: MotionDiv, button: MotionButton },
        AnimatePresence: ({ children }: { children: React.ReactNode }) => <>{children}</>,
    };
});

// Helper: render and flush all pending effects (including the portalTarget
// setState which triggers the second render that shows modal content).
async function renderAndFlush(ui: React.ReactElement) {
    if (!document.getElementById('modal-portal-root')) {
        const el = document.createElement('div');
        el.id = 'modal-portal-root';
        document.body.appendChild(el);
    }
    await act(async () => {
        render(ui);
    });
}

describe('Modal — focus and interaction (B6)', () => {
    afterEach(() => {
        document.getElementById('modal-portal-root')?.remove();
    });

    // -----------------------------------------------------------------------
    // Auto-focus priority — the core B6 fix
    // -----------------------------------------------------------------------
    it('auto-focuses INPUT instead of the earlier close BUTTON', async () => {
        const originalRAF = window.requestAnimationFrame;
        const callbacks: FrameRequestCallback[] = [];
        window.requestAnimationFrame = (callback: FrameRequestCallback) => {
            callbacks.push(callback);
            return callbacks.length;
        };
        try {
            await renderAndFlush(
                <Modal isOpen title="Order test" onClose={() => {}}>
                    <input data-testid="title-input" type="text" />
                    <button type="button" data-testid="submit-btn">Submit</button>
                </Modal>
            );
            await act(async () => {
                callbacks.splice(0).forEach((callback) => callback(performance.now()));
            });
            expect(document.activeElement).toBe(screen.getByTestId('title-input'));
        } finally {
            window.requestAnimationFrame = originalRAF;
        }
    });

    // -----------------------------------------------------------------------
    // No focus jump while typing (B6 regression)
    // -----------------------------------------------------------------------
    it('keeps focus on input after typing 10 chars when caller uses inline onClose prop', async () => {
        const user = userEvent.setup();

        function Wrapper() {
            const [open, setOpen] = useState(true);
            // Inline arrow — new identity on every re-render (the B6 trigger pattern)
            return (
                <Modal isOpen={open} title="Inline onClose" onClose={() => setOpen(false)}>
                    <input data-testid="title-input" type="text" />
                    <button type="button">Submit</button>
                </Modal>
            );
        }

        await renderAndFlush(<Wrapper />);

        const input = screen.getByTestId('title-input');
        // Explicitly focus the input (mimics the auto-focus that Effect A does
        // in a real browser)
        await act(async () => { input.focus(); });
        expect(document.activeElement).toBe(input);

        // Type 10 characters.  With the B6 fix, typing does NOT cause
        // Effect A to re-run (isOpen didn't change) so focus stays on input.
        for (const char of 'abcdefghij') {
            await user.type(input, char);
            expect(document.activeElement).toBe(input);
        }
        expect((input as HTMLInputElement).value).toBe('abcdefghij');
    });

    it('focus does NOT jump to X-close-button after parent re-renders with new onClose identity', async () => {
        const user = userEvent.setup();
        const rafs: FrameRequestCallback[] = [];

        // Intercept requestAnimationFrame so we can control when it fires.
        // This lets us trigger a re-render, then manually check whether the
        // RAF (which would re-focus an element) was even queued.
        const origRAF = window.requestAnimationFrame;
        (window as unknown as Record<string, unknown>)['requestAnimationFrame'] =
            (cb: FrameRequestCallback) => { rafs.push(cb); return rafs.length; };

        try {
            function Wrapper() {
                const [, forceUpdate] = useState(0);
                return (
                    <>
                        <button data-testid="rerender-btn" onClick={() => forceUpdate((n) => n + 1)}>
                            Re-render
                        </button>
                        <Modal isOpen title="Re-render test" onClose={() => {}}>
                            <input data-testid="title-input" type="text" />
                            <button type="button">Submit</button>
                        </Modal>
                    </>
                );
            }

            await renderAndFlush(<Wrapper />);
            // Drain any RAF callbacks from initial mount
            const initialRAFs = rafs.splice(0);
            initialRAFs.forEach((cb) => cb(performance.now()));

            const input = screen.getByTestId('title-input');
            await act(async () => { input.focus(); });
            expect(document.activeElement).toBe(input);

            // Trigger a parent re-render with new onClose identity
            await act(async () => {
                await user.click(screen.getByTestId('rerender-btn'));
            });

            // Drain any queued RAFs.
            const newRAFs = rafs.splice(0);
            newRAFs.forEach((cb) => cb(performance.now()));

            // The rerender button click moved focus to the rerender button
            // (expected browser behavior). The critical assertion is:
            // Effect A MUST NOT have queued a RAF that moved focus to the
            // X-close-button. With the B6 fix, only isOpen changes trigger
            // Effect A — a parent re-render changing onClose identity must not.
            const activeEl = document.activeElement;
            const xCloseButton = screen.getByRole('button', { name: 'common.close' });
            expect(activeEl).not.toBe(xCloseButton);
        } finally {
            window.requestAnimationFrame = origRAF;
        }
    });

    // -----------------------------------------------------------------------
    // Escape key — Effect B keydown listener
    // -----------------------------------------------------------------------
    it('calls onClose when Escape is pressed', async () => {
        const handleClose = vi.fn();
        await renderAndFlush(
            <Modal isOpen title="Esc test" onClose={handleClose}>
                <input data-testid="title-input" type="text" />
            </Modal>
        );

        fireEvent.keyDown(document, { key: 'Escape' });
        expect(handleClose).toHaveBeenCalledTimes(1);
    });

    // -----------------------------------------------------------------------
    // Focus trap — Tab cycles within the modal
    // -----------------------------------------------------------------------
    it('traps Tab key within modal (wraps from last to first focusable)', async () => {
        await renderAndFlush(
            <Modal isOpen title="Tab trap" onClose={() => {}}>
                <input data-testid="inp" type="text" />
                <button data-testid="btn" type="button">OK</button>
            </Modal>
        );

        const btn = screen.getByTestId('btn');
        await act(async () => { btn.focus(); });
        expect(document.activeElement).toBe(btn);

        // Tab from last focusable — should wrap to first (the X close button)
        fireEvent.keyDown(document, { key: 'Tab', shiftKey: false });
        expect(document.activeElement).toBe(screen.getByRole('button', { name: 'common.close' }));
    });

    it('skips disabled, hidden, inert, and aria-hidden controls in both Tab directions', async () => {
        await renderAndFlush(
            <Modal isOpen title="Filtered focus" onClose={() => {}}>
                <button type="button" data-testid="enabled-first">First</button>
                <button type="button" data-testid="enabled-last">Last</button>
                <button type="button" disabled data-testid="disabled-last">Disabled</button>
                <button type="button" hidden data-testid="hidden-last">Hidden</button>
                <div aria-hidden="true"><button type="button" data-testid="aria-hidden-last">Hidden tree</button></div>
                <div {...({ inert: '' } as Record<string, string>)}><button type="button" data-testid="inert-last">Inert tree</button></div>
            </Modal>
        );

        const close = screen.getByRole('button', { name: 'common.close' });
        const last = screen.getByTestId('enabled-last');
        await act(async () => { last.focus(); });
        fireEvent.keyDown(document, { key: 'Tab' });
        expect(document.activeElement).toBe(close);
        fireEvent.keyDown(document, { key: 'Tab', shiftKey: true });
        expect(document.activeElement).toBe(last);
    });

    it('keeps focus on the localized close button when it is the only enabled control', async () => {
        await renderAndFlush(
            <Modal isOpen title="Only close" onClose={() => {}}>
                <button type="button" disabled>Disabled</button>
                <input type="hidden" />
            </Modal>
        );
        const close = screen.getByRole('button', { name: 'common.close' });
        await act(async () => { close.focus(); });
        fireEvent.keyDown(document, { key: 'Tab' });
        expect(document.activeElement).toBe(close);
        fireEvent.keyDown(document, { key: 'Tab', shiftKey: true });
        expect(document.activeElement).toBe(close);
    });

    it('restores the exact trigger after close even when the parent rerenders', async () => {
        function Wrapper() {
            const [open, setOpen] = useState(false);
            const [count, setCount] = useState(0);
            return (
                <>
                    <button type="button" data-testid="trigger" onClick={() => setOpen(true)}>Open {count}</button>
                    <button type="button" onClick={() => setCount((value) => value + 1)}>Rerender</button>
                    <Modal isOpen={open} title="Restore" onClose={() => setOpen(false)}>
                        <button type="button" onClick={() => setCount((value) => value + 1)}>Inner rerender</button>
                    </Modal>
                </>
            );
        }
        const user = userEvent.setup();
        await renderAndFlush(<Wrapper />);
        const trigger = screen.getByTestId('trigger');
        await user.click(trigger);
        await user.click(screen.getByRole('button', { name: 'Inner rerender' }));
        await user.click(screen.getByRole('button', { name: 'common.close' }));
        expect(document.activeElement).toBe(trigger);
    });

    it('localizes the close name and uses the shared icon-button target (36px, 44px on touch)', async () => {
        await renderAndFlush(
            <Modal isOpen title="Accessible close" onClose={() => {}}>
                <p>Content</p>
            </Modal>
        );

        const closeButton = screen.getByRole('button', { name: 'common.close' });
        expect(closeButton).toHaveClass('icon-button');
        expect(closeButton).not.toHaveAttribute('aria-label', 'Close dialog');
    });

    // -----------------------------------------------------------------------
    // Backdrop click — calls onClose
    // -----------------------------------------------------------------------
    it('calls onClose when backdrop is clicked', async () => {
        const handleClose = vi.fn();
        await renderAndFlush(
            <Modal isOpen title="Backdrop" onClose={handleClose}>
                <input type="text" />
            </Modal>
        );

        // The backdrop is the outer div with role="dialog"
        const backdrop = document.querySelector('[role="dialog"]') as HTMLElement;
        fireEvent.click(backdrop);
        expect(handleClose).toHaveBeenCalledTimes(1);
    });
});

describe('Modal — semantics and stacking (A11Y-03)', () => {
    afterEach(() => {
        document.getElementById('modal-portal-root')?.remove();
    });

    it('is a named modal dialog', async () => {
        await renderAndFlush(<Modal isOpen title="Named dialog" onClose={() => {}}><p>body</p></Modal>);
        const dialog = screen.getByRole('dialog', { name: 'Named dialog' });
        expect(dialog).toHaveAttribute('aria-modal', 'true');
    });

    it('gives stacked modals distinct title ids and closes only the topmost on Escape', async () => {
        const closeOuter = vi.fn();
        const closeInner = vi.fn();
        await renderAndFlush(
            <>
                <Modal isOpen title="Outer" onClose={closeOuter}><p>outer</p></Modal>
                <Modal isOpen title="Inner" onClose={closeInner}><p>inner</p></Modal>
            </>
        );

        const ids = screen.getAllByRole('dialog').map((d) => d.getAttribute('aria-labelledby'));
        expect(new Set(ids).size).toBe(2);

        fireEvent.keyDown(document, { key: 'Escape' });
        expect(closeInner).toHaveBeenCalledTimes(1);
        expect(closeOuter).not.toHaveBeenCalled();
    });
});
