import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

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
        schemaVersion: 1,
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
    });
});
