import React, { forwardRef } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import UpdatePrompt from './UpdatePrompt';

const mocks = vi.hoisted(() => ({
    dismissOfflineReady: vi.fn(),
    offlineReady: true,
}));

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('../hooks/useServiceWorkerUpdate', () => ({
    useServiceWorkerUpdate: () => ({
        offlineReady: mocks.offlineReady,
        dismissOfflineReady: mocks.dismissOfflineReady,
    }),
}));
vi.mock('framer-motion', () => {
    const MotionDiv = forwardRef<HTMLDivElement, React.HTMLAttributes<HTMLDivElement>>(function MotionDiv(props, ref) {
        return <div {...props} ref={ref} />;
    });
    return { motion: { div: MotionDiv }, AnimatePresence: ({ children }: { children: React.ReactNode }) => <>{children}</> };
});

describe('UpdatePrompt mobile safety', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mocks.offlineReady = true;
        vi.useFakeTimers();
    });
    afterEach(() => vi.useRealTimers());

    it('keeps the one-time offline toast above mobile actions and auto-dismisses it', () => {
        const { container } = render(<UpdatePrompt />);
        const toast = container.querySelector('.fixed');
        expect(toast).toHaveClass('bottom-48', 'sm:bottom-24', 'lg:bottom-6');

        const close = screen.getByRole('button', { name: 'common.close' });
        expect(close).toHaveClass('min-h-11', 'min-w-11');
        fireEvent.click(close);
        expect(mocks.dismissOfflineReady).toHaveBeenCalledTimes(1);

        mocks.dismissOfflineReady.mockClear();
        act(() => vi.advanceTimersByTime(8000));
        expect(mocks.dismissOfflineReady).toHaveBeenCalledTimes(1);
    });
});
