import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    RELEASE_LOAD_IDENTITY_COUNT,
    RELEASE_LOAD_PROFILE_NAME,
    createReleaseLoadProfile,
} from './releaseLoadProfile';

const temporaryDirectories: string[] = [];

function ownedSecretFile(value = 'a'.repeat(64)): string {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-release-load-profile-'));
    temporaryDirectories.push(directory);
    fs.chmodSync(directory, 0o700);
    const file = path.join(directory, 'release-load-sentinel');
    fs.writeFileSync(file, `${value}\n`, { mode: 0o600 });
    fs.chmodSync(file, 0o600);
    return file;
}

function validConfiguration() {
    const sentinel = 'a'.repeat(64);
    const sentinelPath = ownedSecretFile(sentinel);
    const sentinelHash = crypto.createHash('sha256').update(sentinel).digest('hex');
    const expectedSha = 'b'.repeat(40);
    const companyId = 'codex-audit-release-load-profile';
    const runNonce = 'c'.repeat(64);
    const databaseFingerprint = 'd'.repeat(64);
    const backendPort = 43123;
    return {
        sentinel,
        environment: {
            NODE_ENV: 'production',
            ALLOW_RELEASE_REHEARSAL_FIXTURE: 'NERYTH_DISPOSABLE_RELEASE',
            PORT: String(backendPort),
            NERYTH_RELEASE_LOAD_PROFILE: RELEASE_LOAD_PROFILE_NAME,
            NERYTH_RELEASE_EXPECTED_SHA: expectedSha,
            NERYTH_RELEASE_LOAD_SENTINEL_FILE: sentinelPath,
            AUDIT_COMPANY_ID: companyId,
            AUDIT_EMAIL_SUFFIX: 'release-load-profile',
            AUDIT_RUN_NONCE: runNonce,
            AUDIT_DB_FINGERPRINT: databaseFingerprint,
        },
        attestation: {
            schemaVersion: 2,
            backendHost: '127.0.0.1',
            backendPort,
            expectedSha,
            loadProfile: RELEASE_LOAD_PROFILE_NAME,
            companyId,
            runNonce,
            databaseFingerprint,
            sentinelHash,
            loadIdentityCount: RELEASE_LOAD_IDENTITY_COUNT,
        },
    };
}

afterEach(() => {
    for (const directory of temporaryDirectories.splice(0)) {
        fs.rmSync(directory, { recursive: true, force: true });
    }
});

describe('release load profile', () => {
    it('is disabled when the guarded load profile is entirely absent', () => {
        const profile = createReleaseLoadProfile({ NODE_ENV: 'production', PORT: '3001' }, undefined);
        expect(profile.enabled).toBe(false);
        expect(profile.shouldBypassGlobalLimiter({ method: 'GET', path: '/api/v1/facilities', headers: {} })).toBe(false);
    });

    it('fails closed for every partial, non-production, or non-loopback activation', () => {
        const valid = validConfiguration();
        const cases = [
            { env: { ...valid.environment, NODE_ENV: 'development' }, attestation: valid.attestation },
            { env: { ...valid.environment, NERYTH_RELEASE_EXPECTED_SHA: 'e'.repeat(40) }, attestation: valid.attestation },
            { env: { ...valid.environment, AUDIT_COMPANY_ID: 'ordinary-production' }, attestation: valid.attestation },
            { env: { ...valid.environment, AUDIT_RUN_NONCE: 'e'.repeat(64) }, attestation: valid.attestation },
            { env: { ...valid.environment, AUDIT_DB_FINGERPRINT: 'e'.repeat(64) }, attestation: valid.attestation },
            { env: { ...valid.environment }, attestation: { ...valid.attestation, backendHost: '0.0.0.0' } },
            { env: { ...valid.environment }, attestation: { ...valid.attestation, loadIdentityCount: 99 } },
            { env: { ...valid.environment, NERYTH_RELEASE_LOAD_SENTINEL_FILE: undefined }, attestation: valid.attestation },
            { env: { ...valid.environment }, attestation: undefined },
        ];
        for (const entry of cases) {
            expect(() => createReleaseLoadProfile(entry.env, entry.attestation)).toThrow(/release load profile/i);
        }
    });

    it('activates only after exact database and dataset attestation', async () => {
        const valid = validConfiguration();
        const db = {
            $queryRaw: vi.fn().mockResolvedValue([{
                database: 'neryth_guarded', username: 'neryth_guarded', serverAddress: '127.0.0.1', serverPort: 5432,
            }]),
            company: { findFirst: vi.fn().mockResolvedValue({ features: { disposableAuditFixture: true, runNonce: valid.attestation.runNonce, releaseLoadProfile: RELEASE_LOAD_PROFILE_NAME, loadIdentityCount: 100, sentinelHash: valid.attestation.sentinelHash } }) },
            user: { count: vi.fn().mockResolvedValue(RELEASE_LOAD_IDENTITY_COUNT) },
            facilityAssignment: {
                count: vi.fn().mockResolvedValue(RELEASE_LOAD_IDENTITY_COUNT),
                groupBy: vi.fn().mockResolvedValue(Array.from({ length: 11 }, (_, index) => ({ facilityId: `facility-${index}`, _count: { _all: index < 1 ? 10 : 9 } }))),
            },
            workOrder: {
                count: vi.fn().mockResolvedValue(220),
                groupBy: vi.fn().mockResolvedValue(Array.from({ length: 11 }, (_, index) => ({ facilityId: `facility-${index}`, _count: { _all: 20 } }))),
            },
            notification: {
                count: vi.fn().mockResolvedValue(500),
                groupBy: vi.fn().mockResolvedValue(Array.from({ length: 100 }, (_, index) => ({ userId: `user-${index}`, _count: { _all: 5 } }))),
            },
            refreshToken: { count: vi.fn().mockResolvedValue(0) },
        };
        valid.attestation.databaseFingerprint = crypto
            .createHash('sha256')
            .update(JSON.stringify((await db.$queryRaw())[0]))
            .digest('hex');
        valid.environment.AUDIT_DB_FINGERPRINT = valid.attestation.databaseFingerprint;
        const attestedProfile = createReleaseLoadProfile(valid.environment, valid.attestation);
        await attestedProfile.attestDatabase(db as never);
        expect(attestedProfile.enabled).toBe(true);
        expect(attestedProfile.dataset).toEqual({ identities: 100, assignments: 100, facilities: 11, workOrders: 220, notifications: 500, refreshTokens: 0 });
    });

    it('uses a constant-time sentinel match only for locked authenticated GET endpoints', async () => {
        const valid = validConfiguration();
        const identity = { database: 'db', username: 'u', serverAddress: '127.0.0.1', serverPort: 5432 };
        valid.attestation.databaseFingerprint = crypto.createHash('sha256').update(JSON.stringify(identity)).digest('hex');
        valid.environment.AUDIT_DB_FINGERPRINT = valid.attestation.databaseFingerprint;
        const profile = createReleaseLoadProfile(valid.environment, valid.attestation);
        await profile.attestDatabase({
            $queryRaw: vi.fn().mockResolvedValue([identity]),
            company: { findFirst: vi.fn().mockResolvedValue({ features: { disposableAuditFixture: true, runNonce: valid.attestation.runNonce, releaseLoadProfile: RELEASE_LOAD_PROFILE_NAME, loadIdentityCount: 100, sentinelHash: valid.attestation.sentinelHash } }) },
            user: { count: vi.fn().mockResolvedValue(100) },
            facilityAssignment: {
                count: vi.fn().mockResolvedValue(100),
                groupBy: vi.fn().mockResolvedValue(Array.from({ length: 11 }, (_, index) => ({ facilityId: `facility-${index}`, _count: { _all: index === 0 ? 10 : 9 } }))),
            },
            workOrder: {
                count: vi.fn().mockResolvedValue(220),
                groupBy: vi.fn().mockResolvedValue(Array.from({ length: 11 }, (_, index) => ({ facilityId: `facility-${index}`, _count: { _all: 20 } }))),
            },
            notification: {
                count: vi.fn().mockResolvedValue(500),
                groupBy: vi.fn().mockResolvedValue(Array.from({ length: 100 }, (_, index) => ({ userId: `user-${index}`, _count: { _all: 5 } }))),
            },
            refreshToken: { count: vi.fn().mockResolvedValue(0) },
        } as never);
        const accepted = { method: 'GET', path: '/api/v1/dashboard/stats', headers: { authorization: 'Bearer redacted', 'x-neryth-release-load-sentinel': valid.sentinel } };
        expect(profile.shouldBypassGlobalLimiter(accepted)).toBe(true);
        for (const request of [
            { ...accepted, method: 'POST' },
            { ...accepted, path: '/api/v1/auth/login' },
            { ...accepted, path: '/api/v1/users' },
            { ...accepted, headers: { ...accepted.headers, authorization: '' } },
            { ...accepted, headers: { ...accepted.headers, 'x-neryth-release-load-sentinel': 'f'.repeat(64) } },
        ]) {
            expect(profile.shouldBypassGlobalLimiter(request)).toBe(false);
        }
    });
});
