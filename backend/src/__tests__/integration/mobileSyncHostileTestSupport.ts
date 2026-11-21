import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const DATABASE_PREFIX = 'neryth_mobile_push_race_';
const E2E_MODE_SENTINEL = 'NERYTH_DISPOSABLE_MOBILE_E2E';
const HOSTILE_TEST_SENTINEL = 'NERYTH_DISPOSABLE_MOBILE_SYNC_HOSTILE';
const RUN_BASE = fs.realpathSync(fs.existsSync('/private/tmp') ? '/private/tmp' : '/tmp');

export type MobileSyncHostileEnvironment = {
    databaseUrl: string;
    databaseFingerprint: string;
    runNonce: string;
    companyId: string;
    decoyCompanyId: string;
    facilityId: string;
    manifestPath: string;
};

type Manifest = {
    schemaVersion?: unknown;
    runNonce?: unknown;
    companyId?: unknown;
    databaseFingerprint?: unknown;
    fixture?: { facilityId?: unknown };
};

export function deterministicHostileUuid(runNonce: string, label: string): string {
    const bytes = crypto.createHash('sha256')
        .update(`${runNonce}\u0000mobile-sync-hostile\u0000${label}`)
        .digest()
        .subarray(0, 16);
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = bytes.toString('hex');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function deterministicFixtureUuid(runNonce: string, label: string): string {
    const bytes = crypto.createHash('sha256').update(`${runNonce}\u0000${label}`).digest().subarray(0, 16);
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = bytes.toString('hex');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function readOwnedManifest(manifestPath: string, runNonce: string): Manifest {
    const runRoot = path.join(RUN_BASE, `neryth-mobile-e2e.${runNonce}`);
    const expectedPath = path.join(runRoot, 'manifest.json');
    if (manifestPath !== expectedPath) {
        throw new Error('Mobile sync hostile test manifest is not the exact run-owned path');
    }
    const parent = fs.lstatSync(runRoot);
    const manifest = fs.lstatSync(manifestPath);
    if (!parent.isDirectory() || parent.isSymbolicLink() || (parent.mode & 0o777) !== 0o700
        || !manifest.isFile() || manifest.isSymbolicLink() || (manifest.mode & 0o777) !== 0o600) {
        throw new Error('Mobile sync hostile test manifest ownership or permissions are invalid');
    }
    return JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as Manifest;
}

export function validateMobileSyncHostileEnvironment(environment: NodeJS.ProcessEnv): MobileSyncHostileEnvironment {
    const databaseUrl = environment.NERYTH_MOBILE_SYNC_HOSTILE_TEST_DATABASE_URL || '';
    const runNonce = environment.NERYTH_MOBILE_SYNC_TEST_RUN_NONCE || '';
    const manifestPath = environment.NERYTH_MOBILE_SYNC_TEST_MANIFEST || '';
    if (environment.NERYTH_MOBILE_SYNC_HOSTILE_TEST_SENTINEL !== HOSTILE_TEST_SENTINEL
        || environment.NERYTH_MOBILE_SYNC_TEST_MODE !== E2E_MODE_SENTINEL
        || !/^[0-9a-f]{32,64}$/.test(runNonce)) {
        throw new Error('Mobile sync hostile PostgreSQL test requires exact disposable sentinels');
    }
    if (environment.DATABASE_URL !== databaseUrl || environment.DIRECT_URL !== databaseUrl) {
        throw new Error('Mobile sync hostile PostgreSQL test URL must be the active isolated Prisma URL');
    }
    const parsed = new URL(databaseUrl);
    const databaseName = decodeURIComponent(parsed.pathname.replace(/^\//, ''));
    if (!['postgres:', 'postgresql:'].includes(parsed.protocol)
        || !['127.0.0.1', 'localhost', '[::1]'].includes(parsed.hostname)
        || parsed.username !== 'neryth_e2e'
        || parsed.password.length < 32
        || databaseName !== `${DATABASE_PREFIX}${runNonce.slice(0, 12)}`
        || parsed.searchParams.size !== 1
        || parsed.searchParams.get('schema') !== 'public') {
        throw new Error('Mobile sync hostile PostgreSQL test requires the exact loopback disposable database');
    }

    const manifest = readOwnedManifest(manifestPath, runNonce);
    const companyId = String(manifest.companyId || '');
    const facilityId = String(manifest.fixture?.facilityId || '');
    const databaseFingerprint = String(manifest.databaseFingerprint || '');
    if (manifest.schemaVersion !== 1
        || manifest.runNonce !== runNonce
        || companyId !== deterministicFixtureUuid(runNonce, 'company')
        || facilityId !== deterministicFixtureUuid(runNonce, 'facility')
        || !/^[0-9a-f]{64}$/.test(databaseFingerprint)
        || environment.AUDIT_COMPANY_ID !== companyId
        || environment.AUDIT_DB_FINGERPRINT !== databaseFingerprint) {
        throw new Error('Mobile sync hostile PostgreSQL test manifest does not match the disposable run');
    }
    return {
        databaseUrl,
        databaseFingerprint,
        runNonce,
        companyId,
        decoyCompanyId: deterministicFixtureUuid(runNonce, 'decoy-company'),
        facilityId,
        manifestPath,
    };
}

export function fingerprintDatabaseIdentity(identity: {
    database: string;
    username: string;
    serverAddress: string | null;
    serverPort: number | null;
}): string {
    return crypto.createHash('sha256').update(JSON.stringify(identity)).digest('hex');
}
