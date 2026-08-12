'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

function isDevelopmentAudit() {
    return process.env.NODE_ENV === 'development'
        && process.env.ALLOW_AUDIT_FIXTURE === 'NERYTH_DISPOSABLE_AUDIT'
        && /^\d+$/.test(process.env.GUARDED_BACKEND_PORT ?? '');
}

function hasMode(stat, expected) {
    return (stat.mode & 0o777) === expected;
}

function ownedByCurrentUser(stat) {
    return typeof process.getuid !== 'function' || stat.uid === process.getuid();
}

function consumeReleaseAttestation() {
    if (
        process.env.NODE_ENV !== 'production'
        || process.env.ALLOW_RELEASE_REHEARSAL_FIXTURE !== 'NERYTH_DISPOSABLE_RELEASE'
        || !/^[0-9a-f]{40}$/.test(process.env.NERYTH_RELEASE_EXPECTED_SHA ?? '')
        || !/^[0-9a-f]{64}$/.test(process.env.NERYTH_RELEASE_RUN_SENTINEL ?? '')
        || !/^\d+$/.test(process.env.GUARDED_BACKEND_PORT ?? '')
        || !/^[0-9a-f]{64}$/.test(process.env.NERYTH_RELEASE_TURNSTILE_TOKEN ?? '')
        || !/^[0-9a-f]{64}$/.test(process.env.NERYTH_RELEASE_ADMIN_TURNSTILE_TOKEN ?? '')
        || !/^[0-9a-f]{64}$/.test(process.env.TURNSTILE_SECRET_KEY ?? '')
    ) return null;

    const controlPath = process.env.NERYTH_RELEASE_CONTROL_FILE;
    if (!controlPath || !path.isAbsolute(controlPath) || path.basename(controlPath) !== 'loopback-preload-control.json') return null;
    const parentPath = path.dirname(controlPath);
    let parentStat;
    let controlStat;
    let descriptor;
    try {
        parentStat = fs.lstatSync(parentPath);
        controlStat = fs.lstatSync(controlPath);
        if (
            !parentStat.isDirectory()
            || parentStat.isSymbolicLink()
            || !hasMode(parentStat, 0o700)
            || !ownedByCurrentUser(parentStat)
            || !controlStat.isFile()
            || controlStat.isSymbolicLink()
            || !hasMode(controlStat, 0o600)
            || !ownedByCurrentUser(controlStat)
        ) return null;

        descriptor = fs.openSync(controlPath, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
        const openedStat = fs.fstatSync(descriptor);
        if (openedStat.dev !== controlStat.dev || openedStat.ino !== controlStat.ino) return null;
        const control = JSON.parse(fs.readFileSync(descriptor, 'utf8'));
        const baseKeys = [
            'adminTurnstileAction', 'adminTurnstileToken',
            'backendPort', 'expectedSha', 'repoRoot', 'runSentinel', 'schemaVersion',
            'turnstileAction', 'turnstileHostname', 'turnstileSecret', 'turnstileToken',
        ];
        const loadKeys = [
            'backendHost', 'companyId', 'databaseFingerprint', 'loadIdentityCount',
            'loadProfile', 'runNonce', 'sentinelHash', 'identityManifestHash',
        ];
        const releaseLoadRequested = process.env.NERYTH_RELEASE_LOAD_PROFILE === 'release-100vu';
        const expectedKeys = releaseLoadRequested ? [...baseKeys, ...loadKeys] : baseKeys;
        if (Object.keys(control).sort().join(',') !== expectedKeys.sort().join(',')) return null;

        const repoRoot = fs.realpathSync(path.resolve(__dirname, '..'));
        const currentHead = execFileSync('git', ['-C', repoRoot, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
        if (
            control.schemaVersion !== (releaseLoadRequested ? 2 : 1)
            || control.repoRoot !== repoRoot
            || control.expectedSha !== process.env.NERYTH_RELEASE_EXPECTED_SHA
            || control.expectedSha !== currentHead
            || control.runSentinel !== process.env.NERYTH_RELEASE_RUN_SENTINEL
            || control.backendPort !== Number(process.env.GUARDED_BACKEND_PORT)
            || control.turnstileSecret !== process.env.TURNSTILE_SECRET_KEY
            || control.turnstileToken !== process.env.NERYTH_RELEASE_TURNSTILE_TOKEN
            || control.adminTurnstileToken !== process.env.NERYTH_RELEASE_ADMIN_TURNSTILE_TOKEN
            || control.turnstileHostname !== process.env.TURNSTILE_EXPECTED_HOSTNAME
            || control.turnstileAction !== process.env.TURNSTILE_EXPECTED_ACTION
            || control.turnstileHostname !== '127.0.0.1'
            || control.turnstileAction !== 'user-login'
            || control.adminTurnstileAction !== 'admin-login'
            || control.adminTurnstileToken === control.turnstileToken
            || (releaseLoadRequested && (
                control.loadProfile !== 'release-100vu'
                || control.backendHost !== '127.0.0.1'
                || control.companyId !== process.env.AUDIT_COMPANY_ID
                || control.runNonce !== process.env.AUDIT_RUN_NONCE
                || control.databaseFingerprint !== process.env.AUDIT_DB_FINGERPRINT
                || control.sentinelHash !== process.env.NERYTH_RELEASE_LOAD_SENTINEL_HASH
                || control.loadIdentityCount !== 100
                || control.identityManifestHash !== process.env.NERYTH_RELEASE_LOAD_IDENTITIES_HASH
                || !/^[0-9a-f]{64}$/.test(control.identityManifestHash)
            ))
        ) return null;

        const finalStat = fs.lstatSync(controlPath);
        if (finalStat.dev !== openedStat.dev || finalStat.ino !== openedStat.ino) return null;
        fs.unlinkSync(controlPath);
        return control;
    } catch {
        return null;
    } finally {
        if (descriptor !== undefined) fs.closeSync(descriptor);
    }
}

const developmentAudit = isDevelopmentAudit();
const releaseAttestation = developmentAudit ? null : consumeReleaseAttestation();
if (!developmentAudit && !releaseAttestation) {
    throw new Error('The guarded loopback preload is restricted to the disposable audit launcher.');
}

if (releaseAttestation) {
    const releaseProfileSymbol = Symbol.for('neryth.releaseRehearsalProfile');
    Object.defineProperty(globalThis, releaseProfileSymbol, {
        configurable: false,
        enumerable: false,
        writable: false,
        value: Object.freeze(releaseAttestation.schemaVersion === 2 ? {
            schemaVersion: 2,
            backendHost: releaseAttestation.backendHost,
            backendPort: releaseAttestation.backendPort,
            expectedSha: releaseAttestation.expectedSha,
            loadProfile: releaseAttestation.loadProfile,
            companyId: releaseAttestation.companyId,
            runNonce: releaseAttestation.runNonce,
            databaseFingerprint: releaseAttestation.databaseFingerprint,
            sentinelHash: releaseAttestation.sentinelHash,
            loadIdentityCount: releaseAttestation.loadIdentityCount,
            identityManifestHash: releaseAttestation.identityManifestHash,
        } : {
            schemaVersion: 1,
            backendPort: releaseAttestation.backendPort,
            generalRateLimitMax: 10_000,
        }),
    });
    const siteVerifyUrl = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
    const originalFetch = globalThis.fetch;
    const jsonResponse = (status, body) => new globalThis.Response(JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
    });
    globalThis.fetch = async (input, init = {}) => {
        const requestedUrl = typeof input === 'string' || input instanceof URL ? String(input) : input.url;
        if (requestedUrl !== siteVerifyUrl) return originalFetch(input, init);

        const method = String(init.method || (typeof input === 'object' && 'method' in input ? input.method : 'GET')).toUpperCase();
        if (method !== 'POST') {
            return jsonResponse(405, { success: false, 'error-codes': ['invalid-request-method'] });
        }
        const body = init.body;
        if (!(body instanceof globalThis.URLSearchParams) && typeof body !== 'string') {
            return jsonResponse(200, { success: false, 'error-codes': ['invalid-input-response'] });
        }
        const params = body instanceof globalThis.URLSearchParams ? body : new globalThis.URLSearchParams(body);
        const keys = [...params.keys()];
        const allowedKeys = new Set(['secret', 'response', 'remoteip']);
        const exactShape = keys.every((key) => allowedKeys.has(key))
            && params.getAll('secret').length === 1
            && params.getAll('response').length === 1
            && params.getAll('remoteip').length <= 1;
        const remoteIp = params.get('remoteip');
        if (
            !exactShape
            || params.get('secret') !== releaseAttestation.turnstileSecret
            || ![releaseAttestation.turnstileToken, releaseAttestation.adminTurnstileToken].includes(params.get('response'))
            || (remoteIp !== null && !['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(remoteIp))
        ) {
            return jsonResponse(200, { success: false, 'error-codes': ['invalid-input-response'] });
        }
        const requestedAction = params.get('response') === releaseAttestation.adminTurnstileToken
            ? releaseAttestation.adminTurnstileAction
            : releaseAttestation.turnstileAction;
        return jsonResponse(200, {
            success: true,
            hostname: releaseAttestation.turnstileHostname,
            action: requestedAction,
        });
    };
}

const net = require('node:net');
const guardedPort = Number(process.env.GUARDED_BACKEND_PORT);
const originalListen = net.Server.prototype.listen;

net.Server.prototype.listen = function guardedLoopbackListen(...args) {
    if (args[0] === guardedPort && typeof args[1] !== 'string') {
        args.splice(1, 0, '127.0.0.1');
    } else if (args[0] && typeof args[0] === 'object' && args[0].port === guardedPort) {
        args[0] = { ...args[0], host: '127.0.0.1' };
    }
    return originalListen.apply(this, args);
};
