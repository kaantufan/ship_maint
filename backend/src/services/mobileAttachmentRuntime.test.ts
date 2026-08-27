import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createMobileAttachmentRuntime } from './mobileAttachmentRuntime';

const roots: string[] = [];

function fixtureEnvironment() {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-mobile-runtime-'));
    fs.chmodSync(root, 0o700);
    roots.push(root);
    const storage = path.join(root, 'storage');
    fs.mkdirSync(storage, { mode: 0o700 });
    const manifest = path.join(root, 'manifest.json');
    const secret = path.join(root, 'secret');
    fs.writeFileSync(secret, 's'.repeat(64), { mode: 0o600 });
    const uploadOrigin = 'https://neryth-runtime.local:3443/';
    fs.writeFileSync(manifest, JSON.stringify({
        schemaVersion: 2,
        runNonce: 'a'.repeat(32),
        uploadHostname: 'neryth-runtime.local',
        uploadOrigin,
        storageRoot: storage,
    }), { mode: 0o600 });
    return {
        NODE_ENV: 'development',
        ALLOW_AUDIT_FIXTURE: 'NERYTH_DISPOSABLE_AUDIT',
        NERYTH_MOBILE_E2E_MODE: 'NERYTH_DISPOSABLE_MOBILE_E2E',
        NERYTH_MOBILE_E2E_MANIFEST: manifest,
        NERYTH_MOBILE_E2E_RUN_NONCE: 'a'.repeat(32),
        NERYTH_MOBILE_E2E_STORAGE_ROOT: storage,
        NERYTH_MOBILE_E2E_UPLOAD_ORIGIN: uploadOrigin,
        NERYTH_MOBILE_E2E_UPLOAD_HOSTNAME: 'neryth-runtime.local',
        NERYTH_MOBILE_E2E_CAPABILITY_SECRET_FILE: secret,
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
});
