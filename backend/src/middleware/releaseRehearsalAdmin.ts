const PROFILE_SYMBOL = Symbol.for('neryth.releaseRehearsalProfile');

interface ReleaseRehearsalAdminInput {
    nodeEnv: string;
    hostname: string;
    localPort?: number;
    configuredPort: number;
    fixtureSentinel?: string;
    guardedBackendPort?: string;
    expectedSha?: string;
}

interface ReleaseRehearsalProfile {
    schemaVersion?: unknown;
    backendPort?: unknown;
    generalRateLimitMax?: unknown;
}

export function isAttestedReleaseRehearsalAdminLoopback(
    input: ReleaseRehearsalAdminInput,
    target: typeof globalThis = globalThis,
): boolean {
    const descriptor = Object.getOwnPropertyDescriptor(target, PROFILE_SYMBOL);
    const profile = descriptor?.value as ReleaseRehearsalProfile | undefined;
    return input.nodeEnv === 'production'
        && (input.hostname === '127.0.0.1' || input.hostname === 'localhost')
        && input.localPort === input.configuredPort
        && input.fixtureSentinel === 'NERYTH_DISPOSABLE_RELEASE'
        && input.guardedBackendPort === String(input.configuredPort)
        && /^[0-9a-f]{40}$/.test(input.expectedSha ?? '')
        && descriptor?.configurable === false
        && descriptor.enumerable === false
        && descriptor.writable === false
        && Object.isFrozen(profile)
        && profile?.schemaVersion === 1
        && profile.backendPort === input.configuredPort
        && profile.generalRateLimitMax === 10_000;
}
