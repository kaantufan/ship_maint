import { describe, expect, it } from 'vitest';
import { isAttestedReleaseRehearsalAdminLoopback } from './releaseRehearsalAdmin';

const profileSymbol = Symbol.for('neryth.releaseRehearsalProfile');

function attestedGlobal(overrides: Record<string, unknown> = {}): typeof globalThis {
    const target = {} as typeof globalThis;
    Object.defineProperty(target, profileSymbol, {
        configurable: false,
        enumerable: false,
        writable: false,
        value: Object.freeze({ schemaVersion: 1, backendPort: 4173, generalRateLimitMax: 10_000, ...overrides }),
    });
    return target;
}

const input = {
    nodeEnv: 'production',
    hostname: '127.0.0.1',
    localPort: 4173,
    configuredPort: 4173,
    fixtureSentinel: 'NERYTH_DISPOSABLE_RELEASE',
    guardedBackendPort: '4173',
    expectedSha: 'a'.repeat(40),
};

describe('isAttestedReleaseRehearsalAdminLoopback', () => {
    it('accepts only the frozen preload-owned release profile on the exact loopback port', () => {
        expect(isAttestedReleaseRehearsalAdminLoopback(input, attestedGlobal())).toBe(true);
        expect(isAttestedReleaseRehearsalAdminLoopback(
            { ...input, hostname: 'localhost' },
            attestedGlobal(),
        )).toBe(true);
    });

    it.each([
        ['development runtime', { nodeEnv: 'development' }],
        ['non-loopback hostname', { hostname: 'admin.example.com' }],
        ['different listener port', { localPort: 4174 }],
        ['different configured port', { configuredPort: 4174 }],
        ['missing fixture sentinel', { fixtureSentinel: undefined }],
        ['different guarded port', { guardedBackendPort: '4174' }],
        ['invalid expected SHA', { expectedSha: 'not-a-sha' }],
    ])('rejects %s', (_name, overrides) => {
        expect(isAttestedReleaseRehearsalAdminLoopback({ ...input, ...overrides }, attestedGlobal())).toBe(false);
    });

    it('rejects absent, mutable, malformed, and load-only profiles', () => {
        expect(isAttestedReleaseRehearsalAdminLoopback(input, {} as typeof globalThis)).toBe(false);

        const mutable = {} as typeof globalThis;
        Object.defineProperty(mutable, profileSymbol, {
            configurable: true,
            enumerable: false,
            writable: true,
            value: { schemaVersion: 1, backendPort: 4173, generalRateLimitMax: 10_000 },
        });
        expect(isAttestedReleaseRehearsalAdminLoopback(input, mutable)).toBe(false);
        expect(isAttestedReleaseRehearsalAdminLoopback(input, attestedGlobal({ schemaVersion: 2 }))).toBe(false);
        expect(isAttestedReleaseRehearsalAdminLoopback(input, attestedGlobal({ generalRateLimitMax: 9999 }))).toBe(false);
    });
});
