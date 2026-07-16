import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { LocalStorageService } from './storageService';

describe('LocalStorageService filesystem containment', () => {
    let root: string;
    let outside: string;
    let previousSigningSecret: string | undefined;

    beforeEach(() => {
        root = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-storage-root-'));
        outside = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-storage-outside-'));
        previousSigningSecret = process.env.SIGNED_URL_SECRET;
        process.env.SIGNED_URL_SECRET = 'storage-security-test-signing-secret';
    });

    afterEach(() => {
        fs.rmSync(root, { recursive: true, force: true });
        fs.rmSync(outside, { recursive: true, force: true });
        if (previousSigningSecret === undefined) delete process.env.SIGNED_URL_SECRET;
        else process.env.SIGNED_URL_SECRET = previousSigningSecret;
    });

    it('writes a regular owner-only file inside the canonical root', async () => {
        const service = new LocalStorageService(root);
        const key = await service.upload('tenant', 'documents', 'report.PDF', Buffer.from('safe'), 'application/pdf');
        const storedPath = path.join(root, ...key.split('/'));

        expect(fs.readFileSync(storedPath, 'utf8')).toBe('safe');
        expect(fs.statSync(storedPath).mode & 0o777).toBe(0o600);
    });

    it('refuses a symlinked destination directory outside the canonical root', async () => {
        fs.mkdirSync(path.join(root, 'tenant'));
        fs.symlinkSync(outside, path.join(root, 'tenant', 'documents'));
        const service = new LocalStorageService(root);

        await expect(service.upload('tenant', 'documents', 'report.pdf', Buffer.from('blocked'), 'application/pdf'))
            .rejects.toThrow('Invalid local storage path');
        expect(fs.readdirSync(outside)).toEqual([]);
    });

    it('refuses signed symlinks and traversal without reading or deleting outside files', async () => {
        const outsideFile = path.join(outside, 'secret.pdf');
        fs.writeFileSync(outsideFile, 'outside');
        fs.mkdirSync(path.join(root, 'tenant', 'documents'), { recursive: true });
        fs.symlinkSync(outsideFile, path.join(root, 'tenant', 'documents', 'link.pdf'));
        const service = new LocalStorageService(root);
        const key = 'tenant/documents/link.pdf';
        const expiry = Date.now() + 60_000;
        const signature = crypto
            .createHmac('sha256', process.env.SIGNED_URL_SECRET!)
            .update(`${key}:${expiry}`)
            .digest('hex');

        expect(service.verifyAndGetPath(key, String(expiry), signature)).toBeNull();
        await service.delete(key);
        await service.delete('../outside/secret.pdf');
        expect(fs.readFileSync(outsideFile, 'utf8')).toBe('outside');
    });
});
