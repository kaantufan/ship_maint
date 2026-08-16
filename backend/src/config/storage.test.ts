import { describe, expect, it } from 'vitest';
import { loadStorageStartupConfig, validateStorageStartup } from './storage';

const productionStorage = (): NodeJS.ProcessEnv => ({
    NODE_ENV: 'production',
    STORAGE_PROVIDER: 's3',
    S3_BUCKET: 'neryth-app-private',
    S3_REGION: 'us-west-004',
    S3_ENDPOINT: 'https://s3.us-west-004.backblazeb2.com',
    S3_ACCESS_KEY_ID: 'app-key-id',
    S3_SECRET_ACCESS_KEY: 'app-secret-key',
    B2_BUCKET: 'neryth-backup-private',
});

describe('storage startup policy', () => {
    it('defaults to local only outside production', () => {
        expect(loadStorageStartupConfig({ NODE_ENV: 'test' }).provider).toBe('local');
        expect(() => validateStorageStartup({ NODE_ENV: 'production' }))
            .toThrow('LOCAL_STORAGE_PRODUCTION_ENABLED=true');
    });

    it('accepts a complete production S3 configuration with a separate backup bucket', () => {
        expect(validateStorageStartup(productionStorage())).toMatchObject({
            provider: 's3',
            s3: { bucket: 'neryth-app-private', region: 'us-west-004' },
        });
    });

    it('accepts only an explicit volume-backed local production configuration without S3 credentials', () => {
        expect(validateStorageStartup({
            NODE_ENV: 'production',
            STORAGE_PROVIDER: 'local',
            LOCAL_STORAGE_PRODUCTION_ENABLED: 'true',
            UPLOAD_DIR: '/app/uploads',
            B2_BUCKET: 'legacy-recovery-bucket',
        })).toMatchObject({
            provider: 'local',
            localProductionEnabled: true,
            uploadDir: '/app/uploads',
        });

        expect(() => validateStorageStartup({
            NODE_ENV: 'production',
            STORAGE_PROVIDER: 'local',
            UPLOAD_DIR: '/app/uploads',
        })).toThrow('LOCAL_STORAGE_PRODUCTION_ENABLED=true');
        expect(() => validateStorageStartup({
            NODE_ENV: 'production',
            STORAGE_PROVIDER: 'local',
            LOCAL_STORAGE_PRODUCTION_ENABLED: 'true',
            UPLOAD_DIR: '/tmp/uploads',
        })).toThrow('UPLOAD_DIR=/app/uploads');
        expect(() => validateStorageStartup({
            NODE_ENV: 'production',
            STORAGE_PROVIDER: 'local',
            LOCAL_STORAGE_PRODUCTION_ENABLED: 'true',
            UPLOAD_DIR: '/app/uploads',
            S3_ACCESS_KEY_ID: 'ambiguous-provider-key',
        })).toThrow('must be empty');
    });

    it.each([
        ['STORAGE_PROVIDER', 'local'],
        ['S3_BUCKET', ''],
        ['S3_REGION', ''],
        ['S3_ENDPOINT', 'http://objects.example.test'],
        ['S3_ACCESS_KEY_ID', ''],
        ['S3_SECRET_ACCESS_KEY', ''],
        ['B2_BUCKET', ''],
    ])('rejects an unsafe production %s value', (key, value) => {
        expect(() => validateStorageStartup({ ...productionStorage(), [key]: value }))
            .toThrow();
    });

    it('rejects app and recovery data sharing one bucket', () => {
        const env = productionStorage();
        env.B2_BUCKET = env.S3_BUCKET;
        expect(() => validateStorageStartup(env)).toThrow('must be distinct');
    });

    it('rejects alias-only credentials in production but preserves them for development', () => {
        const production = productionStorage();
        delete production.S3_ACCESS_KEY_ID;
        delete production.S3_SECRET_ACCESS_KEY;
        production.S3_ACCESS_KEY = 'legacy-key';
        production.S3_SECRET_KEY = 'legacy-secret';
        expect(() => validateStorageStartup(production)).toThrow('standard S3_ACCESS_KEY_ID');

        expect(validateStorageStartup({
            NODE_ENV: 'development',
            STORAGE_PROVIDER: 's3',
            S3_BUCKET: 'dev-bucket',
            S3_REGION: 'local',
            S3_ACCESS_KEY: 'legacy-key',
            S3_SECRET_KEY: 'legacy-secret',
        }).s3.accessKeyId).toBe('legacy-key');
    });

    it.each([
        'https://user:pass@objects.example.test',
        'https://objects.example.test/path',
        'https://objects.example.test?credential=secret',
        'not-a-url',
    ])('rejects an unsafe production endpoint: %s', (endpoint) => {
        expect(() => validateStorageStartup({ ...productionStorage(), S3_ENDPOINT: endpoint }))
            .toThrow('S3_ENDPOINT');
    });
});
