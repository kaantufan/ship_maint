import { describe, expect, it, vi } from 'vitest';
import type { RedisOptions } from 'ioredis';
import {
    RateLimitRedisClientManager,
    RateLimitRedisInitializationError,
    type ManagedRateLimitRedisClient,
} from './rateLimitRedisClient';

class FakeManagedClient implements ManagedRateLimitRedisClient {
    status = 'wait';
    readonly listeners = new Map<string, Array<(...args: any[]) => void>>();
    readonly queuedCommands: Array<() => void> = [];
    executedIncrements = 0;
    policy = 'noeviction';
    connectError: Error | null = null;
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
    overrides: Partial<ConstructorParameters<typeof RateLimitRedisClientManager>[0]> & { policy?: string } = {}
) {
    const { policy = 'noeviction', ...managerOverrides } = overrides;
    const warn = vi.fn();
    const info = vi.fn();
    let client: FakeManagedClient | undefined;
    let observedUrl = '';
    let observedOptions: RedisOptions | undefined;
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
            return client;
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
    };
}

describe('RateLimitRedisClientManager', () => {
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
            connectTimeout: 500,
            commandTimeout: 500,
            tls: { servername: 'rate-limit.internal' },
        });
        expect(harness.observedOptions().retryStrategy?.(1)).toBeNull();
        expect(harness.manager.getClient()).toBe(harness.client());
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

    it('rejects an overlapping deployment even when effective ports are different', async () => {
        const resolver = vi.fn(async () => ['10.0.0.50']);
        const harness = createHarness({
            redisUrl: 'redis://rate-limit.internal:6380/0',
            sharedRedisUrl: 'redis://redis:6379/0',
            hostnameResolver: resolver,
        });

        await expect(harness.manager.initialize()).rejects.toBeInstanceOf(RateLimitRedisInitializationError);
        expect(resolver).toHaveBeenCalledWith('rate-limit.internal');
        expect(resolver).toHaveBeenCalledWith('redis');
        expect(harness.observedUrl()).toBe('');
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
