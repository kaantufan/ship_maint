export const ADMIN_TURNSTILE_ACTION = 'admin-login';
export const USER_TURNSTILE_ACTION = 'user-login';
export const SELF_REGISTRATION_TURNSTILE_ACTION = 'self-registration';

export function createTurnstileOptions(
    sitekey: string,
    action: string,
    onToken: (token: string) => void,
    onError: () => void,
    onExpired: () => void,
) {
    return {
        sitekey,
        action,
        theme: 'light',
        callback: onToken,
        'error-callback': onError,
        'expired-callback': onExpired,
    };
}

export function createAdminTurnstileOptions(
    sitekey: string,
    onToken: (token: string) => void,
    onError: () => void,
    onExpired: () => void,
) {
    return createTurnstileOptions(sitekey, ADMIN_TURNSTILE_ACTION, onToken, onError, onExpired);
}
