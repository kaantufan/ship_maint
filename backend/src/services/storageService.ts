import { S3Client, PutObjectCommand, GetObjectCommand, DeleteObjectCommand, ListObjectsV2Command, HeadObjectCommand } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { config } from '../config';
import path from 'path';
import fs from 'fs';
import crypto from 'crypto';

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
            // ServerSideEncryption: 'AES256', // Enable if supported
        }));

        return key;
    }

    async getSignedUrl(key: string, expiresInSeconds: number = 300): Promise<string> {
        const command = new GetObjectCommand({
            Bucket: this.bucket,
            Key: key,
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
    private basePath: string;

    constructor() {
        this.basePath = path.isAbsolute(config.uploadDir)
            ? config.uploadDir
            : path.join(process.cwd(), config.uploadDir);
        
        // Ensure base directory exists
        if (!fs.existsSync(this.basePath)) {
            fs.mkdirSync(this.basePath, { recursive: true });
        }
    }

    async upload(tenantId: string, category: string, filename: string, buffer: Buffer, contentType: string): Promise<string> {
        const ext = path.extname(filename);
        const uniqueName = `${crypto.randomUUID()}${ext}`;
        const key = `${tenantId}/${category}/${uniqueName}`;

        const fullDir = path.join(this.basePath, tenantId, category);
        if (!fs.existsSync(fullDir)) {
            fs.mkdirSync(fullDir, { recursive: true });
        }

        const fullPath = path.join(this.basePath, key);
        fs.writeFileSync(fullPath, buffer);

        return key;
    }

    async getSignedUrl(key: string, expiresInSeconds: number = 300): Promise<string> {
        // Generate a signed token for local download
        const expiry = Date.now() + expiresInSeconds * 1000;
        const payload = `${key}:${expiry}`;
        const signature = crypto
            .createHmac('sha256', config.jwtSecret)
            .update(payload)
            .digest('hex');

        return `/api/files/download?key=${encodeURIComponent(key)}&expires=${expiry}&sig=${signature}`;
    }

    async delete(key: string): Promise<void> {
        const fullPath = path.join(this.basePath, key);
        if (fs.existsSync(fullPath)) {
            fs.unlinkSync(fullPath);
        }
    }

    async getFileSize(key: string): Promise<number> {
        const fullPath = path.join(this.basePath, key);
        if (!fs.existsSync(fullPath)) return 0;
        const stats = fs.statSync(fullPath);
        return stats.size;
    }

    /**
     * Verify a signed URL token and return the file path if valid.
     */
    verifyAndGetPath(key: string, expires: string, signature: string): string | null {
        const expiry = parseInt(expires, 10);
        if (Date.now() > expiry) return null;

        const payload = `${key}:${expiry}`;
        const expected = crypto
            .createHmac('sha256', config.jwtSecret)
            .update(payload)
            .digest('hex');

        if (signature !== expected) return null;

        const fullPath = path.join(this.basePath, key);
        if (!fs.existsSync(fullPath)) return null;

        return fullPath;
    }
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
