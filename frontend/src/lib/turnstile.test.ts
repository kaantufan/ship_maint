import { describe, expect, it, vi } from 'vitest';
import {
    ADMIN_TURNSTILE_ACTION,
    SELF_REGISTRATION_TURNSTILE_ACTION,
    createAdminTurnstileOptions,
    createTurnstileOptions,
    USER_TURNSTILE_ACTION,
} from './turnstile';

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

describe('user Turnstile options', () => {
    it('uses a separate action for tenant-user login', () => {
        const onToken = vi.fn();
        const onError = vi.fn();
        const onExpired = vi.fn();

        expect(createTurnstileOptions('site-key', USER_TURNSTILE_ACTION, onToken, onError, onExpired)).toEqual({
            sitekey: 'site-key',
            action: USER_TURNSTILE_ACTION,
            theme: 'light',
            callback: onToken,
            'error-callback': onError,
            'expired-callback': onExpired,
        });
    });

    it('uses the exact self-registration action enforced by the public backend', () => {
        const options = createTurnstileOptions('site-key', SELF_REGISTRATION_TURNSTILE_ACTION, vi.fn(), vi.fn(), vi.fn());

        expect(SELF_REGISTRATION_TURNSTILE_ACTION).toBe('self-registration');
        expect(options.action).toBe('self-registration');
    });
});
