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
        expect(harness.observedOptions()).toMatchObject({
            lazyConnect: true,
            enableOfflineQueue: false,
            enableReadyCheck: true,
            maxRetriesPerRequest: 0,
            connectTimeout: 500,
            commandTimeout: 500,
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
});
