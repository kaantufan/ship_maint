import { afterEach, describe, expect, it, vi } from 'vitest';

const { getS3PrivateObjectStore } = vi.hoisted(() => ({ getS3PrivateObjectStore: vi.fn() }));
vi.mock('./storageService', async (importOriginal) => ({
    ...(await importOriginal<typeof import('./storageService')>()),
    getS3PrivateObjectStore,
}));

import { createMobileAttachmentRuntime } from './mobileAttachmentRuntime';

function environment(): NodeJS.ProcessEnv {
    return {
        NODE_ENV: 'development', STORAGE_PROVIDER: 's3',
        S3_BUCKET: 'private-bucket', S3_REGION: 'eu-central-1', S3_ACCESS_KEY_ID: 'key', S3_SECRET_ACCESS_KEY: 'secret',
        MOBILE_ATTACHMENT_PROVIDER: 's3',
        MOBILE_ATTACHMENT_UPLOAD_ORIGIN: 'https://mobile-upload.example.com/',
        MOBILE_ATTACHMENT_UPLOAD_HOSTS: 'mobile-upload.example.com',
        MOBILE_ATTACHMENT_CAPABILITY_SECRET: 'test-only-capability-secret-32-bytes-minimum',
        CLAMAV_HOST: 'scanner.internal', CLAMAV_PORT: '3310',
    };
}
afterEach(() => vi.clearAllMocks());

describe('normal mobile attachment commissioning on S3', () => {
    it('composes the S3 provider, shared budget and real scanner when STORAGE_PROVIDER=s3', () => {
        const withWriteBudget = vi.fn();
        getS3PrivateObjectStore.mockReturnValue({ client: { send: vi.fn() }, bucket: 'private-bucket', withWriteBudget });
        const runtime = createMobileAttachmentRuntime(environment());
        expect(runtime?.allowedUploadHosts).toEqual(['mobile-upload.example.com']);
        expect(runtime?.scanner.scan).toBeTypeOf('function');
        expect(runtime?.receivePart).toBeTypeOf('function');
        expect(runtime?.authorizePart).toBeTypeOf('function');
        expect(runtime?.provider.recoverInitialization).toBeTypeOf('function');
        expect(getS3PrivateObjectStore).toHaveBeenCalledOnce();
    });
    it('fails closed when the provider and storage kinds disagree or S3 is not configured', () => {
        expect(() => createMobileAttachmentRuntime({ ...environment(), MOBILE_ATTACHMENT_PROVIDER: 'local' })).toThrow('LOCAL attachments require STORAGE_PROVIDER=local');
        expect(() => createMobileAttachmentRuntime({ ...environment(), STORAGE_PROVIDER: 'local' })).toThrow('S3 attachments require STORAGE_PROVIDER=s3');
        expect(() => createMobileAttachmentRuntime({ ...environment(), S3_BUCKET: '' })).toThrow('S3_BUCKET is required');
        expect(() => createMobileAttachmentRuntime({ ...environment(), MOBILE_ATTACHMENT_PROVIDER: 'gcs' })).toThrow('configuration is incomplete');
        expect(getS3PrivateObjectStore).not.toHaveBeenCalled();
    });
    it('keeps the upload origin, allowlist, secret and scanner requirements', () => {
        getS3PrivateObjectStore.mockReturnValue({ client: { send: vi.fn() }, bucket: 'b', withWriteBudget: vi.fn() });
        for (const changes of [
            { MOBILE_ATTACHMENT_UPLOAD_ORIGIN: 'http://mobile-upload.example.com/' },
            { MOBILE_ATTACHMENT_UPLOAD_ORIGIN: 'https://127.0.0.1/' },
            { MOBILE_ATTACHMENT_UPLOAD_HOSTS: 'other.example.com' },
            { MOBILE_ATTACHMENT_CAPABILITY_SECRET: 'short' },
            { MOBILE_ATTACHMENT_CAPABILITY_SECRET: 'x'.repeat(40), JWT_SECRET: 'x'.repeat(40) },
            { CLAMAV_HOST: '' },
            { CLAMAV_PORT: '0' },
        ]) expect(() => createMobileAttachmentRuntime({ ...environment(), ...changes })).toThrow();
    });
});
