import crypto from 'node:crypto';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import {
    assertNativeChangeEventOperationIds,
    resolveNativeAttachmentObjectPath,
} from '../services/mobileE2eVerification';

function uuid(runNonce: string) {
    const bytes = crypto.createHash('sha256').update(`${runNonce}\u0000company`).digest().subarray(0, 16);
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = bytes.toString('hex');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function validEnvironment(): NodeJS.ProcessEnv {
    const nonce = 'a'.repeat(32);
    return {
        ...process.env,
        NODE_ENV: 'development',
        ALLOW_AUDIT_FIXTURE: 'NERYTH_DISPOSABLE_AUDIT',
        NERYTH_MOBILE_E2E_MODE: 'NERYTH_DISPOSABLE_MOBILE_E2E',
        NERYTH_MOBILE_E2E_RUN_NONCE: nonce,
        AUDIT_COMPANY_ID: uuid(nonce),
        AUDIT_USER_PASSWORD: 'disposable-password-Aa1!',
        DATABASE_URL: 'postgresql://e2e:secret@127.0.0.1:55432/neryth_mobile_push_race_test',
        AUDIT_DB_FINGERPRINT: 'b'.repeat(64),
        NERYTH_MOBILE_E2E_MANIFEST: '/private/tmp/neryth-mobile-e2e.test/manifest.json',
        NERYTH_MOBILE_E2E_STORAGE_ROOT: '/private/tmp/neryth-mobile-e2e.test/storage',
        NERYTH_MOBILE_E2E_UPLOAD_HOSTNAME: 'neryth-e2e.local',
        NERYTH_MOBILE_E2E_UPLOAD_ORIGIN: 'https://neryth-e2e.local:3443/',
    };
}

function execute(change: NodeJS.ProcessEnv) {
    return spawnSync(
        process.execPath,
        [path.resolve(__dirname, '../../node_modules/ts-node/dist/bin.js'), 'prisma/mobile-e2e-fixture.ts', 'create'],
        { cwd: path.resolve(__dirname, '../..'), env: { ...validEnvironment(), ...change }, encoding: 'utf8', timeout: 10_000 },
    );
}

describe('mobile E2E fixture environment contract', () => {
    it.each([
        ['production', { NODE_ENV: 'production' }, 'sentinels'],
        ['sentinel', { ALLOW_AUDIT_FIXTURE: 'yes' }, 'sentinels'],
        ['database host', { DATABASE_URL: 'postgresql://e2e:secret@db.internal:5432/neryth_mobile_push_race_test' }, 'loopback'],
        ['database name', { DATABASE_URL: 'postgresql://e2e:secret@127.0.0.1:5432/neryth' }, 'loopback'],
        ['company', { AUDIT_COMPANY_ID: crypto.randomUUID() }, 'run-owned'],
        ['origin', { NERYTH_MOBILE_E2E_UPLOAD_ORIGIN: 'http://neryth-e2e.local:3443/' }, 'origin'],
    ])('rejects unsafe %s configuration before database access', (_label, change, message) => {
        const result = execute(change);
        expect(result.status).not.toBe(0);
        expect(result.stderr).toContain(message);
        expect(result.stderr).not.toContain('Can\'t reach database server');
    });

    it('binds native change events to durable database operation IDs rather than wire opIds', () => {
        const durableIds = ['durable-operation-1', 'durable-operation-2'];
        expect(assertNativeChangeEventOperationIds(durableIds, [
            'durable-operation-1', 'durable-operation-1', 'durable-operation-1',
            'durable-operation-2', 'durable-operation-2', 'durable-operation-2',
        ])).toBe(6);
        expect(() => assertNativeChangeEventOperationIds(durableIds, [
            'wire-op-id', 'wire-op-id', 'wire-op-id', 'wire-op-id', 'wire-op-id', 'wire-op-id',
        ])).toThrow(/durable operation identity/);
    });

    it('resolves only attachment objects beneath the run-owned storage root', () => {
        expect(resolveNativeAttachmentObjectPath('/private/tmp/run/storage', 'company/attachment.jpg'))
            .toBe('/private/tmp/run/storage/objects/company/attachment.jpg');
        expect(() => resolveNativeAttachmentObjectPath('/private/tmp/run/storage', '../../foreign'))
            .toThrow(/escaped run storage/);
    });
});
