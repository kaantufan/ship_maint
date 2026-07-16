import { readFileSync } from 'node:fs';
import { createHash, generateKeyPairSync, randomBytes, sign as signPayload } from 'node:crypto';
import { createServer } from 'node:http';
import path from 'node:path';
import { format } from 'node:util';

import type { PrismaClient } from '@prisma/client';
import type { NextFunction, Request, Response } from 'express';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import {
    DISABLED_SECURITY_LAB_ADAPTERS,
    InMemorySecurityLabStore,
    NerythApplicationSecurityAuthAdapter,
    PrismaSecurityLabStore,
    SECURITY_LAB_ROLES,
    SECURITY_OBJECT_FAMILIES,
    SECURITY_STAGING_EVIDENCE_KINDS,
    assertSafeSecurityDatabase,
    assertSafeSecurityFixtureExecution,
    assertSafeSecurityTarget,
    authorizeSecurityStagingK6Target,
    createSecurityLab,
    createSecurityLocalListenerPreflight,
    securityStagingAttestationSigningPayload,
    type SecurityExecutionChallenge,
    type SecurityExecutionPreflight,
    type SecurityLabAuthAdapter,
    type SecurityLabAdapters,
    type SecurityLabFixture,
    type SecurityIdentity,
    type SecurityLabOwnership,
    type SecurityLabStore,
    type SecurityPreflightProvider,
    type SecurityStagingEvidence,
    type SecurityStagingPreflight,
    type SecurityStagingUnsignedAttestation,
    type SecurityTokenMaterial,
} from './securityLab';

interface SecurityLabBridgeModule {
    createPlaywrightSecurityLab(options: {
        adapters: SecurityLabAdapters;
        environment: Readonly<Record<string, string | undefined>>;
        preflight?: SecurityPreflightProvider;
        store: SecurityLabStore;
    }): Promise<SecurityLabFixture>;
    securityTargetFromEnvironment(environment: Readonly<Record<string, string | undefined>>): string;
}

function loadSecurityLabBridge(): Promise<SecurityLabBridgeModule> {
    return vi.importActual<SecurityLabBridgeModule>('../../../../tests/security/securityLab');
}

let localListener: ReturnType<typeof createServer>;
let LOCAL_TARGET = '';
const SAFE_DATABASE = 'postgresql://security_user:security_password@db/neryth_security_test';
const STAGING_TARGET = 'https://security-staging.neryth.com';
const STAGING_ISSUER_ID = 'security-issuer-unit-tests';
const previousStagingIssuer = process.env.SECURITY_STAGING_ATTESTATION_ISSUER;
const previousStagingPublicKey = process.env.SECURITY_STAGING_ATTESTATION_PUBLIC_KEY;
const stagingKeyPair = generateKeyPairSync('ed25519');
const stagingPublicKey = stagingKeyPair.publicKey.export({ format: 'der', type: 'spki' }).toString('base64url');

beforeAll(async () => {
    process.env.SECURITY_STAGING_ATTESTATION_ISSUER = STAGING_ISSUER_ID;
    process.env.SECURITY_STAGING_ATTESTATION_PUBLIC_KEY = stagingPublicKey;
    localListener = createServer((_request, response) => {
        response.writeHead(204).end();
    });
    await new Promise<void>((resolve, reject) => {
        localListener.once('error', reject);
        localListener.listen(0, '127.0.0.1', () => resolve());
    });
    const address = localListener.address();
    if (!address || typeof address === 'string') throw new Error('Test listener did not expose a TCP port.');
    LOCAL_TARGET = `http://127.0.0.1:${address.port}`;
});

afterAll(async () => {
    if (localListener?.listening) {
        await new Promise<void>((resolve, reject) => {
            localListener.close((error) => error ? reject(error) : resolve());
        });
    }
    if (previousStagingIssuer === undefined) delete process.env.SECURITY_STAGING_ATTESTATION_ISSUER;
    else process.env.SECURITY_STAGING_ATTESTATION_ISSUER = previousStagingIssuer;
    if (previousStagingPublicKey === undefined) delete process.env.SECURITY_STAGING_ATTESTATION_PUBLIC_KEY;
    else process.env.SECURITY_STAGING_ATTESTATION_PUBLIC_KEY = previousStagingPublicKey;
});

function localPreflight(): SecurityPreflightProvider {
    return createSecurityLocalListenerPreflight(localListener);
}

function fabricatedLocalPreflight(challenge: SecurityExecutionChallenge): SecurityExecutionPreflight {
    const target = new URL(challenge.target);
    return Object.freeze({
        host: target.hostname,
        kind: 'local-listener' as const,
        listenerProof: Object.freeze({}),
        owned: true as const,
        ownershipNonce: challenge.ownershipNonce,
        port: Number(target.port),
        processId: process.pid,
        runId: challenge.runId,
        target: target.origin,
    });
}

function stagingChallenge(target = STAGING_TARGET): SecurityExecutionChallenge {
    return Object.freeze({
        ownershipNonce: randomBytes(32).toString('hex'),
        runId: `security-${randomBytes(12).toString('hex')}`,
        target,
    });
}

function stagingPreflight(
    challenge: SecurityExecutionChallenge,
    overrides: Partial<SecurityStagingUnsignedAttestation> = {},
): SecurityStagingPreflight {
    const issuedAt = Date.now();
    const evidence = Object.freeze(
        SECURITY_STAGING_EVIDENCE_KINDS.map((kind) =>
            Object.freeze({ kind, recordId: `security-evidence-${randomBytes(16).toString('hex')}` }),
        ),
    ) as unknown as SecurityStagingEvidence;
    const unsigned = Object.freeze({
        attestationId: `security-attestation-${randomBytes(16).toString('hex')}`,
        evidence,
        expiresAt: issuedAt + 60_000,
        issuedAt,
        issuerId: STAGING_ISSUER_ID,
        kind: 'security-staging' as const,
        ownershipNonce: challenge.ownershipNonce,
        runId: challenge.runId,
        target: challenge.target,
        ...overrides,
    });
    return Object.freeze({
        ...unsigned,
        signature: signPayload(
            null,
            Buffer.from(securityStagingAttestationSigningPayload(unsigned), 'utf8'),
            stagingKeyPair.privateKey,
        ).toString('base64url'),
    });
}

function labOptions(store: SecurityLabStore) {
    return {
        adapters: DISABLED_SECURITY_LAB_ADAPTERS,
        databaseUrl: SAFE_DATABASE,
        preflight: localPreflight(),
        store,
        target: LOCAL_TARGET,
    } as const;
}

describe('security lab safety gates', () => {
    it('accepts a signed k6 staging attestation once and refuses replay', () => {
        const attestation = stagingPreflight(stagingChallenge());

        expect(authorizeSecurityStagingK6Target(STAGING_TARGET, attestation)).toBe(STAGING_TARGET);
        expect(() => authorizeSecurityStagingK6Target(STAGING_TARGET, attestation)).toThrow('preflight');
    });

    it('accepts only explicitly disposable PostgreSQL database identifiers', () => {
        expect(() => assertSafeSecurityDatabase('postgresql://db/neryth')).toThrow();
        expect(() => assertSafeSecurityDatabase('postgresql://db/neryth_test')).not.toThrow();
        expect(() => assertSafeSecurityDatabase('postgres://localhost/security_lab')).not.toThrow();

        expect(() => assertSafeSecurityDatabase('mysql://db/neryth_test')).toThrow();
        expect(() => assertSafeSecurityDatabase('postgresql://db/contest')).toThrow();
        expect(() => assertSafeSecurityDatabase('postgresql://db/neryth_prod_test')).toThrow();
        expect(() => assertSafeSecurityDatabase('postgresql://prod-db/neryth_test')).toThrow();
        expect(() => assertSafeSecurityDatabase('postgresql://database.example.com/neryth_test')).toThrow();
        expect(() => assertSafeSecurityDatabase('postgresql://security.evil.example/neryth_test')).toThrow();
        expect(() => assertSafeSecurityDatabase('postgresql://db/neryth_test?host=prod-db')).toThrow();
    });

    it('never includes database credentials or the supplied URL in refusal errors', () => {
        const unsafeUrl = 'postgresql://secret-user:secret-password@prod-db/neryth';

        let message = '';
        try {
            assertSafeSecurityDatabase(unsafeUrl);
        } catch (error) {
            message = error instanceof Error ? error.message : String(error);
        }

        expect(message).toContain('refused');
        expect(message).not.toContain(unsafeUrl);
        expect(message).not.toContain('secret-user');
        expect(message).not.toContain('secret-password');
    });

    it('allows loopback and the exact staging hostname but refuses every other target', () => {
        expect(() => assertSafeSecurityTarget('http://localhost:4173')).not.toThrow();
        expect(() => assertSafeSecurityTarget('http://127.0.0.1:4173')).not.toThrow();
        expect(() => assertSafeSecurityTarget('http://[::1]:4173')).not.toThrow();
        expect(() => assertSafeSecurityTarget('https://security-staging.neryth.com')).not.toThrow();

        expect(() => assertSafeSecurityTarget('https://neryth.com')).toThrow();
        expect(() => assertSafeSecurityTarget('https://app.neryth.com')).toThrow();
        expect(() => assertSafeSecurityTarget('https://86.105.4.3')).toThrow();
        expect(() => assertSafeSecurityTarget('https://preview.neryth.com')).toThrow();
        expect(() => assertSafeSecurityTarget('https://example.com')).toThrow();
        expect(() => assertSafeSecurityTarget('https://user:password@localhost:4173')).toThrow();
    });

    it('requires exact immutable preflight evidence before fixture execution', () => {
        const ownership = { ownershipNonce: 'a'.repeat(64), runId: `security-${'b'.repeat(24)}` };
        const stagingChallenge = {
            ...ownership,
            target: 'https://security-staging.neryth.com',
        };
        const localChallenge = { ...ownership, target: LOCAL_TARGET };

        expect(() => assertSafeSecurityFixtureExecution({
            databaseUrl: SAFE_DATABASE,
            ownership,
            preflight: stagingPreflight(stagingChallenge),
            target: stagingChallenge.target,
        })).not.toThrow();
        expect(() => assertSafeSecurityFixtureExecution({
            databaseUrl: SAFE_DATABASE,
            ownership,
            preflight: localPreflight()(localChallenge),
            target: LOCAL_TARGET,
        })).not.toThrow();
    });

    it('refuses remote side-effect adapters before any rows are created', async () => {
        const store = new InMemorySecurityLabStore();

        await expect(
            createSecurityLab({
                ...labOptions(store),
                adapters: {
                    ...DISABLED_SECURITY_LAB_ADAPTERS,
                    storage: { mode: 'remote' as never },
                },
            }),
        ).rejects.toThrow('adapter');
        expect(store.countAll()).toBe(0);
    });

    it('requires the exact mail, storage and AI adapter shape', async () => {
        const missingStore = new InMemorySecurityLabStore();
        const extraStore = new InMemorySecurityLabStore();

        await expect(
            createSecurityLab({
                ...labOptions(missingStore),
                adapters: {} as typeof DISABLED_SECURITY_LAB_ADAPTERS,
            }),
        ).rejects.toThrow('adapter');
        await expect(
            createSecurityLab({
                ...labOptions(extraStore),
                adapters: {
                    ...DISABLED_SECURITY_LAB_ADAPTERS,
                    webhook: { mode: 'disabled' },
                } as typeof DISABLED_SECURITY_LAB_ADAPTERS,
            }),
        ).rejects.toThrow('adapter');
        expect(missingStore.countAll()).toBe(0);
        expect(extraStore.countAll()).toBe(0);
    });
});

describe('disposable two-tenant fixture', () => {
    it('creates the complete deterministic shape with random ownership markers', async () => {
        const firstStore = new InMemorySecurityLabStore();
        const secondStore = new InMemorySecurityLabStore();
        const first = await createSecurityLab(labOptions(firstStore));
        const second = await createSecurityLab(labOptions(secondStore));

        expect(first.runId).toMatch(/^security-[a-f0-9]{24}$/);
        expect(first.ownershipNonce).toMatch(/^[a-f0-9]{64}$/);
        expect(first.runId).not.toBe(second.runId);
        expect(first.ownershipNonce).not.toBe(second.ownershipNonce);

        expect(Object.keys(first.companies)).toEqual(['companyA', 'companyB']);
        expect(Object.keys(first.facilities)).toEqual(['facilityA1', 'facilityA2', 'facilityB1', 'facilityB2']);
        expect(Object.keys(first.roles.companyA)).toEqual(SECURITY_LAB_ROLES);
        expect(Object.keys(first.roles.companyB)).toEqual(SECURITY_LAB_ROLES);

        const identities = [
            ...Object.values(first.roles.companyA),
            ...Object.values(first.roles.companyB),
        ];
        expect(identities).toHaveLength(12);
        expect(identities.every((identity) => identity.email.endsWith('@example.invalid'))).toBe(true);
        expect(first.roles.companyA.TECHNICIAN.facilityIds).toEqual([first.facilities.facilityA1.id]);
        expect(first.roles.companyA.VIEWER.facilityIds).toEqual([first.facilities.facilityA1.id]);
        expect(first.roles.companyA.REQUESTER.facilityIds).toEqual([first.facilities.facilityA1.id]);
        expect(first.roles.companyB.TECHNICIAN.facilityIds).toEqual([first.facilities.facilityB1.id]);
        expect(first.roles.companyB.VIEWER.facilityIds).toEqual([first.facilities.facilityB1.id]);
        expect(first.roles.companyB.REQUESTER.facilityIds).toEqual([first.facilities.facilityB1.id]);
        expect(first.roles.companyA.ADMIN.facilityIds).toEqual([
            first.facilities.facilityA1.id,
            first.facilities.facilityA2.id,
        ]);

        expect(Object.keys(first.objects.companyA.facilityA1)).toEqual(SECURITY_OBJECT_FAMILIES);
        expect(Object.keys(first.objects.companyA.facilityA2)).toEqual(SECURITY_OBJECT_FAMILIES);
        expect(Object.keys(first.objects.companyB.facilityB1)).toEqual(SECURITY_OBJECT_FAMILIES);
        expect(Object.keys(first.objects.companyB.facilityB2)).toEqual(SECURITY_OBJECT_FAMILIES);

        for (const family of SECURITY_OBJECT_FAMILIES) {
            expect(first.foreignIds.companyA[family]).toBe(first.objects.companyB.facilityB1[family].id);
            expect(first.foreignIds.companyB[family]).toBe(first.objects.companyA.facilityA1[family].id);
            expect(first.foreignIds.facilityA1[family]).toBe(first.objects.companyA.facilityA2[family].id);
            expect(first.foreignIds.facilityA2[family]).toBe(first.objects.companyA.facilityA1[family].id);
            expect(first.foreignIds.facilityB1[family]).toBe(first.objects.companyB.facilityB2[family].id);
            expect(first.foreignIds.facilityB2[family]).toBe(first.objects.companyB.facilityB1[family].id);
        }

        expect(firstStore.countAll()).toBe(62);
        const rowIds = firstStore.snapshot().map((row) => row.id);
        const uuidV4 = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
        expect(new Set(rowIds).size).toBe(62);
        expect(rowIds.every((id) => uuidV4.test(id))).toBe(true);
        const identityRows = firstStore.snapshot().filter((row) => row.kind === 'identity');
        expect(
            identityRows.find((row) => row.id === first.roles.companyA.TECHNICIAN.id)?.payload.facilityIds,
        ).toBe(JSON.stringify([first.facilities.facilityA1.id]));

        await first.teardown();
        await second.teardown();
    });

    it('keeps token material in a private closure and redacts serialization and log output', async () => {
        const secrets = {
            accessToken: 'access-secret-value',
            authHeader: 'Bearer access-secret-value',
            csrfToken: 'csrf-secret-value',
            refreshToken: 'refresh-secret-value',
        };
        const store = new InMemorySecurityLabStore();
        const fixture = await createSecurityLab({
            ...labOptions(store),
            tokenFactory: () => ({
                accessToken: secrets.accessToken,
                csrfToken: secrets.csrfToken,
                refreshToken: secrets.refreshToken,
            }),
        });
        const admin = fixture.roles.companyA.ADMIN;
        const context = fixture.requestContext(admin.id);

        expect(Object.keys(fixture)).not.toContain('requestContext');
        expect(Object.keys(context)).not.toContain('accessToken');
        expect(Object.keys(context)).not.toContain('refreshToken');
        expect(Object.keys(context)).not.toContain('cookie');

        const serialized = [
            JSON.stringify(fixture),
            JSON.stringify(context),
            JSON.stringify(fixture.toSanitizedReport()),
            format('%o', fixture),
            format('%o', context),
        ].join('\n');

        for (const value of Object.values(secrets)) {
            expect(serialized).not.toContain(value);
        }

        const headers = context.withHeaders((materialized) => ({ ...materialized }));
        expect(headers.authorization).toBe(secrets.authHeader);
        expect(headers.cookie).toContain(secrets.accessToken);
        expect(headers.cookie).toContain(secrets.refreshToken);
        expect(headers.cookie).toContain(secrets.csrfToken);

        await fixture.teardown();
        expect(() => fixture.requestContext(admin.id)).toThrow('active');
    });

    it('revokes every issued identity exactly once before idempotent teardown completes', async () => {
        const store = new InMemorySecurityLabStore();
        const revokedIdentityIds: string[] = [];
        const revoke = vi.fn(async (
            identity: SecurityIdentity,
            _tokens: SecurityTokenMaterial,
        ): Promise<void> => {
            revokedIdentityIds.push(identity.id);
        });
        const authAdapter: SecurityLabAuthAdapter = {
            issue: async (identity) => ({
                accessToken: `access-${identity.id}`,
                csrfToken: `csrf-${identity.id}`,
                refreshToken: `refresh-${identity.id}`,
            }),
            prepareIdentity: async (identity) => ({
                password: `password-${identity.id}`,
                passwordHash: `password-hash-${identity.id}`,
            }),
            revoke,
        };
        const fixture = await createSecurityLab({ ...labOptions(store), authAdapter });

        expect(await fixture.teardown()).toEqual({ deletedRows: 62, remainingRows: 0 });
        expect(await fixture.teardown()).toEqual({ deletedRows: 0, remainingRows: 0 });
        expect(revoke).toHaveBeenCalledTimes(12);
        expect(new Set(revokedIdentityIds)).toEqual(new Set([
            ...Object.values(fixture.roles.companyA),
            ...Object.values(fixture.roles.companyB),
        ].map((identity) => identity.id)));
    });

    it('rolls back every row when fixture creation fails part-way through', async () => {
        const store = new InMemorySecurityLabStore({ failAfterInserts: 9 });

        await expect(
            createSecurityLab({
                ...labOptions(store),
            }),
        ).rejects.toThrow('fixture creation');

        expect(store.countAll()).toBe(0);
    });

    it('does not insert rows when token material generation fails', async () => {
        const store = new InMemorySecurityLabStore();

        await expect(
            createSecurityLab({
                ...labOptions(store),
                tokenFactory: () => {
                    throw new Error('Injected token factory failure.');
                },
            }),
        ).rejects.toThrow('credential issuance');

        expect(store.countAll()).toBe(0);
    });

    it('uses exact tenant-aware cleanup selectors and is idempotent with zero owned rows remaining', async () => {
        const store = new InMemorySecurityLabStore();
        const fixture = await createSecurityLab(labOptions(store));
        const expectedOwnership: SecurityLabOwnership = {
            companyIds: [fixture.companies.companyA.id, fixture.companies.companyB.id],
            ownershipNonce: fixture.ownershipNonce,
            runId: fixture.runId,
        };

        const first = await fixture.teardown();
        const second = await fixture.teardown();

        expect(first).toEqual({ deletedRows: 62, remainingRows: 0 });
        expect(second).toEqual({ deletedRows: 0, remainingRows: 0 });
        expect(store.countAll()).toBe(0);
        expect(await store.countOwned(expectedOwnership)).toBe(0);

        const cleanupEvents = store.auditTrail().filter((event) => event.operation === 'deleteOwned');
        expect(cleanupEvents).toHaveLength(2);
        expect(cleanupEvents.every((event) => JSON.stringify(event.ownership) === JSON.stringify(expectedOwnership))).toBe(
            true,
        );
        expect(cleanupEvents.every((event) => Object.keys(event.ownership).sort().join(',') === 'companyIds,ownershipNonce,runId')).toBe(
            true,
        );
    });
});

describe('Playwright security lab bridge', () => {
    it('uses a safe loopback default and refuses staging without verified attestation', async () => {
        const { securityTargetFromEnvironment } = await loadSecurityLabBridge();

        expect(securityTargetFromEnvironment({})).toBe('http://127.0.0.1:4173');
        expect(() => securityTargetFromEnvironment({ SECURITY_BASE_URL: 'https://example.com' })).toThrow();
        expect(() =>
            securityTargetFromEnvironment({
                SECURITY_BASE_URL: 'https://security-staging.neryth.com',
            }),
        ).toThrow('preflight');
    });

    it('uses the same signed staging attestation for Playwright and fixture gates exactly once', async () => {
        const { createPlaywrightSecurityLab, securityTargetFromEnvironment } = await loadSecurityLabBridge();
        const attestation = stagingPreflight(stagingChallenge());
        const environment = {
            SECURITY_BASE_URL: STAGING_TARGET,
            SECURITY_DATABASE_URL: SAFE_DATABASE,
            SECURITY_STAGING_ATTESTATION: JSON.stringify(attestation),
        };
        const store = new InMemorySecurityLabStore();

        expect(securityTargetFromEnvironment(environment)).toBe(STAGING_TARGET);
        const fixture = await createPlaywrightSecurityLab({
            adapters: DISABLED_SECURITY_LAB_ADAPTERS,
            environment,
            store,
        });

        expect(fixture.runId).toBe(attestation.runId);
        expect(store.countAll()).toBe(62);
        expect(() => securityTargetFromEnvironment(environment)).toThrow('preflight');
        await fixture.teardown();
        expect(store.countAll()).toBe(0);
    });

    it('refuses fixture creation before store access when the disposable database gate is absent', async () => {
        const { createPlaywrightSecurityLab } = await loadSecurityLabBridge();
        const store = new InMemorySecurityLabStore();

        await expect(
            createPlaywrightSecurityLab({
                adapters: DISABLED_SECURITY_LAB_ADAPTERS,
                environment: {},
                preflight: localPreflight(),
                store,
            }),
        ).rejects.toThrow('database');
        expect(store.countAll()).toBe(0);
    });

    it('keeps the Playwright collector security-only with all capture disabled', () => {
        const configSource = readFileSync(
            path.resolve(__dirname, '../../../../tests/security/playwright.config.ts'),
            'utf8',
        );

        expect(configSource).toContain("import rootConfig from '../../playwright.config'");
        expect(configSource).toContain('testDir: securityTestDirectory');
        expect(configSource).toContain("testMatch: '**/*.spec.ts'");
        expect(configSource).toContain("'../../output/security/playwright'");
        expect(configSource).toContain("preserveOutput: 'never'");
        expect(configSource).toContain("reporter: 'line'");
        expect(configSource).toContain(
            'const stagingPreflight = securityStagingPreflightFromEnvironment(securityEnvironment)',
        );
        expect(configSource).toContain(
            'baseURL: securityTargetFromEnvironment(securityEnvironment, stagingPreflight)',
        );
        expect(configSource).not.toContain('process.env.SECURITY_BASE_URL');
        expect(configSource).toContain("screenshot: 'off'");
        expect(configSource).toContain("trace: 'off'");
        expect(configSource).toContain("video: 'off'");
    });
});

describe('review hardening regressions', () => {
    it('requires exact HTTP loopback listener ownership proof', async () => {
        expect(() => assertSafeSecurityTarget('https://127.0.0.1:4173')).toThrow();

        await expect(
            createSecurityLab({
                ...labOptions(new InMemorySecurityLabStore()),
                preflight: undefined as never,
            }),
        ).rejects.toThrow('preflight');
        await expect(
            createSecurityLab({
                ...labOptions(new InMemorySecurityLabStore()),
                preflight: fabricatedLocalPreflight,
            }),
        ).rejects.toThrow('live run-owned proof');
        await expect(
            createSecurityLab({
                ...labOptions(new InMemorySecurityLabStore()),
                preflight: (challenge) => {
                    const valid = localPreflight()(challenge);
                    return Object.freeze({ ...valid, processId: process.pid + 1 });
                },
            }),
        ).rejects.toThrow('preflight');
        await expect(
            createSecurityLab({
                ...labOptions(new InMemorySecurityLabStore()),
                preflight: (challenge) => {
                    const valid = localPreflight()(challenge);
                    return Object.freeze({ ...valid, owned: false as never });
                },
            }),
        ).rejects.toThrow('preflight');
    });

    it('rejects a proof whose real listener closed before the challenge', async () => {
        const listener = createServer((_request, response) => response.writeHead(204).end());
        await new Promise<void>((resolve, reject) => {
            listener.once('error', reject);
            listener.listen(0, '127.0.0.1', () => resolve());
        });
        const address = listener.address();
        if (!address || typeof address === 'string') throw new Error('Test listener did not expose a TCP port.');
        const target = `http://127.0.0.1:${address.port}`;
        const preflight = createSecurityLocalListenerPreflight(listener);
        await new Promise<void>((resolve, reject) => {
            listener.close((error) => error ? reject(error) : resolve());
        });
        const store = new InMemorySecurityLabStore();
        let message = '';
        try {
            await createSecurityLab({ ...labOptions(store), preflight, target });
        } catch (error) {
            message = error instanceof Error ? error.message : String(error);
        }

        expect(message).toContain('preflight refused');
        expect(message).not.toContain(target);
        expect(message).not.toContain(String(address.port));
        expect(store.countAll()).toBe(0);
    });

    it('rechecks listener liveness inside the transaction before the first write', async () => {
        const listener = createServer((_request, response) => response.writeHead(204).end());
        await new Promise<void>((resolve, reject) => {
            listener.once('error', reject);
            listener.listen(0, '127.0.0.1', () => resolve());
        });
        const address = listener.address();
        if (!address || typeof address === 'string') throw new Error('Test listener did not expose a TCP port.');
        const target = `http://127.0.0.1:${address.port}`;
        let releasePreparation!: () => void;
        let preparationStarted!: () => void;
        const preparationGate = new Promise<void>((resolve) => {
            releasePreparation = resolve;
        });
        const started = new Promise<void>((resolve) => {
            preparationStarted = resolve;
        });
        let preparationCount = 0;
        const authAdapter: SecurityLabAuthAdapter = {
            issue: async () => ({ accessToken: 'access', csrfToken: 'csrf', refreshToken: 'refresh' }),
            prepareIdentity: async () => {
                if (preparationCount++ === 0) {
                    preparationStarted();
                    await preparationGate;
                }
                return { password: 'synthetic-password', passwordHash: 'synthetic-password-hash' };
            },
        };
        const store = new InMemorySecurityLabStore();
        const creation = createSecurityLab({
            ...labOptions(store),
            authAdapter,
            preflight: createSecurityLocalListenerPreflight(listener),
            target,
        });
        await started;
        await new Promise<void>((resolve, reject) => {
            listener.close((error) => error ? reject(error) : resolve());
        });
        releasePreparation();

        await expect(creation).rejects.toThrow('fixture creation failed');
        expect(store.countAll()).toBe(0);
    });

    it('consumes each live listener provider exactly once', async () => {
        const preflight = localPreflight();
        const firstStore = new InMemorySecurityLabStore();
        const secondStore = new InMemorySecurityLabStore();
        const fixture = await createSecurityLab({ ...labOptions(firstStore), preflight });

        await expect(
            createSecurityLab({ ...labOptions(secondStore), preflight }),
        ).rejects.toThrow('preflight refused');
        expect(firstStore.countAll()).toBe(62);
        expect(secondStore.countAll()).toBe(0);
        await fixture.teardown();
    });

    it.each(SECURITY_STAGING_EVIDENCE_KINDS)('requires immutable staging preflight evidence %s', async (kind) => {
        const challenge = stagingChallenge();
        const valid = stagingPreflight(challenge);
        const evidence = Object.freeze(
            valid.evidence.map((record) =>
                record.kind === kind
                    ? Object.freeze({ ...record, recordId: 'unrecorded' })
                    : record,
            ),
        ) as unknown as SecurityStagingEvidence;
        await expect(
            createSecurityLab({
                ...labOptions(new InMemorySecurityLabStore()),
                preflight: undefined,
                stagingPreflight: stagingPreflight(challenge, { evidence }),
                target: STAGING_TARGET,
            }),
        ).rejects.toThrow('preflight');
    });

    it('rejects duplicate staging evidence identities before any rows are created', async () => {
        const store = new InMemorySecurityLabStore();
        const challenge = stagingChallenge();
        const evidence = Object.freeze(
            SECURITY_STAGING_EVIDENCE_KINDS.map((kind) =>
                Object.freeze({ kind, recordId: `security-evidence-${'1'.repeat(32)}` }),
            ),
        ) as unknown as SecurityStagingEvidence;

        await expect(
            createSecurityLab({
                ...labOptions(store),
                preflight: undefined,
                stagingPreflight: stagingPreflight(challenge, { evidence }),
                target: STAGING_TARGET,
            }),
        ).rejects.toThrow('preflight');
        expect(store.countAll()).toBe(0);
    });

    it('consumes a valid staging fixture attestation exactly once', async () => {
        const attestation = stagingPreflight(stagingChallenge());
        const firstStore = new InMemorySecurityLabStore();
        const replayStore = new InMemorySecurityLabStore();
        const fixture = await createSecurityLab({
            ...labOptions(firstStore),
            preflight: undefined,
            stagingPreflight: attestation,
            target: STAGING_TARGET,
        });

        await expect(createSecurityLab({
            ...labOptions(replayStore),
            preflight: undefined,
            stagingPreflight: attestation,
            target: STAGING_TARGET,
        })).rejects.toThrow('preflight');
        expect(firstStore.countAll()).toBe(62);
        expect(replayStore.countAll()).toBe(0);

        await fixture.teardown();
        expect(firstStore.countAll()).toBe(0);
    });

    it('rejects a correctly signed stale staging attestation with redacted zero-row failure', async () => {
        const now = Date.now();
        const attestation = stagingPreflight(stagingChallenge(), {
            expiresAt: now - 60_000,
            issuedAt: now - 120_000,
        });
        const store = new InMemorySecurityLabStore();
        let message = '';

        try {
            await createSecurityLab({
                ...labOptions(store),
                preflight: undefined,
                stagingPreflight: attestation,
                target: STAGING_TARGET,
            });
        } catch (error) {
            message = error instanceof Error ? error.message : String(error);
        }

        expect(message).toContain('preflight refused');
        expect(message).not.toContain(STAGING_TARGET);
        expect(message).not.toContain(attestation.signature);
        expect(message).not.toContain(attestation.attestationId);
        expect(message).not.toContain(attestation.evidence[0].recordId);
        expect(message).not.toContain(attestation.issuerId);
        expect(store.countAll()).toBe(0);
    });

    it('rejects a correctly signed staging attestation bound to the wrong target', async () => {
        const attestation = stagingPreflight(stagingChallenge(`${STAGING_TARGET}/wrong-target`));
        const store = new InMemorySecurityLabStore();

        await expect(createSecurityLab({
            ...labOptions(store),
            preflight: undefined,
            stagingPreflight: attestation,
            target: STAGING_TARGET,
        })).rejects.toThrow('preflight');
        expect(store.countAll()).toBe(0);
    });

    it('rejects caller self-attestation signed by an untrusted issuer key', async () => {
        const attackerKeyPair = generateKeyPairSync('ed25519');
        const trustedShape = stagingPreflight(stagingChallenge());
        const unsigned = Object.freeze({
            attestationId: trustedShape.attestationId,
            evidence: trustedShape.evidence,
            expiresAt: trustedShape.expiresAt,
            issuedAt: trustedShape.issuedAt,
            issuerId: trustedShape.issuerId,
            kind: trustedShape.kind,
            ownershipNonce: trustedShape.ownershipNonce,
            runId: trustedShape.runId,
            target: trustedShape.target,
        });
        const selfAttested = Object.freeze({
            ...unsigned,
            signature: signPayload(
                null,
                Buffer.from(securityStagingAttestationSigningPayload(unsigned), 'utf8'),
                attackerKeyPair.privateKey,
            ).toString('base64url'),
        });
        const store = new InMemorySecurityLabStore();

        await expect(createSecurityLab({
            ...labOptions(store),
            preflight: undefined,
            stagingPreflight: selfAttested,
            target: STAGING_TARGET,
        })).rejects.toThrow('preflight');
        expect(store.countAll()).toBe(0);
    });

    it.each([
        ['runId', `security-${'f'.repeat(24)}`],
        ['issuerId', 'security-issuer-impostor'],
    ] as const)('rejects a signed staging attestation whose %s binding is changed', async (field, value) => {
        const signed = stagingPreflight(stagingChallenge());
        const tampered = Object.freeze({ ...signed, [field]: value });
        const store = new InMemorySecurityLabStore();

        await expect(createSecurityLab({
            ...labOptions(store),
            preflight: undefined,
            stagingPreflight: tampered,
            target: STAGING_TARGET,
        })).rejects.toThrow('preflight');
        expect(store.countAll()).toBe(0);
    });

    it('never invokes a caller-supplied staging self-attestation callback', async () => {
        const store = new InMemorySecurityLabStore();
        const callerAttestation = vi.fn((challenge: SecurityExecutionChallenge) =>
            stagingPreflight({ ...challenge, target: STAGING_TARGET }),
        );

        await expect(createSecurityLab({
            ...labOptions(store),
            preflight: callerAttestation,
            stagingPreflight: undefined,
            target: STAGING_TARGET,
        })).rejects.toThrow('preflight');
        expect(callerAttestation).not.toHaveBeenCalled();
        expect(store.countAll()).toBe(0);
    });

    it('rejects adapter getters, proxies, inherited values and nested extras without leaking thrown credentials', async () => {
        const secret = 'adapter-secret-must-not-leak';
        const invalidAdapters = [
            {
                ...DISABLED_SECURITY_LAB_ADAPTERS,
                ai: { mode: 'disabled', nested: true },
            },
            {
                ...DISABLED_SECURITY_LAB_ADAPTERS,
                ai: Object.create({ mode: 'disabled' }),
            },
            {
                ...DISABLED_SECURITY_LAB_ADAPTERS,
                ai: Object.defineProperty({}, 'mode', {
                    enumerable: true,
                    get: () => {
                        throw new Error(secret);
                    },
                }),
            },
            new Proxy(DISABLED_SECURITY_LAB_ADAPTERS, {}),
        ];

        for (const adapters of invalidAdapters) {
            let message = '';
            try {
                await createSecurityLab({
                    ...labOptions(new InMemorySecurityLabStore()),
                    adapters: adapters as typeof DISABLED_SECURITY_LAB_ADAPTERS,
                });
            } catch (error) {
                message = error instanceof Error ? error.message : String(error);
            }
            expect(message).toContain('adapter');
            expect(message).not.toContain(secret);
        }
    });

    it('serializes parallel creates and parallel teardown without losing either fixture', async () => {
        const store = new InMemorySecurityLabStore();
        const [first, second] = await Promise.all([
            createSecurityLab(labOptions(store)),
            createSecurityLab(labOptions(store)),
        ]);

        expect(store.countAll()).toBe(124);
        const [firstCleanup, secondCleanup] = await Promise.all([first.teardown(), second.teardown()]);
        expect(firstCleanup.remainingRows).toBe(0);
        expect(secondCleanup.remainingRows).toBe(0);
        expect(store.countAll()).toBe(0);
    });

    it('invalidates existing contexts as teardown starts and shares the parallel cleanup attempt', async () => {
        let releaseCleanup!: () => void;
        let cleanupStarted!: () => void;
        const release = new Promise<void>((resolve) => {
            releaseCleanup = resolve;
        });
        const started = new Promise<void>((resolve) => {
            cleanupStarted = resolve;
        });
        const delegate = new InMemorySecurityLabStore();
        const store: SecurityLabStore = {
            countOwned: (ownership) => delegate.countOwned(ownership),
            transaction: (ownership, operation) =>
                delegate.transaction(ownership, (transaction) =>
                    operation({
                        ...transaction,
                        deleteOwned: async () => {
                            cleanupStarted();
                            await release;
                            return transaction.deleteOwned();
                        },
                    }),
                ),
        };
        const fixture = await createSecurityLab(labOptions(store));
        const context = fixture.requestContext(fixture.roles.companyA.ADMIN.id);
        const firstCleanup = fixture.teardown();
        await started;

        expect(() => context.withHeaders(() => undefined)).toThrow('active');
        const secondCleanup = fixture.teardown();
        releaseCleanup();
        expect(await firstCleanup).toEqual(await secondCleanup);
        expect(delegate.countAll()).toBe(0);
    });

    it('keeps contexts invalid after cleanup failure and permits exact retry', async () => {
        const delegate = new InMemorySecurityLabStore();
        let failCleanup = true;
        const store: SecurityLabStore = {
            countOwned: (ownership) => delegate.countOwned(ownership),
            transaction: (ownership, operation) =>
                delegate.transaction(ownership, (transaction) =>
                    operation({
                        ...transaction,
                        deleteOwned: async () => {
                            if (failCleanup) {
                                failCleanup = false;
                                throw new Error('cleanup-credential-secret');
                            }
                            return transaction.deleteOwned();
                        },
                    }),
                ),
        };
        const fixture = await createSecurityLab(labOptions(store));
        const context = fixture.requestContext(fixture.roles.companyA.ADMIN.id);

        await expect(fixture.teardown()).rejects.not.toThrow('cleanup-credential-secret');
        expect(() => context.withHeaders(() => undefined)).toThrow('active');
        expect(delegate.countAll()).toBe(62);
        expect((await fixture.teardown()).remainingRows).toBe(0);
        expect(delegate.countAll()).toBe(0);
    });

    it('counts remaining rows in the same transaction as exact deletion', async () => {
        const store = new InMemorySecurityLabStore();
        const fixture = await createSecurityLab(labOptions(store));
        await fixture.teardown();

        const cleanupEvents = store.auditTrail().filter((event) =>
            ['deleteOwned', 'countOwned'].includes(event.operation),
        );
        const deleteEvent = cleanupEvents.find((event) => event.operation === 'deleteOwned');
        const countEvent = cleanupEvents.find((event) => event.operation === 'countOwned');
        expect(deleteEvent?.transactionId).toBeTruthy();
        expect(countEvent?.transactionId).toBe(deleteEvent?.transactionId);
    });

    it('redacts credentials thrown by the auth adapter and leaves no rows', async () => {
        const secret = 'auth-adapter-credential-secret';
        const authAdapter: SecurityLabAuthAdapter = {
            issue: async () => {
                throw new Error(secret);
            },
            prepareIdentity: async () => ({ password: secret, passwordHash: secret }),
        };
        const store = new InMemorySecurityLabStore();
        let message = '';
        try {
            await createSecurityLab({ ...labOptions(store), authAdapter });
        } catch (error) {
            message = error instanceof Error ? error.message : String(error);
        }
        expect(message).toContain('credential issuance');
        expect(message).not.toContain(secret);
        expect(store.countAll()).toBe(0);
    });

    it('refuses an application-auth database mismatch before import without leaking either URL', async () => {
        const previousDatabaseUrl = process.env.DATABASE_URL;
        const mismatchedDatabaseUrl =
            'postgresql://mismatch-secret-user:mismatch-secret-password@db/other_security_test';
        process.env.DATABASE_URL = mismatchedDatabaseUrl;
        let message = '';
        let bindingMessage = '';
        const store = new InMemorySecurityLabStore();
        try {
            const adapter = new NerythApplicationSecurityAuthAdapter(SAFE_DATABASE);
            await adapter.issue(
                {
                    companyId: '7eb35bc4-55dd-4137-92ef-6115364b2481',
                    email: 'mismatch@example.invalid',
                    facilityIds: [],
                    id: '51557e41-ae38-41d6-84b9-a6418f5cc849',
                    role: 'ADMIN',
                },
                { password: 'not-materialized', passwordHash: 'not-materialized' },
            );
        } catch (error) {
            message = error instanceof Error ? error.message : String(error);
        }
        try {
            await createSecurityLab({
                ...labOptions(store),
                authAdapter: new NerythApplicationSecurityAuthAdapter(mismatchedDatabaseUrl),
            });
        } catch (error) {
            bindingMessage = error instanceof Error ? error.message : String(error);
        } finally {
            if (previousDatabaseUrl === undefined) delete process.env.DATABASE_URL;
            else process.env.DATABASE_URL = previousDatabaseUrl;
        }

        expect(message).toContain('application credential issuance failed');
        expect(bindingMessage).toContain('database binding refused');
        expect(store.countAll()).toBe(0);
        expect(message).not.toContain(SAFE_DATABASE);
        expect(message).not.toContain(mismatchedDatabaseUrl);
        expect(message).not.toContain('mismatch-secret');
        expect(bindingMessage).not.toContain(SAFE_DATABASE);
        expect(bindingMessage).not.toContain(mismatchedDatabaseUrl);
        expect(bindingMessage).not.toContain('mismatch-secret');
    });

    it('verifies the injected Prisma connection identity before any model access', async () => {
        const expectedDatabaseUrl =
            'postgresql://security-user:claimed-secret@127.0.0.1:5432/claimed_security_test';
        const actualDatabaseName = 'actual_security_secret_test';
        const companyCount = vi.fn(async () => 0);
        const transaction = {
            $queryRaw: vi.fn(async () => [{
                databaseName: actualDatabaseName,
                schemaName: 'public',
                serverAddress: '127.0.0.1',
                serverPort: 5432,
            }]),
            company: { count: companyCount },
        };
        const prisma = {
            $transaction: vi.fn(async (
                operation: (database: typeof transaction) => Promise<unknown>,
            ) => operation(transaction)),
        } as unknown as PrismaClient;
        const store = new PrismaSecurityLabStore(prisma, expectedDatabaseUrl);
        const ownership: SecurityLabOwnership = {
            companyIds: [
                '89b8b07f-a532-4a65-9a52-f5fc73abb980',
                '3698b8ec-2c08-448f-883a-cd5e185be821',
            ],
            ownershipNonce: 'a'.repeat(64),
            runId: `security-${'b'.repeat(24)}`,
        };

        let message = '';
        try {
            await store.countOwned(ownership);
        } catch (error) {
            message = error instanceof Error ? error.message : String(error);
        }

        expect(transaction.$queryRaw).toHaveBeenCalledOnce();
        expect(companyCount).not.toHaveBeenCalled();
        expect(message).toContain('ownership count failed');
        expect(message).not.toContain(expectedDatabaseUrl);
        expect(message).not.toContain('claimed-secret');
        expect(message).not.toContain('claimed_security_test');
        expect(message).not.toContain(actualDatabaseName);
    });
});

const realDatabaseIt = process.env.SECURITY_REAL_DB_TEST === '1' ? it : it.skip;
const twoDatabaseIt =
    process.env.SECURITY_REAL_DB_TEST === '1' && process.env.SECURITY_SECOND_DATABASE_URL ? it : it.skip;

async function securityFixtureTableCounts(prisma: PrismaClient): Promise<readonly number[]> {
    return Promise.all([
        prisma.company.count(),
        prisma.facility.count(),
        prisma.user.count(),
        prisma.facilityAssignment.count(),
        prisma.system.count(),
        prisma.part.count(),
        prisma.workOrder.count(),
        prisma.document.count(),
        prisma.workOrderComment.count(),
        prisma.sensorReading.count(),
        prisma.purchaseOrder.count(),
        prisma.report.count(),
        prisma.notification.count(),
        prisma.documentEmbedding.count(),
        prisma.refreshToken.count(),
    ]);
}

describe('real PostgreSQL security lab integration', () => {
    realDatabaseIt('materializes the full Prisma graph with application auth and tears it down exactly', async () => {
        const databaseUrl = process.env.SECURITY_DATABASE_URL;
        if (!databaseUrl) throw new Error('SECURITY_DATABASE_URL is required for the real database integration test.');

        const listener = createServer((_request, response) => {
            response.writeHead(204).end();
        });
        await new Promise<void>((resolve, reject) => {
            listener.once('error', reject);
            listener.listen(0, '127.0.0.1', () => resolve());
        });
        const address = listener.address();
        if (!address || typeof address === 'string') throw new Error('Run-owned listener did not expose a TCP port.');
        const target = `http://127.0.0.1:${address.port}`;

        const { PrismaClient } = await import('@prisma/client');
        const prisma = new PrismaClient({ datasources: { db: { url: databaseUrl } } });
        let fixture: SecurityLabFixture | undefined;
        try {
            fixture = await createSecurityLab({
                adapters: DISABLED_SECURITY_LAB_ADAPTERS,
                authAdapter: new NerythApplicationSecurityAuthAdapter(databaseUrl),
                databaseUrl,
                preflight: createSecurityLocalListenerPreflight(listener),
                store: new PrismaSecurityLabStore(prisma, databaseUrl),
                target,
            });

            const companyIds = [fixture.companies.companyA.id, fixture.companies.companyB.id];
            const where = { companyId: { in: companyIds } };
            const counts = await Promise.all([
                prisma.company.count({ where: { id: { in: companyIds } } }),
                prisma.facility.count({ where }),
                prisma.user.count({ where }),
                prisma.facilityAssignment.count({ where }),
                prisma.system.count({ where }),
                prisma.part.count({ where }),
                prisma.workOrder.count({ where }),
                prisma.document.count({ where }),
                prisma.workOrderComment.count({ where }),
                prisma.sensorReading.count({ where }),
                prisma.purchaseOrder.count({ where }),
                prisma.report.count({ where }),
                prisma.notification.count({ where }),
                prisma.documentEmbedding.count({ where }),
                prisma.refreshToken.count({ where }),
            ]);
            expect(counts).toEqual([2, 4, 16, 22, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 12]);

            const admin = fixture.roles.companyA.ADMIN;
            const context = fixture.requestContext(admin.id);
            const headers = context.withHeaders((value) => ({ ...value }));
            const accessToken = headers.authorization.replace(/^Bearer /u, '');
            const refreshToken = decodeURIComponent(
                /(?:^|; )refresh_token=([^;]+)/u.exec(headers.cookie)?.[1] ?? '',
            );
            const { verify } = await import('jsonwebtoken');
            const payload = verify(accessToken, process.env.JWT_SECRET!) as Record<string, unknown>;
            expect(payload).toMatchObject({
                companyId: admin.companyId,
                role: 'ADMIN',
                type: 'user',
                userId: admin.id,
            });
            expect(typeof payload.authzVersion).toBe('string');
            expect(await prisma.refreshToken.findUnique({
                where: { token: createHash('sha256').update(refreshToken).digest('hex') },
            })).toMatchObject({ companyId: admin.companyId, userId: admin.id });

            const credentials = context.withCredentials((value) => ({ ...value }));
            const storedAdmin = await prisma.user.findUniqueOrThrow({ where: { id: admin.id } });
            const bcrypt = (await import('bcryptjs')).default;
            expect(await bcrypt.compare(credentials.password, storedAdmin.passwordHash)).toBe(true);

            const { authenticate, _clearUserCacheForTesting } = await import('../../middleware/auth');
            const authenticateBoundary = async (tenantId: string) => {
                const request = {
                    cookies: {},
                    headers: { authorization: `Bearer ${accessToken}` },
                    tenantId,
                } as unknown as Request;
                const responseState: { body?: unknown; statusCode: number } = { statusCode: 200 };
                const response = {
                    json: vi.fn((body: unknown) => {
                        responseState.body = body;
                        return response;
                    }),
                    status: vi.fn((statusCode: number) => {
                        responseState.statusCode = statusCode;
                        return response;
                    }),
                } as unknown as Response;
                const next = vi.fn() as unknown as NextFunction;

                await authenticate(request, response, next);
                return { next, request, responseState };
            };

            _clearUserCacheForTesting();
            const accepted = await authenticateBoundary(admin.companyId);
            expect(accepted.responseState).toEqual({ statusCode: 200 });
            expect(accepted.next).toHaveBeenCalledOnce();
            expect(accepted.request.user).toMatchObject({
                companyId: admin.companyId,
                id: admin.id,
                role: 'ADMIN',
            });

            const crossTenant = await authenticateBoundary(fixture.companies.companyB.id);
            expect(crossTenant.next).not.toHaveBeenCalled();
            expect(crossTenant.responseState).toMatchObject({ statusCode: 403 });

            expect(await fixture.teardown()).toEqual({ deletedRows: 96, remainingRows: 0 });
            expect(await fixture.teardown()).toEqual({ deletedRows: 0, remainingRows: 0 });
            expect(await Promise.all([
                prisma.company.count({ where: { id: { in: companyIds } } }),
                prisma.user.count({ where }),
                prisma.documentEmbedding.count({ where }),
                prisma.purchaseOrder.count({ where }),
                prisma.refreshToken.count({ where }),
            ])).toEqual([0, 0, 0, 0, 0]);

            const afterTeardown = await authenticateBoundary(admin.companyId);
            expect(afterTeardown.next).not.toHaveBeenCalled();
            expect(afterTeardown.responseState).toMatchObject({
                body: {
                    error: {
                        code: 'TOKEN_REVOKED',
                    },
                },
                statusCode: 401,
            });
            fixture = undefined;
        } finally {
            if (fixture) await fixture.teardown().catch(() => undefined);
            await prisma.$disconnect();
            const { prisma: applicationPrisma } = await import('../../config/database');
            await applicationPrisma.$disconnect();
            await new Promise<void>((resolve, reject) => {
                listener.close((error) => error ? reject(error) : resolve());
            });
        }
    }, 60_000);

    twoDatabaseIt('rejects a claimed database that differs from the injected Prisma connection', async () => {
        const actualDatabaseUrl = process.env.SECURITY_DATABASE_URL;
        const claimedDatabaseUrl = process.env.SECURITY_SECOND_DATABASE_URL;
        if (!actualDatabaseUrl || !claimedDatabaseUrl) {
            throw new Error('Two distinct disposable security database URLs are required.');
        }
        expect(claimedDatabaseUrl).not.toBe(actualDatabaseUrl);

        const listener = createServer((_request, response) => {
            response.writeHead(204).end();
        });
        await new Promise<void>((resolve, reject) => {
            listener.once('error', reject);
            listener.listen(0, '127.0.0.1', () => resolve());
        });
        const address = listener.address();
        if (!address || typeof address === 'string') throw new Error('Run-owned listener did not expose a TCP port.');
        const target = `http://127.0.0.1:${address.port}`;

        const { PrismaClient: RuntimePrismaClient } = await import('@prisma/client');
        const actualPrisma = new RuntimePrismaClient({ datasources: { db: { url: actualDatabaseUrl } } });
        const claimedPrisma = new RuntimePrismaClient({ datasources: { db: { url: claimedDatabaseUrl } } });
        let unexpectedFixture: SecurityLabFixture | undefined;
        try {
            const actualBefore = await securityFixtureTableCounts(actualPrisma);
            const claimedBefore = await securityFixtureTableCounts(claimedPrisma);
            let message = '';
            try {
                unexpectedFixture = await createSecurityLab({
                    adapters: DISABLED_SECURITY_LAB_ADAPTERS,
                    databaseUrl: claimedDatabaseUrl,
                    preflight: createSecurityLocalListenerPreflight(listener),
                    store: new PrismaSecurityLabStore(actualPrisma, claimedDatabaseUrl),
                    target,
                });
            } catch (error) {
                message = error instanceof Error ? error.message : String(error);
            }
            const actualAfter = await securityFixtureTableCounts(actualPrisma);
            const claimedAfter = await securityFixtureTableCounts(claimedPrisma);

            expect(message).toContain('fixture creation failed');
            expect(message).not.toContain(actualDatabaseUrl);
            expect(message).not.toContain(claimedDatabaseUrl);
            expect(actualAfter).toEqual(actualBefore);
            expect(claimedAfter).toEqual(claimedBefore);
        } finally {
            if (unexpectedFixture) await unexpectedFixture.teardown().catch(() => undefined);
            await Promise.all([actualPrisma.$disconnect(), claimedPrisma.$disconnect()]);
            await new Promise<void>((resolve, reject) => {
                listener.close((error) => error ? reject(error) : resolve());
            });
        }
    }, 60_000);
});
