import { describe, expect, it, vi } from 'vitest';
import type { RedisOptions } from 'ioredis';
import {
    RateLimitRedisClientManager,
    RateLimitRedisInitializationError,
    sharedRedisUrlsFromEnvironment,
    type ManagedRateLimitRedisClient,
} from './rateLimitRedisClient';

const DEDICATED_RUN_ID = 'a'.repeat(40);
const SHARED_RUN_ID = 'b'.repeat(40);
const DEDICATED_REPLICATION_ID = 'c'.repeat(40);
const SHARED_REPLICATION_ID = 'd'.repeat(40);

function infoSection(values: Record<string, string>): string {
    return Object.entries(values).map(([key, value]) => `${key}:${value}`).join('\r\n');
}

class FakeManagedClient implements ManagedRateLimitRedisClient {
    status = 'wait';
    readonly listeners = new Map<string, Array<(...args: any[]) => void>>();
    readonly queuedCommands: Array<() => void> = [];
    executedIncrements = 0;
    policy = 'noeviction';
    connectError: Error | null = null;
    infoError: Error | null = null;
    serverInfo = infoSection({ redis_mode: 'standalone', run_id: DEDICATED_RUN_ID });
    clusterInfo = infoSection({ cluster_enabled: '0' });
    replicationInfo = infoSection({
        role: 'master',
        master_replid: DEDICATED_REPLICATION_ID,
        master_replid2: '0'.repeat(40),
    });
    readonly infoCalls: string[] = [];
    disconnected = false;

    constructor(readonly options: RedisOptions) {}

    on(event: string, listener: (...args: any[]) => void): this {
        const listeners = this.listeners.get(event) || [];
        listeners.push(listener);
        this.listeners.set(event, listeners);
        return this;
    }

    async connect(): Promise<void> {
        if (this.connectError) throw this.connectError;
        this.status = 'ready';
    }

    async ping(): Promise<string> {
        return 'PONG';
    }

    async info(section: 'server' | 'cluster' | 'replication'): Promise<string> {
        this.infoCalls.push(section);
        if (this.infoError) throw this.infoError;
        if (section === 'server') return this.serverInfo;
        if (section === 'cluster') return this.clusterInfo;
        return this.replicationInfo;
    }

    async config(_operation: 'GET', _key: 'maxmemory-policy'): Promise<string[]> {
        return ['maxmemory-policy', this.policy];
    }

    async eval(): Promise<unknown> {
        if (this.status !== 'ready') {
            if (this.options.enableOfflineQueue === false) {
                throw new Error('Stream is not writeable and enableOfflineQueue is false');
            }
            return new Promise((resolve) => {
                this.queuedCommands.push(() => {
                    this.executedIncrements += 1;
                    resolve([this.executedIncrements, 60_000]);
                });
            });
        }
        this.executedIncrements += 1;
        return [this.executedIncrements, 60_000];
    }

    async get(): Promise<string | null> { return null; }
    async pttl(): Promise<number> { return -2; }
    async del(): Promise<number> { return 0; }

    disconnect(): void {
        this.disconnected = true;
        this.status = 'end';
    }

    goOffline(): void {
        this.status = 'close';
        for (const listener of this.listeners.get('close') || []) listener();
    }

    reconnectForProbe(): void {
        this.status = 'ready';
        for (const execute of this.queuedCommands.splice(0)) execute();
    }
}

function createHarness(
    overrides: Partial<ConstructorParameters<typeof RateLimitRedisClientManager>[0]> & {
        policy?: string;
        dedicatedIdentity?: Partial<Pick<FakeManagedClient,
            'serverInfo' | 'clusterInfo' | 'replicationInfo' | 'infoError'>>;
        sharedIdentity?: Partial<Pick<FakeManagedClient,
            'serverInfo' | 'clusterInfo' | 'replicationInfo' | 'infoError'>>;
    } = {}
) {
    const {
        policy = 'noeviction',
        dedicatedIdentity = {},
        sharedIdentity = {},
        ...managerOverrides
    } = overrides;
    const warn = vi.fn();
    const info = vi.fn();
    let client: FakeManagedClient | undefined;
    let observedUrl = '';
    let observedOptions: RedisOptions | undefined;
    const probes: Array<{ url: string; options: RedisOptions; client: FakeManagedClient }> = [];
    const manager = new RateLimitRedisClientManager({
        nodeEnv: 'production',
        redisUrl: 'rediss://:dedicated-secret@rate-limit.internal:6380/0',
        sharedRedisUrl: 'redis://:queue-secret@redis:6379/0',
        hostnameResolver: async (hostname) => (
            hostname === 'rate-limit.internal' ? ['10.0.0.20'] : ['10.0.0.10']
        ),
        clientFactory: (url, options) => {
            observedUrl = url;
            observedOptions = options;
            client = new FakeManagedClient(options);
            client.policy = policy;
            Object.assign(client, dedicatedIdentity);
            return client;
        },
        probeClientFactory: (url, options) => {
            const probeClient = new FakeManagedClient(options);
            probeClient.serverInfo = infoSection({ redis_mode: 'standalone', run_id: SHARED_RUN_ID });
            probeClient.replicationInfo = infoSection({
                role: 'master',
                master_replid: SHARED_REPLICATION_ID,
                master_replid2: '0'.repeat(40),
            });
            Object.assign(probeClient, sharedIdentity);
            probes.push({ url, options, client: probeClient });
            return probeClient;
        },
        logger: { warn, info },
        ...managerOverrides,
    });
    return {
        manager,
        warn,
        info,
        client: () => client!,
        observedUrl: () => observedUrl,
        observedOptions: () => observedOptions!,
        probes: () => probes,
    };
}

describe('RateLimitRedisClientManager', () => {
    it('keeps the live REDIS_HOST credential and drops its duplicate URL alias', async () => {
        const sharedRedisUrls = sharedRedisUrlsFromEnvironment({
            REDIS_URL: 'redis://:queue-secret@redis:6379/0',
            REDIS_HOST: 'redis',
            REDIS_PORT: '6379',
            REDIS_PASSWORD: 'queue-secret',
        });
        const harness = createHarness({
            sharedRedisUrl: undefined,
            sharedRedisUrls,
        });

        expect(sharedRedisUrls).toEqual(['redis://:queue-secret@redis:6379']);
        await expect(harness.manager.initialize()).resolves.toBe(true);
        expect(harness.probes()).toHaveLength(1);
        expect(harness.probes()[0].url).toContain('queue-secret@10.0.0.10:6379');
    });

    it('does not let a stale same-endpoint REDIS_URL replace the live shared credential', () => {
        const sharedRedisUrls = sharedRedisUrlsFromEnvironment({
            REDIS_URL: 'redis://:stale-secret@redis:6379/0',
            REDIS_HOST: 'redis',
            REDIS_PORT: '6379',
            REDIS_PASSWORD: 'live-shared-secret',
        });

        expect(sharedRedisUrls).toHaveLength(1);
        const target = new URL(sharedRedisUrls[0]);
        expect(decodeURIComponent(target.password)).toBe('live-shared-secret');
        expect(sharedRedisUrls[0]).not.toContain('stale-secret');
    });

    it('adds a distinct REDIS_HOST target with a safely encoded REDIS_PASSWORD', () => {
        const sharedRedisUrls = sharedRedisUrlsFromEnvironment({
            REDIS_URL: 'redis://:decoy-secret@decoy:6379/0',
            REDIS_HOST: 'actual-shared',
            REDIS_PORT: '6381',
            REDIS_PASSWORD: 'queue:p@ss/word',
        });

        expect(sharedRedisUrls).toHaveLength(2);
        const hostTarget = sharedRedisUrls.find((url) => new URL(url).hostname === 'actual-shared');
        expect(hostTarget).toBeDefined();
        expect(decodeURIComponent(new URL(hostTarget!).password)).toBe('queue:p@ss/word');
    });

    it('refuses production startup without a dedicated Redis URL', async () => {
        const { manager } = createHarness({ redisUrl: '' });

        await expect(manager.initialize()).rejects.toBeInstanceOf(RateLimitRedisInitializationError);
        expect(manager.getClient()).toBeNull();
    });

    it('builds a no-offline-queue, no-retry, ready-checked connection', async () => {
        const harness = createHarness();

        await expect(harness.manager.initialize()).resolves.toBe(true);

        expect(harness.observedUrl()).toContain('dedicated-secret');
        expect(harness.observedUrl()).toContain('@10.0.0.20:6380/0');
        expect(harness.observedUrl()).not.toContain('rate-limit.internal');
        expect(harness.observedOptions()).toMatchObject({
            lazyConnect: true,
            enableOfflineQueue: false,
            enableReadyCheck: true,
            maxRetriesPerRequest: 0,
            autoResendUnfulfilledCommands: false,
            connectTimeout: 500,
            commandTimeout: 500,
            tls: { servername: 'rate-limit.internal', rejectUnauthorized: true },
        });
        expect(harness.observedOptions().retryStrategy?.(1)).toBeNull();
        expect(harness.observedOptions().reconnectOnError?.(new Error('MOVED 1 internal'))).toBe(false);
        expect(harness.manager.getClient()).toBe(harness.client());
        expect(harness.client().infoCalls).toEqual(['server', 'cluster', 'replication']);
        expect(harness.probes()).toHaveLength(1);
        expect(harness.probes()[0].client.infoCalls).toEqual(['server', 'cluster', 'replication']);
        expect(harness.probes()[0].client.disconnected).toBe(true);
    });

    it('verifies the real maxmemory policy and rejects an evicting production store', async () => {
        const harness = createHarness({ policy: 'allkeys-lru' });

        await expect(harness.manager.initialize()).rejects.toBeInstanceOf(RateLimitRedisInitializationError);
        expect(harness.manager.getClient()).toBeNull();
        expect(harness.client().disconnected).toBe(true);
    });

    it('rejects alternate URL syntax that resolves to the shared Redis endpoint', async () => {
        const harness = createHarness({
            redisUrl: 'redis://:different-password@redis:6379/12',
            sharedRedisUrl: 'redis://redis',
        });

        await expect(harness.manager.initialize()).rejects.toBeInstanceOf(RateLimitRedisInitializationError);
        expect(harness.manager.getClient()).toBeNull();
    });

    it('treats a terminal DNS dot as the same endpoint', async () => {
        const harness = createHarness({
            redisUrl: 'redis://redis.:6379/4',
            sharedRedisUrl: 'redis://redis:6379/0',
        });

        await expect(harness.manager.initialize()).rejects.toBeInstanceOf(RateLimitRedisInitializationError);
        expect(harness.observedUrl()).toBe('');
    });

    it.each([
        'redis://127.1:6379/0',
        'redis://0177.0.0.1:6379/0',
        'redis://2130706433:6379/0',
        'redis://0x7f000001:6379/0',
    ])('rejects ambiguous numeric IPv4 syntax: %s', async (redisUrl) => {
        const harness = createHarness({ redisUrl });

        await expect(harness.manager.initialize()).rejects.toBeInstanceOf(RateLimitRedisInitializationError);
        expect(harness.observedUrl()).toBe('');
    });

    it.each([
        'redis://rate-limit.internal:6380/0?path=%2Frun%2Fredis.sock',
        'redis://rate-limit.internal:6380/0?tls=false',
        'rediss://rate-limit.internal:6380/0?rejectUnauthorized=false',
        'redis://rate-limit.internal:6380/0#path=/run/redis.sock',
    ])('rejects URL option overrides and fragments before creating IORedis: %s', async (redisUrl) => {
        const harness = createHarness({ redisUrl });

        await expect(harness.manager.initialize()).rejects.toBeInstanceOf(RateLimitRedisInitializationError);
        expect(harness.observedUrl()).toBe('');
        expect(harness.warn).toHaveBeenCalledWith(
            'SECURITY_RATE_REDIS_INITIALIZATION_FAILED',
            { reason: 'invalid-url' }
        );
    });

    it('rejects distinct DNS names that resolve to an overlapping IP and port', async () => {
        const resolver = vi.fn(async () => ['10.0.0.50', '2001:db8::50']);
        const harness = createHarness({
            sharedRedisUrl: 'redis://redis:6380/0',
            hostnameResolver: resolver,
        });

        await expect(harness.manager.initialize()).rejects.toBeInstanceOf(RateLimitRedisInitializationError);

        expect(resolver).toHaveBeenCalledWith('rate-limit.internal');
        expect(resolver).toHaveBeenCalledWith('redis');
        expect(harness.observedUrl()).toBe('');
    });

    it('rejects IPv4-mapped IPv6 and canonical IPv4 aliases returned by DNS', async () => {
        const harness = createHarness({
            sharedRedisUrl: 'redis://redis:6380/0',
            hostnameResolver: async (hostname) => (
                hostname === 'rate-limit.internal' ? ['::ffff:a00:32'] : ['10.0.0.50']
            ),
        });

        await expect(harness.manager.initialize()).rejects.toBeInstanceOf(RateLimitRedisInitializationError);
        expect(harness.observedUrl()).toBe('');
    });

    it('rejects equivalent expanded and compressed IPv6 addresses returned by DNS', async () => {
        const harness = createHarness({
            sharedRedisUrl: 'redis://redis:6380/0',
            hostnameResolver: async (hostname) => (
                hostname === 'rate-limit.internal'
                    ? ['2001:0db8:0000:0000:0000:0000:0000:0050']
                    : ['2001:db8::50']
            ),
        });

        await expect(harness.manager.initialize()).rejects.toBeInstanceOf(RateLimitRedisInitializationError);
        expect(harness.observedUrl()).toBe('');
    });

    it('checks every configured shared endpoint even when the primary URL is a decoy', async () => {
        const harness = createHarness({
            redisUrl: 'redis://actual-shared:6380/8',
            sharedRedisUrl: 'redis://decoy:6379/0',
            sharedRedisUrls: ['redis://actual-shared:6380/0'],
        });

        await expect(harness.manager.initialize()).rejects.toBeInstanceOf(RateLimitRedisInitializationError);
        expect(harness.observedUrl()).toBe('');
    });

    it('probes the same address on another port and accepts a distinct Redis identity', async () => {
        const resolver = vi.fn(async () => ['10.0.0.50']);
        const harness = createHarness({
            redisUrl: 'redis://rate-limit.internal:6380/0',
            sharedRedisUrl: 'redis://redis:6379/0',
            hostnameResolver: resolver,
        });

        await expect(harness.manager.initialize()).resolves.toBe(true);
        expect(resolver).toHaveBeenCalledWith('rate-limit.internal');
        expect(resolver).toHaveBeenCalledWith('redis');
        expect(harness.observedUrl()).toContain('://10.0.0.50:6380/0');
        expect(harness.probes()[0].url).toContain('://10.0.0.50:6379/0');
    });

    it('rejects a proxy alias on another port when the logical Redis identity matches', async () => {
        const harness = createHarness({
            redisUrl: 'redis://rate-limit.internal:6380/0',
            sharedRedisUrl: 'redis://redis:6379/0',
            hostnameResolver: async () => ['10.0.0.50'],
            sharedIdentity: {
                serverInfo: infoSection({ redis_mode: 'standalone', run_id: DEDICATED_RUN_ID }),
            },
        });

        await expect(harness.manager.initialize()).rejects.toBeInstanceOf(RateLimitRedisInitializationError);
        expect(harness.probes()[0].url).toContain('://10.0.0.50:6379/0');
        expect(harness.manager.getClient()).toBeNull();
    });

    it.each([
        {
            name: 'cluster mode',
            dedicatedIdentity: {
                serverInfo: infoSection({ redis_mode: 'cluster', run_id: DEDICATED_RUN_ID }),
                clusterInfo: infoSection({ cluster_enabled: '1' }),
            },
        },
        {
            name: 'sentinel mode',
            dedicatedIdentity: {
                serverInfo: infoSection({ redis_mode: 'sentinel', run_id: DEDICATED_RUN_ID }),
            },
        },
    ])('rejects $name before declaring the dedicated store ready', async ({ dedicatedIdentity }) => {
        const harness = createHarness({ dedicatedIdentity });

        await expect(harness.manager.initialize()).rejects.toBeInstanceOf(RateLimitRedisInitializationError);

        expect(harness.manager.getClient()).toBeNull();
        expect(harness.client().disconnected).toBe(true);
        expect(harness.warn).toHaveBeenCalledWith(
            'SECURITY_RATE_REDIS_INITIALIZATION_FAILED',
            { reason: 'deployment-proof-failed' }
        );
    });

    it('rejects the same Redis run_id behind different addresses and ports', async () => {
        const harness = createHarness({
            sharedIdentity: {
                serverInfo: infoSection({ redis_mode: 'standalone', run_id: DEDICATED_RUN_ID }),
            },
        });

        await expect(harness.manager.initialize()).rejects.toBeInstanceOf(RateLimitRedisInitializationError);

        expect(harness.observedUrl()).toContain('@10.0.0.20:6380/0');
        expect(harness.probes()[0].url).toContain('@10.0.0.10:6379/0');
        expect(harness.manager.getClient()).toBeNull();
    });

    it('rejects shared replication topology even when Redis run_id values differ', async () => {
        const harness = createHarness({
            sharedIdentity: {
                replicationInfo: infoSection({
                    role: 'master',
                    master_replid: DEDICATED_REPLICATION_ID,
                    master_replid2: '0'.repeat(40),
                }),
            },
        });

        await expect(harness.manager.initialize()).rejects.toBeInstanceOf(RateLimitRedisInitializationError);
        expect(harness.manager.getClient()).toBeNull();
    });

    it('rejects Redis redirect responses without logging endpoint or credential details', async () => {
        const secret = 'redirect-secret';
        const harness = createHarness({
            sharedIdentity: {
                infoError: new Error(`MOVED 1234 10.0.0.99:6379 redis://:${secret}@shared`),
            },
        });

        await expect(harness.manager.initialize()).rejects.toBeInstanceOf(RateLimitRedisInitializationError);

        const serializedLogs = JSON.stringify([harness.warn.mock.calls, harness.info.mock.calls]);
        expect(serializedLogs).not.toContain(secret);
        expect(serializedLogs).not.toContain('MOVED');
        expect(serializedLogs).not.toContain('redis://');
        expect(harness.warn).toHaveBeenCalledWith(
            'SECURITY_RATE_REDIS_INITIALIZATION_FAILED',
            { reason: 'deployment-proof-failed' }
        );
    });

    it('pins IPv6 endpoints while retaining strict TLS peer verification and DNS SNI', async () => {
        const harness = createHarness({
            sharedRedisUrl: 'rediss://:queue-secret@shared.internal:6379/0',
            hostnameResolver: async (hostname) => (
                hostname === 'rate-limit.internal' ? ['2001:db8::20'] : ['2001:db8::10']
            ),
        });

        await expect(harness.manager.initialize()).resolves.toBe(true);

        expect(harness.observedUrl()).toContain('@[2001:db8::20]:6380/0');
        expect(harness.observedUrl()).not.toContain('rate-limit.internal');
        expect(harness.observedOptions().tls).toMatchObject({
            servername: 'rate-limit.internal',
            rejectUnauthorized: true,
        });
        expect(harness.probes()[0].url).toContain('@[2001:db8::10]:6379/0');
        expect(harness.probes()[0].url).not.toContain('shared.internal');
        expect(harness.probes()[0].options.tls).toMatchObject({
            servername: 'shared.internal',
            rejectUnauthorized: true,
        });
    });

    it('does not enqueue or replay increments issued while the client is offline', async () => {
        const harness = createHarness();
        await harness.manager.initialize();
        const client = harness.client();
        client.goOffline();

        expect(harness.manager.getClient()).toBeNull();
        expect(harness.warn).toHaveBeenCalledWith('SECURITY_RATE_REDIS_NOT_READY', { state: 'close' });
        await expect(client.eval()).rejects.toThrow('enableOfflineQueue is false');
        expect(client.queuedCommands).toHaveLength(0);

        client.reconnectForProbe();
        expect(client.executedIncrements).toBe(0);
    });

    it('closes the dedicated connection and removes readiness during shutdown', async () => {
        const harness = createHarness();
        await harness.manager.initialize();

        await harness.manager.close();

        expect(harness.client().disconnected).toBe(true);
        expect(harness.manager.getClient()).toBeNull();
    });

    it('never writes Redis URLs, credentials or raw connection errors to logs', async () => {
        const secret = 'dedicated-secret';
        const harness = createHarness({
            clientFactory: (_url: string, options: RedisOptions) => {
                const client = new FakeManagedClient(options);
                client.connectError = new Error(`connect failed rediss://:${secret}@rate-limit.internal`);
                return client;
            },
        });

        await expect(harness.manager.initialize()).rejects.toBeInstanceOf(RateLimitRedisInitializationError);

        const serializedLogs = JSON.stringify([harness.warn.mock.calls, harness.info.mock.calls]);
        expect(serializedLogs).not.toContain(secret);
        expect(serializedLogs).not.toContain('rediss://');
        expect(serializedLogs).not.toContain('connect failed');
    });

    it('never writes raw DNS resolver failures or embedded secrets to logs', async () => {
        const secret = 'resolver-secret';
        const harness = createHarness({
            hostnameResolver: async () => {
                throw new Error(`lookup failed redis://:${secret}@internal`);
            },
        });

        await expect(harness.manager.initialize()).rejects.toBeInstanceOf(RateLimitRedisInitializationError);

        const serializedLogs = JSON.stringify([harness.warn.mock.calls, harness.info.mock.calls]);
        expect(serializedLogs).not.toContain(secret);
        expect(serializedLogs).not.toContain('redis://');
        expect(serializedLogs).not.toContain('lookup failed');
        expect(harness.warn).toHaveBeenCalledWith(
            'SECURITY_RATE_REDIS_INITIALIZATION_FAILED',
            { reason: 'endpoint-resolution-failed' }
        );
    });
});
