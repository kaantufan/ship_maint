'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const net = require('node:net');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');

const execFileAsync = promisify(execFile);
const POSTGRES_IMAGE = 'pgvector/pgvector:0.8.2-pg16-bookworm';
const REDIS_IMAGE = 'redis:7-alpine';
const FORBIDDEN_INPUTS = [
    'DATABASE_URL', 'DIRECT_URL', 'REDIS_URL', 'AUDIT_DB_FINGERPRINT',
    'DOCKER_HOST', 'DOCKER_CONTEXT',
    'GUARDED_POSTGRES_CONTAINER', 'GUARDED_REDIS_CONTAINER',
    'GUARDED_POSTGRES_PORT', 'GUARDED_REDIS_PORT',
];

function readOwnedBootstrap(outputPath) {
    const stat = fs.lstatSync(outputPath);
    if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('Bootstrap output must be a regular file.');
    if ((stat.mode & 0o777) !== 0o600) throw new Error('Bootstrap output must be mode 0600.');
    if (typeof process.getuid === 'function' && stat.uid !== process.getuid()) {
        throw new Error('Bootstrap output must be owned by the current user.');
    }
    const parent = fs.statSync(require('node:path').dirname(outputPath));
    if ((parent.mode & 0o077) !== 0 || (typeof process.getuid === 'function' && parent.uid !== process.getuid())) {
        throw new Error('Bootstrap output parent must be private and owner-controlled.');
    }
    const payload = JSON.parse(fs.readFileSync(outputPath, 'utf8'));
    for (const key of ['postgresId', 'redisId']) {
        if (!/^[a-f0-9]{64}$/.test(payload[key] ?? '')) throw new Error(`Bootstrap ${key} is invalid.`);
    }
    if (!/^neryth-audit-pg-[a-f0-9]{24}$/.test(payload.postgresName ?? '')) throw new Error('Bootstrap postgresName is invalid.');
    if (!/^neryth-audit-redis-[a-f0-9]{24}$/.test(payload.redisName ?? '')) throw new Error('Bootstrap redisName is invalid.');
    if (!/^neryth-audit-pgdata-[a-f0-9]{24}$/.test(payload.postgresVolume ?? '')) throw new Error('Bootstrap postgresVolume is invalid.');
    if (!/^neryth-audit-redisdata-[a-f0-9]{24}$/.test(payload.redisVolume ?? '')) throw new Error('Bootstrap redisVolume is invalid.');
    if (!/^[a-f0-9]{48}$/.test(payload.label ?? '')) throw new Error('Bootstrap label is invalid.');
    for (const key of ['postgresPort', 'redisPort']) {
        if (!Number.isInteger(payload[key]) || payload[key] < 1 || payload[key] > 65535) throw new Error(`Bootstrap ${key} is invalid.`);
    }
    for (const key of ['postgresPassword', 'postgresDatabase', 'postgresUser']) {
        if (typeof payload[key] !== 'string' || payload[key].length === 0) throw new Error(`Bootstrap ${key} is invalid.`);
    }
    return payload;
}

function assertNoInjectedRuntime(env) {
    const supplied = FORBIDDEN_INPUTS.filter((key) => Object.hasOwn(env, key));
    if (supplied.length) throw new Error('Caller-supplied runtime targets are forbidden.');
}

function attestContainer(inspect, expected) {
    const binding = inspect?.NetworkSettings?.Ports?.[expected.containerPort]?.[0];
    const dataMount = inspect?.Mounts?.find((mount) => mount.Destination === expected.volumeDestination);
    return Boolean(
        inspect?.Id === expected.id
        && inspect?.Name === `/${expected.name}`
        && inspect?.Config?.Image === expected.image
        && inspect?.Config?.Labels?.['com.neryth.guard'] === expected.label
        && binding?.HostIp === '127.0.0.1'
        && binding?.HostPort === String(expected.hostPort)
        && dataMount?.Type === 'volume'
        && dataMount?.Name === expected.volumeName
    );
}

function attestVolume(inspect, expected) {
    return Boolean(
        inspect?.Name === expected.volumeName
        && inspect?.Labels?.['com.neryth.guard'] === expected.label
        && inspect?.Labels?.['com.neryth.guard-kind'] === expected.kind
    );
}

async function bootstrap(deps) {
    assertNoInjectedRuntime(deps.env);
    await deps.assertLocalDocker();
    const postgres = deps.postgresSpec();
    const redis = deps.redisSpec();
    const created = [];
    const volumes = [
        { volumeName: postgres.volumeName, label: postgres.label, kind: 'postgres' },
        { volumeName: redis.volumeName, label: redis.label, kind: 'redis' },
    ];
    const createdVolumes = [];
    try {
        await deps.assertNameAbsent(postgres.name);
        await deps.assertNameAbsent(redis.name);
        await deps.assertPortFree(postgres.hostPort);
        await deps.assertPortFree(redis.hostPort);
        for (const volume of volumes) {
            await deps.assertVolumeNameAbsent(volume.volumeName);
            await deps.createVolume(volume);
            createdVolumes.push(volume);
            deps.onVolumeCreated?.(volume.volumeName);
            if (!attestVolume(await deps.inspectVolume(volume), volume)) throw new Error('Volume ownership attestation failed.');
        }
        postgres.id = await deps.create(postgres);
        created.push(postgres.id);
        deps.onCreated?.(postgres.id);
        redis.id = await deps.create(redis);
        created.push(redis.id);
        deps.onCreated?.(redis.id);
        if (!attestContainer(await deps.inspect(postgres.id), postgres)) throw new Error('PostgreSQL ownership attestation failed.');
        if (!attestContainer(await deps.inspect(redis.id), redis)) throw new Error('Redis ownership attestation failed.');
        await deps.provePostgres(postgres);
        await deps.proveRedis(redis);
        return { postgres, redis };
    } catch (error) {
        for (const id of created.reverse()) {
            await deps.removeExact(id).catch(() => undefined);
            deps.onRemoved?.(id);
        }
        for (const volume of createdVolumes.reverse()) {
            await deps.removeExactVolume(volume).catch(() => undefined);
            deps.onVolumeRemoved?.(volume.volumeName);
        }
        throw error;
    }
}

function randomPort() {
    return new Promise((resolve, reject) => {
        const server = net.createServer();
        server.once('error', reject);
        server.listen(0, '127.0.0.1', () => {
            const { port } = server.address();
            server.close((error) => error ? reject(error) : resolve(port));
        });
    });
}

async function command(file, args, options = {}) {
    return execFileAsync(file, args, { maxBuffer: 1024 * 1024, ...options });
}

async function waitFor(check, label) {
    for (let attempt = 0; attempt < 60; attempt += 1) {
        if (await check()) return;
        await new Promise((resolve) => setTimeout(resolve, 500));
    }
    throw new Error(`${label} readiness failed.`);
}

async function realDependencies() {
    const token = crypto.randomBytes(12).toString('hex');
    const label = crypto.randomBytes(24).toString('hex');
    const postgresPort = await randomPort();
    let redisPort = await randomPort();
    while (redisPort === postgresPort) redisPort = await randomPort();
    const postgresPassword = crypto.randomBytes(32).toString('hex');
    const database = `neryth_audit_${crypto.randomBytes(8).toString('hex')}`;
    const postgres = {
        name: `neryth-audit-pg-${token}`,
        label,
        image: POSTGRES_IMAGE,
        hostPort: postgresPort,
        containerPort: '5432/tcp',
        volumeName: `neryth-audit-pgdata-${token}`,
        volumeDestination: '/var/lib/postgresql/data',
        password: postgresPassword,
        database,
        user: 'neryth_audit',
    };
    const redis = {
        name: `neryth-audit-redis-${token}`,
        label,
        image: REDIS_IMAGE,
        hostPort: redisPort,
        containerPort: '6379/tcp',
        volumeName: `neryth-audit-redisdata-${token}`,
        volumeDestination: '/data',
    };
    return {
        env: process.env,
        postgresSpec: () => ({ ...postgres }),
        redisSpec: () => ({ ...redis }),
        assertLocalDocker: async () => {
            const { stdout } = await command('docker', ['context', 'inspect']);
            const contexts = JSON.parse(stdout);
            const host = contexts?.[0]?.Endpoints?.docker?.Host;
            if (typeof host !== 'string' || !host.startsWith('unix://')) {
                throw new Error('Remote Docker contexts are forbidden.');
            }
        },
        assertNameAbsent: async (name) => {
            try {
                await command('docker', ['inspect', name]);
                throw new Error('Generated container name was already present.');
            } catch (error) {
                if (error.message === 'Generated container name was already present.') throw error;
                if (!/No such (object|container)/i.test(error.stderr ?? '')) throw error;
            }
        },
        assertPortFree: async (port) => {
            await new Promise((resolve, reject) => {
                const server = net.createServer();
                server.once('error', () => reject(new Error('Generated port was already in use.')));
                server.listen(port, '127.0.0.1', () => server.close(resolve));
            });
        },
        assertVolumeNameAbsent: async (name) => {
            try {
                await command('docker', ['volume', 'inspect', name]);
                throw new Error('Generated volume name was already present.');
            } catch (error) {
                if (error.message === 'Generated volume name was already present.') throw error;
                if (!/No such volume/i.test(error.stderr ?? '')) throw error;
            }
        },
        createVolume: (spec) => command('docker', ['volume', 'create', '--name', spec.volumeName,
            '--label', `com.neryth.guard=${spec.label}`, '--label', `com.neryth.guard-kind=${spec.kind}`]),
        inspectVolume: async (spec) => JSON.parse((await command('docker', ['volume', 'inspect', spec.volumeName])).stdout)[0],
        removeExactVolume: async (spec) => {
            const inspect = JSON.parse((await command('docker', ['volume', 'inspect', spec.volumeName])).stdout)[0];
            if (!attestVolume(inspect, spec)) throw new Error('Refusing to remove an unattested volume.');
            await command('docker', ['volume', 'rm', spec.volumeName]);
        },
        create: async (spec) => {
            const args = ['run', '--rm', '-d', '--name', spec.name, '--label', `com.neryth.guard=${spec.label}`,
                '-p', `127.0.0.1:${spec.hostPort}:${spec.containerPort.split('/')[0]}`,
                '--mount', `type=volume,src=${spec.volumeName},dst=${spec.volumeDestination}`];
            if (spec === postgres || spec.containerPort === '5432/tcp') args.push(
                '-e', `POSTGRES_USER=${spec.user}`, '-e', `POSTGRES_PASSWORD=${spec.password}`,
                '-e', `POSTGRES_DB=${spec.database}`,
            );
            args.push(spec.image);
            const { stdout } = await command('docker', args);
            const id = stdout.trim();
            if (!/^[a-f0-9]{64}$/.test(id)) throw new Error('Docker did not return an exact container ID.');
            return id;
        },
        inspect: async (id) => JSON.parse((await command('docker', ['inspect', id])).stdout)[0],
        provePostgres: async (spec) => {
            await waitFor(async () => {
                try { await command('docker', ['exec', spec.id, 'pg_isready', '-U', spec.user, '-d', spec.database]); return true; } catch { return false; }
            }, 'PostgreSQL');
            const version = (await command('docker', ['exec', '-e', `PGPASSWORD=${spec.password}`, spec.id,
                'psql', '-U', spec.user, '-d', spec.database, '-Atc', 'SHOW server_version_num'])).stdout.trim();
            if (!/^16\d{4}$/.test(version)) throw new Error('PostgreSQL 16 is required.');
            const vector = (await command('docker', ['exec', '-e', `PGPASSWORD=${spec.password}`, spec.id,
                'psql', '-U', spec.user, '-d', spec.database, '-Atc', 'CREATE EXTENSION IF NOT EXISTS vector; SELECT extversion FROM pg_extension WHERE extname=\'vector\''])).stdout.trim();
            if (!/^0\.8\./m.test(vector)) throw new Error('pgvector 0.8 is required.');
        },
        proveRedis: async (spec) => {
            await waitFor(async () => {
                try { return (await command('docker', ['exec', spec.id, 'redis-cli', 'ping'])).stdout.trim() === 'PONG'; } catch { return false; }
            }, 'Redis');
            const version = (await command('docker', ['exec', spec.id, 'redis-server', '--version'])).stdout;
            if (!/v=7\./.test(version)) throw new Error('Redis 7 is required.');
        },
        removeExact: (id) => command('docker', ['rm', '-fv', id]),
    };
}

async function main() {
    const operation = process.argv[2];
    if (!['create', 'recover', 'attest-container', 'attest-volume'].includes(operation) || !process.argv[3]) {
        throw new Error('Usage: guarded-runtime-bootstrap.cjs <create|recover|attest-container|attest-volume> <mode-0600-output> [postgres|redis] [id]');
    }
    const outputPath = process.argv[3];
    if (operation === 'recover') {
        const payload = readOwnedBootstrap(outputPath);
        process.stdout.write([
            payload.postgresId, payload.postgresName, payload.postgresPort, payload.postgresUser,
            payload.postgresPassword, payload.postgresDatabase, payload.redisId, payload.redisName,
            payload.redisPort, payload.label,
            payload.postgresVolume, payload.redisVolume,
        ].join('\t'));
        return;
    }
    if (operation === 'attest-container') {
        const kind = process.argv[4];
        const id = process.argv[5];
        if (!['postgres', 'redis'].includes(kind) || !/^[a-f0-9]{64}$/.test(id ?? '')) throw new Error('Container attestation arguments are invalid.');
        const payload = readOwnedBootstrap(outputPath);
        const expected = kind === 'postgres'
            ? { id: payload.postgresId, name: payload.postgresName, image: POSTGRES_IMAGE, label: payload.label, hostPort: payload.postgresPort, containerPort: '5432/tcp', volumeName: payload.postgresVolume, volumeDestination: '/var/lib/postgresql/data' }
            : { id: payload.redisId, name: payload.redisName, image: REDIS_IMAGE, label: payload.label, hostPort: payload.redisPort, containerPort: '6379/tcp', volumeName: payload.redisVolume, volumeDestination: '/data' };
        if (id !== expected.id) throw new Error('Container ID does not match the owned bootstrap record.');
        const inspect = JSON.parse((await command('docker', ['inspect', id])).stdout)[0];
        if (!attestContainer(inspect, expected)) throw new Error('Container ownership attestation failed.');
        return;
    }
    if (operation === 'attest-volume') {
        const kind = process.argv[4];
        if (!['postgres', 'redis'].includes(kind)) throw new Error('Volume attestation arguments are invalid.');
        const payload = readOwnedBootstrap(outputPath);
        const expected = { volumeName: kind === 'postgres' ? payload.postgresVolume : payload.redisVolume, label: payload.label, kind };
        const inspect = JSON.parse((await command('docker', ['volume', 'inspect', expected.volumeName])).stdout)[0];
        if (!attestVolume(inspect, expected)) throw new Error('Volume ownership attestation failed.');
        return;
    }
    const stat = fs.lstatSync(outputPath);
    if (!stat.isFile() || stat.isSymbolicLink() || (stat.mode & 0o777) !== 0o600) throw new Error('Bootstrap output must be a regular mode-0600 file.');
    const activeIds = new Set();
    const activeVolumes = new Set();
    const deps = await realDependencies();
    deps.onCreated = (id) => activeIds.add(id);
    deps.onRemoved = (id) => activeIds.delete(id);
    deps.onVolumeCreated = (name) => activeVolumes.add(name);
    deps.onVolumeRemoved = (name) => activeVolumes.delete(name);
    const cleanupActive = async () => {
        for (const id of [...activeIds].reverse()) await deps.removeExact(id).catch(() => undefined);
        activeIds.clear();
        for (const name of [...activeVolumes].reverse()) {
            const kind = name.includes('-pgdata-') ? 'postgres' : 'redis';
            await deps.removeExactVolume({ volumeName: name, label: deps.postgresSpec().label, kind }).catch(() => undefined);
        }
        activeVolumes.clear();
    };
    const signalHandler = () => { cleanupActive().finally(() => process.exit(130)); };
    process.once('SIGINT', signalHandler);
    process.once('SIGTERM', signalHandler);
    try {
        const result = await bootstrap(deps);
        const payload = {
            postgresId: result.postgres.id,
            postgresName: result.postgres.name,
            postgresPort: result.postgres.hostPort,
            postgresPassword: result.postgres.password,
            postgresDatabase: result.postgres.database,
            postgresUser: result.postgres.user,
            redisId: result.redis.id,
            redisName: result.redis.name,
            redisPort: result.redis.hostPort,
            postgresVolume: result.postgres.volumeName,
            redisVolume: result.redis.volumeName,
            label: result.postgres.label,
        };
        fs.writeFileSync(outputPath, JSON.stringify(payload), { mode: 0o600, flag: 'w' });
    } catch (error) {
        await cleanupActive();
        throw error;
    } finally {
        process.removeListener('SIGINT', signalHandler);
        process.removeListener('SIGTERM', signalHandler);
    }
}

module.exports = { assertNoInjectedRuntime, attestContainer, attestVolume, bootstrap, readOwnedBootstrap };
if (require.main === module) main().catch((error) => { process.stderr.write(`${error.message}\n`); process.exit(1); });
