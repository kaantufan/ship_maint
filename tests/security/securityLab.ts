import {
    assertSafeSecurityDatabase,
    assertSafeSecurityTarget,
    createSecurityLab,
    type CreateSecurityLabOptions,
    type SecurityLabFixture,
} from '../../backend/src/__tests__/security/securityLab';

export {
    DISABLED_SECURITY_LAB_ADAPTERS,
    NerythApplicationSecurityAuthAdapter,
    PrismaSecurityLabStore,
    SECURITY_LAB_ROLES,
    SECURITY_OBJECT_FAMILIES,
    SECURITY_STAGING_EVIDENCE_KINDS,
    assertSafeSecurityDatabase,
    assertSafeSecurityFixtureExecution,
    assertSafeSecurityTarget,
    createSecurityLocalListenerPreflight,
} from '../../backend/src/__tests__/security/securityLab';

export type {
    SecurityExecutionChallenge,
    SecurityExecutionPreflight,
    SecurityIdentity,
    SecurityLabAuthAdapter,
    SecurityLabAdapters,
    SecurityLabFixture,
    SecurityLabRole,
    SecurityLabStore,
    SecurityObjectFamily,
    SecurityPreflightProvider,
    SecurityRequestContext,
    SecurityStagingEvidence,
    SecurityStagingPreflight,
} from '../../backend/src/__tests__/security/securityLab';

export interface SecurityLabEnvironment {
    readonly SECURITY_BASE_URL?: string;
    readonly SECURITY_DATABASE_URL?: string;
}

const DEFAULT_LOCAL_SECURITY_TARGET = 'http://127.0.0.1:4173';
export function securityTargetFromEnvironment(environment: SecurityLabEnvironment = process.env): string {
    const rawTarget = environment.SECURITY_BASE_URL?.trim() || DEFAULT_LOCAL_SECURITY_TARGET;
    return assertSafeSecurityTarget(rawTarget).origin;
}

export interface CreatePlaywrightSecurityLabOptions
    extends Omit<CreateSecurityLabOptions, 'databaseUrl' | 'target'> {
    readonly environment?: SecurityLabEnvironment;
}

export async function createPlaywrightSecurityLab(
    options: CreatePlaywrightSecurityLabOptions,
): Promise<SecurityLabFixture> {
    const environment = options.environment ?? process.env;
    const databaseUrl = environment.SECURITY_DATABASE_URL?.trim();
    if (!databaseUrl) {
        throw new Error('Security lab database refused: SECURITY_DATABASE_URL is required.');
    }
    assertSafeSecurityDatabase(databaseUrl);

    const target = securityTargetFromEnvironment(environment);

    return createSecurityLab({
        adapters: options.adapters,
        authAdapter: options.authAdapter,
        databaseUrl,
        preflight: options.preflight,
        store: options.store,
        target,
        tokenFactory: options.tokenFactory,
    });
}
