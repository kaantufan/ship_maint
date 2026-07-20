'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const http = require('node:http');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');

const execFileAsync = promisify(execFile);
const MAX_MANIFEST_AGE_MS = 2 * 60 * 60 * 1000;

function constantTimeEqual(left, right) {
    const leftBytes = Buffer.from(String(left), 'utf8');
    const rightBytes = Buffer.from(String(right), 'utf8');
    return leftBytes.length === rightBytes.length && crypto.timingSafeEqual(leftBytes, rightBytes);
}

function fingerprintDatabaseIdentity(identity) {
    return crypto.createHash('sha256').update(JSON.stringify(identity)).digest('hex');
}

function validateManifest(manifest, mode, now = Date.now()) {
    return Boolean(
        manifest
        && mode === 0o600
        && manifest.version === 1
        && manifest.backendHost === '127.0.0.1'
        && manifest.frontendHost === '127.0.0.1'
        && Number.isInteger(manifest.backendPort)
        && manifest.backendPort > 1023
        && manifest.backendPort < 65536
        && Number.isInteger(manifest.frontendPort)
        && manifest.frontendPort > 1023
        && manifest.frontendPort < 65536
        && Number.isInteger(manifest.backendPid)
        && manifest.backendPid > 1
        && /^codex-audit-[a-z0-9-]{8,}$/.test(manifest.companyId ?? '')
        && /^[a-z0-9-]+$/.test(manifest.emailSuffix ?? '')
        && /^[a-f0-9]{48,128}$/.test(manifest.runNonce ?? '')
        && /^[a-f0-9]{64}$/.test(manifest.databaseFingerprint ?? '')
        && manifest.providerFlags?.SENDGRID_INVITATION_SMTP_ENABLED === 'false'
        && manifest.providerFlags?.SENDGRID_EVENT_WEBHOOK_ENABLED === 'false'
        && manifest.providerFlags?.EMAIL_DELIVERY_WEBHOOK_ENABLED === 'false'
        && Number.isInteger(manifest.createdAt)
        && manifest.createdAt <= now
        && now - manifest.createdAt <= MAX_MANIFEST_AGE_MS
    );
}

async function readOwnedManifest(manifestPath) {
    const [raw, stat] = await Promise.all([
        fs.readFile(manifestPath, 'utf8'),
        fs.stat(manifestPath),
    ]);
    const manifest = JSON.parse(raw);
    if (!validateManifest(manifest, stat.mode & 0o777)) throw new Error('invalid manifest');
    return manifest;
}

async function listenerBelongsToProcessTree(host, port, backendPid) {
    if (host !== '127.0.0.1') return false;
    try {
        process.kill(backendPid, 0);
        const { stdout } = await execFileAsync('lsof', [
            '-nP', '-a', '-p', String(backendPid), `-iTCP@${host}:${port}`, '-sTCP:LISTEN', '-t',
        ]);
        const listenerPids = [...new Set(stdout.split(/\s+/).filter(Boolean).map(Number))];
        return listenerPids.length === 1 && listenerPids[0] === backendPid;
    } catch {
        return false;
    }
}

async function proveDisposableDatabase(manifest) {
    const { PrismaClient } = require('../backend/node_modules/@prisma/client');
    const prisma = new PrismaClient();
    try {
        const identities = await prisma.$queryRawUnsafe(`SELECT
            current_database() AS database,
            current_user AS username,
            inet_server_addr()::text AS "serverAddress",
            inet_server_port() AS "serverPort"`);
        if (
            identities.length !== 1
            || !constantTimeEqual(fingerprintDatabaseIdentity(identities[0]), manifest.databaseFingerprint)
        ) return false;
        const company = await prisma.company.findUnique({
            where: { id: manifest.companyId },
            select: { features: true },
        });
        const features = company?.features;
        return Boolean(
            features
            && typeof features === 'object'
            && !Array.isArray(features)
            && features.disposableAuditFixture === true
            && typeof features.runNonce === 'string'
            && constantTimeEqual(features.runNonce, manifest.runNonce)
        );
    } finally {
        await prisma.$disconnect();
    }
}

async function attest(headers, dependencies) {
    const reject = (reason) => {
        dependencies.onFailure?.(reason);
        return null;
    };
    try {
        const manifest = await dependencies.readManifest();
        if (!constantTimeEqual(headers['x-neryth-audit-run-nonce'] ?? '', manifest.runNonce)) {
            return reject('request-nonce');
        }
        if (!constantTimeEqual(headers['x-neryth-audit-db-fingerprint'] ?? '', manifest.databaseFingerprint)) {
            return reject('request-fingerprint');
        }
        if (!(await dependencies.listenerOwned(manifest.backendHost, manifest.backendPort, manifest.backendPid))) {
            return reject('listener-lineage');
        }
        if (!(await dependencies.proveDatabase(manifest))) return reject('database-ownership');
        return {
            kind: 'guarded-audit-runtime',
            databaseFingerprintVerified: true,
            tenantOwnershipVerified: true,
            providerDeliveryDisabled: true,
            backendListenerLineageVerified: true,
        };
    } catch {
        return reject('manifest-or-runtime');
    }
}

async function start() {
    const manifestPath = process.env.AUDIT_LAUNCH_MANIFEST;
    const sidecarPort = Number.parseInt(process.env.AUDIT_SIDECAR_PORT ?? '', 10);
    if (!manifestPath || !Number.isInteger(sidecarPort) || sidecarPort < 1024 || sidecarPort > 65535) {
        throw new Error('Guarded sidecar configuration is invalid.');
    }
    const dependencies = {
        readManifest: () => readOwnedManifest(manifestPath),
        listenerOwned: listenerBelongsToProcessTree,
        proveDatabase: proveDisposableDatabase,
        onFailure: (reason) => process.stderr.write(`attestation rejected: ${reason}\n`),
    };
    const server = http.createServer(async (req, res) => {
        if (req.method !== 'GET' || req.url !== '/attest') {
            res.writeHead(404, { 'content-type': 'application/json' });
            res.end(JSON.stringify({ error: { code: 'NOT_FOUND', message: 'Not found' } }));
            return;
        }
        const proof = await attest(req.headers, dependencies);
        if (!proof) {
            res.writeHead(404, { 'content-type': 'application/json' });
            res.end(JSON.stringify({ error: { code: 'NOT_FOUND', message: 'Not found' } }));
            return;
        }
        res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
        res.end(JSON.stringify({ success: true, data: proof }));
    });
    server.listen(sidecarPort, '127.0.0.1');
}

module.exports = {
    attest,
    fingerprintDatabaseIdentity,
    listenerBelongsToProcessTree,
    readOwnedManifest,
    validateManifest,
};

if (require.main === module) {
    start().catch(() => process.exit(1));
}
