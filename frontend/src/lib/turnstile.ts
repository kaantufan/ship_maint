export const ADMIN_TURNSTILE_ACTION = 'admin-login';

export function createAdminTurnstileOptions(
    sitekey: string,
    onToken: (token: string) => void,
    onError: () => void,
    onExpired: () => void,
) {
    return {
        sitekey,
        action: ADMIN_TURNSTILE_ACTION,
        theme: 'light',
        callback: onToken,
        'error-callback': onError,
        'expired-callback': onExpired,
    };
}
