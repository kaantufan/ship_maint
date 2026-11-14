import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { installState, mockPromptInstall } = vi.hoisted(() => ({
    installState: { canInstall: true, isInstalled: false, isIOS: false, platform: 'android' },
    mockPromptInstall: vi.fn(),
}));

vi.mock('../hooks/useInstallPrompt', () => ({
    useInstallPrompt: () => ({ ...installState, promptInstall: mockPromptInstall }),
}));
vi.mock('../utils/pwa', () => ({ hapticFeedback: vi.fn() }));
vi.mock('../store/chatStore', () => ({
    useChatStore: (selector: (state: { isChatOpen: boolean }) => unknown) => selector({ isChatOpen: false }),
}));
vi.mock('react-i18next', () => ({
    useTranslation: () => ({ t: (key: string) => key }),
}));

import InstallPrompt from './InstallPrompt';

describe('InstallPrompt', () => {
    beforeEach(() => {
        vi.useFakeTimers();
        sessionStorage.clear();
        Object.assign(installState, { canInstall: true, isInstalled: false, isIOS: false, platform: 'android' });
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it('stays hidden until the usage delay has passed', () => {
        render(<InstallPrompt />);

        act(() => { vi.advanceTimersByTime(44_000); });
        expect(screen.queryByRole('button', { name: 'common.close' })).not.toBeInTheDocument();

        act(() => { vi.advanceTimersByTime(1_000); });
        expect(screen.getByRole('button', { name: 'common.close' })).toBeInTheDocument();
    });

    it('offers a named close control that dismisses the banner for the rest of the session', () => {
        render(<InstallPrompt />);
        act(() => { vi.advanceTimersByTime(45_000); });

        const close = screen.getByRole('button', { name: 'common.close' });
        expect(close).toHaveAttribute('type', 'button');
        fireEvent.click(close);

        expect(sessionStorage.getItem('pwa-install-dismissed')).toBe('true');
    });

    it('does not show again in a session where it was already dismissed', () => {
        sessionStorage.setItem('pwa-install-dismissed', 'true');
        render(<InstallPrompt />);

        act(() => { vi.advanceTimersByTime(60_000); });

        expect(screen.queryByRole('button', { name: 'common.close' })).not.toBeInTheDocument();
    });
});
