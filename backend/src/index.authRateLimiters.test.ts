import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const source = fs.readFileSync(path.join(__dirname, 'index.ts'), 'utf8');

function limiterMounts(): Map<string, string> {
    const mounts = new Map<string, string>();
    for (const match of source.matchAll(/^app\.use\('(\/api[^']*)', ([A-Za-z][A-Za-z0-9]*)\);$/gm)) {
        mounts.set(match[1], match[2]);
    }
    return mounts;
}

function limiterFor(routePath: string): string {
    const mounts = limiterMounts();
    const legacy = mounts.get(`/api/auth${routePath}`);
    const canonical = mounts.get(`/api/v1/auth${routePath}`);
    expect(legacy, `missing legacy limiter for ${routePath}`).toBeDefined();
    // Both public aliases share one instance so alternating them cannot double the budget.
    expect(canonical).toBe(legacy);
    return legacy!;
}

function sourceRegex(name: string): RegExp {
    const match = source.match(new RegExp(`const ${name} = \\(requestUrl: string\\): boolean =>\\s*\\n\\s*(\\/\\^.*\\/)\\.test\\(requestUrl\\)`));
    expect(match, `missing ${name}`).not.toBeNull();
    return new RegExp(match![1].slice(1, -1));
}

describe('authentication rate-limit isolation contract', () => {
    it('gives tenant login, workspace selection, admin password login and admin MFA separate limiter instances', () => {
        const tenantLogin = limiterFor('/login');
        const workspaceSelection = limiterFor('/select-workspace');
        const adminPassword = limiterFor('/admin/login');
        const adminMfa = limiterFor('/admin/login/totp');

        expect(new Set([tenantLogin, workspaceSelection, adminPassword, adminMfa]).size).toBe(4);
        expect(limiterFor('/admin/login/recovery/verify')).toBe(adminMfa);
        expect(limiterFor('/admin/login/passkey/verify')).toBe(adminMfa);
        expect(limiterFor('/admin/totp')).toBe(adminMfa);
        expect(limiterFor('/admin/recovery-codes')).toBe(adminMfa);

        // Every one of them is its own rateLimit() instance, never an alias of another.
        for (const name of [tenantLogin, workspaceSelection, adminPassword, adminMfa]) {
            expect(source).toMatch(new RegExp(`const ${name} = createAuthAttemptLimiter\\(`));
        }
        // Each instance has its own named shared store so counters never merge.
        const storeNames = [...source.matchAll(/createAuthAttemptLimiter\(\s*'([a-z-]+)',/g)].map((m) => m[1]);
        expect(storeNames).toHaveLength(4);
        expect(new Set(storeNames).size).toBe(4);
        expect(source).toMatch(/const createAuthAttemptLimiter = \([\s\S]*?\) => rateLimit\(\{/);
        expect(source).not.toMatch(/\bauthLimiter\b/);
    });

    it('keys platform-admin limiters by client address instead of the shared global tenant bucket', () => {
        expect(source).toMatch(/const adminPasswordLoginLimiter = createAuthAttemptLimiter\(\s*'admin-login',\s*adminAuthKeyGenerator,/);
        expect(source).toMatch(/const adminMfaLimiter = createAuthAttemptLimiter\('admin-mfa', adminAuthKeyGenerator\)/);
        expect(source).toMatch(/const adminAuthKeyGenerator = \(req: express\.Request\): string =>\s*`admin:\$\{clientIpKey\(req\)\}`/);
        expect(source).toMatch(/const tenantLoginLimiter = createAuthAttemptLimiter\('auth-login', tenantKeyGenerator, undefined, true\)/);
    });

    it('counts only failed attempts where the endpoint answers >=400 on failure, never on enumeration-safe forgot-password', () => {
        expect(source).toMatch(/const workspaceSelectionLimiter = createAuthAttemptLimiter\('auth-select-workspace', tenantKeyGenerator, undefined, true\)/);
        expect(source).toMatch(/const forgotPasswordLimiter = createSensitiveAuthLimiter\('auth-forgot-password', false\)/);
        for (const name of ['reset-password', 'verify-email', 'set-password']) {
            expect(source).toMatch(new RegExp(`createSensitiveAuthLimiter\\('auth-${name}', true\\)`));
        }
        expect(source).toMatch(/\/forgot-password', forgotPasswordLimiter, forgotPasswordEmailLimiter\)/);
        expect(source).toMatch(/\/v1\/auth\/forgot-password', forgotPasswordLimiter, forgotPasswordEmailLimiter\)/);
    });

    it('keys the general limiter by verified user and gives it a shared store', () => {
        expect(source).toMatch(/const generalLimiter = rateLimit\(\{[\s\S]*?keyGenerator: generalKeyGenerator,\s*store: createRateLimitStore\('general'\)/);
    });

    it('does not count admin MFA steps against the admin password budget mounted on the /admin/login prefix', () => {
        expect(source).toMatch(/const adminPasswordLoginLimiter = createAuthAttemptLimiter\([\s\S]*?\(req\) => isAdminMfaLoginPath\(req\.originalUrl\),\s*\);/);
        const isAdminMfaLoginPath = sourceRegex('isAdminMfaLoginPath');
        for (const prefix of ['/api', '/api/v1']) {
            expect(isAdminMfaLoginPath.test(`${prefix}/auth/admin/login/totp`)).toBe(true);
            expect(isAdminMfaLoginPath.test(`${prefix}/auth/admin/login/recovery/verify`)).toBe(true);
            expect(isAdminMfaLoginPath.test(`${prefix}/auth/admin/login/passkey/verify?x=1`)).toBe(true);
            expect(isAdminMfaLoginPath.test(`${prefix}/auth/admin/login`)).toBe(false);
            expect(isAdminMfaLoginPath.test(`${prefix}/auth/admin/login/recovery`)).toBe(false);
            expect(isAdminMfaLoginPath.test(`${prefix}/auth/admin/login/totpx`)).toBe(false);
        }
    });

    it('exempts every dedicated auth path, including admin MFA, from the general SPA budget', () => {
        const isDedicated = sourceRegex('isDedicatedAuthRateLimitPath');
        for (const url of [
            '/api/auth/login', '/api/v1/auth/select-workspace', '/api/v1/auth/admin/login',
            '/api/v1/auth/admin/login/totp', '/api/auth/admin/totp/step-up', '/api/v1/auth/admin/recovery-codes/regenerate',
        ]) {
            expect(isDedicated.test(url), url).toBe(true);
        }
        expect(isDedicated.test('/api/v1/auth/admin/me')).toBe(false);
        expect(isDedicated.test('/api/v1/auth/admin/totpx')).toBe(false);
    });
});
