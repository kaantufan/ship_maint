import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, waitFor } from '@testing-library/react';
import { createTurnstileOptions, SELF_REGISTRATION_TURNSTILE_ACTION } from '../lib/turnstile';
import PublicTurnstile from './PublicTurnstile';

describe('PublicTurnstile', () => {
    const renderWidget = vi.fn((
        _container: string | HTMLElement,
        _options: ReturnType<typeof createTurnstileOptions>,
    ) => 'widget-1');
    const resetWidget = vi.fn();
    const removeWidget = vi.fn();

    beforeEach(() => {
        vi.stubEnv('VITE_TURNSTILE_SITE_KEY', 'site-key');
        Object.assign(window, {
            turnstile: { render: renderWidget, reset: resetWidget, remove: removeWidget },
        });
    });

    afterEach(() => {
        vi.unstubAllEnvs();
        delete (window as Window & { turnstile?: unknown }).turnstile;
        vi.clearAllMocks();
    });

    it('renders the exact action, resets without retaining a token, and removes its widget', async () => {
        const onToken = vi.fn();
        const view = render(<PublicTurnstile action={SELF_REGISTRATION_TURNSTILE_ACTION} onToken={onToken} resetKey={0} />);

        await waitFor(() => expect(renderWidget).toHaveBeenCalledTimes(1));
        const options = renderWidget.mock.calls[0]![1];
        expect(options.action).toBe('self-registration');
        options.callback('one-shot-token');
        expect(onToken).toHaveBeenCalledWith('one-shot-token');

        view.rerender(<PublicTurnstile action={SELF_REGISTRATION_TURNSTILE_ACTION} onToken={onToken} resetKey={1} />);
        expect(resetWidget).toHaveBeenCalledWith('widget-1');
        expect(onToken).toHaveBeenLastCalledWith('');

        view.unmount();
        expect(removeWidget).toHaveBeenCalledWith('widget-1');
    });
});
