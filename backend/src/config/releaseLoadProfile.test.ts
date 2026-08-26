import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import jwt from 'jsonwebtoken';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    RELEASE_LOAD_IDENTITY_COUNT,
    RELEASE_LOAD_PROFILE_NAME,
    createReleaseLoadProfile,
} from './releaseLoadProfile';

const temporaryDirectories: string[] = [];

function ownedSecretBundle(sentinel = 'a'.repeat(64)) {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-release-load-profile-'));
    temporaryDirectories.push(directory);
    fs.chmodSync(directory, 0o700);
    const sentinelPath = path.join(directory, 'release-load-sentinel');
    const identitiesPath = path.join(directory, 'release-load-identities.json');
    fs.writeFileSync(sentinelPath, `${sentinel}\n`, { mode: 0o600 });
    fs.writeFileSync(identitiesPath, '', { mode: 0o600 });
    fs.chmodSync(sentinelPath, 0o600);
    fs.chmodSync(identitiesPath, 0o600);
    return { sentinelPath, identitiesPath };
}

function validConfiguration(options: {
    authorizationVersion?: (digest: string) => string;
    manifestSecurityVersion?: (index: number) => unknown;
    tokenSecurityVersion?: (index: number, manifestVersion: unknown) => unknown;
} = {}) {
    const authorizationVersion = options.authorizationVersion ?? ((digest: string) => `v2:${digest}`);
    const manifestSecurityVersion = options.manifestSecurityVersion ?? (() => 1);
    const tokenSecurityVersion = options.tokenSecurityVersion ?? ((_index, version) => version);
    const sentinel = 'a'.repeat(64);
    const { sentinelPath, identitiesPath } = ownedSecretBundle(sentinel);
    const sentinelHash = crypto.createHash('sha256').update(sentinel).digest('hex');
    const expectedSha = 'b'.repeat(40);
    const companyId = 'codex-audit-release-load-profile';
    const runNonce = 'c'.repeat(64);
    const databaseIdentity = { database: 'neryth_guarded', username: 'neryth_guarded', serverAddress: '127.0.0.1', serverPort: 5432 };
    const databaseFingerprint = crypto.createHash('sha256').update(JSON.stringify(databaseIdentity)).digest('hex');
    const backendPort = 43123;
    const jwtSecret = 'e'.repeat(64);
    const identities = Array.from({ length: RELEASE_LOAD_IDENTITY_COUNT }, (_, index) => {
        const suffix = String(index).padStart(3, '0');
        const userId = `load-user-${suffix}`;
        const facilityId = `facility-${index % 11}`;
        const securityVersion = manifestSecurityVersion(index);
        return {
            index,
            userId,
            facilityId,
            securityVersion,
            accessToken: jwt.sign({
                userId,
                email: `release.load.${suffix}.release-load-profile@neryth.test`,
                role: 'VIEWER',
                companyId,
                type: 'user',
                authzVersion: authorizationVersion(
                    crypto.createHash('sha256').update(`authz-${index}`).digest('hex'),
                ),
                securityVersion: tokenSecurityVersion(index, securityVersion),
                releaseLoadFacilityId: facilityId,
            }, jwtSecret, { algorithm: 'HS256', expiresIn: '30m' }),
        };
    });
    const identityManifest = {
        schemaVersion: 1,
        profile: RELEASE_LOAD_PROFILE_NAME,
        expectedSha,
        companyId,
        runNonce,
        databaseFingerprint,
        sentinelHash,
        backendBaseUrl: `http://127.0.0.1:${backendPort}`,
        dataset: { identities: 100, assignments: 100, facilities: 11, workOrders: 220, notifications: 500, refreshTokens: 0 },
        identities,
    };
    const identityBytes = `${JSON.stringify(identityManifest)}\n`;
    fs.writeFileSync(identitiesPath, identityBytes, { mode: 0o600 });
    fs.chmodSync(identitiesPath, 0o600);
    const identityManifestHash = crypto.createHash('sha256').update(identityBytes).digest('hex');
    return {
        sentinel,
        identities,
        jwtSecret,
        databaseIdentity,
        environment: {
            NODE_ENV: 'production',
            ALLOW_RELEASE_REHEARSAL_FIXTURE: 'NERYTH_DISPOSABLE_RELEASE',
            PORT: String(backendPort),
            NERYTH_RELEASE_LOAD_PROFILE: RELEASE_LOAD_PROFILE_NAME,
            NERYTH_RELEASE_EXPECTED_SHA: expectedSha,
            NERYTH_RELEASE_LOAD_SENTINEL_FILE: sentinelPath,
            NERYTH_RELEASE_LOAD_IDENTITIES_FILE: identitiesPath,
            NERYTH_RELEASE_LOAD_IDENTITIES_HASH: identityManifestHash,
            JWT_SECRET: jwtSecret,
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
            identityManifestHash,
        },
    };
}

afterEach(() => {
    vi.useRealTimers();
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
            { env: { ...valid.environment, NERYTH_RELEASE_LOAD_IDENTITIES_FILE: undefined }, attestation: valid.attestation },
            { env: { ...valid.environment }, attestation: { ...valid.attestation, identityManifestHash: 'f'.repeat(64) } },
            { env: { ...valid.environment }, attestation: undefined },
        ];
        for (const entry of cases) {
            expect(() => createReleaseLoadProfile(entry.env, entry.attestation)).toThrow(/release load profile/i);
        }
    });

    it('rejects legacy and malformed authorization fingerprints from release identities', () => {
        for (const format of [
            (digest: string) => digest,
            (digest: string) => `v2::${digest}`,
        ]) {
            const invalid = validConfiguration({ authorizationVersion: format });
            expect(() => createReleaseLoadProfile(invalid.environment, invalid.attestation))
                .toThrow(/identity access token claims are invalid/i);
        }
    });

    it.each([undefined, 0, -1, 1.5, 2])(
        'rejects a missing, unsafe, or mismatched token securityVersion claim: %s',
        (tokenSecurityVersion) => {
            const invalid = validConfiguration({
                tokenSecurityVersion: () => tokenSecurityVersion,
            });
            expect(() => createReleaseLoadProfile(invalid.environment, invalid.attestation))
                .toThrow(/identity access token claims are invalid/i);
        },
    );

    it.each([undefined, 0, -1, 1.5])(
        'rejects an invalid manifest securityVersion: %s',
        (securityVersion) => {
            const invalid = validConfiguration({
                manifestSecurityVersion: () => securityVersion,
            });
            expect(() => createReleaseLoadProfile(invalid.environment, invalid.attestation))
                .toThrow(/identity security version is invalid/i);
        },
    );

    it('activates only after exact database and dataset attestation', async () => {
        const valid = validConfiguration();
        const db = {
            $queryRaw: vi.fn().mockResolvedValue([valid.databaseIdentity]),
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
        const attestedProfile = createReleaseLoadProfile(valid.environment, valid.attestation);
        await attestedProfile.attestDatabase(db as never);
        expect(attestedProfile.enabled).toBe(true);
        expect(attestedProfile.dataset).toEqual({ identities: 100, assignments: 100, facilities: 11, workOrders: 220, notifications: 500, refreshTokens: 0 });
    });

    it('bypasses only for each exact unexpired load token on locked authenticated GET endpoints', async () => {
        const valid = validConfiguration();
        const identity = valid.databaseIdentity;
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
        const accepted = { method: 'GET', path: '/api/v1/dashboard/stats', headers: { authorization: `Bearer ${valid.identities[0].accessToken}`, 'x-neryth-release-load-sentinel': valid.sentinel } };
        for (const identityEntry of valid.identities) {
            expect(profile.shouldBypassGlobalLimiter({
                ...accepted,
                headers: { ...accepted.headers, authorization: `Bearer ${identityEntry.accessToken}` },
            })).toBe(true);
        }
        const otherValid = jwt.sign({
            userId: 'other-valid-user', email: 'other@neryth.test', role: 'VIEWER',
            companyId: valid.attestation.companyId, type: 'user', authzVersion: `v2:${'f'.repeat(64)}`,
            securityVersion: 1,
            releaseLoadFacilityId: 'facility-0',
        }, valid.jwtSecret, { algorithm: 'HS256', expiresIn: '30m' });
        const foreignCompany = jwt.sign({
            userId: valid.identities[0].userId, email: 'release.load.000.release-load-profile@neryth.test', role: 'VIEWER',
            companyId: 'codex-audit-foreign-company', type: 'user', authzVersion: `v2:${'f'.repeat(64)}`,
            securityVersion: 1,
            releaseLoadFacilityId: valid.identities[0].facilityId,
        }, valid.jwtSecret, { algorithm: 'HS256', expiresIn: '30m' });
        const revokedAuthorization = jwt.sign({
            userId: valid.identities[0].userId, email: 'release.load.000.release-load-profile@neryth.test', role: 'VIEWER',
            companyId: valid.attestation.companyId, type: 'user', authzVersion: `v2:${'0'.repeat(64)}`,
            securityVersion: 1,
            releaseLoadFacilityId: valid.identities[0].facilityId,
        }, valid.jwtSecret, { algorithm: 'HS256', expiresIn: '30m' });
        const wrongRole = jwt.sign({
            userId: valid.identities[0].userId, email: 'release.load.000.release-load-profile@neryth.test', role: 'TECHNICIAN',
            companyId: valid.attestation.companyId, type: 'user', authzVersion: `v2:${'f'.repeat(64)}`,
            securityVersion: 1,
            releaseLoadFacilityId: valid.identities[0].facilityId,
        }, valid.jwtSecret, { algorithm: 'HS256', expiresIn: '30m' });
        const wrongFacility = jwt.sign({
            userId: valid.identities[0].userId, email: 'release.load.000.release-load-profile@neryth.test', role: 'VIEWER',
            companyId: valid.attestation.companyId, type: 'user', authzVersion: `v2:${'f'.repeat(64)}`,
            securityVersion: 1,
            releaseLoadFacilityId: 'facility-foreign',
        }, valid.jwtSecret, { algorithm: 'HS256', expiresIn: '30m' });
        for (const request of [
            { ...accepted, method: 'POST' },
            { ...accepted, path: '/api/v1/auth/login' },
            { ...accepted, path: '/api/v1/users' },
            { ...accepted, headers: { ...accepted.headers, authorization: '' } },
            { ...accepted, headers: { ...accepted.headers, authorization: 'Bearer redacted' } },
            { ...accepted, headers: { ...accepted.headers, authorization: `Bearer ${otherValid}` } },
            { ...accepted, headers: { ...accepted.headers, authorization: `Bearer ${foreignCompany}` } },
            { ...accepted, headers: { ...accepted.headers, authorization: `Bearer ${revokedAuthorization}` } },
            { ...accepted, headers: { ...accepted.headers, authorization: `Bearer ${wrongRole}` } },
            { ...accepted, headers: { ...accepted.headers, authorization: `Bearer ${wrongFacility}` } },
            { ...accepted, headers: { ...accepted.headers, 'x-neryth-release-load-sentinel': 'f'.repeat(64) } },
        ]) {
            expect(profile.shouldBypassGlobalLimiter(request)).toBe(false);
        }

        vi.useFakeTimers();
        vi.setSystemTime(Date.now() + (31 * 60 * 1000));
        expect(profile.shouldBypassGlobalLimiter(accepted)).toBe(false);
    });
});
