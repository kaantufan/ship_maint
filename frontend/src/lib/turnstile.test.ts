import { describe, expect, it, vi } from 'vitest';
import { ADMIN_TURNSTILE_ACTION, createAdminTurnstileOptions } from './turnstile';

describe('admin Turnstile options', () => {
    it('sends the action enforced by the admin auth backend', () => {
        const onToken = vi.fn();
        const onError = vi.fn();
        const onExpired = vi.fn();

        expect(createAdminTurnstileOptions('site-key', onToken, onError, onExpired)).toEqual({
            sitekey: 'site-key',
            action: ADMIN_TURNSTILE_ACTION,
            theme: 'light',
            callback: onToken,
            'error-callback': onError,
            'expired-callback': onExpired,
        });
    });
});
