/**
 * Shared gate for the real-Postgres tenant-isolation suites.
 *
 * These suites write synthetic rows (random ids, "tn-" prefixed names) into the
 * database the app's global Prisma client points at, so they only run when the
 * operator opts in explicitly AND the target is a loopback database:
 *   RUN_POSTGRES_INTEGRATION=1
 *   NERYTH_TENANT_NEGATIVE_DATABASE_URL=<same value as DATABASE_URL>
 */
export const tenantNegativeConfigured: boolean = (() => {
    const optIn = process.env.RUN_POSTGRES_INTEGRATION === '1';
    const url = process.env.NERYTH_TENANT_NEGATIVE_DATABASE_URL;
    if (!optIn || !url) return false;
    if (url !== process.env.DATABASE_URL) {
        throw new Error('NERYTH_TENANT_NEGATIVE_DATABASE_URL must equal DATABASE_URL (the app client is what is under test).');
    }
    const parsed = new URL(url);
    if (!['postgres:', 'postgresql:'].includes(parsed.protocol)) throw new Error('Tenant negative suite requires PostgreSQL.');
    if (!['127.0.0.1', 'localhost', '[::1]'].includes(parsed.hostname)) {
        throw new Error('Tenant negative suite database must be loopback-only.');
    }
    return true;
})();
