import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { describe, expect, it, vi } from 'vitest';
import {
    classifyMobileAccountAccess,
    type MobileAccountAccessCompany,
    type MobileAccountAccessSubscription,
} from '../services/mobileAccountAccessService';
import {
    assertNativeChangeEventOperationIds,
    classifyNativeDeviceIdentity,
    assertNativePostScenarioLogout,
    readNativeLogoutAuditForRun,
    readNativeLogoutProofForRun,
    readNativeChangeEventsForRun,
    resolveNativeAttachmentObjectPath,
    validateNativeAttachmentHash,
} from '../services/mobileE2eVerification';
import {
    buildMobileE2ePaidAccountFixture,
    buildMobileE2ePrivacyAccountFixture,
    buildMobileE2eReadOnlyAccountFixture,
    deterministicMobileE2eUuid,
} from '../testing/mobileE2eAccountContract';
import { computeCanonicalPayloadHash } from '../services/mobileSyncProtocol';
import type { CanonicalJsonValue } from '@neryth/shared/mobile';

const FIXTURE_MODULE_PATH = '../../prisma/mobile-e2e-fixture';

function uuid(runNonce: string) {
    return deterministicMobileE2eUuid(runNonce, 'company');
}

function validEnvironment(): NodeJS.ProcessEnv {
    const nonce = 'a'.repeat(32);
    return {
        ...process.env,
        NODE_ENV: 'development',
        ALLOW_AUDIT_FIXTURE: 'NERYTH_DISPOSABLE_AUDIT',
        NERYTH_MOBILE_E2E_MODE: 'NERYTH_DISPOSABLE_MOBILE_E2E',
        NERYTH_MOBILE_E2E_RUN_NONCE: nonce,
        NERYTH_MOBILE_E2E_NATIVE_PLATFORM: 'NONE',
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

function executeMode(mode: string, change: NodeJS.ProcessEnv = {}) {
    return spawnSync(
        process.execPath,
        [path.resolve(__dirname, '../../node_modules/ts-node/dist/bin.js'), 'prisma/mobile-e2e-fixture.ts', mode],
        { cwd: path.resolve(__dirname, '../..'), env: { ...validEnvironment(), ...change }, encoding: 'utf8', timeout: 30_000 },
    );
}

function execute(change: NodeJS.ProcessEnv) {
    return executeMode('create', change);
}

type PaidAccountContract = {
    companyMirror: Pick<MobileAccountAccessCompany,
        'isActive' | 'status' | 'subscriptionStartDate' | 'subscriptionEndDate' | 'trialEndsAt' | 'suspendedAt'> & {
            isActive: true;
            status: 'active';
            subscriptionStartDate: Date;
            subscriptionEndDate: Date;
            trialEndsAt: null;
            suspendedAt: null;
        };
    subscription: MobileAccountAccessSubscription & {
        id: string;
        companyId: string;
        planCode: 'enterprise';
        status: 'ACTIVE';
        source: 'ADMIN';
        provider: 'MANUAL';
        startedAt: Date;
        trialStartedAt: null;
        trialEndsAt: null;
        readOnlyEndsAt: null;
        currentPeriodStart: Date;
        currentPeriodEnd: Date;
        cancelAtPeriodEnd: false;
        canceledAt: null;
        endedAt: null;
        version: 1;
    };
    receipt: { subscriptionId: string; status: 'ACTIVE'; source: 'ADMIN' };
};

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasExactKeys(value: Record<string, unknown>, keys: string[]): boolean {
    const actual = Object.keys(value).sort();
    const expected = [...keys].sort();
    return actual.length === expected.length && actual.every((key, index) => key === expected[index]);
}

function parseIsoDate(value: unknown): Date | null {
    if (typeof value !== 'string') return null;
    const parsed = new Date(value);
    return Number.isFinite(parsed.getTime()) && parsed.toISOString() === value ? parsed : null;
}

function parsePaidAccountContract(stdout: string, expectedCompanyId: string): PaidAccountContract {
    let value: unknown;
    try {
        value = JSON.parse(stdout);
    } catch {
        throw new Error('Paid account fixture contract is malformed');
    }
    if (!isRecord(value)
        || !hasExactKeys(value, ['companyMirror', 'subscription', 'receipt'])
        || !isRecord(value.companyMirror)
        || !hasExactKeys(value.companyMirror, [
            'isActive', 'status', 'subscriptionStartDate', 'subscriptionEndDate', 'trialEndsAt', 'suspendedAt',
        ])
        || value.companyMirror.isActive !== true
        || value.companyMirror.status !== 'active'
        || value.companyMirror.trialEndsAt !== null
        || value.companyMirror.suspendedAt !== null
        || !isRecord(value.subscription)
        || !hasExactKeys(value.subscription, [
            'id', 'companyId', 'planCode', 'status', 'source', 'provider', 'startedAt', 'trialStartedAt',
            'trialEndsAt', 'readOnlyEndsAt', 'currentPeriodStart', 'currentPeriodEnd', 'cancelAtPeriodEnd',
            'canceledAt', 'endedAt', 'version',
        ])
        || typeof value.subscription.id !== 'string'
        || value.subscription.id.length === 0
        || value.subscription.companyId !== expectedCompanyId
        || value.subscription.planCode !== 'enterprise'
        || value.subscription.status !== 'ACTIVE'
        || value.subscription.source !== 'ADMIN'
        || value.subscription.provider !== 'MANUAL'
        || value.subscription.trialStartedAt !== null
        || value.subscription.trialEndsAt !== null
        || value.subscription.readOnlyEndsAt !== null
        || value.subscription.cancelAtPeriodEnd !== false
        || value.subscription.canceledAt !== null
        || value.subscription.endedAt !== null
        || value.subscription.version !== 1
        || !isRecord(value.receipt)
        || !hasExactKeys(value.receipt, ['subscriptionId', 'status', 'source'])
        || value.receipt.subscriptionId !== value.subscription.id
        || value.receipt.status !== value.subscription.status
        || value.receipt.source !== value.subscription.source) {
        throw new Error('Paid account fixture contract is malformed');
    }
    const subscriptionStartDate = parseIsoDate(value.companyMirror.subscriptionStartDate);
    const subscriptionEndDate = parseIsoDate(value.companyMirror.subscriptionEndDate);
    const startedAt = parseIsoDate(value.subscription.startedAt);
    const currentPeriodStart = parseIsoDate(value.subscription.currentPeriodStart);
    const currentPeriodEnd = parseIsoDate(value.subscription.currentPeriodEnd);
    if (!subscriptionStartDate || !subscriptionEndDate || !startedAt || !currentPeriodStart || !currentPeriodEnd
        || subscriptionStartDate.getTime() !== startedAt.getTime()
        || startedAt.getTime() !== currentPeriodStart.getTime()
        || subscriptionEndDate.getTime() !== currentPeriodEnd.getTime()) {
        throw new Error('Paid account fixture contract is malformed');
    }
    return {
        companyMirror: {
            isActive: true,
            status: 'active',
            subscriptionStartDate,
            subscriptionEndDate,
            trialEndsAt: null,
            suspendedAt: null,
        },
        subscription: {
            id: value.subscription.id,
            companyId: expectedCompanyId,
            planCode: 'enterprise',
            status: 'ACTIVE',
            source: 'ADMIN',
            provider: 'MANUAL',
            startedAt,
            trialStartedAt: null,
            trialEndsAt: null,
            readOnlyEndsAt: null,
            currentPeriodStart,
            currentPeriodEnd,
            cancelAtPeriodEnd: false,
            canceledAt: null,
            endedAt: null,
            version: 1,
        },
        receipt: {
            subscriptionId: value.subscription.id,
            status: 'ACTIVE',
            source: 'ADMIN',
        },
    };
}

describe('mobile E2E fixture environment contract', () => {
    it('accepts only explicitly expected iOS logout after complete scenario evidence', () => {
        const startedAt = new Date('2026-08-27T12:00:00.000Z');
        const evidenceAt = new Date('2026-08-27T12:01:00.000Z');
        const revokedAt = new Date('2026-08-27T12:02:00.000Z');
        const now = new Date('2026-08-27T12:03:00.000Z');
        const device = { platform: 'IOS', createdAt: new Date('2026-08-27T12:00:00.000Z'), isActive: false,
            revokedAt, revokeReason: 'LOGOUT' };
        const audit = { createdAt: new Date('2026-08-27T12:02:01.000Z') };
        const input = { nativePlatform: 'IOS_SIMULATOR', scenarioName: 'multipartConflict', startedAt, now, device,
            evidenceTimes: [evidenceAt], activePushTokenCount: 0, residualRefreshStateCount: 0, auditRows: [audit] };
        expect(() => assertNativePostScenarioLogout(input)).not.toThrow();
        expect(() => assertNativePostScenarioLogout({ ...input, scenarioName: 'approval' })).not.toThrow();
        expect(() => assertNativePostScenarioLogout({ ...input, scenarioName: 'baseline' })).toThrow();
        expect(() => assertNativePostScenarioLogout({ ...input, nativePlatform: 'ANDROID_EMULATOR' })).toThrow();
        expect(() => assertNativePostScenarioLogout({ ...input, scenarioName: 'unknown' })).toThrow();
        for (const candidate of [
            { ...input, device: { ...device, isActive: true } },
            { ...input, device: { ...device, revokeReason: 'ADMIN' } },
            { ...input, device: { ...device, revokeReason: 'USER_REVOKED' } },
            { ...input, device: { ...device, platform: 'ANDROID' } },
            { ...input, activePushTokenCount: 1 },
            { ...input, activePushTokenCount: 0.5 },
            { ...input, residualRefreshStateCount: 1 },
            { ...input, residualRefreshStateCount: Number.NaN },
            { ...input, auditRows: [] },
            { ...input, auditRows: [audit, audit] },
            { ...input, auditRows: [{ createdAt: new Date('2026-08-27T12:00:59.000Z') }] },
            { ...input, evidenceTimes: [] },
            { ...input, evidenceTimes: [new Date('2026-08-27T11:59:59.000Z')] },
            { ...input, evidenceTimes: [new Date('2026-08-27T12:00:59.000Z')], startedAt: new Date('2026-08-27T12:01:00.000Z') },
            { ...input, evidenceTimes: [new Date('2026-08-27T12:02:01.000Z')] },
            { ...input, evidenceTimes: [new Date('invalid')] },
            { ...input, evidenceTimes: [null] },
            { ...input, device: { ...device, revokedAt: null } },
            { ...input, device: { ...device, revokedAt: new Date(Number.NaN) } },
            { ...input, auditRows: [{ createdAt: null as unknown as Date }] },
            { ...input, auditRows: [{ createdAt: new Date(Number.NaN) }] },
            { ...input, now: new Date('invalid') },
            { ...input, now: new Date('2026-08-27T12:02:00.000Z') },
            { ...input, startedAt: new Date('invalid') },
            { ...input, device: { ...device, createdAt: new Date('2026-08-27T12:04:00.000Z') } },
        ]) expect(() => assertNativePostScenarioLogout(candidate)).toThrow();
    });

    it('queries logout proof by the full fixture identity and projects only its timestamp', async () => {
        const findMany = vi.fn(async (input: unknown) => {
            expect(input).toEqual({ where: {
                companyId: 'company', userId: 'principal', entityId: 'device', action: 'LOGOUT',
                entityType: 'MobileDevice', eventCode: 'MOBILE_LOGOUT', category: 'USER_SESSION',
                outcome: 'SUCCESS', createdAt: { gte: new Date(0) },
            }, select: { createdAt: true }, take: 2 });
            return [{ createdAt: new Date(1) }];
        });
        await expect(readNativeLogoutAuditForRun({ activityLog: { findMany } }, {
            companyId: 'company', principalId: 'principal', deviceId: 'device', startedAt: new Date(0),
        })).resolves.toEqual([{ createdAt: new Date(1) }]);
        expect(findMany).toHaveBeenCalledTimes(1);
        await expect(readNativeLogoutAuditForRun({ activityLog: { findMany } }, {
            companyId: '', principalId: 'principal', deviceId: 'device', startedAt: new Date(0),
        })).rejects.toThrow('scope is invalid');
        const foreignOnly = vi.fn(async (input: unknown) => {
            expect(input).toMatchObject({ where: {
                companyId: 'company', userId: 'principal', entityId: 'device', action: 'LOGOUT',
                entityType: 'MobileDevice', eventCode: 'MOBILE_LOGOUT', category: 'USER_SESSION', outcome: 'SUCCESS',
            } });
            // A foreign-identity audit is excluded by the database scope; it cannot prove this device's logout.
            return [];
        });
        const foreignScopedRows = await readNativeLogoutAuditForRun({ activityLog: { findMany: foreignOnly } }, {
            companyId: 'company', principalId: 'principal', deviceId: 'device', startedAt: new Date(0),
        });
        expect(() => assertNativePostScenarioLogout({
            nativePlatform: 'IOS_SIMULATOR', scenarioName: 'approval', startedAt: new Date(0), now: new Date(10),
            device: { platform: 'IOS', createdAt: new Date(0), isActive: false, revokedAt: new Date(5),
                revokeReason: 'LOGOUT' },
            evidenceTimes: [new Date(4)], activePushTokenCount: 0, residualRefreshStateCount: 0, auditRows: foreignScopedRows,
        })).toThrow();
    });

    it('binds refresh, push, and bounded audit proof queries to the exact device identity', async () => {
        const calls: unknown[] = [];
        const reader = {
            mobileDevice: { count: vi.fn(async (input: unknown) => { calls.push(['refresh', input]); return 0; }) },
            mobilePushToken: { count: vi.fn(async (input: unknown) => { calls.push(['push', input]); return 0; }) },
            activityLog: { findMany: vi.fn(async (input: unknown) => { calls.push(['audit', input]); return [{ createdAt: new Date(1) }]; }) },
        };
        await expect(readNativeLogoutProofForRun(reader, {
            companyId: 'company', principalId: 'principal', deviceId: 'device', startedAt: new Date(0),
        })).resolves.toMatchObject({ residualRefreshStateCount: 0, activePushTokenCount: 0, auditRows: [{ createdAt: new Date(1) }] });
        expect(calls).toEqual([
            ['refresh', { where: { id: 'device', companyId: 'company', userId: 'principal', OR: [
                { refreshTokenHash: { not: null } }, { previousRefreshTokenHash: { not: null } }, { refreshExpiresAt: { not: null } },
            ] } }],
            ['push', { where: { companyId: 'company', userId: 'principal', deviceId: 'device', revokedAt: null } }],
            ['audit', { where: {
                companyId: 'company', userId: 'principal', entityId: 'device', action: 'LOGOUT', entityType: 'MobileDevice',
                eventCode: 'MOBILE_LOGOUT', category: 'USER_SESSION', outcome: 'SUCCESS', createdAt: { gte: new Date(0) },
            }, select: { createdAt: true }, take: 2 }],
        ]);
    });

    it('never classifies malformed device metadata as a valid identity or a proven logout', () => {
        const base = { observedDeviceCount: 1, expectedPlatform: 'IOS', runDevice: { platform: 'IOS', isActive: true, revokedAt: null } };
        for (const count of [-1, 0.5, Number.NaN, Number.POSITIVE_INFINITY]) {
            expect(classifyNativeDeviceIdentity({ ...base, observedDeviceCount: count })).toBe('DEVICE_STATE_INCONSISTENT');
        }
        for (const revokedAt of [undefined, 'private-value', true, new Date(Number.NaN)]) {
            expect(classifyNativeDeviceIdentity({ ...base, runDevice: { ...base.runDevice, revokedAt } })).toBe('DEVICE_STATE_INCONSISTENT');
            expect(classifyNativeDeviceIdentity({ ...base, runDevice: { ...base.runDevice, isActive: false, revokedAt, revokeReason: 'LOGOUT' } })).toBe('DEVICE_STATE_INCONSISTENT');
        }
    });
    it('classifies native device identity failures using closed enums only', () => {
        const base = { observedDeviceCount: 1, expectedPlatform: 'IOS', runDevice: { platform: 'IOS', isActive: true, revokedAt: null } };
        expect(classifyNativeDeviceIdentity(base)).toBeNull();
        const cases: Array<[Parameters<typeof classifyNativeDeviceIdentity>[0], string]> = [
            [{ ...base, observedDeviceCount: 0 }, 'DEVICE_SET_EMPTY'],
            [{ ...base, observedDeviceCount: 2 }, 'DEVICE_SET_MULTIPLE'],
            [{ ...base, expectedPlatform: 'secret-platform' }, 'PLATFORM_UNSUPPORTED'],
            [{ ...base, runDevice: null }, 'DEVICE_NOT_FOUND'],
            [{ ...base, runDevice: { ...base.runDevice, platform: 'secret-platform' } }, 'PLATFORM_MISMATCH'],
            [{ ...base, runDevice: { ...base.runDevice, isActive: false, revokedAt: new Date(), revokeReason: 'LOGOUT' } }, 'DEVICE_LOGGED_OUT'],
            [{ ...base, runDevice: { ...base.runDevice, isActive: false } }, 'DEVICE_INACTIVE'],
            [{ ...base, runDevice: { ...base.runDevice, isActive: false, revokedAt: new Date(), revokeReason: 'SECRET_REASON' } }, 'DEVICE_REVOKED'],
            [{ ...base, runDevice: { ...base.runDevice, revokedAt: new Date() } }, 'DEVICE_STATE_INCONSISTENT'],
        ];
        for (const [input, expected] of cases) {
            const result = classifyNativeDeviceIdentity(input);
            expect(result).toBe(expected);
            expect(JSON.stringify(result)).not.toMatch(/secret|private|LOGOUT/i);
        }
        expect(classifyNativeDeviceIdentity({ ...base, expectedPlatform: 'hostile private-value' })).toBe('PLATFORM_UNSUPPORTED');
    });
    it('builds a deterministic paid account graph that the mobile authority classifies as FULL', () => {
        const runNonce = 'a'.repeat(32);
        const companyId = uuid(runNonce);
        const expected = buildMobileE2ePaidAccountFixture(runNonce, companyId, 'PRIMARY');
        expect(buildMobileE2ePaidAccountFixture(runNonce, companyId, 'PRIMARY')).toEqual(expected);
        const firstRun = executeMode('account-contract');

        expect(firstRun.status).toBe(0);
        expect(firstRun.stderr).toBe('');
        expect(firstRun.stdout).toBe(`${JSON.stringify(expected)}\n`);
        const first = parsePaidAccountContract(firstRun.stdout, companyId);
        expect(() => parsePaidAccountContract('{"companyMirror":{}}', companyId))
            .toThrow('Paid account fixture contract is malformed');
        expect(first.receipt).toEqual({
            subscriptionId: first.subscription.id,
            status: 'ACTIVE',
            source: 'ADMIN',
        });
        expect(first.subscription).toMatchObject({
            companyId,
            status: 'ACTIVE',
            source: 'ADMIN',
            provider: 'MANUAL',
            trialStartedAt: null,
            trialEndsAt: null,
            readOnlyEndsAt: null,
            canceledAt: null,
            endedAt: null,
        });
        expect(classifyMobileAccountAccess({
            now: new Date('2026-08-26T00:00:00.000Z'),
            subscription: {
                companyId: first.subscription.companyId,
                status: first.subscription.status,
                source: first.subscription.source,
                trialStartedAt: first.subscription.trialStartedAt,
                trialEndsAt: first.subscription.trialEndsAt,
                readOnlyEndsAt: first.subscription.readOnlyEndsAt,
                currentPeriodEnd: first.subscription.currentPeriodEnd,
                canceledAt: first.subscription.canceledAt,
                endedAt: first.subscription.endedAt,
            },
            enrollment: null,
            company: {
                id: companyId,
                isActive: first.companyMirror.isActive,
                status: first.companyMirror.status,
                subscriptionStartDate: first.companyMirror.subscriptionStartDate,
                subscriptionEndDate: first.companyMirror.subscriptionEndDate,
                trialEndsAt: first.companyMirror.trialEndsAt,
                suspendedAt: first.companyMirror.suspendedAt,
                supportEmail: null,
                supportUrl: null,
            },
            user: {
                id: 'fixture-principal',
                companyId,
                status: 'APPROVED',
                role: 'TECHNICIAN',
                invitedById: null,
                passwordHash: 'fixture-password-hash',
                emailVerified: true,
                createdAt: new Date('2026-08-01T00:00:00.000Z'),
                isActive: true,
                deletedAt: null,
                mobileDeletionRequestedAt: null,
            },
        })).toMatchObject({ state: 'ACTIVE', mode: 'FULL' });
    });

    it('builds deterministic read-only and privacy personas without weakening the paid baseline', () => {
        const runNonce = 'a'.repeat(32);
        const readOnlyCompanyId = deterministicMobileE2eUuid(runNonce, 'read-only-company');
        const privacyCompanyId = deterministicMobileE2eUuid(runNonce, 'privacy-company');
        const readOnly = buildMobileE2eReadOnlyAccountFixture(runNonce, readOnlyCompanyId);
        const privacy = buildMobileE2ePrivacyAccountFixture(runNonce, privacyCompanyId);

        expect(buildMobileE2eReadOnlyAccountFixture(runNonce, readOnlyCompanyId)).toEqual(readOnly);
        expect(buildMobileE2ePrivacyAccountFixture(runNonce, privacyCompanyId)).toEqual(privacy);
        expect(readOnly.receipt).toMatchObject({ status: 'CANCELED', mode: 'READ_ONLY' });
        expect(classifyMobileAccountAccess({
            now: new Date('2026-08-27T00:00:00.000Z'),
            subscription: readOnly.subscription,
            enrollment: null,
            company: { id: readOnlyCompanyId, ...readOnly.companyMirror, supportEmail: null, supportUrl: null },
            user: {
                id: deterministicMobileE2eUuid(runNonce, 'read-only-technician'),
                companyId: readOnlyCompanyId,
                status: 'APPROVED', role: 'TECHNICIAN', invitedById: null,
                passwordHash: 'fixture-password-hash', emailVerified: true,
                createdAt: new Date('2026-08-01T00:00:00.000Z'), isActive: true,
                deletedAt: null, mobileDeletionRequestedAt: null,
            },
        })).toMatchObject({ state: 'READ_ONLY_GRACE', mode: 'READ_ONLY' });
        expect(privacy.receipt).toMatchObject({ status: 'ACTIVE', mode: 'PRIVACY_STATUS_ONLY' });
        expect(privacy.deletionRequestedAt.toISOString()).toBe('2026-08-26T00:00:00.000Z');
    });

    it('keeps the paid authority receipt nonsecret and removes subscriptions before companies', () => {
        const source = fs.readFileSync(path.resolve(__dirname, '../../prisma/mobile-e2e-fixture.ts'), 'utf8');
        const subscriptionCleanup = source.indexOf('tx.subscription.deleteMany');
        const companyCleanup = source.indexOf('tx.company.deleteMany');

        expect(subscriptionCleanup).toBeGreaterThan(-1);
        expect(companyCleanup).toBeGreaterThan(subscriptionCleanup);
        expect(source).toContain('subscriptions: await prisma.subscription.count()');
        expect(source).toContain('accountAccess: primaryAccount.receipt');
        expect(source).not.toContain('accountAccessRevision:');
    });

    it('owns additive v2 scenarios and keeps conflict injection behind the disposable manifest identity', () => {
        const source = fs.readFileSync(path.resolve(__dirname, '../../prisma/mobile-e2e-fixture.ts'), 'utf8');
        expect(source).toContain('schemaVersion: 2');
        expect(source).toContain("'inject-version-conflict'");
        expect(source).toContain('readOnlyCompanyId');
        expect(source).toContain('privacyCompanyId');
        expect(source).toContain('secondaryFacility');
        expect(source).toContain('multipartConflict');
        expect(source).toContain('nativePlatform: config.nativePlatform');
        expect(source).toContain('`${spec.key.toLowerCase()}.${emailSuffix}@neryth.test`');
        expect(source).toContain('TRUNCATE TABLE "mobile_work_order_review_receipts"');
        expect(source).toContain('TRUNCATE TABLE "mobile_sync_recovery_receipts"');
        expect(source).not.toMatch(/prisma\.\$executeRawUnsafe/);
    });

    it.each(['NONE', 'IOS_SIMULATOR', 'ANDROID_EMULATOR'] as const)('accepts the exact %s native platform contract', (nativePlatform) => {
        const result = executeMode('account-contract', { NERYTH_MOBILE_E2E_NATIVE_PLATFORM: nativePlatform });
        expect(result.status).toBe(0);
        expect(result.stderr).toBe('');
    });

    it('rejects conflict injection before database access when the mutation sentinel password is absent', () => {
        const result = executeMode('inject-version-conflict', { AUDIT_USER_PASSWORD: '' });
        expect(result.status).not.toBe(0);
        expect(result.stderr).toContain('password is too short');
        expect(result.stderr).not.toContain('Can\'t reach database server');
    });

    it('loads the real persistence helper with the probe CLI ambient declarations enabled', () => {
        const result = spawnSync(process.execPath, ['node_modules/ts-node/dist/bin.js', '--files', '-e',
            'import("./src/services/mobileSyncPersistence").then(() => { console.log("PERSISTENCE_LOADED"); process.exit(0); }).catch(() => process.exit(1));'], {
            cwd: path.resolve(__dirname, '../..'),
            env: { PATH: process.env.PATH, HOME: process.env.HOME, NODE_ENV: 'test' },
            encoding: 'utf8', timeout: 15_000,
        });
        expect(result.status).toBe(0);
        expect(result.stdout).toContain('PERSISTENCE_LOADED');
    });

    it('rejects exact persistence probe before database access without mutation credentials and bounds failures', () => {
        const result = executeMode('verify-exact-persistence', { AUDIT_USER_PASSWORD: '' });
        expect(result.status).not.toBe(0);
        expect(result.stderr).toContain('mobile persistence probe unavailable');
        expect(result.stderr).not.toContain('Can\'t reach database server');
        expect(result.stderr.length).toBeLessThan(512);
        const source = fs.readFileSync(path.resolve(__dirname, '../../prisma/mobile-e2e-fixture.ts'), 'utf8');
        expect(source).toContain("mode === 'verify-exact-persistence'");
        expect(source).toContain('mobile persistence probe unavailable');
        expect(source).toContain('EXACT_PERSISTENCE_PROBE_ROLLBACK');
        expect(source).toContain('assertExactOwnedCompanies(config, await tx.company.findMany');
        expect(source).toContain('actualHours: 48 / 3600');
        expect(source).toContain("await import('../src/services/mobileSyncPersistence')");
        expect(source).toContain('if (deviceCount !== 0 || batchCount !== 0 || operationCount !== 0');
    });

    it.each([
        ['production', { NODE_ENV: 'production' }, 'sentinels'],
        ['sentinel', { ALLOW_AUDIT_FIXTURE: 'yes' }, 'sentinels'],
        ['database host', { DATABASE_URL: 'postgresql://e2e:secret@db.internal:5432/neryth_mobile_push_race_test' }, 'loopback'],
        ['database name', { DATABASE_URL: 'postgresql://e2e:secret@127.0.0.1:5432/neryth' }, 'loopback'],
        ['native platform', { NERYTH_MOBILE_E2E_NATIVE_PLATFORM: 'DESKTOP' }, 'native platform'],
        ['missing native platform', { NERYTH_MOBILE_E2E_NATIVE_PLATFORM: '' }, 'native platform'],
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
        const audienceUsers = { assigneeUserId: 'technician-1', requesterUserId: 'requester-1' };
        expect(assertNativeChangeEventOperationIds(durable, [
            event('durable-operation-1'),
            event('durable-operation-1', 'ASSIGNEE', 'technician-1'),
            event('durable-operation-1', 'REQUESTER', 'requester-1'),
            event('durable-operation-2'),
            event('durable-operation-2', 'ASSIGNEE', 'technician-1'),
            event('durable-operation-2', 'REQUESTER', 'requester-1'),
        ], audienceUsers)).toEqual({
            totalEvents: 6,
            expectedOperationIds: ['durable-operation-1', 'durable-operation-2'],
            observedOperationIds: ['durable-operation-1', 'durable-operation-2'],
            multiplicities: { 'durable-operation-1': 3, 'durable-operation-2': 3 },
        });
        for (const invalid of [
            [event('durable-operation-1'), event('durable-operation-1', 'ASSIGNEE', 'technician-1')],
            [event('durable-operation-1'), event('wire-op-id')],
            [event('durable-operation-1'), event(null)],
            [event('durable-operation-1'), event('durable-operation-1')],
        ]) expect(() => assertNativeChangeEventOperationIds(durable, invalid, audienceUsers)).toThrow(/change feed/);
    });

    it('queries the complete native entity/time scope and exposes a foreign operation event to rejection', async () => {
        const expected = [
            { operationId: 'durable-operation-1', audienceType: 'FACILITY', audienceUserId: null },
            { operationId: 'durable-operation-1', audienceType: 'ASSIGNEE', audienceUserId: 'technician-1' },
            { operationId: 'durable-operation-1', audienceType: 'REQUESTER', audienceUserId: 'requester-1' },
        ];
        const injected = { operationId: 'foreign-operation', audienceType: 'FACILITY', audienceUserId: null };
        const findMany = vi.fn(async (input: unknown) => {
            expect(input).toMatchObject({ where: expect.not.objectContaining({ operationId: expect.anything() }) });
            expect(input).toMatchObject({ where: {
                companyId: 'company-1', facilityId: 'facility-1', changedAt: { gte: new Date(0) },
                OR: expect.arrayContaining([{ entityType: 'WorkOrder', entityId: 'work-order-1' }]),
            } });
            return [...expected, injected];
        });
        const observed = await readNativeChangeEventsForRun({ mobileChangeEvent: { findMany } }, {
            companyId: 'company-1', facilityId: 'facility-1', startedAt: new Date(0),
            workOrderId: 'work-order-1', checklistItemIds: ['item-1', 'item-2', 'item-3'], assetId: 'part-1',
        });
        expect(observed).toContain(injected);
        expect(() => assertNativeChangeEventOperationIds(
            [{ id: 'durable-operation-1', operationType: 'WORK_ORDER_START' }], observed,
            { assigneeUserId: 'technician-1', requesterUserId: 'requester-1' },
        )).toThrow(/non-durable operation identity/);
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

    it('allows camera hash discovery only for the exact disposable Android diagnostic boundary', () => {
        const zero = '0'.repeat(64);
        const actual = 'a'.repeat(64);
        expect(validateNativeAttachmentHash({
            expectedSha256: actual,
            observedSha256: actual,
            nativePlatform: 'ANDROID_EMULATOR',
        })).toBe('PASS');
        expect(validateNativeAttachmentHash({
            expectedSha256: zero,
            observedSha256: actual,
            nativePlatform: 'ANDROID_EMULATOR',
            discoverySentinel: 'NERYTH_DISPOSABLE_ANDROID_CAMERA_HASH_DISCOVERY',
        })).toBe('EXPECTED_HASH_UNPINNED');
        expect(() => validateNativeAttachmentHash({
            expectedSha256: 'not-a-sha256',
            observedSha256: actual,
            nativePlatform: 'ANDROID_EMULATOR',
        })).toThrow(/hash identity is invalid/);
        for (const input of [
            { expectedSha256: zero, observedSha256: actual, nativePlatform: 'ANDROID_EMULATOR' },
            { expectedSha256: zero, observedSha256: actual, nativePlatform: 'IOS_SIMULATOR', discoverySentinel: 'NERYTH_DISPOSABLE_ANDROID_CAMERA_HASH_DISCOVERY' },
            { expectedSha256: 'b'.repeat(64), observedSha256: actual, nativePlatform: 'ANDROID_EMULATOR' },
        ]) expect(() => validateNativeAttachmentHash(input)).toThrow(/not pinned|does not match/);
    });

    it('never exposes arbitrary operation categories in hash diagnostics', async () => {
        const { nativeHashOperationCategory } = await import(FIXTURE_MODULE_PATH);
        expect(nativeHashOperationCategory('WORK_ORDER_COMPLETION_SUBMIT')).toBe('WORK_ORDER_COMPLETION_SUBMIT');
        for (const value of ['private-value-must-never-appear', 'constructor', '__proto__', '']) {
            expect(nativeHashOperationCategory(value)).toBe('OTHER');
        }
    });

    it('distinguishes stored JSON from a changed driver projection without exposing values', async () => {
        const { classifyNativePayloadReadback } = await import(FIXTURE_MODULE_PATH);
        const payload = { actualHours: 0.013333333333333334, notes: 'private-value-must-never-appear' };
        const hash = computeCanonicalPayloadHash(payload);
        const raw = JSON.stringify(payload);
        expect(classifyNativePayloadReadback(hash, payload, raw)).toBe('EXACT');
        expect(classifyNativePayloadReadback(hash, { ...payload, actualHours: 0.013333333333333332 }, raw)).toBe('READ_PROJECTION_CHANGED');
        expect(classifyNativePayloadReadback(hash, payload, JSON.stringify({ ...payload, actualHours: 1 }))).toBe('STORED_PAYLOAD_MISMATCH');
        expect(classifyNativePayloadReadback(hash, payload, '{')).toBe('READBACK_UNAVAILABLE');
        expect(classifyNativePayloadReadback(hash, payload, 'x'.repeat(1_048_577))).toBe('READBACK_UNAVAILABLE');
    });

    it('rejects native batch evidence with scope, hash, order, protocol, completion, or extra-run drift', async () => {
        const { assertExactNativeBatchEvidence: assertFixtureNativeBatchEvidence } = await import(FIXTURE_MODULE_PATH);
        const expectation = {
            companyId: '00000000-0000-4000-8000-000000000001',
            principalId: '00000000-0000-4000-8000-000000000002',
            deviceId: '00000000-0000-4000-8000-000000000013',
            facilityId: '00000000-0000-4000-8000-000000000003',
            workOrderId: '00000000-0000-4000-8000-000000000004',
            assetId: '00000000-0000-4000-8000-000000000005',
            checklistItemIds: [],
            completedBatchCount: 1,
            operationSet: [{
                entityId: '00000000-0000-4000-8000-000000000004',
                operationType: 'WORK_ORDER_START', status: 'APPLIED', errorCode: null,
            }],
            receiptSet: { recovery: [], review: [] },
        };
        const payload = { workOrderId: expectation.workOrderId, expectedVersion: 1 };
        const operation = {
            id: '00000000-0000-4000-8000-000000000010',
            opId: '00000000-0000-4000-8000-000000000011',
            batchId: '00000000-0000-4000-8000-000000000012',
            companyId: expectation.companyId,
            facilityId: expectation.facilityId,
            userId: expectation.principalId,
            deviceId: expectation.deviceId,
            idempotencyKey: '00000000-0000-4000-8000-000000000014',
            payload,
            payloadHash: computeCanonicalPayloadHash(payload as CanonicalJsonValue),
            batchOrder: 0,
            entityId: expectation.workOrderId,
            operationType: 'WORK_ORDER_START',
            status: 'APPLIED',
            errorCode: null,
        };
        const batch = {
            id: operation.batchId,
            companyId: expectation.companyId,
            facilityId: expectation.facilityId,
            userId: expectation.principalId,
            deviceId: operation.deviceId,
            protocolVersion: 2,
            schemaVersion: 1,
            payloadHash: 'a'.repeat(64),
            operationOrder: [operation.opId],
            status: 'COMPLETED',
            completedAt: new Date('2026-08-27T12:00:00.000Z'),
        };

        expect(() => assertFixtureNativeBatchEvidence([operation], [batch], expectation)).not.toThrow();
        // Each failure reports only a fixed category, never the offending data.
        const privateValue = 'private-value-must-never-appear';
        const diagnosticCases = [
            { reason: 'BATCH_COUNT', operations: [operation], batches: [] },
            { reason: 'OPERATION_COUNT', operations: [], batches: [batch] },
            { reason: 'OPERATION_SET', operations: [{ ...operation, entityId: privateValue }], batches: [batch] },
            { reason: 'OPERATION_IDENTITY', operations: [{ ...operation, opId: privateValue }], batches: [batch] },
            { reason: 'OPERATION_SCOPE', operations: [{ ...operation, companyId: privateValue }], batches: [batch] },
            { reason: 'OPERATION_BATCH', operations: [{ ...operation, batchId: privateValue }], batches: [batch] },
            { reason: 'OPERATION_PAYLOAD_HASH_FORMAT', operations: [{ ...operation, payloadHash: privateValue }], batches: [batch] },
            { reason: 'OPERATION_PAYLOAD_HASH_FORMAT', operations: [{ ...operation, payloadHash: '0'.repeat(64) }], batches: [batch] },
            { reason: 'OPERATION_PAYLOAD_HASH_MISMATCH:WORK_ORDER_START', operations: [{ ...operation, payload: { secret: privateValue } }], batches: [batch] },
            { reason: 'OPERATION_PAYLOAD_HASH_CANONICALIZATION', operations: [{ ...operation, payload: { secret: undefined } }], batches: [batch] },
            { reason: 'OPERATION_PAYLOAD_HASH_CANONICALIZATION', operations: [{ ...operation, payload: { get secret() { throw new Error(privateValue); } } }], batches: [batch] },
            { reason: 'BATCH_IDENTITY', operations: [{ ...operation, batchId: privateValue }], batches: [{ ...batch, id: privateValue }] },
            { reason: 'BATCH_SCOPE', operations: [operation], batches: [{ ...batch, companyId: privateValue }] },
            { reason: 'BATCH_PROTOCOL', operations: [operation], batches: [{ ...batch, protocolVersion: 1 }] },
            { reason: 'BATCH_PAYLOAD_HASH', operations: [operation], batches: [{ ...batch, payloadHash: privateValue }] },
            { reason: 'BATCH_COMPLETION', operations: [operation], batches: [{ ...batch, completedAt: new Date('invalid') }] },
            { reason: 'BATCH_EXECUTION_ORDER', operations: [{ ...operation, batchOrder: 2 }], batches: [batch] },
            { reason: 'BATCH_WIRE_ORDER', operations: [operation], batches: [{ ...batch, operationOrder: [privateValue] }] },
        ];
        for (const sample of diagnosticCases) {
            let observed: unknown;
            try { assertFixtureNativeBatchEvidence(sample.operations, sample.batches, expectation); }
            catch (error) { observed = error; }
            expect(observed).toBeInstanceOf(Error);
            expect((observed as Error).message).toBe(`Native batch evidence is not exact: ${sample.reason}`);
            expect((observed as Error).message).not.toContain(privateValue);
        }
        const invalid = [
            [{ ...operation, companyId: crypto.randomUUID() }],
            [{ ...operation, facilityId: crypto.randomUUID() }],
            [{ ...operation, userId: crypto.randomUUID() }],
            [{ ...operation, deviceId: crypto.randomUUID() }],
            [{ ...operation, payload: { arbitrary: true } }],
            [{ ...operation, payloadHash: 'f'.repeat(64) }],
            [{ ...operation, batchOrder: 2 }],
        ];
        for (const operations of invalid) {
            expect(() => assertFixtureNativeBatchEvidence(operations, [batch], expectation)).toThrow(/batch evidence/);
        }
        for (const changed of [
            { ...batch, companyId: crypto.randomUUID() },
            { ...batch, facilityId: crypto.randomUUID() },
            { ...batch, userId: crypto.randomUUID() },
            { ...batch, deviceId: crypto.randomUUID() },
            { ...batch, protocolVersion: 1 },
            { ...batch, schemaVersion: 2 },
            { ...batch, payloadHash: 'not-a-hash' },
            { ...batch, operationOrder: ['foreign-op'] },
            { ...batch, status: 'ACCEPTED' },
            { ...batch, completedAt: null },
        ]) expect(() => assertFixtureNativeBatchEvidence([operation], [changed], expectation)).toThrow(/batch evidence/);
        expect(() => assertFixtureNativeBatchEvidence(
            [{ ...operation, deviceId: crypto.randomUUID() }],
            [{ ...batch, deviceId: crypto.randomUUID() }],
            expectation,
        )).toThrow(/batch evidence/);
        expect(() => assertFixtureNativeBatchEvidence(
            [operation], [batch, { ...batch, id: crypto.randomUUID(), operationOrder: [] }], expectation,
        )).toThrow(/batch evidence/);
    });

    it('rejects native approval receipts unless every scope and canonical response field is cross-bound', async () => {
        const { assertExactNativeReviewReceiptEvidence: assertFixtureNativeReviewReceiptEvidence } = await import(FIXTURE_MODULE_PATH);
        const approval = {
            companyId: '00000000-0000-4000-8000-000000000001',
            principalId: '00000000-0000-4000-8000-000000000002',
            deviceId: '00000000-0000-4000-8000-000000000011',
            facilityId: '00000000-0000-4000-8000-000000000003',
            workOrderId: '00000000-0000-4000-8000-000000000004',
            maintenanceRecordId: '00000000-0000-4000-8000-000000000005',
            expectedVersion: 7,
            command: 'APPROVE',
            expectedReviewStatus: 'APPROVED',
        };
        const reviewedAt = new Date('2026-08-27T12:00:00.000Z');
        const receipt = {
            id: '00000000-0000-4000-8000-000000000010',
            companyId: approval.companyId,
            facilityId: approval.facilityId,
            workOrderId: approval.workOrderId,
            maintenanceRecordId: approval.maintenanceRecordId,
            userId: approval.principalId,
            deviceId: approval.deviceId,
            idempotencyKey: '00000000-0000-4000-8000-000000000012',
            command: 'APPROVE',
            reviewStatus: 'APPROVED',
            expectedVersion: approval.expectedVersion,
            reviewedAt,
            response: {
                review: {
                    workOrderId: approval.workOrderId,
                    recordId: approval.maintenanceRecordId,
                    command: 'APPROVE',
                    status: 'APPROVED',
                    expectedVersion: approval.expectedVersion,
                    reviewedAt: reviewedAt.toISOString(),
                },
                replayed: false,
            },
            requestHash: '',
            responseHash: '',
        };
        receipt.requestHash = computeCanonicalPayloadHash({
            workOrderId: approval.workOrderId,
            protocolVersion: 2,
            schemaVersion: 1,
            facilityId: approval.facilityId,
            command: 'APPROVE',
            expectedVersion: approval.expectedVersion,
            idempotencyKey: receipt.idempotencyKey,
        } as CanonicalJsonValue);
        receipt.responseHash = computeCanonicalPayloadHash(receipt.response as CanonicalJsonValue);

        expect(() => assertFixtureNativeReviewReceiptEvidence([receipt], approval)).not.toThrow();
        const hostile = [
            { ...receipt, maintenanceRecordId: crypto.randomUUID() },
            { ...receipt, expectedVersion: 999 },
            { ...receipt, responseHash: 'f'.repeat(64) },
            { ...receipt, reviewedAt: new Date('2026-08-27T12:00:01.000Z') },
            { ...receipt, idempotencyKey: crypto.randomUUID() },
            { ...receipt, deviceId: 'not-a-device-id' },
            { ...receipt, companyId: crypto.randomUUID() },
            { ...receipt, facilityId: crypto.randomUUID() },
            { ...receipt, userId: crypto.randomUUID() },
            { ...receipt, deviceId: crypto.randomUUID() },
            { ...receipt, response: { ...receipt.response, replayed: true } },
        ];
        for (const candidate of hostile) {
            expect(() => assertFixtureNativeReviewReceiptEvidence([candidate], approval)).toThrow(/review receipt evidence/);
        }
    });
});
