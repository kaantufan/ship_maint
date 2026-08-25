import { describe, expect, it } from 'vitest';
import { isAdminBootstrapRoute } from './adminApi';

describe('admin session bootstrap boundary', () => {
    it('treats the admin me probe as bootstrap traffic', () => {
        expect(isAdminBootstrapRoute('/auth/admin/me')).toBe(true);
        expect(isAdminBootstrapRoute('/admin/me')).toBe(false);
    });

    it('keeps passkey verification and refresh outside the retry loop', () => {
        expect(isAdminBootstrapRoute('/auth/admin/login/passkey/verify')).toBe(true);
        expect(isAdminBootstrapRoute('/auth/admin/session/refresh')).toBe(true);
        expect(isAdminBootstrapRoute('/admin/tenants')).toBe(false);
    });
});
