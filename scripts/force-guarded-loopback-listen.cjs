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
    ) return false;

    const controlPath = process.env.NERYTH_RELEASE_CONTROL_FILE;
    if (!controlPath || !path.isAbsolute(controlPath) || path.basename(controlPath) !== 'loopback-preload-control.json') return false;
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
        ) return false;

        descriptor = fs.openSync(controlPath, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
        const openedStat = fs.fstatSync(descriptor);
        if (openedStat.dev !== controlStat.dev || openedStat.ino !== controlStat.ino) return false;
        const control = JSON.parse(fs.readFileSync(descriptor, 'utf8'));
        const expectedKeys = ['backendPort', 'expectedSha', 'repoRoot', 'runSentinel', 'schemaVersion'];
        if (Object.keys(control).sort().join(',') !== expectedKeys.sort().join(',')) return false;

        const repoRoot = fs.realpathSync(path.resolve(__dirname, '..'));
        const currentHead = execFileSync('git', ['-C', repoRoot, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
        if (
            control.schemaVersion !== 1
            || control.repoRoot !== repoRoot
            || control.expectedSha !== process.env.NERYTH_RELEASE_EXPECTED_SHA
            || control.expectedSha !== currentHead
            || control.runSentinel !== process.env.NERYTH_RELEASE_RUN_SENTINEL
            || control.backendPort !== Number(process.env.GUARDED_BACKEND_PORT)
        ) return false;

        const finalStat = fs.lstatSync(controlPath);
        if (finalStat.dev !== openedStat.dev || finalStat.ino !== openedStat.ino) return false;
        fs.unlinkSync(controlPath);
        return true;
    } catch {
        return false;
    } finally {
        if (descriptor !== undefined) fs.closeSync(descriptor);
    }
}

if (!isDevelopmentAudit() && !consumeReleaseAttestation()) {
    throw new Error('The guarded loopback preload is restricted to the disposable audit launcher.');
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
