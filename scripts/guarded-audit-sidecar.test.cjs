'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { attest, validateManifest } = require('./guarded-audit-sidecar.cjs');

const NOW = 1_750_000_000_000;
const NONCE = 'a'.repeat(64);
const FINGERPRINT = 'b'.repeat(64);

function manifest(overrides = {}) {
    return {
        version: 1,
        backendHost: '127.0.0.1',
        backendPort: 43101,
        frontendHost: '127.0.0.1',
        frontendPort: 43102,
        backendPid: 32101,
        companyId: 'codex-audit-sidecar-test',
        emailSuffix: 'sidecar-test',
        runNonce: NONCE,
        databaseFingerprint: FINGERPRINT,
        providerFlags: {
            SENDGRID_INVITATION_SMTP_ENABLED: 'false',
            SENDGRID_EVENT_WEBHOOK_ENABLED: 'false',
            EMAIL_DELIVERY_WEBHOOK_ENABLED: 'false',
        },
        createdAt: NOW,
        ...overrides,
    };
}

function dependencies(overrides = {}) {
    return {
        readManifest: async () => manifest(),
        listenerOwned: async () => true,
        proveDatabase: async () => true,
        ...overrides,
    };
}

const headers = {
    'x-neryth-audit-run-nonce': NONCE,
    'x-neryth-audit-db-fingerprint': FINGERPRINT,
};

test('accepts only a fresh mode-0600 loopback launch manifest with all provider paths exactly false', () => {
    assert.equal(validateManifest(manifest(), 0o600, NOW), true);
    assert.equal(validateManifest(manifest(), 0o644, NOW), false);
    assert.equal(validateManifest(manifest({ backendHost: '0.0.0.0' }), 0o600, NOW), false);
    assert.equal(validateManifest(manifest({ createdAt: NOW - (2 * 60 * 60 * 1000) - 1 }), 0o600, NOW), false);
    assert.equal(validateManifest(manifest({ backendPid: undefined }), 0o600, NOW), false);
});

for (const flag of [
    'SENDGRID_INVITATION_SMTP_ENABLED',
    'SENDGRID_EVENT_WEBHOOK_ENABLED',
    'EMAIL_DELIVERY_WEBHOOK_ENABLED',
]) {
    test(`rejects missing or enabled ${flag}`, () => {
        const missingFlags = { ...manifest().providerFlags };
        delete missingFlags[flag];
        assert.equal(validateManifest(manifest({ providerFlags: missingFlags }), 0o600, NOW), false);
        assert.equal(validateManifest(manifest({
            providerFlags: { ...manifest().providerFlags, [flag]: 'true' },
        }), 0o600, NOW), false);
    });
}

test('returns boolean-only proof when manifest, listener lineage, DB fingerprint, tenant, and nonce match', async () => {
    assert.deepEqual(await attest(headers, dependencies()), {
        kind: 'guarded-audit-runtime',
        databaseFingerprintVerified: true,
        tenantOwnershipVerified: true,
        providerDeliveryDisabled: true,
        backendListenerLineageVerified: true,
    });
});

test('fails closed for wrong request nonce or DB fingerprint', async () => {
    assert.equal(await attest({ ...headers, 'x-neryth-audit-run-nonce': 'c'.repeat(64) }, dependencies()), null);
    assert.equal(await attest({ ...headers, 'x-neryth-audit-db-fingerprint': 'd'.repeat(64) }, dependencies()), null);
});

test('fails closed for wrong PID/listener lineage or a dead process', async () => {
    assert.equal(await attest(headers, dependencies({ listenerOwned: async () => false })), null);
    assert.equal(await attest(headers, dependencies({ listenerOwned: async () => { throw new Error('dead'); } })), null);
});

test('fails closed for wrong database fingerprint, tenant, or ownership nonce', async () => {
    assert.equal(await attest(headers, dependencies({ proveDatabase: async () => false })), null);
});

test('fails closed for a missing, partial, unreadable, or stale manifest', async () => {
    assert.equal(await attest(headers, dependencies({ readManifest: async () => { throw new Error('missing'); } })), null);
    assert.equal(validateManifest({ version: 1 }, 0o600, NOW), false);
    assert.equal(validateManifest(manifest({ createdAt: NOW - (2 * 60 * 60 * 1000) - 1 }), 0o600, NOW), false);
});
