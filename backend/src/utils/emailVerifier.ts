import dns from 'dns';

const DEV_BYPASS_DOMAINS = ['example.com', 'test.com'];

/**
 * Verifies that an email address has valid MX records.
 * In development, @example.com and @test.com bypass the check.
 * Returns true if the email domain has valid MX records, false otherwise.
 */
export async function verifyEmailMx(email: string): Promise<boolean> {
    const domain = email.split('@')[1]?.toLowerCase();
    if (!domain) return false;

    // Bypass MX check in dev for test domains
    const isDev = process.env.NODE_ENV !== 'production';
    if (isDev && DEV_BYPASS_DOMAINS.includes(domain)) {
        return true;
    }

    try {
        const records = await dns.promises.resolveMx(domain);
        return Array.isArray(records) && records.length > 0;
    } catch {
        return false;
    }
}
