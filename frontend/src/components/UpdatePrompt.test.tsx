import React, { forwardRef } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import UpdatePrompt from './UpdatePrompt';

const mocks = vi.hoisted(() => ({
    dismissOfflineReady: vi.fn(),
    offlineReady: true,
    reducedMotion: false,
}));

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('../hooks/useServiceWorkerUpdate', () => ({
    useServiceWorkerUpdate: () => ({
        offlineReady: mocks.offlineReady,
        dismissOfflineReady: mocks.dismissOfflineReady,
    }),
}));
vi.mock('framer-motion', () => {
    type MotionAsideProps = React.HTMLAttributes<HTMLElement> & {
        initial?: false | Record<string, unknown>;
        animate?: Record<string, unknown>;
        exit?: Record<string, unknown>;
        transition?: Record<string, unknown>;
    };
    const MotionAside = forwardRef<HTMLElement, MotionAsideProps>(function MotionAside({
        initial,
        animate,
        exit,
        transition,
        ...props
    }, ref) {
        return (
            <aside
                {...props}
                ref={ref}
                data-initial={JSON.stringify(initial)}
                data-animate={JSON.stringify(animate)}
                data-exit={JSON.stringify(exit)}
                data-transition={JSON.stringify(transition)}
            />
        );
    });
    return {
        motion: { aside: MotionAside },
        AnimatePresence: ({ children }: { children: React.ReactNode }) => <>{children}</>,
        useReducedMotion: () => mocks.reducedMotion,
    };
});

describe('UpdatePrompt mobile safety', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mocks.offlineReady = true;
        mocks.reducedMotion = false;
        vi.useFakeTimers();
    });
    afterEach(() => vi.useRealTimers());

    it('places the status in the main landmark without overlaying page content', () => {
        const { unmount } = render(
            <>
                <main>
                    <div data-testid="dashboard-content">Dashboard</div>
                </main>
                <UpdatePrompt />
            </>,
        );

        const main = screen.getByRole('main');
        const host = main.querySelector('[data-update-prompt-host]');
        const landmark = screen.getByRole('complementary', { name: 'updatePrompt.offlineTitle' });
        expect(host).toBe(main.firstElementChild);
        expect(host).toContainElement(landmark);
        expect(landmark).not.toHaveClass('fixed');
        expect(main).toContainElement(screen.getByTestId('dashboard-content'));
        expect(screen.getByRole('status')).toHaveTextContent('updatePrompt.offlineTitle');
        expect(screen.getByRole('status')).toHaveTextContent('updatePrompt.offlineBody');
        expect(screen.getByRole('status')).toHaveAttribute('aria-live', 'polite');
        expect(screen.getByRole('status')).toHaveAttribute('aria-atomic', 'true');

        unmount();
        expect(document.querySelector('[data-update-prompt-host]')).toBeNull();
    });

    it('uses theme-safe colors and hides only after the physical 45px close target is activated', () => {
        const renderPrompt = () => (
            <>
                <main />
                <UpdatePrompt />
            </>
        );
        const { rerender } = render(renderPrompt());
        const landmark = screen.getByRole('complementary', { name: 'updatePrompt.offlineTitle' });
        expect(landmark).toHaveClass('bg-n-panel', 'text-n-text');
        expect(landmark).not.toHaveClass('bg-n-ok', 'text-white');
        const close = screen.getByRole('button', { name: 'common.close' });
        expect(close).toHaveAttribute('type', 'button');
        expect(close).toHaveClass('min-h-[45px]', 'min-w-[45px]', 'flex-shrink-0');
        fireEvent.click(close);
        expect(mocks.dismissOfflineReady).toHaveBeenCalledTimes(1);

        mocks.offlineReady = false;
        rerender(renderPrompt());
        expect(screen.queryByRole('complementary', { name: 'updatePrompt.offlineTitle' })).toBeNull();
    });

    it('keeps the banner and close-button focus stable as time elapses', () => {
        render(
            <>
                <main />
                <UpdatePrompt />
            </>,
        );
        const close = screen.getByRole('button', { name: 'common.close' });
        close.focus();

        expect(vi.getTimerCount()).toBe(0);
        act(() => vi.advanceTimersByTime(10 * 60 * 1000));

        expect(mocks.dismissOfflineReady).not.toHaveBeenCalled();
        expect(screen.getByRole('complementary', { name: 'updatePrompt.offlineTitle' })).toBeVisible();
        expect(close).toHaveFocus();
        expect(vi.getTimerCount()).toBe(0);
    });

    it('removes entrance and transition motion when reduced motion is requested', () => {
        mocks.reducedMotion = true;
        render(
            <>
                <main />
                <UpdatePrompt />
            </>,
        );

        const landmark = screen.getByRole('complementary', { name: 'updatePrompt.offlineTitle' });
        expect(landmark).toHaveAttribute('data-initial', 'false');
        expect(landmark).toHaveAttribute('data-exit', JSON.stringify({ opacity: 0 }));
        expect(landmark).toHaveAttribute('data-transition', JSON.stringify({ duration: 0 }));
    });

    it('retains a named landmark when no application main exists', () => {
        render(<UpdatePrompt />);

        expect(document.querySelector('[data-update-prompt-host]')).toBeNull();
        expect(screen.getByRole('complementary', { name: 'updatePrompt.offlineTitle' })).toBeVisible();
        expect(screen.getByRole('status')).toHaveAttribute('aria-live', 'polite');
    });
});
