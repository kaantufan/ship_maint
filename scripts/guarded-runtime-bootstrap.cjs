'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const { execFile, spawn } = require('node:child_process');
const { promisify } = require('node:util');

const execFileAsync = promisify(execFile);
const POSTGRES_IMAGE = 'pgvector/pgvector:0.8.2-pg16-bookworm';
const REDIS_IMAGE = 'redis:7-alpine';
const POSTGRES_PROOF_COMMAND_TIMEOUT_MS = 5_000;
const POSTGRES_READINESS_POLICY = { attempts: 12, delayMs: 500 };
const FORBIDDEN_INPUTS = [
    'DATABASE_URL', 'DIRECT_URL', 'REDIS_URL', 'AUDIT_DB_FINGERPRINT',
    'DOCKER_HOST', 'DOCKER_CONTEXT',
    'GUARDED_POSTGRES_CONTAINER', 'GUARDED_REDIS_CONTAINER',
    'GUARDED_POSTGRES_PORT', 'GUARDED_REDIS_PORT',
];

let interruptedSignal = null;

function privateRecord(outputPath) {
    const stat = fs.lstatSync(outputPath);
    if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('Bootstrap output must be a regular file.');
    if ((stat.mode & 0o777) !== 0o600) throw new Error('Bootstrap output must be mode 0600.');
    if (typeof process.getuid === 'function' && stat.uid !== process.getuid()) throw new Error('Bootstrap output must be owned by the current user.');
    const parent = fs.statSync(path.dirname(outputPath));
    if ((parent.mode & 0o077) !== 0 || (typeof process.getuid === 'function' && parent.uid !== process.getuid())) {
        throw new Error('Bootstrap output parent must be private and owner-controlled.');
    }
}

function unlinkTemporary(pathname) {
    try {
        fs.unlinkSync(pathname);
    } catch (error) {
        if (error?.code !== 'ENOENT') throw error;
    }
}

function atomicWriteRecord(outputPath, payload) {
    privateRecord(outputPath);
    const temporary = `${outputPath}.tmp-${process.pid}-${crypto.randomBytes(8).toString('hex')}`;
    let descriptor;
    try {
        descriptor = fs.openSync(temporary, 'wx', 0o600);
        fs.writeFileSync(descriptor, `${JSON.stringify(payload)}\n`);
        fs.fsyncSync(descriptor);
        fs.closeSync(descriptor);
        descriptor = undefined;
        fs.renameSync(temporary, outputPath);
        const directory = fs.openSync(path.dirname(outputPath), 'r');
        try { fs.fsyncSync(directory); } finally { fs.closeSync(directory); }
    } finally {
        if (descriptor !== undefined) fs.closeSync(descriptor);
        unlinkTemporary(temporary);
    }
}

function readJournal(outputPath) {
    privateRecord(outputPath);
    const payload = JSON.parse(fs.readFileSync(outputPath, 'utf8'));
    if (![2, 3].includes(payload.schemaVersion) || !['intent', 'partial', 'ready', 'cleanup_failed'].includes(payload.state)) {
        throw new Error('Bootstrap ownership journal has an invalid state.');
    }
    for (const key of ['postgresId', 'redisId']) {
        if (payload[key] !== null && !/^[a-f0-9]{64}$/.test(payload[key] ?? '')) throw new Error(`Bootstrap ${key} is invalid.`);
    }
    if (!/^neryth-audit-pg-[a-f0-9]{24}$/.test(payload.postgresName ?? '')) throw new Error('Bootstrap postgresName is invalid.');
    if (!/^neryth-audit-redis-[a-f0-9]{24}$/.test(payload.redisName ?? '')) throw new Error('Bootstrap redisName is invalid.');
    if (!/^neryth-audit-pgdata-[a-f0-9]{24}$/.test(payload.postgresVolume ?? '')) throw new Error('Bootstrap postgresVolume is invalid.');
    if (!/^neryth-audit-redisdata-[a-f0-9]{24}$/.test(payload.redisVolume ?? '')) throw new Error('Bootstrap redisVolume is invalid.');
    if (!/^[a-f0-9]{48}$/.test(payload.label ?? '')) throw new Error('Bootstrap label is invalid.');
    for (const key of ['postgresVolumeState', 'redisVolumeState', 'postgresContainerState', 'redisContainerState']) {
        if (!['intent', 'present', 'absent'].includes(payload[key])) throw new Error(`Bootstrap ${key} is invalid.`);
    }
    return payload;
}

function readOwnedBootstrap(outputPath) {
    const payload = readJournal(outputPath);
    if (payload.schemaVersion !== 3) throw new Error('Bootstrap ownership journal does not contain isolated application-role credentials.');
    if (payload.state !== 'ready' || !payload.postgresId || !payload.redisId) throw new Error('Bootstrap ownership journal is not ready.');
    for (const key of ['postgresVolumeState', 'redisVolumeState', 'postgresContainerState', 'redisContainerState']) {
        if (payload[key] !== 'present') throw new Error('Bootstrap ownership journal is not ready.');
    }
    for (const key of ['postgresPort', 'redisPort']) {
        if (!Number.isInteger(payload[key]) || payload[key] < 1 || payload[key] > 65535) throw new Error(`Bootstrap ${key} is invalid.`);
    }
    for (const key of ['postgresPassword', 'postgresDatabase', 'postgresUser']) {
        if (typeof payload[key] !== 'string' || payload[key].length === 0) throw new Error(`Bootstrap ${key} is invalid.`);
    }
    if (!/^[a-z_][a-z0-9_]{0,62}$/.test(payload.postgresAppUser ?? '')) throw new Error('Bootstrap postgresAppUser is invalid.');
    if (typeof payload.postgresAppPassword !== 'string' || payload.postgresAppPassword.length < 32) {
        throw new Error('Bootstrap postgresAppPassword is invalid.');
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
            deps.throwIfAborted?.();
            await deps.assertVolumeNameAbsent(volume.volumeName);
            deps.throwIfAborted?.();
            await deps.createVolume(volume);
            createdVolumes.push(volume);
            deps.onVolumeCreated?.(volume.volumeName);
            deps.throwIfAborted?.();
            if (!attestVolume(await deps.inspectVolume(volume), volume)) throw new Error('Volume ownership attestation failed.');
        }
        deps.throwIfAborted?.();
        postgres.id = await deps.create(postgres);
        created.push(postgres.id);
        deps.onCreated?.(postgres.id, postgres);
        deps.throwIfAborted?.();
        redis.id = await deps.create(redis);
        created.push(redis.id);
        deps.onCreated?.(redis.id, redis);
        deps.throwIfAborted?.();
        if (!attestContainer(await deps.inspect(postgres.id), postgres)) throw new Error('PostgreSQL ownership attestation failed.');
        if (!attestContainer(await deps.inspect(redis.id), redis)) throw new Error('Redis ownership attestation failed.');
        await deps.provePostgres(postgres);
        await deps.proveRedis(redis);
        return { postgres, redis };
    } catch (error) {
        const cleanupErrors = [];
        for (const id of created.reverse()) {
            try {
                await deps.removeExact(id);
                deps.onRemoved?.(id);
            } catch (cleanupError) {
                cleanupErrors.push(cleanupError);
            }
        }
        for (const volume of createdVolumes.reverse()) {
            try {
                await deps.removeExactVolume(volume);
                deps.onVolumeRemoved?.(volume.volumeName);
            } catch (cleanupError) {
                cleanupErrors.push(cleanupError);
            }
        }
        if (cleanupErrors.length > 0) {
            throw new AggregateError(
                [error, ...cleanupErrors],
                `Bootstrap cleanup failed: ${cleanupErrors.map((entry) => entry.message).join('; ')}`,
                { cause: error },
            );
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

function commandWithInput(file, args, input, options = {}) {
    return new Promise((resolve, reject) => {
        const child = spawn(file, args, {
            env: options.env,
            stdio: ['pipe', 'pipe', 'pipe'],
        });
        let stdout = '';
        let stderr = '';
        let settled = false;
        const finish = (error, value) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            if (error) reject(error);
            else resolve(value);
        };
        const timer = setTimeout(() => {
            child.kill('SIGKILL');
            finish(new Error(`${file} timed out.`));
        }, options.timeout ?? 30_000);
        child.stdout.setEncoding('utf8');
        child.stderr.setEncoding('utf8');
        child.stdout.on('data', (chunk) => {
            stdout += chunk;
            if (stdout.length > 1024 * 1024) {
                child.kill('SIGKILL');
                finish(new Error(`${file} stdout exceeded the bounded buffer.`));
            }
        });
        child.stderr.on('data', (chunk) => {
            stderr += chunk;
            if (stderr.length > 1024 * 1024) {
                child.kill('SIGKILL');
                finish(new Error(`${file} stderr exceeded the bounded buffer.`));
            }
        });
        child.once('error', (error) => finish(error));
        child.stdin.once('error', (error) => finish(error));
        child.once('close', (code, signal) => {
            if (code === 0) finish(null, { stdout, stderr });
            else finish(new Error(`${file} exited with ${code ?? signal}: ${stderr.trim()}`));
        });
        child.stdin.end(input);
    });
}

function dockerRunCommand(spec) {
    const args = ['run', '--rm', '-d', '--name', spec.name, '--label', `com.neryth.guard=${spec.label}`,
        '-p', `127.0.0.1:${spec.hostPort}:${spec.containerPort.split('/')[0]}`,
        '--mount', `type=volume,src=${spec.volumeName},dst=${spec.volumeDestination}`];
    const options = { timeout: 60_000 };
    if (spec.containerPort === '5432/tcp') {
        args.push(
            '-e', 'POSTGRES_USER', '-e', 'POSTGRES_PASSWORD', '-e', 'POSTGRES_DB',
        );
        options.env = {
            ...process.env,
            POSTGRES_USER: spec.user,
            POSTGRES_PASSWORD: spec.password,
            POSTGRES_DB: spec.database,
        };
    }
    args.push(spec.image);
    return { args, options };
}

const APP_ROLE_PROVISION_SQL = String.raw`\getenv app_user APP_DB_USER
\getenv app_password APP_DB_PASSWORD
SELECT format('CREATE ROLE %I NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS', 'app_tenant_role')
 WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_tenant_role') \gexec
SELECT format('CREATE ROLE %I LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE INHERIT NOREPLICATION NOBYPASSRLS', :'app_user')
 WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = :'app_user') \gexec
SELECT format('ALTER ROLE %I WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE INHERIT NOREPLICATION NOBYPASSRLS PASSWORD %L', :'app_user', :'app_password') \gexec
SELECT format('GRANT %I TO %I', 'app_tenant_role', :'app_user') \gexec
SELECT format('GRANT CONNECT ON DATABASE %I TO %I', current_database(), :'app_user') \gexec
SELECT format('GRANT USAGE ON SCHEMA public TO %I', :'app_user') \gexec
SELECT format('GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO %I', :'app_user') \gexec
SELECT format('GRANT USAGE, SELECT, UPDATE ON ALL SEQUENCES IN SCHEMA public TO %I', :'app_user') \gexec
SELECT format('GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO %I', :'app_user') \gexec
SELECT format('ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO %I', :'app_user') \gexec
SELECT format('ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT, UPDATE ON SEQUENCES TO %I', :'app_user') \gexec
SELECT format('ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO %I', :'app_user') \gexec
SELECT role.rolname || '|' || role.rolcanlogin || '|' || role.rolsuper || '|' || role.rolbypassrls || '|' || role.rolcreatedb || '|' || role.rolcreaterole
  || '|' || pg_has_role(role.rolname, 'app_tenant_role', 'member')
  || '|' || (
    db.datdba = role.oid
    OR EXISTS (SELECT 1 FROM pg_namespace WHERE nspowner = role.oid)
    OR EXISTS (SELECT 1 FROM pg_class WHERE relowner = role.oid)
    OR EXISTS (SELECT 1 FROM pg_proc WHERE proowner = role.oid)
  )
FROM pg_roles role
JOIN pg_database db ON db.datname = current_database()
WHERE role.rolname = :'app_user';
`;

async function provisionAppDatabaseRole(spec, dependencies = {}) {
    if (!/^[a-z_][a-z0-9_]{0,62}$/.test(spec.appUser ?? '')) throw new Error('Application database user is invalid.');
    if (typeof spec.appPassword !== 'string' || spec.appPassword.length < 32) throw new Error('Application database password is invalid.');
    const runCommandWithInput = dependencies.commandWithInput ?? commandWithInput;
    const result = await runCommandWithInput('docker', [
        'exec', '-i', '-e', 'APP_DB_USER', '-e', 'APP_DB_PASSWORD', spec.id,
        'psql', '--no-psqlrc', '-v', 'ON_ERROR_STOP=1', '-qAt', '-U', spec.user, '-d', spec.database,
    ], APP_ROLE_PROVISION_SQL, {
        timeout: 30_000,
        env: { ...process.env, APP_DB_USER: spec.appUser, APP_DB_PASSWORD: spec.appPassword },
    });
    const receipt = result.stdout.trim().split('\n').filter(Boolean).at(-1);
    if (receipt !== `${spec.appUser}|true|false|false|false|false|true|false`) {
        throw new Error('Application database role attestation failed.');
    }
}

async function testPauseAfterCreate(checkpoint, details) {
    if (process.env.NODE_ENV !== 'test' || process.env.NERYTH_BOOTSTRAP_TEST_PAUSE_AT !== checkpoint) return;
    const checkpointPath = process.env.NERYTH_BOOTSTRAP_TEST_CHECKPOINT_FILE;
    if (!checkpointPath) throw new Error('Bootstrap test checkpoint path is required.');
    fs.writeFileSync(checkpointPath, `${JSON.stringify({ checkpoint, ...details })}\n`, { mode: 0o600 });
    while (!interruptedSignal) await new Promise((resolve) => setTimeout(resolve, 20));
}

function containerExpected(record, kind, id) {
    return kind === 'postgres'
        ? { id, name: record.postgresName, image: POSTGRES_IMAGE, label: record.label, hostPort: record.postgresPort, containerPort: '5432/tcp', volumeName: record.postgresVolume, volumeDestination: '/var/lib/postgresql/data' }
        : { id, name: record.redisName, image: REDIS_IMAGE, label: record.label, hostPort: record.redisPort, containerPort: '6379/tcp', volumeName: record.redisVolume, volumeDestination: '/data' };
}

async function reconcileCleanup(outputPath, deps) {
    const record = readJournal(outputPath);
    record.state = 'cleanup_failed';
    atomicWriteRecord(outputPath, record);
    for (const kind of ['redis', 'postgres']) {
        const nameKey = `${kind}Name`;
        const idKey = `${kind}Id`;
        const inspect = await deps.inspectContainerMaybe(record[nameKey]);
        if (inspect) {
            const expectedId = record[idKey] ?? inspect.Id;
            if (record[idKey] && record[idKey] !== inspect.Id) throw new Error(`Refusing foreign ${kind} container identity.`);
            if (!attestContainer(inspect, containerExpected(record, kind, expectedId))) throw new Error(`Refusing foreign ${kind} container.`);
            if (!record[idKey]) {
                record[idKey] = inspect.Id;
                atomicWriteRecord(outputPath, record);
            }
            await deps.removeExact(inspect.Id);
            if (await deps.inspectContainerMaybe(record[nameKey])) throw new Error(`Owned ${kind} container still exists after removal.`);
        }
        record[idKey] = null;
        record[`${kind}ContainerState`] = 'absent';
        atomicWriteRecord(outputPath, record);
    }
    for (const kind of ['redis', 'postgres']) {
        const nameKey = kind === 'postgres' ? 'postgresVolume' : 'redisVolume';
        const expected = { volumeName: record[nameKey], label: record.label, kind };
        const inspect = await deps.inspectVolumeMaybe(record[nameKey]);
        if (inspect) {
            if (!attestVolume(inspect, expected)) throw new Error(`Refusing foreign ${kind} volume.`);
            await deps.removeExactVolume(expected);
            if (await deps.inspectVolumeMaybe(record[nameKey])) throw new Error(`Owned ${kind} volume still exists after removal.`);
        }
        record[`${kind}VolumeState`] = 'absent';
        atomicWriteRecord(outputPath, record);
    }
    fs.unlinkSync(outputPath);
    const directory = fs.openSync(path.dirname(outputPath), 'r');
    try { fs.fsyncSync(directory); } finally { fs.closeSync(directory); }
}

async function waitFor(check, label, policy = {}) {
    const attempts = policy.attempts ?? 60;
    const delayMs = policy.delayMs ?? 500;
    for (let attempt = 0; attempt < attempts; attempt += 1) {
        if (await check()) return;
        if (attempt + 1 < attempts) await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
    throw new Error(`${label} readiness failed.`);
}

async function provePostgres(spec, dependencies = {}) {
    const runCommand = dependencies.command ?? command;
    const boundedWaitFor = dependencies.waitFor ?? waitFor;
    const runPostgresProof = (query) => runCommand('docker', [
        'exec', spec.id, 'psql', '-U', spec.user, '-d', spec.database, '-Atc', query,
    ], { timeout: POSTGRES_PROOF_COMMAND_TIMEOUT_MS });
    await boundedWaitFor(async () => {
        try {
            const result = await runPostgresProof('SELECT 1');
            return result.stdout.trim() === '1';
        } catch {
            return false;
        }
    }, 'PostgreSQL', POSTGRES_READINESS_POLICY);
    const version = (await runPostgresProof('SHOW server_version_num')).stdout.trim();
    if (!/^16\d{4}$/.test(version)) throw new Error('PostgreSQL 16 is required.');
    const vector = (await runPostgresProof(
        'CREATE EXTENSION IF NOT EXISTS vector; SELECT extversion FROM pg_extension WHERE extname=\'vector\'',
    )).stdout.trim();
    if (!/^0\.8\./m.test(vector)) throw new Error('pgvector 0.8 is required.');
}

async function realDependencies() {
    const token = crypto.randomBytes(12).toString('hex');
    const label = crypto.randomBytes(24).toString('hex');
    const postgresPort = await randomPort();
    let redisPort = await randomPort();
    while (redisPort === postgresPort) redisPort = await randomPort();
    const postgresPassword = crypto.randomBytes(32).toString('hex');
    const database = `neryth_mobile_attachment_trigger_${crypto.randomBytes(8).toString('hex')}`;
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
        appPassword: crypto.randomBytes(32).toString('hex'),
        appUser: 'neryth_app',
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
        createVolume: async (spec) => {
            await command('docker', ['volume', 'create', '--name', spec.volumeName,
                '--label', `com.neryth.guard=${spec.label}`, '--label', `com.neryth.guard-kind=${spec.kind}`], { timeout: 60_000 });
            await testPauseAfterCreate(`volume-create-${spec.kind}`, {
                name: spec.volumeName, label: spec.label, kind: spec.kind,
            });
        },
        inspectVolume: async (spec) => JSON.parse((await command('docker', ['volume', 'inspect', spec.volumeName])).stdout)[0],
        removeExactVolume: async (spec) => {
            const failureFile = process.env.NERYTH_BOOTSTRAP_TEST_VOLUME_RM_FAILURE_FILE;
            if (process.env.NODE_ENV === 'test' && failureFile && !fs.existsSync(failureFile)) {
                fs.writeFileSync(failureFile, 'failed-once\n', { mode: 0o600 });
                throw new Error('Injected transient volume removal failure.');
            }
            if (process.env.NODE_ENV === 'test' && process.env.NERYTH_BOOTSTRAP_TEST_VOLUME_RM_ALWAYS_FAIL === '1') {
                throw new Error('Injected persistent volume removal failure.');
            }
            const inspect = JSON.parse((await command('docker', ['volume', 'inspect', spec.volumeName])).stdout)[0];
            if (!attestVolume(inspect, spec)) throw new Error('Refusing to remove an unattested volume.');
            await command('docker', ['volume', 'rm', spec.volumeName]);
        },
        create: async (spec) => {
            const { args, options } = dockerRunCommand(spec);
            const { stdout } = await command('docker', args, options);
            const id = stdout.trim();
            if (!/^[a-f0-9]{64}$/.test(id)) throw new Error('Docker did not return an exact container ID.');
            await testPauseAfterCreate(`container-create-${spec.containerPort === '5432/tcp' ? 'postgres' : 'redis'}`, {
                name: spec.name, id, label: spec.label, volumeName: spec.volumeName,
            });
            return id;
        },
        inspect: async (id) => JSON.parse((await command('docker', ['inspect', id])).stdout)[0],
        inspectContainerMaybe: async (name) => {
            try { return JSON.parse((await command('docker', ['inspect', name])).stdout)[0]; }
            catch (error) { if (/No such (object|container)/i.test(error.stderr ?? '')) return null; throw error; }
        },
        inspectVolumeMaybe: async (name) => {
            try { return JSON.parse((await command('docker', ['volume', 'inspect', name])).stdout)[0]; }
            catch (error) { if (/No such volume/i.test(error.stderr ?? '')) return null; throw error; }
        },
        provePostgres,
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
    if (!['create', 'cleanup', 'recover', 'provision-app-role', 'attest-container', 'attest-volume'].includes(operation) || !process.argv[3]) {
        throw new Error('Usage: guarded-runtime-bootstrap.cjs <create|cleanup|recover|provision-app-role|attest-container|attest-volume> <mode-0600-output> [postgres|redis] [id]');
    }
    const outputPath = process.argv[3];
    if (operation === 'cleanup') {
        await reconcileCleanup(outputPath, await realDependencies());
        return;
    }
    if (operation === 'recover') {
        const payload = readOwnedBootstrap(outputPath);
        process.stdout.write([
            payload.postgresId, payload.postgresName, payload.postgresPort, payload.postgresUser,
            payload.postgresPassword, payload.postgresDatabase, payload.postgresAppUser, payload.postgresAppPassword,
            payload.redisId, payload.redisName,
            payload.redisPort, payload.label,
            payload.postgresVolume, payload.redisVolume,
        ].join('\t'));
        return;
    }
    if (operation === 'provision-app-role') {
        const payload = readOwnedBootstrap(outputPath);
        const expected = containerExpected(payload, 'postgres', payload.postgresId);
        const inspect = JSON.parse((await command('docker', ['inspect', payload.postgresId])).stdout)[0];
        if (!attestContainer(inspect, expected)) throw new Error('PostgreSQL ownership attestation failed before role provision.');
        await provisionAppDatabaseRole({
            ...expected,
            user: payload.postgresUser,
            database: payload.postgresDatabase,
            appUser: payload.postgresAppUser,
            appPassword: payload.postgresAppPassword,
        });
        return;
    }
    if (operation === 'attest-container') {
        const kind = process.argv[4];
        const id = process.argv[5];
        if (!['postgres', 'redis'].includes(kind) || !/^[a-f0-9]{64}$/.test(id ?? '')) throw new Error('Container attestation arguments are invalid.');
        const payload = readOwnedBootstrap(outputPath);
        const expected = containerExpected(payload, kind, kind === 'postgres' ? payload.postgresId : payload.redisId);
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
    privateRecord(outputPath);
    interruptedSignal = null;
    const deps = await realDependencies();
    const postgres = deps.postgresSpec();
    const redis = deps.redisSpec();
    const journal = {
        schemaVersion: 3,
        state: 'intent',
        postgresId: null,
        postgresName: postgres.name,
        postgresPort: postgres.hostPort,
        postgresPassword: postgres.password,
        postgresDatabase: postgres.database,
        postgresUser: postgres.user,
        postgresAppPassword: postgres.appPassword,
        postgresAppUser: postgres.appUser,
        postgresVolume: postgres.volumeName,
        postgresVolumeState: 'intent',
        postgresContainerState: 'intent',
        redisId: null,
        redisName: redis.name,
        redisPort: redis.hostPort,
        redisVolume: redis.volumeName,
        redisVolumeState: 'intent',
        redisContainerState: 'intent',
        label: postgres.label,
    };
    const persist = () => atomicWriteRecord(outputPath, journal);
    deps.onCreated = (id, spec) => {
        const kind = spec.containerPort === '5432/tcp' ? 'postgres' : 'redis';
        journal[`${kind}Id`] = id;
        journal[`${kind}ContainerState`] = 'present';
        journal.state = 'partial';
        persist();
    };
    deps.onRemoved = (id) => {
        const kind = journal.postgresId === id ? 'postgres' : journal.redisId === id ? 'redis' : null;
        if (!kind) throw new Error('Removed container was not present in the ownership journal.');
        journal[`${kind}Id`] = null;
        journal[`${kind}ContainerState`] = 'absent';
        journal.state = 'partial';
        persist();
    };
    deps.onVolumeCreated = (name) => {
        const kind = journal.postgresVolume === name ? 'postgres' : journal.redisVolume === name ? 'redis' : null;
        if (!kind) throw new Error('Created volume was not present in the ownership journal.');
        journal[`${kind}VolumeState`] = 'present';
        journal.state = 'partial';
        persist();
    };
    deps.onVolumeRemoved = (name) => {
        const kind = journal.postgresVolume === name ? 'postgres' : journal.redisVolume === name ? 'redis' : null;
        if (!kind) throw new Error('Removed volume was not present in the ownership journal.');
        journal[`${kind}VolumeState`] = 'absent';
        journal.state = 'partial';
        persist();
    };
    deps.throwIfAborted = () => {
        if (interruptedSignal) throw new Error(`Bootstrap interrupted by ${interruptedSignal}.`);
    };
    const signalHandler = (signal) => { interruptedSignal = signal; };
    process.on('SIGINT', signalHandler);
    process.on('SIGTERM', signalHandler);
    try {
        persist();
        const result = await bootstrap(deps);
        deps.throwIfAborted();
        journal.postgresId = result.postgres.id;
        journal.redisId = result.redis.id;
        journal.postgresContainerState = 'present';
        journal.redisContainerState = 'present';
        journal.postgresVolumeState = 'present';
        journal.redisVolumeState = 'present';
        journal.state = 'ready';
        persist();
    } catch (error) {
        try {
            await reconcileCleanup(outputPath, deps);
        } catch (cleanupError) {
            process.stderr.write(`Bootstrap cleanup failed and the ownership journal was retained: ${cleanupError.message}\n`);
            process.exitCode = 91;
            return;
        }
        if (interruptedSignal) {
            process.exitCode = 130;
            return;
        }
        throw error;
    } finally {
        process.removeListener('SIGINT', signalHandler);
        process.removeListener('SIGTERM', signalHandler);
    }
}

module.exports = {
    assertNoInjectedRuntime, attestContainer, attestVolume, atomicWriteRecord,
    bootstrap, dockerRunCommand, provePostgres, provisionAppDatabaseRole,
    readJournal, readOwnedBootstrap, reconcileCleanup,
};
if (require.main === module) main().catch((error) => { process.stderr.write(`${error.message}\n`); process.exit(1); });
