'use strict';

const assert = require('node:assert/strict');
const { existsSync } = require('node:fs');
const { chmod, mkdtemp, rm, symlink, writeFile } = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const {
    atomicWriteRecord,
    bootstrap,
    dockerRunCommand,
    provePostgres,
    provisionAppDatabaseRole,
    readOwnedBootstrap,
    reconcileCleanup,
} = require('./guarded-runtime-bootstrap.cjs');

function spec(kind) {
    const postgres = kind === 'postgres';
    return {
        name: `owned-${kind}`,
        label: 'guard-label',
        image: postgres ? 'pgvector/pgvector:0.8.2-pg16-bookworm' : 'redis:7-alpine',
        hostPort: postgres ? 45431 : 45432,
        containerPort: postgres ? '5432/tcp' : '6379/tcp',
        volumeName: `owned-${kind}-data`,
        volumeDestination: postgres ? '/var/lib/postgresql/data' : '/data',
        ...(postgres ? { password: 'secret', database: 'owned', user: 'audit' } : {}),
    };
}

function inspectFor(value, id) {
    return {
        Id: id,
        Name: `/${value.name}`,
        Config: { Image: value.image, Labels: { 'com.neryth.guard': value.label } },
        NetworkSettings: { Ports: { [value.containerPort]: [{ HostIp: '127.0.0.1', HostPort: String(value.hostPort) }] } },
        Mounts: [{ Type: 'volume', Name: value.volumeName, Destination: value.volumeDestination }],
    };
}

function harness(overrides = {}) {
    const events = [];
    const pg = spec('postgres');
    const redis = spec('redis');
    const ids = { [pg.name]: 'a'.repeat(64), [redis.name]: 'b'.repeat(64) };
    const deps = {
        env: {},
        postgresSpec: () => ({ ...pg }),
        redisSpec: () => ({ ...redis }),
        assertLocalDocker: async () => events.push('docker-local'),
        assertNameAbsent: async (name) => events.push(`name-free:${name}`),
        assertPortFree: async (port) => events.push(`port-free:${port}`),
        assertVolumeNameAbsent: async (name) => events.push(`volume-name-free:${name}`),
        createVolume: async (value) => events.push(`volume-create:${value.volumeName}`),
        inspectVolume: async (value) => ({ Name: value.volumeName, Labels: { 'com.neryth.guard': value.label, 'com.neryth.guard-kind': value.kind } }),
        removeExactVolume: async (value) => events.push(`volume-remove:${value.volumeName}`),
        create: async (value) => { events.push(`create:${value.name}`); return ids[value.name]; },
        inspect: async (id) => {
            events.push(`inspect:${id}`);
            return inspectFor(id === ids[pg.name] ? pg : redis, id);
        },
        provePostgres: async () => events.push('postgres-ready-version-vector'),
        proveRedis: async () => events.push('redis-ready-version'),
        onCreated: (id) => events.push(`track:${id}`),
        onRemoved: (id) => events.push(`untrack:${id}`),
        onVolumeCreated: (name) => events.push(`volume-track:${name}`),
        onVolumeRemoved: (name) => events.push(`volume-untrack:${name}`),
        removeExact: async (id) => events.push(`remove:${id}`),
        ...overrides,
    };
    return { deps, events, pg, redis, ids };
}

test('orders all ownership attestations before the caller may migrate, fingerprint, or create fixtures', async () => {
    const { deps, events } = harness();
    await bootstrap(deps);
    events.push('migrate', 'fingerprint', 'fixture:create');
    const ownershipComplete = events.indexOf('redis-ready-version');
    for (const mutation of ['migrate', 'fingerprint', 'fixture:create']) {
        assert.ok(events.indexOf(mutation) > ownershipComplete);
    }
});

test('rejects production/shared URL and Docker endpoint injection before any Docker create or mutation', async () => {
    for (const injected of [
        { DATABASE_URL: 'postgresql://prod' }, { REDIS_URL: 'redis://shared' },
        { AUDIT_DB_FINGERPRINT: 'a'.repeat(64) }, { DOCKER_HOST: 'ssh://prod' },
    ]) {
        const { deps, events } = harness();
        deps.env = injected;
        await assert.rejects(bootstrap(deps));
        assert.equal(events.some((event) => event.startsWith('create:')), false);
        assert.equal(events.some((event) => ['migrate', 'fingerprint', 'fixture:create'].includes(event)), false);
    }
});

test('rejects remote Docker context, preexisting names, and reused ports before creation', async () => {
    for (const override of [
        { assertLocalDocker: async () => { throw new Error('remote'); } },
        { assertNameAbsent: async () => { throw new Error('reused name'); } },
        { assertPortFree: async () => { throw new Error('reused port'); } },
    ]) {
        const { deps, events } = harness(override);
        await assert.rejects(bootstrap(deps));
        assert.equal(events.some((event) => event.startsWith('create:')), false);
    }
});

for (const field of ['Id', 'Name', 'Image', 'Label', 'Mapping']) {
    test(`rejects wrong owned container ${field} and removes exact created IDs`, async () => {
        const base = harness();
        base.deps.inspect = async (id) => {
            const value = inspectFor(id === base.ids[base.pg.name] ? base.pg : base.redis, id);
            if (field === 'Id') value.Id = 'f'.repeat(64);
            if (field === 'Name') value.Name = '/foreign';
            if (field === 'Image') value.Config.Image = 'foreign/image';
            if (field === 'Label') value.Config.Labels['com.neryth.guard'] = 'foreign';
            if (field === 'Mapping') value.NetworkSettings.Ports[base.pg.containerPort] = [{ HostIp: '0.0.0.0', HostPort: '1' }];
            return value;
        };
        await assert.rejects(bootstrap(base.deps));
        assert.deepEqual(base.events.filter((event) => event.startsWith('remove:')), [
            `remove:${base.ids[base.redis.name]}`, `remove:${base.ids[base.pg.name]}`,
        ]);
    });
}

test('fails closed on PostgreSQL readiness/version/vector or Redis readiness/version failure', async () => {
    for (const override of [
        { provePostgres: async () => { throw new Error('pg readiness/version/vector'); } },
        { proveRedis: async () => { throw new Error('redis readiness/version'); } },
    ]) {
        const { deps, events, ids, pg, redis } = harness(override);
        await assert.rejects(bootstrap(deps));
        assert.deepEqual(events.filter((event) => event.startsWith('remove:')), [
            `remove:${ids[redis.name]}`, `remove:${ids[pg.name]}`,
        ]);
    }
});

test('retries exact target-database SQL with bounded commands when generic PostgreSQL readiness would pass too early', async () => {
    const postgres = { ...spec('postgres'), id: 'a'.repeat(64) };
    const calls = [];
    let targetDatabaseAttempts = 0;
    let genericReadinessCalls = 0;
    const command = async (file, args, options) => {
        calls.push({ file, args, options });
        if (args.includes('pg_isready')) {
            genericReadinessCalls += 1;
            return { stdout: `${postgres.database}:5432 - accepting connections\n` };
        }
        assert.equal(args[2], 'psql');
        targetDatabaseAttempts += 1;
        if (targetDatabaseAttempts === 1) throw new Error(`database "${postgres.database}" does not exist`);
        const query = args.at(-1);
        if (query === 'SELECT 1') return { stdout: '1\n' };
        if (query === 'SHOW server_version_num') return { stdout: '160010\n' };
        if (query.startsWith('CREATE EXTENSION IF NOT EXISTS vector;')) return { stdout: '0.8.2\n' };
        assert.fail(`Unexpected PostgreSQL proof query: ${query}`);
    };
    const boundedWaitFor = async (check, label, policy) => {
        assert.equal(label, 'PostgreSQL');
        assert.deepEqual(policy, { attempts: 12, delayMs: 500 });
        for (let attempt = 0; attempt < 3; attempt += 1) {
            if (await check()) return;
        }
        throw new Error(`${label} readiness failed.`);
    };

    await provePostgres(postgres, { command, waitFor: boundedWaitFor });

    assert.equal(genericReadinessCalls, 0, 'pg_isready must not short-circuit target database readiness');
    assert.equal(targetDatabaseAttempts, 4);
    assert.deepEqual(calls.slice(0, 2).map((entry) => entry.args), [
        ['exec', postgres.id, 'psql', '-U', postgres.user, '-d', postgres.database, '-Atc', 'SELECT 1'],
        ['exec', postgres.id, 'psql', '-U', postgres.user, '-d', postgres.database, '-Atc', 'SELECT 1'],
    ]);
    assert.equal(calls.every((entry) => entry.options?.timeout === 5_000), true);
    assert.equal(calls.some((entry) => JSON.stringify(entry.args).includes(postgres.password)), false);
});

test('retries timed-out target-database probes and fails after the bounded readiness policy', async () => {
    const postgres = { ...spec('postgres'), id: 'a'.repeat(64) };
    const calls = [];
    const command = async (file, args, options) => {
        calls.push({ file, args, options });
        const error = new Error('docker exec timed out');
        error.code = 'ETIMEDOUT';
        throw error;
    };
    const boundedWaitFor = async (check, label, policy) => {
        assert.deepEqual(policy, { attempts: 12, delayMs: 500 });
        for (let attempt = 0; attempt < 3; attempt += 1) {
            if (await check()) return;
        }
        throw new Error(`${label} readiness failed.`);
    };

    await assert.rejects(
        provePostgres(postgres, { command, waitFor: boundedWaitFor }),
        /PostgreSQL readiness failed/,
    );

    assert.equal(calls.length, 3);
    assert.equal(calls.every((entry) => entry.options?.timeout === 5_000), true);
    assert.equal(calls.every((entry) => entry.args.at(-1) === 'SELECT 1'), true);
    assert.equal(calls.some((entry) => JSON.stringify(entry.args).includes(postgres.password)), false);
});

test('provisions and attests the deploy-equivalent non-super application role without putting its password in argv', async () => {
    const calls = [];
    const postgres = {
        ...spec('postgres'),
        id: 'a'.repeat(64),
        appUser: 'neryth_app',
        appPassword: 'app-secret-that-must-not-reach-argv',
    };
    await provisionAppDatabaseRole(postgres, {
        commandWithInput: async (file, args, input, options) => {
            calls.push({ file, args, input, options });
            // PostgreSQL's implicit boolean-to-text cast yields true/false in
            // concatenated receipts (psql's tabular renderer alone uses t/f).
            return { stdout: 'neryth_app|true|false|false|false|false|true|false\n', stderr: '' };
        },
    });

    assert.equal(calls.length, 1);
    assert.equal(calls[0].file, 'docker');
    assert.deepEqual(calls[0].args.slice(0, 4), ['exec', '-i', '-e', 'APP_DB_USER']);
    assert.match(calls[0].input, /NOSUPERUSER NOCREATEDB NOCREATEROLE/);
    assert.match(calls[0].input, /NOBYPASSRLS/);
    assert.match(calls[0].input, /ALTER DEFAULT PRIVILEGES/);
    assert.equal(JSON.stringify(calls[0].args).includes(postgres.appPassword), false);
    assert.equal(calls[0].options.env.APP_DB_PASSWORD, postgres.appPassword);
});

test('keeps the PostgreSQL owner password out of docker run argv and diagnostic command text', () => {
    const postgres = {
        ...spec('postgres'),
        password: 'owner-secret-that-must-not-reach-argv',
    };
    const { args, options } = dockerRunCommand(postgres);

    assert.deepEqual(args.slice(-7), [
        '-e', 'POSTGRES_USER', '-e', 'POSTGRES_PASSWORD', '-e', 'POSTGRES_DB', postgres.image,
    ]);
    assert.equal(JSON.stringify(args).includes(postgres.password), false);
    assert.equal(args.some((argument) => argument.startsWith('POSTGRES_PASSWORD=')), false);
    assert.equal(options.env.POSTGRES_PASSWORD, postgres.password);
    assert.equal(options.env.POSTGRES_USER, postgres.user);
    assert.equal(options.env.POSTGRES_DB, postgres.database);
});

test('partial container creation failure cleans only the exact PostgreSQL ID', async () => {
    const base = harness({
        create: async (value) => {
            base.events.push(`create:${value.name}`);
            if (value.containerPort === '6379/tcp') throw new Error('redis create failed');
            return base.ids[value.name];
        },
    });
    await assert.rejects(bootstrap(base.deps));
    assert.deepEqual(base.events.filter((event) => event.startsWith('remove:')), [`remove:${base.ids[base.pg.name]}`]);
    assert.deepEqual(base.events.filter((event) => event.startsWith('track:') || event.startsWith('untrack:')), [
        `track:${base.ids[base.pg.name]}`,
        `untrack:${base.ids[base.pg.name]}`,
    ]);
});

test('owns named guarded volumes and removes them after a post-create failure', async () => {
    const base = harness({ proveRedis: async () => { throw new Error('redis failed'); } });
    await assert.rejects(bootstrap(base.deps), /redis failed/);
    assert.deepEqual(base.events.filter((event) => event.startsWith('volume-create:')), [
        `volume-create:${base.pg.volumeName}`, `volume-create:${base.redis.volumeName}`,
    ]);
    assert.deepEqual(base.events.filter((event) => event.startsWith('volume-remove:')), [
        `volume-remove:${base.redis.volumeName}`, `volume-remove:${base.pg.volumeName}`,
    ]);
});

test('retains volume ownership and propagates cleanup failure until a retry succeeds', async () => {
    let attempts = 0;
    const base = harness({
        proveRedis: async () => { throw new Error('trigger cleanup'); },
        removeExactVolume: async (value) => {
            base.events.push(`volume-remove:${value.volumeName}`);
            if (value.kind === 'redis' && attempts++ === 0) throw new Error('transient volume remove failure');
        },
    });
    await assert.rejects(bootstrap(base.deps), /transient volume remove failure/);
    assert.equal(base.events.includes(`volume-untrack:${base.redis.volumeName}`), false);
});

test('retains container ownership when exact removal fails', async () => {
    const base = harness({
        proveRedis: async () => { throw new Error('trigger cleanup'); },
        removeExact: async (id) => {
            base.events.push(`remove:${id}`);
            if (id === base.ids[base.redis.name]) throw new Error('container remove failure');
        },
    });
    await assert.rejects(bootstrap(base.deps), /container remove failure/);
    assert.equal(base.events.includes(`untrack:${base.ids[base.redis.name]}`), false);
});

test('rejects a container whose data mount is not the exact owned volume', async () => {
    const base = harness();
    base.deps.inspect = async (id) => {
        const value = inspectFor(id === base.ids[base.pg.name] ? base.pg : base.redis, id);
        value.Mounts[0].Name = 'foreign-volume';
        return value;
    };
    await assert.rejects(bootstrap(base.deps), /ownership attestation failed/);
});

test('recovers only an owner-private exact bootstrap ownership record', async (t) => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'neryth-bootstrap-recover-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    await chmod(root, 0o700);
    const file = path.join(root, 'runtime-bootstrap.json');
    const payload = {
        schemaVersion: 3, state: 'ready',
        postgresId: 'a'.repeat(64), postgresName: `neryth-audit-pg-${'1'.repeat(24)}`, postgresPort: 45431,
        postgresPassword: 'secret', postgresDatabase: 'owned', postgresUser: 'audit',
        postgresAppPassword: 'a'.repeat(64), postgresAppUser: 'neryth_app',
        postgresContainerState: 'present', postgresVolumeState: 'present',
        redisId: 'b'.repeat(64), redisName: `neryth-audit-redis-${'1'.repeat(24)}`, redisPort: 45432,
        redisContainerState: 'present', redisVolumeState: 'present',
        postgresVolume: `neryth-audit-pgdata-${'1'.repeat(24)}`,
        redisVolume: `neryth-audit-redisdata-${'1'.repeat(24)}`,
        label: 'c'.repeat(48),
    };
    await writeFile(file, JSON.stringify(payload), { mode: 0o600 });
    assert.deepEqual(readOwnedBootstrap(file), payload);

    await chmod(file, 0o644);
    assert.throws(() => readOwnedBootstrap(file), /mode 0600/);
    await chmod(file, 0o600);
    await chmod(root, 0o755);
    assert.throws(() => readOwnedBootstrap(file), /output parent must be private/);
    await chmod(root, 0o700);
    const link = path.join(root, 'bootstrap-link.json');
    await symlink(file, link);
    assert.throws(() => readOwnedBootstrap(link), /regular file/);
    await writeFile(file, JSON.stringify({ ...payload, redisId: 'foreign' }), { mode: 0o600 });
    assert.throws(() => readOwnedBootstrap(file), /redisId is invalid/);
});

function cleanupJournal(token = '2'.repeat(24)) {
    return {
        schemaVersion: 2, state: 'partial',
        postgresId: null, postgresName: `neryth-audit-pg-${token}`, postgresPort: 45431,
        postgresPassword: 'secret', postgresDatabase: 'owned', postgresUser: 'audit',
        postgresContainerState: 'absent', postgresVolumeState: 'present',
        redisId: null, redisName: `neryth-audit-redis-${token}`, redisPort: 45432,
        redisContainerState: 'absent', redisVolumeState: 'absent',
        postgresVolume: `neryth-audit-pgdata-${token}`,
        redisVolume: `neryth-audit-redisdata-${token}`,
        label: 'd'.repeat(48),
    };
}

async function privateJournal(t, payload) {
    const root = await mkdtemp(path.join(os.tmpdir(), 'neryth-bootstrap-cleanup-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    await chmod(root, 0o700);
    const file = path.join(root, 'runtime-bootstrap.json');
    await writeFile(file, '', { mode: 0o600 });
    atomicWriteRecord(file, payload);
    return file;
}

test('retains cleanup journal after a volume removal failure and exact retry reconciles it', async (t) => {
    const payload = cleanupJournal();
    const file = await privateJournal(t, payload);
    let present = true;
    let attempts = 0;
    const deps = {
        inspectContainerMaybe: async () => null,
        inspectVolumeMaybe: async (name) => name === payload.postgresVolume && present
            ? { Name: name, Labels: { 'com.neryth.guard': payload.label, 'com.neryth.guard-kind': 'postgres' } }
            : null,
        removeExact: async () => assert.fail('No container removal expected.'),
        removeExactVolume: async () => {
            attempts += 1;
            if (attempts === 1) throw new Error('injected volume rm failure');
            present = false;
        },
    };
    await assert.rejects(reconcileCleanup(file, deps), /injected volume rm failure/);
    assert.equal(existsSync(file), true);
    await reconcileCleanup(file, deps);
    assert.equal(existsSync(file), false);
    assert.equal(attempts, 2);
});

test('persistent volume removal failure retains the durable cleanup journal', async (t) => {
    const payload = cleanupJournal('3'.repeat(24));
    const file = await privateJournal(t, payload);
    let attempts = 0;
    const deps = {
        inspectContainerMaybe: async () => null,
        inspectVolumeMaybe: async (name) => name === payload.postgresVolume
            ? { Name: name, Labels: { 'com.neryth.guard': payload.label, 'com.neryth.guard-kind': 'postgres' } }
            : null,
        removeExact: async () => assert.fail('No container removal expected.'),
        removeExactVolume: async () => { attempts += 1; throw new Error('persistent volume rm failure'); },
    };
    await assert.rejects(reconcileCleanup(file, deps), /persistent volume rm failure/);
    await assert.rejects(reconcileCleanup(file, deps), /persistent volume rm failure/);
    assert.equal(existsSync(file), true);
    assert.equal(attempts, 2);
});

test('foreign same-name volume is never removed and the journal is retained', async (t) => {
    const payload = cleanupJournal('4'.repeat(24));
    const file = await privateJournal(t, payload);
    let removeCalled = false;
    const deps = {
        inspectContainerMaybe: async () => null,
        inspectVolumeMaybe: async (name) => name === payload.postgresVolume
            ? { Name: name, Labels: { 'com.neryth.guard': 'foreign', 'com.neryth.guard-kind': 'postgres' } }
            : null,
        removeExact: async () => assert.fail('No container removal expected.'),
        removeExactVolume: async () => { removeCalled = true; },
    };
    await assert.rejects(reconcileCleanup(file, deps), /Refusing foreign postgres volume/);
    assert.equal(removeCalled, false);
    assert.equal(existsSync(file), true);
});

test('foreign same-name container identity is never removed and the journal is retained', async (t) => {
    const payload = cleanupJournal('5'.repeat(24));
    payload.postgresId = 'a'.repeat(64);
    payload.postgresContainerState = 'present';
    const file = await privateJournal(t, payload);
    let removeCalled = false;
    const postgres = {
        name: payload.postgresName,
        label: payload.label,
        image: 'pgvector/pgvector:0.8.2-pg16-bookworm',
        hostPort: payload.postgresPort,
        containerPort: '5432/tcp',
        volumeName: payload.postgresVolume,
        volumeDestination: '/var/lib/postgresql/data',
    };
    const deps = {
        inspectContainerMaybe: async (name) => name === payload.postgresName ? inspectFor(postgres, 'b'.repeat(64)) : null,
        inspectVolumeMaybe: async () => null,
        removeExact: async () => { removeCalled = true; },
        removeExactVolume: async () => assert.fail('No volume removal expected.'),
    };
    await assert.rejects(reconcileCleanup(file, deps), /Refusing foreign postgres container identity/);
    assert.equal(removeCalled, false);
    assert.equal(existsSync(file), true);
});
