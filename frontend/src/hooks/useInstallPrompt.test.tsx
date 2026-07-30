import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useInstallPrompt } from './useInstallPrompt';

function setUserAgent(value: string) {
    Object.defineProperty(navigator, 'userAgent', {
        configurable: true,
        value,
    });
}

function setStandaloneDisplay(matches: boolean) {
    Object.defineProperty(window, 'matchMedia', {
        configurable: true,
        value: vi.fn(() => ({
            matches,
            media: '(display-mode: standalone)',
            onchange: null,
            addListener: vi.fn(),
            removeListener: vi.fn(),
            addEventListener: vi.fn(),
            removeEventListener: vi.fn(),
            dispatchEvent: vi.fn(() => true),
        })),
    });
}

function installPromptEvent(
    outcome: 'accepted' | 'dismissed' = 'accepted',
    prompt = vi.fn().mockResolvedValue(undefined),
) {
    const event = new Event('beforeinstallprompt', { cancelable: true }) as Event & {
        platforms: string[];
        userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
        prompt: () => Promise<void>;
    };
    Object.defineProperties(event, {
        platforms: { value: ['web'] },
        userChoice: { value: Promise.resolve({ outcome, platform: 'web' }) },
        prompt: { value: prompt },
    });
    return { event, prompt };
}

describe('useInstallPrompt', () => {
    beforeEach(() => {
        setStandaloneDisplay(false);
        setUserAgent('Mozilla/5.0 Desktop');
        Object.defineProperty(navigator, 'standalone', {
            configurable: true,
            value: false,
        });
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('captures the browser install prompt and returns an accepted choice once', async () => {
        const { result } = renderHook(() => useInstallPrompt());
        const install = installPromptEvent('accepted');

        act(() => window.dispatchEvent(install.event));
        expect(install.event.defaultPrevented).toBe(true);
        expect(result.current.canInstall).toBe(true);

        await expect(act(() => result.current.promptInstall())).resolves.toBe(true);
        expect(install.prompt).toHaveBeenCalledOnce();
        expect(result.current.canInstall).toBe(false);
        await expect(result.current.promptInstall()).resolves.toBe(false);
    });

    it('handles dismissed and failed prompts without claiming installation', async () => {
        const { result } = renderHook(() => useInstallPrompt());
        const dismissed = installPromptEvent('dismissed');
        act(() => window.dispatchEvent(dismissed.event));
        await expect(act(() => result.current.promptInstall())).resolves.toBe(false);
        expect(result.current.isInstalled).toBe(false);

        const failed = installPromptEvent('accepted', vi.fn().mockRejectedValue(new Error('blocked')));
        act(() => window.dispatchEvent(failed.event));
        await expect(act(() => result.current.promptInstall())).resolves.toBe(false);
        expect(result.current.canInstall).toBe(true);
    });

    it('marks an appinstalled event as standalone and clears a pending prompt', () => {
        const { result } = renderHook(() => useInstallPrompt());
        act(() => window.dispatchEvent(installPromptEvent().event));
        expect(result.current.canInstall).toBe(true);

        act(() => window.dispatchEvent(new Event('appinstalled')));
        expect(result.current.isInstalled).toBe(true);
        expect(result.current.platform).toBe('standalone');
        expect(result.current.canInstall).toBe(false);
    });

    it.each([
        ['Mozilla/5.0 (iPhone)', 'ios', true],
        ['Mozilla/5.0 (Linux; Android 14)', 'android', false],
        ['Mozilla/5.0 Desktop', 'browser', false],
    ] as const)('detects %s as %s', (userAgent, platform, isIOS) => {
        setUserAgent(userAgent);
        const { result } = renderHook(() => useInstallPrompt());

        expect(result.current.platform).toBe(platform);
        expect(result.current.isIOS).toBe(isIOS);
        expect(result.current.isInstalled).toBe(false);
    });

    it('recognizes both display-mode and iOS standalone installations', () => {
        setStandaloneDisplay(true);
        const displayMode = renderHook(() => useInstallPrompt());
        expect(displayMode.result.current.platform).toBe('standalone');
        expect(displayMode.result.current.isInstalled).toBe(true);
        displayMode.unmount();

        setStandaloneDisplay(false);
        Object.defineProperty(navigator, 'standalone', {
            configurable: true,
            value: true,
        });
        const iosStandalone = renderHook(() => useInstallPrompt());
        expect(iosStandalone.result.current.platform).toBe('standalone');
        expect(iosStandalone.result.current.isInstalled).toBe(true);
    });

    it('removes browser event listeners on unmount', () => {
        const removeSpy = vi.spyOn(window, 'removeEventListener');
        const { unmount } = renderHook(() => useInstallPrompt());

        unmount();

        expect(removeSpy).toHaveBeenCalledWith('beforeinstallprompt', expect.any(Function));
        expect(removeSpy).toHaveBeenCalledWith('appinstalled', expect.any(Function));
    });
});
