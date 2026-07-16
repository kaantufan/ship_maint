import {
    assertSafeSecurityDatabase,
    assertSafeSecurityTarget,
    authorizeSecurityStagingPlaywrightTarget,
    createSecurityLab,
    type CreateSecurityLabOptions,
    type SecurityLabFixture,
    type SecurityStagingEvidence,
    type SecurityStagingPreflight,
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
    authorizeSecurityStagingPlaywrightTarget,
    authorizeSecurityStagingK6Target,
    createSecurityLocalListenerPreflight,
    securityStagingAttestationSigningPayload,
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
    SecurityStagingUnsignedAttestation,
} from '../../backend/src/__tests__/security/securityLab';

export interface SecurityLabEnvironment {
    readonly SECURITY_BASE_URL?: string;
    readonly SECURITY_DATABASE_URL?: string;
    readonly SECURITY_STAGING_ATTESTATION?: string;
}

const DEFAULT_LOCAL_SECURITY_TARGET = 'http://127.0.0.1:4173';
const STAGING_ATTESTATION_KEYS = [
    'attestationId',
    'evidence',
    'expiresAt',
    'issuedAt',
    'issuerId',
    'kind',
    'ownershipNonce',
    'runId',
    'signature',
    'target',
] as const;

function refuseSerializedStagingPreflight(): never {
    throw new Error('Security staging preflight refused: signed environment attestation is required.');
}

function hasExactKeys(value: unknown, expectedKeys: readonly string[]): value is Record<string, unknown> {
    return Boolean(
        value &&
        typeof value === 'object' &&
        !Array.isArray(value) &&
        Object.getPrototypeOf(value) === Object.prototype &&
        Object.keys(value).sort().join(',') === [...expectedKeys].sort().join(','),
    );
}

export function securityStagingPreflightFromEnvironment(
    environment: SecurityLabEnvironment = process.env,
): SecurityStagingPreflight | undefined {
    const serialized = environment.SECURITY_STAGING_ATTESTATION?.trim();
    if (!serialized) return undefined;
    if (serialized.length > 16_384) return refuseSerializedStagingPreflight();

    try {
        const parsed: unknown = JSON.parse(serialized);
        if (!hasExactKeys(parsed, STAGING_ATTESTATION_KEYS) || !Array.isArray(parsed.evidence)) {
            return refuseSerializedStagingPreflight();
        }
        if (parsed.evidence.length !== 5) return refuseSerializedStagingPreflight();
        const evidence = Object.freeze(parsed.evidence.map((record) => {
            if (!hasExactKeys(record, ['kind', 'recordId'])) return refuseSerializedStagingPreflight();
            return Object.freeze({ kind: record.kind, recordId: record.recordId });
        })) as unknown as SecurityStagingEvidence;
        return Object.freeze({
            attestationId: parsed.attestationId,
            evidence,
            expiresAt: parsed.expiresAt,
            issuedAt: parsed.issuedAt,
            issuerId: parsed.issuerId,
            kind: parsed.kind,
            ownershipNonce: parsed.ownershipNonce,
            runId: parsed.runId,
            signature: parsed.signature,
            target: parsed.target,
        }) as SecurityStagingPreflight;
    } catch {
        return refuseSerializedStagingPreflight();
    }
}

export function securityTargetFromEnvironment(
    environment: SecurityLabEnvironment = process.env,
    stagingPreflight: SecurityStagingPreflight | undefined = securityStagingPreflightFromEnvironment(environment),
): string {
    const rawTarget = environment.SECURITY_BASE_URL?.trim() || DEFAULT_LOCAL_SECURITY_TARGET;
    const target = assertSafeSecurityTarget(rawTarget);
    if (target.hostname.toLowerCase() === 'security-staging.neryth.com') {
        if (!stagingPreflight) return refuseSerializedStagingPreflight();
        return authorizeSecurityStagingPlaywrightTarget(target.origin, stagingPreflight);
    }
    if (stagingPreflight) return refuseSerializedStagingPreflight();
    return target.origin;
}

export interface CreatePlaywrightSecurityLabOptions
    extends Omit<CreateSecurityLabOptions, 'databaseUrl' | 'stagingPreflight' | 'target'> {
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

    const rawTarget = environment.SECURITY_BASE_URL?.trim() || DEFAULT_LOCAL_SECURITY_TARGET;
    const target = assertSafeSecurityTarget(rawTarget);
    const stagingPreflight = securityStagingPreflightFromEnvironment(environment);
    const isSecurityStaging = target.hostname.toLowerCase() === 'security-staging.neryth.com';
    if (isSecurityStaging !== Boolean(stagingPreflight)) return refuseSerializedStagingPreflight();

    return createSecurityLab({
        adapters: options.adapters,
        authAdapter: options.authAdapter,
        databaseUrl,
        preflight: options.preflight,
        stagingPreflight,
        store: options.store,
        target: target.origin,
        tokenFactory: options.tokenFactory,
    });
}
