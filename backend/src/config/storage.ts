export type StorageProvider = 'local' | 's3';

export interface StorageStartupConfig {
    provider: StorageProvider;
    localProductionEnabled: boolean;
    uploadDir: string;
    s3: {
        bucket: string;
        region: string;
        endpoint: string;
        accessKeyId: string;
        secretAccessKey: string;
    };
}

function configuredProvider(env: NodeJS.ProcessEnv): StorageProvider {
    const raw = (env.STORAGE_PROVIDER || '').trim().toLowerCase();
    if (!raw) {
        return 'local';
    }
    if (raw !== 'local' && raw !== 's3') {
        throw new Error('STORAGE_PROVIDER must be either local or s3.');
    }
    return raw;
}

export function loadStorageStartupConfig(env: NodeJS.ProcessEnv = process.env): StorageStartupConfig {
    return {
        provider: configuredProvider(env),
        localProductionEnabled: env.LOCAL_STORAGE_PRODUCTION_ENABLED === 'true',
        uploadDir: (env.UPLOAD_DIR || '').trim(),
        s3: {
            bucket: (env.S3_BUCKET || '').trim(),
            region: (env.S3_REGION || '').trim(),
            endpoint: (env.S3_ENDPOINT || '').trim(),
            accessKeyId: (env.S3_ACCESS_KEY_ID || env.S3_ACCESS_KEY || '').trim(),
            secretAccessKey: (env.S3_SECRET_ACCESS_KEY || env.S3_SECRET_KEY || '').trim(),
        },
    };
}

function assertProductionEndpoint(endpoint: string): void {
    let parsed: URL;
    try {
        parsed = new URL(endpoint);
    } catch {
        throw new Error('S3_ENDPOINT must be an absolute HTTPS URL in production.');
    }
    if (
        parsed.protocol !== 'https:'
        || !parsed.hostname
        || parsed.username
        || parsed.password
        || parsed.search
        || parsed.hash
        || (parsed.pathname && parsed.pathname !== '/')
    ) {
        throw new Error('S3_ENDPOINT must be an absolute credential-free HTTPS origin in production.');
    }
}

export function validateStorageStartup(env: NodeJS.ProcessEnv = process.env): StorageStartupConfig {
    const storage = loadStorageStartupConfig(env);
    const required = [
        ['S3_BUCKET', storage.s3.bucket],
        ['S3_REGION', storage.s3.region],
        ['S3_ACCESS_KEY_ID', storage.s3.accessKeyId],
        ['S3_SECRET_ACCESS_KEY', storage.s3.secretAccessKey],
    ] as const;

    if (storage.provider === 's3') {
        const missing = required.find(([, value]) => !value)?.[0];
        if (missing) throw new Error(`${missing} is required when STORAGE_PROVIDER=s3.`);
    }

    if (env.NODE_ENV !== 'production') return storage;

    if (storage.provider === 'local') {
        if (!storage.localProductionEnabled) {
            throw new Error('Production local storage requires LOCAL_STORAGE_PRODUCTION_ENABLED=true.');
        }
        if (storage.uploadDir !== '/app/uploads') {
            throw new Error('Production local storage requires UPLOAD_DIR=/app/uploads.');
        }
        for (const variable of [
            'S3_BUCKET',
            'S3_REGION',
            'S3_ENDPOINT',
            'S3_ACCESS_KEY_ID',
            'S3_SECRET_ACCESS_KEY',
            'S3_ACCESS_KEY',
            'S3_SECRET_KEY',
        ]) {
            if ((env[variable] || '').trim()) {
                throw new Error(`${variable} must be empty when production STORAGE_PROVIDER=local.`);
            }
        }
        return storage;
    }
    if (!env.S3_ACCESS_KEY_ID || !env.S3_SECRET_ACCESS_KEY) {
        throw new Error('Production storage requires the standard S3_ACCESS_KEY_ID and S3_SECRET_ACCESS_KEY names.');
    }
    assertProductionEndpoint(storage.s3.endpoint);
    const backupBucket = (env.B2_BUCKET || '').trim();
    if (!backupBucket) {
        throw new Error('B2_BUCKET is required so production can prove app and backup bucket separation.');
    }
    if (backupBucket === storage.s3.bucket) {
        throw new Error('S3_BUCKET and B2_BUCKET must be distinct production buckets.');
    }
    return storage;
}
