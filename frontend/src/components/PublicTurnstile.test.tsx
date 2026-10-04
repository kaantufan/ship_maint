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
        document.getElementById('neryth-turnstile-script')?.remove();
        vi.restoreAllMocks();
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

    it('loads the canonical script once when the browser API is not ready yet', async () => {
        delete (window as Window & { turnstile?: unknown }).turnstile;
        const appendChild = vi.spyOn(document.head, 'appendChild').mockImplementation((node: Node) => node);
        const onToken = vi.fn();
        const view = render(<PublicTurnstile action="registration" onToken={onToken} resetKey={0} />);
        const script = appendChild.mock.calls[0]?.[0] as HTMLScriptElement;

        expect(appendChild).toHaveBeenCalledTimes(1);
        expect(script.id).toBe('neryth-turnstile-script');
        expect(script).toHaveAttribute('src', 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit');
        expect(script.async).toBe(true);
        expect(script.defer).toBe(true);

        Object.assign(window, { turnstile: { render: renderWidget, reset: resetWidget, remove: removeWidget } });
        script.dispatchEvent(new Event('load'));
        await waitFor(() => expect(renderWidget).toHaveBeenCalledTimes(1));
        view.unmount();
        expect(removeWidget).toHaveBeenCalledWith('widget-1');
        expect(onToken).toHaveBeenLastCalledWith('');
    });

    it('waits on an existing canonical script instead of appending a duplicate', async () => {
        delete (window as Window & { turnstile?: unknown }).turnstile;
        const existing = document.createElement('script');
        existing.id = 'neryth-turnstile-script';
        document.head.appendChild(existing);
        const view = render(<PublicTurnstile action="registration" onToken={vi.fn()} resetKey={0} />);

        expect(document.querySelectorAll('#neryth-turnstile-script')).toHaveLength(1);
        Object.assign(window, { turnstile: { render: renderWidget, reset: resetWidget } });
        existing.dispatchEvent(new Event('load'));
        await waitFor(() => expect(renderWidget).toHaveBeenCalledTimes(1));
        view.unmount();
    });

    it('renders nothing when no public site key is configured', () => {
        vi.stubEnv('VITE_TURNSTILE_SITE_KEY', '   ');
        const view = render(<PublicTurnstile action="registration" onToken={vi.fn()} resetKey={0} />);
        expect(view.container).toBeEmptyDOMElement();
        expect(renderWidget).not.toHaveBeenCalled();
    });
});
