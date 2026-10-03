import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { validateMobileSyncHostileEnvironment } from './mobileSyncHostileTestSupport';

function fixtureUuid(nonce: string, label: string): string {
    const bytes = crypto.createHash('sha256').update(`${nonce}\u0000${label}`).digest().subarray(0, 16);
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = bytes.toString('hex');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

describe('standalone mobile sync PostgreSQL context', () => {
    const runBase = fs.realpathSync(fs.existsSync('/private/tmp') ? '/private/tmp' : '/tmp');
    let runNonce: string;
    let root: string;
    let ownedIdentity: { dev: number; ino: number } | undefined;
    let manifestPath: string;
    let environment: NodeJS.ProcessEnv;
    let manifest: Record<string, unknown>;

    beforeEach(() => {
        ownedIdentity = undefined;
        runNonce = crypto.randomBytes(16).toString('hex');
        root = path.join(runBase, `neryth-mobile-e2e.${runNonce}`);
        fs.mkdirSync(root, { mode: 0o700 });
        const stat = fs.lstatSync(root);
        ownedIdentity = { dev: stat.dev, ino: stat.ino };
        manifestPath = `${root}/manifest.json`;
        const companyId = fixtureUuid(runNonce, 'company');
        const databaseFingerprint = 'b'.repeat(64);
        manifest = {
            schemaVersion: 1,
            runNonce,
            companyId,
            databaseFingerprint,
            fixture: { facilityId: fixtureUuid(runNonce, 'facility') },
        };
        fs.writeFileSync(manifestPath, JSON.stringify(manifest), { mode: 0o600 });
        // Synthetic URL only; these tests never instantiate a database client.
        const url = `postgresql://neryth_e2e:${'x'.repeat(32)}@127.0.0.1:5432/neryth_mobile_push_race_${runNonce.slice(0, 12)}?schema=public`;
        environment = {
            NERYTH_MOBILE_SYNC_HOSTILE_TEST_DATABASE_URL: url,
            NERYTH_MOBILE_SYNC_HOSTILE_TEST_SENTINEL: 'NERYTH_DISPOSABLE_MOBILE_SYNC_HOSTILE',
            NERYTH_MOBILE_SYNC_TEST_MODE: 'NERYTH_DISPOSABLE_MOBILE_E2E',
            NERYTH_MOBILE_SYNC_TEST_RUN_NONCE: runNonce,
            NERYTH_MOBILE_SYNC_TEST_MANIFEST: manifestPath,
            DATABASE_URL: url,
            DIRECT_URL: url,
            AUDIT_COMPANY_ID: companyId,
            AUDIT_DB_FINGERPRINT: databaseFingerprint,
        };
    });

    afterEach(() => {
        if (!ownedIdentity) return;
        const stat = fs.lstatSync(root);
        if (!stat.isDirectory() || stat.isSymbolicLink()
            || stat.dev !== ownedIdentity.dev || stat.ino !== ownedIdentity.ino
            || root !== path.join(runBase, `neryth-mobile-e2e.${runNonce}`)) {
            throw new Error('Refusing cleanup outside the exact newly created unit-test root');
        }
        fs.rmSync(root, { recursive: true });
    });

    it('accepts the exact standalone namespace with the unchanged schema-one ownership contract', () => {
        expect(validateMobileSyncHostileEnvironment(environment)).toEqual({
            databaseUrl: environment.DATABASE_URL,
            databaseFingerprint: manifest.databaseFingerprint,
            runNonce,
            companyId: manifest.companyId,
            decoyCompanyId: fixtureUuid(runNonce, 'decoy-company'),
            facilityId: (manifest.fixture as { facilityId: string }).facilityId,
            manifestPath,
        });
    });

    it('does not consume ambient legacy E2E context when standalone context is complete', () => {
        expect(validateMobileSyncHostileEnvironment({
            ...environment,
            NERYTH_MOBILE_E2E_MODE: 'invalid-legacy-mode',
            NERYTH_MOBILE_E2E_RUN_NONCE: 'invalid-legacy-nonce',
            NERYTH_MOBILE_E2E_MANIFEST: '/not-owned/legacy-manifest.json',
        }).runNonce).toBe(runNonce);
    });

    it('rejects legacy-only context instead of falling back to the attachment runtime namespace', () => {
        expect(() => validateMobileSyncHostileEnvironment({
            ...environment,
            NERYTH_MOBILE_SYNC_TEST_MODE: undefined,
            NERYTH_MOBILE_SYNC_TEST_RUN_NONCE: undefined,
            NERYTH_MOBILE_SYNC_TEST_MANIFEST: undefined,
            NERYTH_MOBILE_E2E_MODE: environment.NERYTH_MOBILE_SYNC_TEST_MODE,
            NERYTH_MOBILE_E2E_RUN_NONCE: runNonce,
            NERYTH_MOBILE_E2E_MANIFEST: manifestPath,
        })).toThrow('exact disposable sentinels');
    });

    it.each(['NERYTH_MOBILE_SYNC_TEST_MODE', 'NERYTH_MOBILE_SYNC_TEST_RUN_NONCE', 'NERYTH_MOBILE_SYNC_TEST_MANIFEST'])(
        'rejects a partial standalone context missing %s even when legacy context is valid', (key) => {
            expect(() => validateMobileSyncHostileEnvironment({
                ...environment,
                [key]: undefined,
                NERYTH_MOBILE_E2E_MODE: 'NERYTH_DISPOSABLE_MOBILE_E2E',
                NERYTH_MOBILE_E2E_RUN_NONCE: runNonce,
                NERYTH_MOBILE_E2E_MANIFEST: manifestPath,
            })).toThrow();
        },
    );

    it.each(['invalid', 'A'.repeat(32), 'a'.repeat(31), 'a'.repeat(65)])('rejects unsafe standalone nonce %s', (nonce) => {
        expect(() => validateMobileSyncHostileEnvironment({ ...environment, NERYTH_MOBILE_SYNC_TEST_RUN_NONCE: nonce }))
            .toThrow('exact disposable sentinels');
    });

    it.each(['NERYTH_MOBILE_SYNC_TEST_MODE', 'NERYTH_MOBILE_SYNC_HOSTILE_TEST_SENTINEL'])(
        'requires the unchanged exact sentinel in %s', (key) => {
            expect(() => validateMobileSyncHostileEnvironment({ ...environment, [key]: 'wrong-sentinel' }))
                .toThrow('exact disposable sentinels');
        },
    );

    it.each([
        ['protocol', 'https:'], ['hostname', 'db.example.test'], ['username', 'postgres'],
        ['password', 'short'], ['pathname', '/neryth_mobile_push_race_foreign'],
        ['search', ''], ['search', '?schema=private'], ['search', '?schema=public&sslmode=require'],
    ] as const)('rejects unsafe PostgreSQL URL %s=%s', (key, value) => {
        const url = new URL(environment.DATABASE_URL!);
        let candidate: string;
        if (key === 'protocol') {
            // URL.protocol ignores switching from a non-special to a special scheme.
            candidate = url.toString().replace(/^postgresql:/, value);
        } else {
            url[key] = value;
            candidate = url.toString();
        }
        expect(() => validateMobileSyncHostileEnvironment({
            ...environment,
            DATABASE_URL: candidate,
            DIRECT_URL: candidate,
            NERYTH_MOBILE_SYNC_HOSTILE_TEST_DATABASE_URL: candidate,
        })).toThrow('exact loopback disposable database');
    });

    it.each(['DATABASE_URL', 'DIRECT_URL'])('requires active isolated Prisma URL equality in %s', (key) => {
        expect(() => validateMobileSyncHostileEnvironment({ ...environment, [key]: undefined }))
            .toThrow('active isolated Prisma URL');
    });

    it.each(['/private/tmp/foreign/manifest.json', 'manifest.json'])('rejects non-owned manifest path %s', (candidate) => {
        expect(() => validateMobileSyncHostileEnvironment({ ...environment, NERYTH_MOBILE_SYNC_TEST_MANIFEST: candidate }))
            .toThrow('exact run-owned path');
    });

    it.each(['directory', 'manifest'])('rejects unsafe %s permissions', (target) => {
        fs.chmodSync(target === 'directory' ? root : manifestPath, target === 'directory' ? 0o755 : 0o644);
        expect(() => validateMobileSyncHostileEnvironment(environment)).toThrow('ownership or permissions');
    });

    it('rejects a symlink manifest without trusting another file', () => {
        const target = `${root}/owned-alternate.json`;
        fs.renameSync(manifestPath, target);
        fs.symlinkSync(target, manifestPath);
        expect(() => validateMobileSyncHostileEnvironment(environment)).toThrow('ownership or permissions');
    });

    it.each([
        { schemaVersion: 2 }, { runNonce: 'c'.repeat(32) }, { companyId: crypto.randomUUID() },
        { fixture: { facilityId: crypto.randomUUID() } }, { databaseFingerprint: 'not-a-fingerprint' },
    ])('rejects mismatched schema/nonce/company/facility/fingerprint %j', (change) => {
        fs.writeFileSync(manifestPath, JSON.stringify({ ...manifest, ...change }));
        expect(() => validateMobileSyncHostileEnvironment(environment)).toThrow('manifest does not match');
    });

    it.each(['AUDIT_COMPANY_ID', 'AUDIT_DB_FINGERPRINT'])('rejects mismatched attestation in %s', (key) => {
        expect(() => validateMobileSyncHostileEnvironment({ ...environment, [key]: 'foreign' }))
            .toThrow('manifest does not match');
    });
});
