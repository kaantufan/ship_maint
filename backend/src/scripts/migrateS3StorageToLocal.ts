import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {
    GetObjectCommand,
    ListObjectsV2Command,
    S3Client,
} from '@aws-sdk/client-s3';
import { assertTenantOwnedStorageKey } from '../services/storageService';

const MAX_OBJECTS = 10_000;
const MAX_PAGES = 1_000;

interface MigrationClient {
    send(command: unknown): Promise<unknown>;
}

interface MigrationInput {
    client: MigrationClient;
    bucket: string;
    targetRoot: string;
    receiptPath: string;
    sourceSha: string;
    budgetBytes: number;
    now?: () => Date;
}

interface MigrationVerificationInput {
    targetRoot: string;
    receiptPath: string;
    sourceSha: string;
    sourceBucketSha256: string;
    budgetBytes: number;
}

interface ListedObject {
    key: string;
    size: number;
}

export interface LocalStorageMigrationReceipt {
    schemaVersion: 1;
    sourceSha: string;
    sourceBucketSha256: string;
    objectCount: number;
    totalBytes: number;
    inventorySha256: string;
    completedAt: string;
}

function currentUid(): number {
    return typeof process.getuid === 'function' ? process.getuid() : -1;
}

function assertSafeDirectory(directory: string): void {
    const resolved = path.resolve(directory);
    if (fs.realpathSync(directory) !== resolved) throw new Error('MIGRATION_DIRECTORY_SYMLINK_REJECTED');
    const stat = fs.lstatSync(directory);
    if (
        !stat.isDirectory()
        || stat.isSymbolicLink()
        || stat.uid !== currentUid()
        || (stat.mode & 0o022) !== 0
    ) throw new Error('MIGRATION_DIRECTORY_UNSAFE');
}

function ensureObjectDirectory(targetRoot: string, key: string): string {
    const segments = key.split('/');
    if (segments.length !== 3) throw new Error('MIGRATION_OBJECT_KEY_INVALID');
    assertTenantOwnedStorageKey(segments[0], key, segments[1]);
    let cursor = path.resolve(targetRoot);
    for (const segment of segments.slice(0, 2)) {
        cursor = path.join(cursor, segment);
        if (!fs.existsSync(cursor)) fs.mkdirSync(cursor, { mode: 0o700 });
        assertSafeDirectory(cursor);
    }
    return path.join(cursor, segments[2]);
}

function sha256(value: Buffer | string): string {
    return crypto.createHash('sha256').update(value).digest('hex');
}

function assertReceiptShape(value: unknown): asserts value is LocalStorageMigrationReceipt {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
        throw new Error('MIGRATION_RECEIPT_INVALID');
    }
    const receipt = value as Record<string, unknown>;
    if (
        Object.keys(receipt).join(',') !== [
            'schemaVersion',
            'sourceSha',
            'sourceBucketSha256',
            'objectCount',
            'totalBytes',
            'inventorySha256',
            'completedAt',
        ].join(',')
        || receipt.schemaVersion !== 1
        || typeof receipt.sourceSha !== 'string'
        || !/^[0-9a-f]{40}$/.test(receipt.sourceSha)
        || typeof receipt.sourceBucketSha256 !== 'string'
        || !/^[0-9a-f]{64}$/.test(receipt.sourceBucketSha256)
        || !Number.isSafeInteger(receipt.objectCount)
        || (receipt.objectCount as number) < 0
        || (receipt.objectCount as number) > MAX_OBJECTS
        || !Number.isSafeInteger(receipt.totalBytes)
        || (receipt.totalBytes as number) < 0
        || typeof receipt.inventorySha256 !== 'string'
        || !/^[0-9a-f]{64}$/.test(receipt.inventorySha256)
        || typeof receipt.completedAt !== 'string'
        || !Number.isFinite(Date.parse(receipt.completedAt))
    ) throw new Error('MIGRATION_RECEIPT_INVALID');
}

function readReceipt(receiptPath: string): LocalStorageMigrationReceipt {
    const noFollow = (fs.constants as typeof fs.constants & { O_NOFOLLOW?: number }).O_NOFOLLOW ?? 0;
    const descriptor = fs.openSync(receiptPath, fs.constants.O_RDONLY | noFollow);
    try {
        const stat = fs.fstatSync(descriptor);
        if (
            !stat.isFile()
            || stat.nlink !== 1
            || stat.uid !== currentUid()
            || (stat.mode & 0o077) !== 0
            || stat.size < 2
            || stat.size > 4096
        ) throw new Error('MIGRATION_RECEIPT_UNSAFE');
        const bytes = Buffer.alloc(stat.size);
        const bytesRead = fs.readSync(descriptor, bytes, 0, bytes.length, 0);
        const after = fs.fstatSync(descriptor);
        if (bytesRead !== bytes.length || after.size !== stat.size || after.ino !== stat.ino) {
            throw new Error('MIGRATION_RECEIPT_CHANGED_DURING_READ');
        }
        const receipt = JSON.parse(bytes.toString('utf8')) as unknown;
        assertReceiptShape(receipt);
        return receipt;
    } finally {
        fs.closeSync(descriptor);
    }
}

function hashOpenFile(descriptor: number, expectedSize: number): string {
    const hash = crypto.createHash('sha256');
    const buffer = Buffer.alloc(64 * 1024);
    let offset = 0;
    while (offset < expectedSize) {
        const bytesRead = fs.readSync(
            descriptor,
            buffer,
            0,
            Math.min(buffer.length, expectedSize - offset),
            offset,
        );
        if (bytesRead < 1) throw new Error('MIGRATION_LOCAL_OBJECT_CHANGED_DURING_READ');
        hash.update(buffer.subarray(0, bytesRead));
        offset += bytesRead;
    }
    return hash.digest('hex');
}

function inventoryLocalStorage(targetRoot: string, budgetBytes: number): {
    objectCount: number;
    totalBytes: number;
    inventorySha256: string;
} {
    assertSafeDirectory(targetRoot);
    const inventory: Array<{ key: string; sha256: string; size: number }> = [];
    let totalBytes = 0;
    const noFollow = (fs.constants as typeof fs.constants & { O_NOFOLLOW?: number }).O_NOFOLLOW ?? 0;
    const tenantNames = fs.readdirSync(targetRoot).sort();
    for (const tenantId of tenantNames) {
        if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,255}$/.test(tenantId)) {
            throw new Error('MIGRATION_LOCAL_INVENTORY_INVALID');
        }
        const tenantPath = path.join(targetRoot, tenantId);
        assertSafeDirectory(tenantPath);
        for (const category of fs.readdirSync(tenantPath).sort()) {
            const categoryPath = path.join(tenantPath, category);
            assertSafeDirectory(categoryPath);
            for (const filename of fs.readdirSync(categoryPath).sort()) {
                const key = `${tenantId}/${category}/${filename}`;
                assertTenantOwnedStorageKey(tenantId, key, category);
                const objectPath = path.join(categoryPath, filename);
                const descriptor = fs.openSync(objectPath, fs.constants.O_RDONLY | noFollow);
                try {
                    const before = fs.fstatSync(descriptor);
                    if (
                        !before.isFile()
                        || before.nlink !== 1
                        || before.uid !== currentUid()
                        || (before.mode & 0o077) !== 0
                    ) throw new Error('MIGRATION_LOCAL_OBJECT_UNSAFE');
                    totalBytes += before.size;
                    if (!Number.isSafeInteger(totalBytes) || totalBytes > budgetBytes) {
                        throw new Error('MIGRATION_STORAGE_BUDGET_EXCEEDED');
                    }
                    const objectSha256 = hashOpenFile(descriptor, before.size);
                    const after = fs.fstatSync(descriptor);
                    if (
                        after.ino !== before.ino
                        || after.size !== before.size
                        || after.mtimeMs !== before.mtimeMs
                        || after.ctimeMs !== before.ctimeMs
                    ) throw new Error('MIGRATION_LOCAL_OBJECT_CHANGED_DURING_READ');
                    inventory.push({ key, sha256: objectSha256, size: before.size });
                } finally {
                    fs.closeSync(descriptor);
                }
                if (inventory.length > MAX_OBJECTS) throw new Error('MIGRATION_OBJECT_BOUND_EXCEEDED');
            }
        }
    }
    return {
        objectCount: inventory.length,
        totalBytes,
        inventorySha256: sha256(
            inventory.map((object) => `${object.key}\0${object.sha256}\0${object.size}\n`).join(''),
        ),
    };
}

async function listObjects(client: MigrationClient, bucket: string, budgetBytes: number): Promise<ListedObject[]> {
    const objects: ListedObject[] = [];
    let continuationToken: string | undefined;
    let previousKey = '';
    let totalBytes = 0;
    for (let pageNumber = 1; pageNumber <= MAX_PAGES; pageNumber += 1) {
        const page = await client.send(new ListObjectsV2Command({
            Bucket: bucket,
            ContinuationToken: continuationToken,
            MaxKeys: 1000,
        })) as {
            Contents?: Array<{ Key?: string; Size?: number }>;
            IsTruncated?: boolean;
            NextContinuationToken?: string;
        };
        for (const object of page.Contents ?? []) {
            const key = object.Key ?? '';
            const size = Number(object.Size);
            if (!key || key <= previousKey || !Number.isSafeInteger(size) || size < 0) {
                throw new Error('MIGRATION_INVENTORY_INVALID');
            }
            const segments = key.split('/');
            if (segments.length !== 3) throw new Error('MIGRATION_OBJECT_KEY_INVALID');
            assertTenantOwnedStorageKey(segments[0], key, segments[1]);
            objects.push({ key, size });
            if (objects.length > MAX_OBJECTS) throw new Error('MIGRATION_OBJECT_BOUND_EXCEEDED');
            totalBytes += size;
            if (!Number.isSafeInteger(totalBytes) || totalBytes > budgetBytes) {
                throw new Error('MIGRATION_STORAGE_BUDGET_EXCEEDED');
            }
            previousKey = key;
        }
        if (!page.IsTruncated) return objects;
        if (!page.NextContinuationToken) throw new Error('MIGRATION_INVENTORY_INVALID');
        continuationToken = page.NextContinuationToken;
    }
    throw new Error('MIGRATION_PAGE_BOUND_EXCEEDED');
}

async function downloadObject(
    client: MigrationClient,
    bucket: string,
    object: ListedObject,
): Promise<Buffer> {
    const response = await client.send(new GetObjectCommand({ Bucket: bucket, Key: object.key })) as {
        ContentLength?: number;
        Body?: { transformToByteArray?: () => Promise<Uint8Array> };
    };
    if (response.ContentLength !== object.size || !response.Body?.transformToByteArray) {
        throw new Error('MIGRATION_OBJECT_READBACK_INVALID');
    }
    const bytes = Buffer.from(await response.Body.transformToByteArray());
    if (bytes.length !== object.size) throw new Error('MIGRATION_OBJECT_READBACK_INVALID');
    return bytes;
}

function writeOrVerifyObject(targetPath: string, bytes: Buffer): void {
    const noFollow = (fs.constants as typeof fs.constants & { O_NOFOLLOW?: number }).O_NOFOLLOW ?? 0;
    if (fs.existsSync(targetPath)) {
        const descriptor = fs.openSync(targetPath, fs.constants.O_RDONLY | noFollow);
        try {
            const stat = fs.fstatSync(descriptor);
            if (!stat.isFile() || stat.nlink !== 1 || stat.uid !== currentUid() || (stat.mode & 0o022) !== 0) {
                throw new Error('MIGRATION_EXISTING_OBJECT_UNSAFE');
            }
            const existing = Buffer.alloc(stat.size);
            const read = fs.readSync(descriptor, existing, 0, existing.length, 0);
            if (read !== existing.length || !crypto.timingSafeEqual(existing, bytes)) {
                throw new Error('MIGRATION_EXISTING_OBJECT_MISMATCH');
            }
            return;
        } finally {
            fs.closeSync(descriptor);
        }
    }
    const descriptor = fs.openSync(
        targetPath,
        fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | noFollow,
        0o600,
    );
    try {
        let offset = 0;
        while (offset < bytes.length) {
            offset += fs.writeSync(descriptor, bytes, offset, bytes.length - offset, offset);
        }
        fs.fsyncSync(descriptor);
    } finally {
        fs.closeSync(descriptor);
    }
}

function publishReceipt(
    receiptPath: string,
    receipt: LocalStorageMigrationReceipt,
): LocalStorageMigrationReceipt {
    const parent = path.dirname(receiptPath);
    assertSafeDirectory(parent);
    const payload = `${JSON.stringify(receipt)}\n`;
    if (fs.existsSync(receiptPath)) {
        const existing = readReceipt(receiptPath);
        const { completedAt: existingCompletedAt, ...existingBinding } = existing;
        const newBinding = { ...receipt } as Partial<LocalStorageMigrationReceipt>;
        delete newBinding.completedAt;
        if (
            !Number.isFinite(Date.parse(existingCompletedAt))
            || JSON.stringify(existingBinding) !== JSON.stringify(newBinding)
        ) throw new Error('MIGRATION_RECEIPT_MISMATCH');
        return existing;
    }
    const temporary = `${receiptPath}.${process.pid}.${crypto.randomUUID()}.tmp`;
    const descriptor = fs.openSync(temporary, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL, 0o600);
    try {
        fs.writeSync(descriptor, payload);
        fs.fsyncSync(descriptor);
    } finally {
        fs.closeSync(descriptor);
    }
    try {
        fs.linkSync(temporary, receiptPath);
        fs.unlinkSync(temporary);
    } catch (error) {
        try {
            fs.unlinkSync(temporary);
        } catch {
            // The original publication error remains authoritative.
        }
        throw error;
    }
    const parentDescriptor = fs.openSync(parent, fs.constants.O_RDONLY);
    try {
        fs.fsyncSync(parentDescriptor);
    } finally {
        fs.closeSync(parentDescriptor);
    }
    return receipt;
}

export function verifyLocalStorageMigration(
    input: MigrationVerificationInput,
): LocalStorageMigrationReceipt {
    if (
        !/^[0-9a-f]{40}$/.test(input.sourceSha)
        || !/^[0-9a-f]{64}$/.test(input.sourceBucketSha256)
        || !Number.isSafeInteger(input.budgetBytes)
        || input.budgetBytes < 1
    ) throw new Error('MIGRATION_CONFIG_INVALID');
    const receipt = readReceipt(input.receiptPath);
    if (
        receipt.sourceSha !== input.sourceSha
        || receipt.sourceBucketSha256 !== input.sourceBucketSha256
        || receipt.totalBytes > input.budgetBytes
    ) throw new Error('MIGRATION_RECEIPT_MISMATCH');
    const inventory = inventoryLocalStorage(input.targetRoot, input.budgetBytes);
    if (
        receipt.objectCount !== inventory.objectCount
        || receipt.totalBytes !== inventory.totalBytes
        || receipt.inventorySha256 !== inventory.inventorySha256
    ) throw new Error('MIGRATION_LOCAL_INVENTORY_MISMATCH');
    return receipt;
}

export async function migrateS3StorageToLocal(input: MigrationInput): Promise<LocalStorageMigrationReceipt> {
    if (!/^[0-9a-f]{40}$/.test(input.sourceSha)) throw new Error('MIGRATION_SOURCE_SHA_INVALID');
    if (!input.bucket || !Number.isSafeInteger(input.budgetBytes) || input.budgetBytes < 1) {
        throw new Error('MIGRATION_CONFIG_INVALID');
    }
    assertSafeDirectory(input.targetRoot);
    if (fs.existsSync(input.receiptPath)) {
        return verifyLocalStorageMigration({
            targetRoot: input.targetRoot,
            receiptPath: input.receiptPath,
            sourceSha: input.sourceSha,
            sourceBucketSha256: sha256(input.bucket),
            budgetBytes: input.budgetBytes,
        });
    }
    if (fs.readdirSync(input.targetRoot).length !== 0) {
        throw new Error('MIGRATION_TARGET_NOT_EMPTY');
    }
    const objects = await listObjects(input.client, input.bucket, input.budgetBytes);
    const inventory: Array<{ key: string; sha256: string; size: number }> = [];
    for (const object of objects) {
        const bytes = await downloadObject(input.client, input.bucket, object);
        const targetPath = ensureObjectDirectory(input.targetRoot, object.key);
        writeOrVerifyObject(targetPath, bytes);
        inventory.push({ key: object.key, sha256: sha256(bytes), size: bytes.length });
    }
    const totalBytes = inventory.reduce((sum, object) => sum + object.size, 0);
    const receipt: LocalStorageMigrationReceipt = {
        schemaVersion: 1,
        sourceSha: input.sourceSha,
        sourceBucketSha256: sha256(input.bucket),
        objectCount: inventory.length,
        totalBytes,
        inventorySha256: sha256(inventory.map((object) => `${object.key}\0${object.sha256}\0${object.size}\n`).join('')),
        completedAt: (input.now ?? (() => new Date()))().toISOString(),
    };
    return publishReceipt(input.receiptPath, receipt);
}

export async function runS3StorageMigrationProcess(): Promise<void> {
    const sourceSha = (process.env.STORAGE_MIGRATION_SOURCE_RELEASE_SHA || '').trim().toLowerCase();
    const sourceBucketSha256 = (process.env.STORAGE_MIGRATION_SOURCE_BUCKET_SHA256 || '').trim().toLowerCase();
    const receiptPath = process.env.STORAGE_MIGRATION_RECEIPT_PATH
        || '/state/app-storage-local-migration.json';
    const targetRoot = process.env.UPLOAD_DIR || '/app/uploads';
    const budgetBytes = Number(process.env.STORAGE_BUDGET_HARD_LIMIT_BYTES);
    if (process.argv.slice(2).includes('--verify-local')) {
        const receipt = verifyLocalStorageMigration({
            targetRoot,
            receiptPath,
            sourceSha,
            sourceBucketSha256,
            budgetBytes,
        });
        process.stdout.write(`${JSON.stringify(receipt)}\n`);
        return;
    }
    if (process.env.CUTOVER_WRITE_MODE !== 'blocked') throw new Error('MIGRATION_REQUIRES_BLOCKED_WRITES');
    if (sourceSha !== (process.env.NERYTH_RELEASE_SHA || '').trim().toLowerCase()) {
        throw new Error('MIGRATION_RELEASE_SHA_MISMATCH');
    }
    const bucket = process.env.S3_BUCKET || '';
    if (sha256(bucket) !== sourceBucketSha256) throw new Error('MIGRATION_SOURCE_BUCKET_MISMATCH');
    const client = new S3Client({
        region: process.env.S3_REGION,
        endpoint: process.env.S3_ENDPOINT,
        forcePathStyle: Boolean(process.env.S3_ENDPOINT),
        credentials: {
            accessKeyId: process.env.S3_ACCESS_KEY_ID || '',
            secretAccessKey: process.env.S3_SECRET_ACCESS_KEY || '',
        },
    });
    const receipt = await migrateS3StorageToLocal({
        client,
        bucket,
        targetRoot,
        receiptPath,
        sourceSha,
        budgetBytes,
    });
    process.stdout.write(`${JSON.stringify(receipt)}\n`);
}

if (require.main === module) {
    void runS3StorageMigrationProcess().catch(() => {
        process.stderr.write('S3_STORAGE_LOCAL_MIGRATION_FAILED\n');
        process.exitCode = 1;
    });
}
