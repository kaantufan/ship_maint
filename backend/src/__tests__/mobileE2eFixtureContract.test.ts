import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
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
        const durable = [
            { id: 'durable-operation-1', operationType: 'WORK_ORDER_START' },
            { id: 'durable-operation-2', operationType: 'CHECKLIST_ITEM_CAS' },
        ];
        const event = (operationId: string | null, audienceType = 'FACILITY', audienceUserId: string | null = null) => (
            { operationId, audienceType, audienceUserId }
        );
        expect(assertNativeChangeEventOperationIds(durable, [
            event('durable-operation-1'),
            event('durable-operation-1', 'ASSIGNEE', 'technician-1'),
            event('durable-operation-1', 'REQUESTER', 'requester-1'),
            event('durable-operation-2'),
        ])).toEqual({
            totalEvents: 4,
            expectedOperationIds: ['durable-operation-1', 'durable-operation-2'],
            observedOperationIds: ['durable-operation-1', 'durable-operation-2'],
            multiplicities: { 'durable-operation-1': 3, 'durable-operation-2': 1 },
        });
        for (const invalid of [
            [event('durable-operation-1'), event('durable-operation-1', 'ASSIGNEE', 'technician-1')],
            [event('durable-operation-1'), event('wire-op-id')],
            [event('durable-operation-1'), event(null)],
            [event('durable-operation-1'), event('durable-operation-1')],
        ]) expect(() => assertNativeChangeEventOperationIds(durable, invalid)).toThrow(/change feed/);
    });

    it('resolves only real non-symlink attachment objects beneath the exact objects root', () => {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-native-objects-'));
        try {
            const nested = path.join(root, 'objects', 'company');
            fs.mkdirSync(nested, { recursive: true });
            const valid = path.join(nested, 'attachment.jpg');
            fs.writeFileSync(valid, 'jpeg');
            expect(resolveNativeAttachmentObjectPath(root, 'company/attachment.jpg')).toBe(fs.realpathSync(valid));
            for (const key of ['', '../peer.jpg', '../../foreign', '/private/tmp/foreign', 'company/../attachment.jpg', 'company/%2e%2e/foreign']) {
                expect(() => resolveNativeAttachmentObjectPath(root, key)).toThrow(/unsafe|escaped/);
            }
            const outside = path.join(root, 'outside');
            fs.mkdirSync(outside);
            fs.writeFileSync(path.join(outside, 'foreign.jpg'), 'foreign');
            fs.symlinkSync(outside, path.join(root, 'objects', 'linked'));
            expect(() => resolveNativeAttachmentObjectPath(root, 'linked/foreign.jpg')).toThrow(/symlink/);
        } finally {
            fs.rmSync(root, { recursive: true, force: true });
        }
    });
});
