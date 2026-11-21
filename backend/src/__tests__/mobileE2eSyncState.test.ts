import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { PrismaClient } from '@prisma/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { deterministicMobileE2eUuid } from '../testing/mobileE2eAccountContract';

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true }); });

async function fixture() {
    const modulePath = '../../prisma/mobile-e2e-fixture';
    const { readMobileE2eSyncState, validateMobileE2eFixtureEnvironment } = await import(modulePath);
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-sync-state-'));
    roots.push(root);
    const nonce = 'a'.repeat(32);
    const id = (label: string) => deterministicMobileE2eUuid(nonce, label);
    const identity = { database: 'neryth_mobile_push_race_test', username: 'fixture', serverAddress: '127.0.0.1', serverPort: 5432 };
    const config = validateMobileE2eFixtureEnvironment({
        NODE_ENV: 'development', ALLOW_AUDIT_FIXTURE: 'NERYTH_DISPOSABLE_AUDIT',
        NERYTH_MOBILE_E2E_MODE: 'NERYTH_DISPOSABLE_MOBILE_E2E',
        NERYTH_MOBILE_E2E_RUN_NONCE: nonce, NERYTH_MOBILE_E2E_NATIVE_PLATFORM: 'IOS_SIMULATOR',
        AUDIT_COMPANY_ID: id('company'), DATABASE_URL: 'postgresql://fixture@127.0.0.1/neryth_mobile_push_race_test',
        AUDIT_DB_FINGERPRINT: crypto.createHash('sha256').update(JSON.stringify(identity)).digest('hex'),
        NERYTH_MOBILE_E2E_MANIFEST: path.join(root, 'manifest.json'),
        NERYTH_MOBILE_E2E_STORAGE_ROOT: root, NERYTH_MOBILE_E2E_UPLOAD_HOSTNAME: 'fixture.local',
        NERYTH_MOBILE_E2E_UPLOAD_ORIGIN: 'https://fixture.local',
    }, 'sync-state');
    const manifest = {
        schemaVersion: 2, runNonce: nonce, nativePlatform: config.nativePlatform,
        companyId: config.companyId, databaseFingerprint: config.expectedFingerprint,
        fixture: { scenarios: { nativeVerification: { baseline: {
            companyId: config.companyId, facilityId: id('facility'), principalId: id('technician'),
        } } } },
    };
    const write = () => fs.writeFileSync(config.manifestPath, JSON.stringify(manifest), { mode: 0o600 });
    write();
    const companies = ['PRIMARY', 'DECOY', 'READ_ONLY', 'PRIVACY'].map((role, index) => ({
        id: [config.companyId, config.decoyCompanyId, config.readOnlyCompanyId, config.privacyCompanyId][index],
        features: { disposableMobileE2e: true, runNonce: nonce, mobileE2eTenantRole: role },
    }));
    const tx = {
        $queryRaw: vi.fn().mockResolvedValue([identity]),
        company: { findMany: vi.fn().mockResolvedValue(companies) },
        mobileSyncBatch: { groupBy: vi.fn().mockResolvedValue([{ status: 'PROCESSING', _count: { _all: 1 } }]) },
        mobileSyncOperation: { groupBy: vi.fn().mockImplementation(async ({ by }: { by: string[] }) => by.length === 1
            ? [{ status: 'APPLIED', _count: { _all: 2 } }]
            : [{ operationType: 'WORK_ORDER_START', status: 'APPLIED', errorCode: null, _count: { _all: 2 } }]) },
    };
    const transaction = vi.fn(async (callback: (client: typeof tx) => unknown) => callback(tx));
    const db = { $transaction: transaction } as unknown as PrismaClient;
    const run = () => readMobileE2eSyncState(config, '2026-01-01T00:00:00.000Z', db);
    return { config, manifest, write, companies, tx, transaction, run, id, db, readMobileE2eSyncState };
}

describe('run-owned aggregate sync diagnostics', () => {
    it('reads only exact baseline scope in one snapshot and returns no row identities or payloads', async () => {
        const f = await fixture();
        const result = await f.run();
        expect(result.batches).toEqual({ ACCEPTED: 0, PROCESSING: 1, COMPLETED: 0 });
        expect(result.operations.APPLIED).toBe(2);
        for (const [model, field] of [[f.tx.mobileSyncBatch, 'acceptedAt'], [f.tx.mobileSyncOperation, 'createdAt']] as const) {
            expect(model.groupBy).toHaveBeenCalledWith({ by: ['status'], _count: { _all: true }, where: {
                companyId: f.config.companyId, facilityId: f.id('facility'), userId: f.id('technician'),
                device: { platform: 'IOS' }, [field]: { gte: new Date('2026-01-01T00:00:00.000Z') },
            } });
        }
        expect(f.transaction).toHaveBeenCalledWith(expect.any(Function), { isolationLevel: 'RepeatableRead', timeout: 10000 });
        expect(Object.keys(result).sort()).toEqual(['batches', 'capturedAt', 'operationOutcomes', 'operations', 'schemaVersion', 'scope', 'status']);
        expect(JSON.stringify(result)).not.toContain(f.config.companyId);
    });

    it('groups known outcome codes under the same bounded native scope', async () => {
        const f = await fixture();
        f.tx.mobileSyncOperation.groupBy.mockResolvedValueOnce([
            { status: 'CONFLICT', _count: { _all: 1 } }, { status: 'REJECTED', _count: { _all: 2 } },
        ]).mockResolvedValueOnce([
            { operationType: 'MEASUREMENT_APPEND', status: 'CONFLICT', errorCode: 'MEASUREMENT_VERSION_CONFLICT', _count: { _all: 1 } },
            { operationType: 'EVIDENCE_DESCRIPTOR_APPEND', status: 'REJECTED', errorCode: 'MOBILE_DEPENDENCY_FAILED', _count: { _all: 2 } },
        ]);
        const result = await f.run();
        expect(result.operationOutcomes).toEqual([
            { operationType: 'MEASUREMENT_APPEND', status: 'CONFLICT', errorCode: 'MEASUREMENT_VERSION_CONFLICT', count: 1 },
            { operationType: 'EVIDENCE_DESCRIPTOR_APPEND', status: 'REJECTED', errorCode: 'MOBILE_DEPENDENCY_FAILED', count: 2 },
        ]);
        expect(f.tx.mobileSyncOperation.groupBy).toHaveBeenLastCalledWith({
            by: ['operationType', 'status', 'errorCode'], _count: { _all: true }, take: 65,
            orderBy: [{ operationType: 'asc' }, { status: 'asc' }, { errorCode: 'asc' }],
            where: { companyId: f.config.companyId, facilityId: f.id('facility'), userId: f.id('technician'),
                device: { platform: 'IOS' }, createdAt: { gte: new Date('2026-01-01T00:00:00.000Z') } },
        });
    });

    it('coalesces secret-bearing unknown names and codes without retaining their content', async () => {
        const f = await fixture();
        f.tx.mobileSyncOperation.groupBy.mockResolvedValueOnce([{ status: 'REJECTED', _count: { _all: 2 } }])
            .mockResolvedValueOnce([
                { operationType: 'secret operation', status: 'REJECTED', errorCode: 'private-token-one', _count: { _all: 1 } },
                { operationType: 'another secret', status: 'REJECTED', errorCode: 'private-token-two', _count: { _all: 1 } },
            ]);
        const result = await f.run();
        expect(result.operationOutcomes).toEqual([{ operationType: 'OTHER', status: 'REJECTED', errorCode: 'OTHER', count: 2 }]);
        expect(JSON.stringify(result)).not.toMatch(/private|secret|token/);
    });

    it.each(['limit', 'unknown status', 'invalid count', 'total mismatch'] as const)('fails closed on outcome %s', async (invalid) => {
        const f = await fixture();
        const row = { operationType: 'WORK_ORDER_START', status: 'APPLIED', errorCode: null, _count: { _all: 2 } };
        const rows = invalid === 'limit' ? Array(65).fill(row)
            : [{ ...row, ...(invalid === 'unknown status' ? { status: 'private-value' } : {}),
                _count: { _all: invalid === 'invalid count' ? -1 : 1 } }];
        f.tx.mobileSyncOperation.groupBy.mockResolvedValueOnce([{ status: 'APPLIED', _count: { _all: 2 } }])
            .mockResolvedValueOnce(rows);
        await expect(f.run()).rejects.toThrow('Mobile E2E sync diagnostic outcome');
    });

    it('represents no rows as zero counts', async () => {
        const f = await fixture();
        f.tx.mobileSyncBatch.groupBy.mockResolvedValue([]);
        f.tx.mobileSyncOperation.groupBy.mockResolvedValue([]);
        const result = await f.run();
        expect([...Object.values(result.batches), ...Object.values(result.operations)]).toEqual(Array(10).fill(0));
    });

    it.each(['runNonce', 'nativePlatform', 'companyId', 'databaseFingerprint'] as const)('rejects foreign manifest %s before queries', async (key) => {
        const f = await fixture();
        f.manifest[key] = 'foreign';
        f.write();
        await expect(f.run()).rejects.toThrow('not owned');
        expect(f.transaction).not.toHaveBeenCalled();
    });

    it('rejects a linked manifest before queries', async () => {
        const f = await fixture();
        const target = `${f.config.manifestPath}.target`;
        fs.renameSync(f.config.manifestPath, target);
        fs.symlinkSync(target, f.config.manifestPath);
        await expect(f.run()).rejects.toThrow('identity is unsafe');
        expect(f.transaction).not.toHaveBeenCalled();
    });

    it.each(['facilityId', 'principalId', 'companyId'] as const)('rejects foreign baseline %s', async (key) => {
        const f = await fixture();
        f.manifest.fixture.scenarios.nativeVerification.baseline[key] = f.id('foreign');
        f.write();
        await expect(f.run()).rejects.toThrow('scope is invalid');
        expect(f.transaction).not.toHaveBeenCalled();
    });

    it('rejects foreign company markers and changed database identity before aggregates', async () => {
        const f = await fixture();
        f.companies[0]!.features.runNonce = 'foreign';
        await expect(f.run()).rejects.toThrow('ownership marker');
        expect(f.tx.mobileSyncBatch.groupBy).not.toHaveBeenCalled();
        f.tx.$queryRaw.mockResolvedValue([{ database: 'foreign' }]);
        await expect(f.run()).rejects.toThrow('fingerprint changed');
    });

    it.each([
        [{ status: 'UNKNOWN', _count: { _all: 1 } }],
        [{ status: 'ACCEPTED', _count: { _all: -1 } }],
        [{ status: 'ACCEPTED', _count: { _all: 1.5 } }],
        [{ status: 'ACCEPTED', _count: { _all: Number.MAX_SAFE_INTEGER + 1 } }],
        [{ status: 'ACCEPTED', _count: { _all: 1 } }, { status: 'ACCEPTED', _count: { _all: 1 } }],
    ])('rejects invalid or duplicate counters %#', async (...rows) => {
        const f = await fixture();
        f.tx.mobileSyncBatch.groupBy.mockResolvedValue(rows);
        await expect(f.run()).rejects.toThrow('counters are invalid');
    });

    it.each(['', 'not-a-date', '2999-01-01T00:00:00.000Z'])('rejects an invalid native start %s', async (start) => {
        const f = await fixture();
        await expect(f.readMobileE2eSyncState(f.config, start, f.db)).rejects.toThrow('scope is invalid');
        expect(f.transaction).not.toHaveBeenCalled();
    });
});
