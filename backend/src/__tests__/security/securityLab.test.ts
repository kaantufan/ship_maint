import { readFileSync } from 'node:fs';
import path from 'node:path';
import { format } from 'node:util';

import { describe, expect, it, vi } from 'vitest';

import {
    DISABLED_SECURITY_LAB_ADAPTERS,
    InMemorySecurityLabStore,
    SECURITY_LAB_ROLES,
    SECURITY_OBJECT_FAMILIES,
    assertSafeSecurityDatabase,
    assertSafeSecurityFixtureExecution,
    assertSafeSecurityTarget,
    createSecurityLab,
    type SecurityLabAdapters,
    type SecurityLabFixture,
    type SecurityLabOwnership,
    type SecurityLabStore,
} from './securityLab';

interface SecurityLabBridgeModule {
    createPlaywrightSecurityLab(options: {
        adapters: SecurityLabAdapters;
        environment: Readonly<Record<string, string | undefined>>;
        store: SecurityLabStore;
    }): Promise<SecurityLabFixture>;
    securityTargetFromEnvironment(environment: Readonly<Record<string, string | undefined>>): string;
}

function loadSecurityLabBridge(): Promise<SecurityLabBridgeModule> {
    return vi.importActual<SecurityLabBridgeModule>('../../../../tests/security/securityLab');
}

const LOCAL_TARGET = 'http://127.0.0.1:4173';
const SAFE_DATABASE = 'postgresql://security_user:security_password@db/neryth_security_test';

describe('security lab safety gates', () => {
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

    it('requires both provisioned and verified gates before staging fixture execution', () => {
        const stagingInput = {
            databaseUrl: SAFE_DATABASE,
            target: 'https://security-staging.neryth.com',
        };

        expect(() => assertSafeSecurityFixtureExecution(stagingInput)).toThrow();
        expect(() =>
            assertSafeSecurityFixtureExecution({
                ...stagingInput,
                staging: { provisioned: true, verified: false },
            }),
        ).toThrow();
        expect(() =>
            assertSafeSecurityFixtureExecution({
                ...stagingInput,
                staging: { provisioned: false, verified: true },
            }),
        ).toThrow();
        expect(() =>
            assertSafeSecurityFixtureExecution({
                ...stagingInput,
                staging: { provisioned: true, verified: true },
            }),
        ).not.toThrow();
        expect(() =>
            assertSafeSecurityFixtureExecution({ databaseUrl: SAFE_DATABASE, target: LOCAL_TARGET }),
        ).not.toThrow();
    });

    it('refuses remote side-effect adapters before any rows are created', async () => {
        const store = new InMemorySecurityLabStore();

        await expect(
            createSecurityLab({
                adapters: {
                    ...DISABLED_SECURITY_LAB_ADAPTERS,
                    storage: { mode: 'remote' as never },
                },
                databaseUrl: SAFE_DATABASE,
                store,
                target: LOCAL_TARGET,
            }),
        ).rejects.toThrow('adapter');
        expect(store.countAll()).toBe(0);
    });

    it('requires the exact mail, storage and AI adapter shape', async () => {
        const missingStore = new InMemorySecurityLabStore();
        const extraStore = new InMemorySecurityLabStore();

        await expect(
            createSecurityLab({
                adapters: {} as typeof DISABLED_SECURITY_LAB_ADAPTERS,
                databaseUrl: SAFE_DATABASE,
                store: missingStore,
                target: LOCAL_TARGET,
            }),
        ).rejects.toThrow('adapter');
        await expect(
            createSecurityLab({
                adapters: {
                    ...DISABLED_SECURITY_LAB_ADAPTERS,
                    webhook: { mode: 'disabled' },
                } as typeof DISABLED_SECURITY_LAB_ADAPTERS,
                databaseUrl: SAFE_DATABASE,
                store: extraStore,
                target: LOCAL_TARGET,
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
        const first = await createSecurityLab({
            adapters: DISABLED_SECURITY_LAB_ADAPTERS,
            databaseUrl: SAFE_DATABASE,
            store: firstStore,
            target: LOCAL_TARGET,
        });
        const second = await createSecurityLab({
            adapters: DISABLED_SECURITY_LAB_ADAPTERS,
            databaseUrl: SAFE_DATABASE,
            store: secondStore,
            target: LOCAL_TARGET,
        });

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
            cookie: 'session-cookie-secret-value',
            refreshToken: 'refresh-secret-value',
        };
        const store = new InMemorySecurityLabStore();
        const fixture = await createSecurityLab({
            adapters: DISABLED_SECURITY_LAB_ADAPTERS,
            databaseUrl: SAFE_DATABASE,
            store,
            target: LOCAL_TARGET,
            tokenFactory: () => ({
                accessToken: secrets.accessToken,
                cookie: secrets.cookie,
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
        expect(headers.cookie).toContain(secrets.cookie);

        await fixture.teardown();
        expect(() => fixture.requestContext(admin.id)).toThrow('torn down');
    });

    it('rolls back every row when fixture creation fails part-way through', async () => {
        const store = new InMemorySecurityLabStore({ failAfterInserts: 9 });

        await expect(
            createSecurityLab({
                adapters: DISABLED_SECURITY_LAB_ADAPTERS,
                databaseUrl: SAFE_DATABASE,
                store,
                target: LOCAL_TARGET,
            }),
        ).rejects.toThrow('Injected security lab store failure');

        expect(store.countAll()).toBe(0);
    });

    it('does not insert rows when token material generation fails', async () => {
        const store = new InMemorySecurityLabStore();

        await expect(
            createSecurityLab({
                adapters: DISABLED_SECURITY_LAB_ADAPTERS,
                databaseUrl: SAFE_DATABASE,
                store,
                target: LOCAL_TARGET,
                tokenFactory: () => {
                    throw new Error('Injected token factory failure.');
                },
            }),
        ).rejects.toThrow('Injected token factory failure');

        expect(store.countAll()).toBe(0);
    });

    it('uses exact tenant-aware cleanup selectors and is idempotent with zero owned rows remaining', async () => {
        const store = new InMemorySecurityLabStore();
        const fixture = await createSecurityLab({
            adapters: DISABLED_SECURITY_LAB_ADAPTERS,
            databaseUrl: SAFE_DATABASE,
            store,
            target: LOCAL_TARGET,
        });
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
    it('uses a safe loopback default and fails closed for arbitrary or unverified staging targets', async () => {
        const { securityTargetFromEnvironment } = await loadSecurityLabBridge();

        expect(securityTargetFromEnvironment({})).toBe('http://127.0.0.1:4173');
        expect(() => securityTargetFromEnvironment({ SECURITY_BASE_URL: 'https://example.com' })).toThrow();
        expect(() =>
            securityTargetFromEnvironment({
                SECURITY_BASE_URL: 'https://security-staging.neryth.com',
            }),
        ).toThrow('provisioned and verified');
        expect(() =>
            securityTargetFromEnvironment({
                SECURITY_BASE_URL: 'https://security-staging.neryth.com',
                SECURITY_STAGING_PROVISIONED: '1',
            }),
        ).toThrow('provisioned and verified');
        expect(
            securityTargetFromEnvironment({
                SECURITY_BASE_URL: 'https://security-staging.neryth.com',
                SECURITY_STAGING_PROVISIONED: '1',
                SECURITY_STAGING_VERIFIED: '1',
            }),
        ).toBe('https://security-staging.neryth.com');
    });

    it('refuses fixture creation before store access when the disposable database gate is absent', async () => {
        const { createPlaywrightSecurityLab } = await loadSecurityLabBridge();
        const store = new InMemorySecurityLabStore();

        await expect(
            createPlaywrightSecurityLab({
                adapters: DISABLED_SECURITY_LAB_ADAPTERS,
                environment: {},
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
        expect(configSource).toContain('baseURL: securityTargetFromEnvironment()');
        expect(configSource).toContain("screenshot: 'off'");
        expect(configSource).toContain("trace: 'off'");
        expect(configSource).toContain("video: 'off'");
    });
});
