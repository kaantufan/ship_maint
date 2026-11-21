import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
    createDisposableMobileE2eAttestation,
    createMobileAttachmentRuntime,
    mobileAuthLimiterPolicy,
    type DisposableMobileE2eAttestation,
} from './mobileAttachmentRuntime';

const roots: string[] = [];

function fixtureEnvironment(nativePlatform: 'NONE' | 'IOS_SIMULATOR' | 'ANDROID_EMULATOR' = 'NONE') {
    const runNonce = crypto.randomBytes(16).toString('hex');
    const runBase = fs.existsSync('/private/tmp') ? '/private/tmp' : '/tmp';
    const root = path.join(fs.realpathSync(runBase), `neryth-mobile-e2e.${runNonce}`);
    fs.mkdirSync(root, { mode: 0o700 });
    roots.push(root);
    const secrets = path.join(root, 'secrets');
    fs.mkdirSync(secrets, { mode: 0o700 });
    const storage = path.join(root, 'storage');
    fs.mkdirSync(storage, { mode: 0o700 });
    const manifest = path.join(root, 'manifest.json');
    const secret = path.join(secrets, 'capability_secret');
    const databaseName = `neryth_mobile_push_race_${runNonce.slice(0, 12)}`;
    const databaseFingerprint = 'f'.repeat(64);
    fs.writeFileSync(secret, 's'.repeat(64), { mode: 0o600 });
    const uploadOrigin = 'https://neryth-runtime.local:3443/';
    fs.writeFileSync(manifest, JSON.stringify({
        schemaVersion: 2,
        runNonce,
        databaseFingerprint,
        nativePlatform,
        uploadHostname: 'neryth-runtime.local',
        uploadOrigin,
        storageRoot: storage,
    }), { mode: 0o600 });
    return {
        NODE_ENV: 'development',
        ALLOW_AUDIT_FIXTURE: 'NERYTH_DISPOSABLE_AUDIT',
        NERYTH_MOBILE_E2E_MODE: 'NERYTH_DISPOSABLE_MOBILE_E2E',
        NERYTH_MOBILE_E2E_MANIFEST: manifest,
        NERYTH_MOBILE_E2E_RUN_NONCE: runNonce,
        NERYTH_MOBILE_E2E_STORAGE_ROOT: storage,
        NERYTH_MOBILE_E2E_UPLOAD_ORIGIN: uploadOrigin,
        NERYTH_MOBILE_E2E_UPLOAD_HOSTNAME: 'neryth-runtime.local',
        NERYTH_MOBILE_E2E_CAPABILITY_SECRET_FILE: secret,
        NERYTH_MOBILE_E2E_NATIVE_PLATFORM: nativePlatform,
        DATABASE_URL: `postgresql://neryth_e2e:password@127.0.0.1:5432/${databaseName}?schema=public`,
        AUDIT_DB_FINGERPRINT: databaseFingerprint,
    };
}

afterEach(() => {
    for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

describe('mobile attachment runtime composition boundary', () => {
    it('keeps normal production/test composition disabled without E2E keys', () => {
        expect(createMobileAttachmentRuntime({ NODE_ENV: 'production' })).toBeNull();
        expect(createMobileAttachmentRuntime({ NODE_ENV: 'test' })).toBeNull();
    });

    it('activates only for a complete development manifest matching the run', () => {
        const runtime = createMobileAttachmentRuntime(fixtureEnvironment());
        expect(runtime?.allowedUploadHosts).toEqual(['neryth-runtime.local']);
        expect(runtime?.provider.initialize).toBeTypeOf('function');
        expect(runtime?.scanner.scan).toBeTypeOf('function');
    });

    it('creates an opaque native capability only for a real native disposable run', () => {
        const native = fixtureEnvironment('ANDROID_EMULATOR');
        const attestation = createDisposableMobileE2eAttestation(native);
        expect(attestation).not.toBeNull();
        expect(mobileAuthLimiterPolicy(attestation)).toEqual({ loginMax: 12 });

        const protocolOnly = fixtureEnvironment('NONE');
        const noneAttestation = createDisposableMobileE2eAttestation(protocolOnly);
        expect(noneAttestation).not.toBeNull();
        expect(mobileAuthLimiterPolicy(noneAttestation)).toEqual({ loginMax: 5 });

        expect(mobileAuthLimiterPolicy(null)).toEqual({ loginMax: 5 });
        expect(mobileAuthLimiterPolicy({} as DisposableMobileE2eAttestation)).toEqual({ loginMax: 5 });
        expect(mobileAuthLimiterPolicy(Object.create(Object.getPrototypeOf(attestation!)) as DisposableMobileE2eAttestation))
            .toEqual({ loginMax: 5 });
    });

    it('binds the manifest native platform to the active environment', () => {
        for (const [manifestPlatform, environmentPlatform] of [
            ['NONE', 'ANDROID_EMULATOR'],
            ['ANDROID_EMULATOR', 'NONE'],
            ['IOS_SIMULATOR', 'ANDROID_EMULATOR'],
        ] as const) {
            const environment = fixtureEnvironment(environmentPlatform);
            const manifest = JSON.parse(fs.readFileSync(environment.NERYTH_MOBILE_E2E_MANIFEST!, 'utf8'));
            manifest.nativePlatform = manifestPlatform;
            fs.writeFileSync(environment.NERYTH_MOBILE_E2E_MANIFEST!, JSON.stringify(manifest), { mode: 0o600 });
            expect(() => createDisposableMobileE2eAttestation(environment)).toThrow('manifest does not match');
        }
    });

    it('throws for partial, production, nonce-mismatched and symlinked configuration', () => {
        const valid = fixtureEnvironment();
        expect(() => createMobileAttachmentRuntime({
            NODE_ENV: 'development',
            NERYTH_MOBILE_E2E_MODE: 'NERYTH_DISPOSABLE_MOBILE_E2E',
        })).toThrow('Partial');
        expect(() => createMobileAttachmentRuntime({ ...valid, NODE_ENV: 'production' })).toThrow('forbidden');
        expect(() => createMobileAttachmentRuntime({ ...valid, NERYTH_MOBILE_E2E_RUN_NONCE: 'b'.repeat(32) })).toThrow('manifest');
        const storageLink = `${valid.NERYTH_MOBILE_E2E_STORAGE_ROOT}-link`;
        fs.symlinkSync(valid.NERYTH_MOBILE_E2E_STORAGE_ROOT, storageLink);
        expect(() => createMobileAttachmentRuntime({ ...valid, NERYTH_MOBILE_E2E_STORAGE_ROOT: storageLink })).toThrow('non-symlink');
        fs.unlinkSync(storageLink);

        const legacy = fixtureEnvironment();
        const legacyManifest = JSON.parse(fs.readFileSync(legacy.NERYTH_MOBILE_E2E_MANIFEST!, 'utf8'));
        legacyManifest.schemaVersion = 1;
        fs.writeFileSync(legacy.NERYTH_MOBILE_E2E_MANIFEST!, JSON.stringify(legacyManifest), { mode: 0o600 });
        expect(() => createMobileAttachmentRuntime(legacy)).toThrow('manifest');
    });

    it('rejects unsafe file modes, ownership, storage placement, origins, manifests and short secrets', () => {
        const relative = fixtureEnvironment();
        expect(() => createMobileAttachmentRuntime({ ...relative, NERYTH_MOBILE_E2E_MANIFEST: 'manifest.json' }))
            .toThrow('absolute paths');

        const badManifestMode = fixtureEnvironment();
        fs.chmodSync(badManifestMode.NERYTH_MOBILE_E2E_MANIFEST, 0o644);
        expect(() => createMobileAttachmentRuntime(badManifestMode)).toThrow('ownership or mode');

        const unsafeStorageMode = fixtureEnvironment();
        fs.chmodSync(unsafeStorageMode.NERYTH_MOBILE_E2E_STORAGE_ROOT, 0o755);
        expect(() => createMobileAttachmentRuntime(unsafeStorageMode)).toThrow('0700');

        const inRepository = fixtureEnvironment();
        expect(() => createMobileAttachmentRuntime({
            ...inRepository,
            NERYTH_MOBILE_E2E_STORAGE_ROOT: path.resolve(__dirname, '..'),
        })).toThrow('outside the repository');

        for (const uploadOrigin of [
            'http://neryth-runtime.local:3443/',
            'https://user:pass@neryth-runtime.local:3443/',
            'https://neryth-runtime.local:3443/path',
            'https://neryth-runtime.example:3443/',
        ]) {
            const invalidOrigin = fixtureEnvironment();
            expect(() => createMobileAttachmentRuntime({ ...invalidOrigin, NERYTH_MOBILE_E2E_UPLOAD_ORIGIN: uploadOrigin }))
                .toThrow('clean allowlisted HTTPS');
        }

        const invalidNonce = fixtureEnvironment();
        expect(() => createMobileAttachmentRuntime({ ...invalidNonce, NERYTH_MOBILE_E2E_RUN_NONCE: 'not-hex' }))
            .toThrow('run nonce is invalid');

        const invalidPlatform = fixtureEnvironment();
        expect(() => createMobileAttachmentRuntime({ ...invalidPlatform, NERYTH_MOBILE_E2E_NATIVE_PLATFORM: 'DESKTOP' }))
            .toThrow('native platform is invalid');

        const invalidManifest = fixtureEnvironment();
        fs.writeFileSync(invalidManifest.NERYTH_MOBILE_E2E_MANIFEST, '{', { mode: 0o600 });
        expect(() => createMobileAttachmentRuntime(invalidManifest)).toThrow(SyntaxError);

        const shortSecret = fixtureEnvironment();
        fs.writeFileSync(shortSecret.NERYTH_MOBILE_E2E_CAPABILITY_SECRET_FILE, 'short', { mode: 0o600 });
        expect(() => createMobileAttachmentRuntime(shortSecret)).toThrow('too short');

        if (typeof process.getuid === 'function') {
            const foreignOwnership = fixtureEnvironment();
            const realLstat = fs.lstatSync;
            vi.spyOn(fs, 'lstatSync').mockImplementation(((candidate: fs.PathLike) => {
                const stat = realLstat(candidate);
                if (String(candidate) === foreignOwnership.NERYTH_MOBILE_E2E_MANIFEST) {
                    return Object.assign(Object.create(Object.getPrototypeOf(stat)), stat, { uid: process.getuid!() + 1 });
                }
                return stat;
            }) as typeof fs.lstatSync);
            expect(() => createMobileAttachmentRuntime(foreignOwnership)).toThrow('owned by the current user');
            vi.restoreAllMocks();
        }
    });

    it('fails closed for the disposable database identity and manifest fingerprint', () => {
        const wrongDatabaseHost = fixtureEnvironment('ANDROID_EMULATOR');
        expect(() => createDisposableMobileE2eAttestation({
            ...wrongDatabaseHost,
            DATABASE_URL: wrongDatabaseHost.DATABASE_URL!.replace('127.0.0.1', 'db.internal'),
        })).toThrow('loopback PostgreSQL');

        const wrongDatabaseName = fixtureEnvironment('ANDROID_EMULATOR');
        expect(() => createDisposableMobileE2eAttestation({
            ...wrongDatabaseName,
            DATABASE_URL: wrongDatabaseName.DATABASE_URL!.replace(/neryth_mobile_push_race_[0-9a-f]{12}/, 'neryth_mobile_push_race_other'),
        })).toThrow('loopback PostgreSQL');

        const invalidFingerprint = fixtureEnvironment('ANDROID_EMULATOR');
        expect(() => createDisposableMobileE2eAttestation({ ...invalidFingerprint, AUDIT_DB_FINGERPRINT: 'not-a-sha256' }))
            .toThrow('database fingerprint is invalid');

        const missingFingerprint = fixtureEnvironment('ANDROID_EMULATOR');
        const { AUDIT_DB_FINGERPRINT: _missing, ...withoutFingerprint } = missingFingerprint;
        expect(() => createDisposableMobileE2eAttestation(withoutFingerprint)).toThrow('database fingerprint is invalid');

        const mismatchedManifest = fixtureEnvironment('ANDROID_EMULATOR');
        const manifestValue = JSON.parse(fs.readFileSync(mismatchedManifest.NERYTH_MOBILE_E2E_MANIFEST!, 'utf8'));
        manifestValue.databaseFingerprint = 'e'.repeat(64);
        fs.writeFileSync(mismatchedManifest.NERYTH_MOBILE_E2E_MANIFEST!, JSON.stringify(manifestValue), { mode: 0o600 });
        expect(() => createDisposableMobileE2eAttestation(mismatchedManifest)).toThrow('manifest does not match');

        const missingPlatform = fixtureEnvironment('ANDROID_EMULATOR');
        const { NERYTH_MOBILE_E2E_NATIVE_PLATFORM: _platform, ...withoutPlatform } = missingPlatform;
        expect(() => createDisposableMobileE2eAttestation(withoutPlatform)).toThrow('Partial');
    });

    it('binds every runtime file and directory to the nonce-derived run topology', () => {
        const alternateManifest = fixtureEnvironment('ANDROID_EMULATOR');
        const extraManifestRoot = path.join(path.dirname(alternateManifest.NERYTH_MOBILE_E2E_MANIFEST!), 'extra');
        fs.mkdirSync(extraManifestRoot, { mode: 0o700 });
        const extraManifest = path.join(extraManifestRoot, 'manifest.json');
        fs.writeFileSync(extraManifest, fs.readFileSync(alternateManifest.NERYTH_MOBILE_E2E_MANIFEST!), { mode: 0o600 });
        expect(() => createDisposableMobileE2eAttestation({
            ...alternateManifest,
            NERYTH_MOBILE_E2E_MANIFEST: extraManifest,
        })).toThrow('active run root manifest');

        const alternateSecret = fixtureEnvironment('ANDROID_EMULATOR');
        const extraSecret = path.join(path.dirname(alternateSecret.NERYTH_MOBILE_E2E_CAPABILITY_SECRET_FILE!), 'other_secret');
        fs.writeFileSync(extraSecret, 's'.repeat(64), { mode: 0o600 });
        expect(() => createDisposableMobileE2eAttestation({
            ...alternateSecret,
            NERYTH_MOBILE_E2E_CAPABILITY_SECRET_FILE: extraSecret,
        })).toThrow('active run secret root');

        const alternateStorage = fixtureEnvironment('ANDROID_EMULATOR');
        const extraStorage = path.join(path.dirname(alternateStorage.NERYTH_MOBILE_E2E_STORAGE_ROOT!), 'other-storage');
        fs.mkdirSync(extraStorage, { mode: 0o700 });
        expect(() => createDisposableMobileE2eAttestation({
            ...alternateStorage,
            NERYTH_MOBILE_E2E_STORAGE_ROOT: extraStorage,
        })).toThrow('active run storage root');
    });

    it('uses the canonical private temporary base available on the host', () => {
        const environment = fixtureEnvironment();
        const runBase = fs.existsSync('/private/tmp') ? '/private/tmp' : '/tmp';
        expect(path.dirname(environment.NERYTH_MOBILE_E2E_MANIFEST!)).toBe(
            path.join(fs.realpathSync(runBase), `neryth-mobile-e2e.${environment.NERYTH_MOBILE_E2E_RUN_NONCE}`),
        );
    });
});
