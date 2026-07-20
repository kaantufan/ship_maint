'use strict';

const assert = require('node:assert/strict');
const { chmod, mkdtemp, rm, symlink, writeFile } = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { bootstrap, readOwnedBootstrap } = require('./guarded-runtime-bootstrap.cjs');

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
        postgresId: 'a'.repeat(64), postgresName: `neryth-audit-pg-${'1'.repeat(24)}`, postgresPort: 45431,
        postgresPassword: 'secret', postgresDatabase: 'owned', postgresUser: 'audit',
        redisId: 'b'.repeat(64), redisName: `neryth-audit-redis-${'1'.repeat(24)}`, redisPort: 45432,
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
