import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createMobileAttachmentRuntime } from './mobileAttachmentRuntime';

const roots: string[] = [];
function environment(): NodeJS.ProcessEnv {
    const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'mobile-normal-runtime-'));
    fs.chmodSync(root, 0o700);
    roots.push(root);
    return {
        NODE_ENV: 'development', STORAGE_PROVIDER: 'local', UPLOAD_DIR: root,
        MOBILE_ATTACHMENT_PROVIDER: 'local',
        MOBILE_ATTACHMENT_UPLOAD_ORIGIN: 'https://mobile-upload.example.com/',
        MOBILE_ATTACHMENT_UPLOAD_HOSTS: 'mobile-upload.example.com',
        MOBILE_ATTACHMENT_CAPABILITY_SECRET: 'test-only-capability-secret-32-bytes-minimum',
        CLAMAV_HOST: 'scanner.internal', CLAMAV_PORT: '3310',
    };
}
afterEach(() => {
    vi.restoreAllMocks();
    for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});
describe('normal mobile attachment commissioning', () => {
    it('composes real private LOCAL storage and scanner without disposable attestation', () => {
        const runtime = createMobileAttachmentRuntime(environment());
        expect(runtime).not.toBeNull();
        expect(runtime?.allowedUploadHosts).toEqual(['mobile-upload.example.com']);
        expect(runtime?.scanner.scan).toBeTypeOf('function');
        expect(runtime?.provider.recoverInitialization).toBeTypeOf('function');
    });
    it('accepts the owned 0755 shared upload root produced by the standard backend image', () => {
        const env = environment();
        fs.chmodSync(env.UPLOAD_DIR!, 0o755);
        expect(createMobileAttachmentRuntime(env)).not.toBeNull();
        expect(fs.lstatSync(env.UPLOAD_DIR!).mode & 0o777).toBe(0o755);
        expect(fs.lstatSync(path.join(env.UPLOAD_DIR!, 'mobile-private')).mode & 0o777).toBe(0o700);
    });
    it.each([0o757, 0o770])('rejects shared upload root mode %o that grants untrusted write access', (mode) => {
        const env = environment();
        fs.chmodSync(env.UPLOAD_DIR!, mode);
        expect(() => createMobileAttachmentRuntime(env)).toThrow('not writable by group or others');
        expect(fs.existsSync(path.join(env.UPLOAD_DIR!, 'mobile-private'))).toBe(false);
    });
    it('rejects a shared upload root symlink and a symlink in its ancestry', () => {
        const env = environment();
        const parent = environment().UPLOAD_DIR!;
        const alias = path.join(parent, 'shared-link');
        fs.symlinkSync(env.UPLOAD_DIR!, alias);
        expect(() => createMobileAttachmentRuntime({ ...env, UPLOAD_DIR: alias })).toThrow();
        fs.mkdirSync(path.join(env.UPLOAD_DIR!, 'child'), { mode: 0o700 });
        expect(() => createMobileAttachmentRuntime({ ...env, UPLOAD_DIR: path.join(alias, 'child') }))
            .toThrow('must not resolve through a symlink');
    });
    it('rejects a shared upload root owned by another UID', () => {
        const getuid = process.getuid;
        if (typeof getuid !== 'function') throw new Error('Normal LOCAL runtime ownership requires Linux or macOS UID support');
        const currentUid = getuid();
        const env = environment();
        const original = fs.lstatSync;
        vi.spyOn(fs, 'lstatSync').mockImplementation(((candidate: fs.PathLike) => {
            const stat = original(candidate);
            return String(candidate) === env.UPLOAD_DIR
                ? Object.assign(Object.create(Object.getPrototypeOf(stat)), stat, { uid: currentUid + 1 })
                : stat;
        }) as typeof fs.lstatSync);
        expect(() => createMobileAttachmentRuntime(env)).toThrow('must be owned');
    });
    it('keeps the mobile-private child exactly 0700 under an accepted shared root', () => {
        const env = environment();
        fs.chmodSync(env.UPLOAD_DIR!, 0o755);
        fs.mkdirSync(path.join(env.UPLOAD_DIR!, 'mobile-private'), { mode: 0o755 });
        expect(() => createMobileAttachmentRuntime(env)).toThrow('0700');
    });
    it('keeps uncommissioned normal environments disabled', () => {
        expect(createMobileAttachmentRuntime({ NODE_ENV: 'production' })).toBeNull();
    });
    it('rejects partial configuration and unsupported storage before accepting uploads', () => {
        expect(() => createMobileAttachmentRuntime({ MOBILE_ATTACHMENT_PROVIDER: 'local' })).toThrow();
        expect(() => createMobileAttachmentRuntime({ ...environment(), STORAGE_PROVIDER: 's3' })).toThrow();
        expect(() => createMobileAttachmentRuntime({ ...environment(), MOBILE_ATTACHMENT_PROVIDER: 's3' })).toThrow();
    });
    it('requires an explicit HTTPS DNS origin, allowlist, strong secret and safe private root', () => {
        for (const changes of [
            { MOBILE_ATTACHMENT_UPLOAD_ORIGIN: 'http://mobile-upload.example.com/' },
            { MOBILE_ATTACHMENT_UPLOAD_ORIGIN: 'https://127.0.0.1/' },
            { MOBILE_ATTACHMENT_UPLOAD_ORIGIN: 'https://localhost/' },
            { MOBILE_ATTACHMENT_UPLOAD_ORIGIN: 'https://mobile-upload.example.com/path' },
            { MOBILE_ATTACHMENT_UPLOAD_HOSTS: 'other.example.com' },
            { MOBILE_ATTACHMENT_CAPABILITY_SECRET: 'short' },
            { CLAMAV_PORT: '0' },
        ]) expect(() => createMobileAttachmentRuntime({ ...environment(), ...changes })).toThrow();
        const unsafe = environment();
        fs.chmodSync(unsafe.UPLOAD_DIR!, 0o777);
        expect(() => createMobileAttachmentRuntime(unsafe)).toThrow();
    });
});
