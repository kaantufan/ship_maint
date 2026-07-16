import {
    assertSafeSecurityDatabase,
    assertSafeSecurityTarget,
    createSecurityLab,
    type CreateSecurityLabOptions,
    type SecurityLabFixture,
    type SecurityStagingGate,
} from '../../backend/src/__tests__/security/securityLab';

export {
    DISABLED_SECURITY_LAB_ADAPTERS,
    SECURITY_LAB_ROLES,
    SECURITY_OBJECT_FAMILIES,
    assertSafeSecurityDatabase,
    assertSafeSecurityFixtureExecution,
    assertSafeSecurityTarget,
} from '../../backend/src/__tests__/security/securityLab';

export type {
    SecurityIdentity,
    SecurityLabAdapters,
    SecurityLabFixture,
    SecurityLabRole,
    SecurityLabStore,
    SecurityObjectFamily,
    SecurityRequestContext,
} from '../../backend/src/__tests__/security/securityLab';

export interface SecurityLabEnvironment {
    readonly SECURITY_BASE_URL?: string;
    readonly SECURITY_DATABASE_URL?: string;
    readonly SECURITY_STAGING_PROVISIONED?: string;
    readonly SECURITY_STAGING_VERIFIED?: string;
}

const DEFAULT_LOCAL_SECURITY_TARGET = 'http://127.0.0.1:4173';
const SECURITY_STAGING_HOSTNAME = 'security-staging.neryth.com';

function stagingGateFromEnvironment(environment: SecurityLabEnvironment): SecurityStagingGate {
    return Object.freeze({
        provisioned: environment.SECURITY_STAGING_PROVISIONED === '1',
        verified: environment.SECURITY_STAGING_VERIFIED === '1',
    });
}

export function securityTargetFromEnvironment(environment: SecurityLabEnvironment = process.env): string {
    const rawTarget = environment.SECURITY_BASE_URL?.trim() || DEFAULT_LOCAL_SECURITY_TARGET;
    const target = assertSafeSecurityTarget(rawTarget);
    if (target.hostname.toLowerCase() === SECURITY_STAGING_HOSTNAME) {
        const staging = stagingGateFromEnvironment(environment);
        if (!staging.provisioned || !staging.verified) {
            throw new Error(
                'Security staging target refused: provisioned and verified environment gates are required.',
            );
        }
    }
    return target.origin;
}

export interface CreatePlaywrightSecurityLabOptions
    extends Omit<CreateSecurityLabOptions, 'databaseUrl' | 'staging' | 'target'> {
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
    const targetUrl = assertSafeSecurityTarget(target);
    const staging =
        targetUrl.hostname.toLowerCase() === SECURITY_STAGING_HOSTNAME
            ? stagingGateFromEnvironment(environment)
            : undefined;

    return createSecurityLab({
        adapters: options.adapters,
        databaseUrl,
        staging,
        store: options.store,
        target,
        tokenFactory: options.tokenFactory,
    });
}
