import { S3Client, PutObjectCommand, GetObjectCommand, DeleteObjectCommand, HeadObjectCommand } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { config } from '../config';
import path from 'path';
import fs from 'fs';
import crypto from 'crypto';
import {
    isProtectedStorageCategory,
    isProtectedStorageKey,
} from '../utils/protectedStorage';

/**
 * Storage service interface — abstracts file storage behind a common API.
 * Supports S3-compatible backends (AWS S3, Hetzner Object Storage, MinIO)
 * and local filesystem for development.
 */
export interface IStorageService {
    upload(tenantId: string, category: string, filename: string, buffer: Buffer, contentType: string): Promise<string>;
    getSignedUrl(key: string, expiresInSeconds?: number): Promise<string>;
    delete(key: string): Promise<void>;
    getFileSize(key: string): Promise<number>;
}

/**
 * S3-compatible storage service.
 * Works with AWS S3, Hetzner Object Storage, MinIO, Cloudflare R2, etc.
 */
export class S3StorageService implements IStorageService {
    private client: S3Client;
    private bucket: string;

    constructor() {
        const s3Config = config.s3;
        if (!s3Config?.bucket || !s3Config?.region) {
            throw new Error('S3 storage configuration is required. Set S3_BUCKET, S3_REGION, S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY environment variables.');
        }

        this.bucket = s3Config.bucket;
        this.client = new S3Client({
            region: s3Config.region,
            endpoint: s3Config.endpoint || undefined,
            forcePathStyle: !!s3Config.endpoint, // Required for MinIO/Hetzner
            credentials: {
                accessKeyId: s3Config.accessKeyId,
                secretAccessKey: s3Config.secretAccessKey,
            },
        });
    }

    async upload(tenantId: string, category: string, filename: string, buffer: Buffer, contentType: string): Promise<string> {
        const ext = path.extname(filename);
        const uniqueName = `${crypto.randomUUID()}${ext}`;
        const key = `${tenantId}/${category}/${uniqueName}`;

        await this.client.send(new PutObjectCommand({
            Bucket: this.bucket,
            Key: key,
            Body: buffer,
            ContentType: contentType,
            // Presigned redirects do not transfer API response headers to the
            // final object response. Set object metadata so browsers/proxies also
            // receive the protected-media cache policy from S3/R2 itself.
            ...(isProtectedStorageCategory(category)
                ? { CacheControl: 'private, no-store' }
                : {}),
            // ServerSideEncryption: 'AES256', // Enable if supported
        }));

        return key;
    }

    async getSignedUrl(key: string, expiresInSeconds: number = 300): Promise<string> {
        const command = new GetObjectCommand({
            Bucket: this.bucket,
            Key: key,
            // Response overrides also protect objects uploaded before the
            // CacheControl metadata policy was introduced.
            ...(isProtectedStorageKey(key)
                ? { ResponseCacheControl: 'private, no-store' }
                : {}),
        });

        return getSignedUrl(this.client, command, { expiresIn: expiresInSeconds });
    }

    async delete(key: string): Promise<void> {
        await this.client.send(new DeleteObjectCommand({
            Bucket: this.bucket,
            Key: key,
        }));
    }

    async getFileSize(key: string): Promise<number> {
        const result = await this.client.send(new HeadObjectCommand({
            Bucket: this.bucket,
            Key: key,
        }));
        return result.ContentLength || 0;
    }
}

/**
 * Local filesystem storage service for development.
 * Stores files in uploads/{tenantId}/{category}/ directory.
 * Signed URLs are simulated using HMAC tokens with expiry.
 */
export class LocalStorageService implements IStorageService {
    private readonly basePath: string;
    private readonly baseRealPath: string;

    constructor(uploadDir: string = config.uploadDir) {
        this.basePath = path.isAbsolute(uploadDir)
            ? uploadDir
            : path.join(process.cwd(), uploadDir);
        
        // Ensure base directory exists
        if (!fs.existsSync(this.basePath)) {
            fs.mkdirSync(this.basePath, { recursive: true });
        }
        this.baseRealPath = fs.realpathSync(this.basePath);
    }

    async upload(tenantId: string, category: string, filename: string, buffer: Buffer, _contentType: string): Promise<string> {
        const safeTenantId = this.assertSafePathSegment(tenantId);
        const safeCategory = this.assertSafePathSegment(category);
        const rawExtension = path.extname(filename);
        const ext = /^\.[a-z0-9]{1,16}$/iu.test(rawExtension) ? rawExtension.toLowerCase() : '';
        const uniqueName = `${crypto.randomUUID()}${ext}`;
        const key = `${safeTenantId}/${safeCategory}/${uniqueName}`;

        const fullDir = this.resolveLexicalKey(`${safeTenantId}/${safeCategory}`);
        if (!fs.existsSync(fullDir)) {
            fs.mkdirSync(fullDir, { recursive: true });
        }
        const realDir = fs.realpathSync(fullDir);
        if (!this.isInsideBase(realDir)) {
            throw new Error('Invalid local storage path');
        }

        const fullPath = path.join(realDir, uniqueName);
        fs.writeFileSync(fullPath, buffer, { flag: 'wx', mode: 0o600 });

        return key;
    }

    async getSignedUrl(key: string, expiresInSeconds: number = 300): Promise<string> {
        this.resolveLexicalKey(key);
        // Generate a signed token for local download
        const expiry = Date.now() + expiresInSeconds * 1000;
        const payload = `${key}:${expiry}`;
        const signature = crypto
            .createHmac('sha256', getSignedUrlSecret())
            .update(payload)
            .digest('hex');

        return `/api/files/download?key=${encodeURIComponent(key)}&expires=${expiry}&sig=${signature}`;
    }

    async delete(key: string): Promise<void> {
        const fullPath = this.resolveExistingFile(key);
        if (fullPath) fs.unlinkSync(fullPath);
    }

    async getFileSize(key: string): Promise<number> {
        const fullPath = this.resolveExistingFile(key);
        if (!fullPath) return 0;
        const stats = fs.statSync(fullPath);
        return stats.size;
    }

    /**
     * Verify a signed URL token and return the file path if valid.
     *
     * P3-06 hardening (12 May 2026):
     *   - HMAC compare uses crypto.timingSafeEqual (was raw `!==` — timing-oracle risk)
     *   - Expiry parsed safely (NaN guard) + max-future-skew guard (anti replay-extension)
     *   - Secret rotated to SIGNED_URL_SECRET (falls back to JWT_SECRET so existing
     *     signed links keep working until env is updated)
     *   - Path traversal guard — final resolved path must stay inside basePath
     */
    verifyAndGetPath(key: string, expires: string, signature: string): string | null {
        // Expiry parsing — strict
        const expiry = parseInt(expires, 10);
        if (!Number.isFinite(expiry)) return null;
        if (Date.now() > expiry) return null;
        // Anti replay-extension: reject expiry more than 24h in the future
        if (expiry > Date.now() + 24 * 60 * 60 * 1000) return null;

        // Signature must be a hex string of the expected length (64 chars = sha256)
        if (typeof signature !== 'string' || !/^[a-f0-9]{64}$/i.test(signature)) {
            return null;
        }

        const payload = `${key}:${expiry}`;
        const expected = crypto
            .createHmac('sha256', getSignedUrlSecret())
            .update(payload)
            .digest('hex');

        // Constant-time compare — length already enforced by regex above, but
        // timingSafeEqual still requires identical buffer length.
        const sigBuf = Buffer.from(signature.toLowerCase(), 'hex');
        const expBuf = Buffer.from(expected, 'hex');
        if (sigBuf.length !== expBuf.length) return null;
        if (!crypto.timingSafeEqual(sigBuf, expBuf)) return null;

        return this.resolveExistingFile(key);
    }

    private assertSafePathSegment(segment: string): string {
        if (
            typeof segment !== 'string' ||
            segment.length === 0 ||
            segment === '.' ||
            segment === '..' ||
            segment.includes('/') ||
            segment.includes('\\') ||
            segment.includes('\0')
        ) {
            throw new Error('Invalid local storage path');
        }
        return segment;
    }

    private resolveLexicalKey(key: string): string {
        if (typeof key !== 'string' || key.length === 0 || path.isAbsolute(key) || key.includes('\0')) {
            throw new Error('Invalid local storage path');
        }
        const segments = key.split(/[\\/]/u);
        if (segments.some((segment) => segment.length === 0 || segment === '.' || segment === '..')) {
            throw new Error('Invalid local storage path');
        }
        const candidate = path.resolve(this.basePath, ...segments);
        if (!this.isInside(this.basePath, candidate)) {
            throw new Error('Invalid local storage path');
        }
        return candidate;
    }

    private resolveExistingFile(key: string): string | null {
        let lexicalPath: string;
        try {
            lexicalPath = this.resolveLexicalKey(key);
        } catch {
            return null;
        }
        if (!fs.existsSync(lexicalPath)) return null;
        const lexicalStats = fs.lstatSync(lexicalPath);
        if (lexicalStats.isSymbolicLink()) return null;
        const realPath = fs.realpathSync(lexicalPath);
        if (!this.isInsideBase(realPath)) return null;
        const realStats = fs.statSync(realPath);
        if (!realStats.isFile()) return null;
        return realPath;
    }

    private isInsideBase(candidate: string): boolean {
        return this.isInside(this.baseRealPath, candidate);
    }

    private isInside(base: string, candidate: string): boolean {
        return candidate === base || candidate.startsWith(`${base}${path.sep}`);
    }
}

/**
 * Get the secret used for signing/verifying local-storage signed URLs.
 * Prefers a dedicated SIGNED_URL_SECRET (defense-in-depth — separate from
 * JWT_SECRET so leaking one does not compromise the other). Falls back to
 * JWT_SECRET so existing deployments continue working without env changes.
 */
function getSignedUrlSecret(): string {
    return process.env.SIGNED_URL_SECRET || config.jwtSecret;
}

/**
 * Factory: creates the appropriate storage service based on config.
 */
let storageInstance: IStorageService | null = null;

export function getStorageService(): IStorageService {
    if (storageInstance) return storageInstance;

    if (config.s3?.bucket) {
        storageInstance = new S3StorageService();
    } else {
        // Using local filesystem storage (set S3_BUCKET for production)
        storageInstance = new LocalStorageService();
    }

    return storageInstance;
}
