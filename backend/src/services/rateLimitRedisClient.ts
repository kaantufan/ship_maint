import Redis, { type RedisOptions } from 'ioredis';
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import logger from '../config/logger';

const RATE_LIMIT_REDIS_TIMEOUT_MS = 500;

export interface ManagedRateLimitRedisClient {
    status: string;
    on(event: string, listener: (...args: any[]) => void): this;
    connect(): Promise<void>;
    ping(): Promise<string>;
    info(section: 'server' | 'cluster' | 'replication'): Promise<string>;
    config(operation: 'GET', key: 'maxmemory-policy'): Promise<string[]>;
    eval(script: string, numberOfKeys: number, ...args: Array<string | number>): Promise<unknown>;
    get(key: string): Promise<string | null>;
    pttl(key: string): Promise<number>;
    del(key: string): Promise<number>;
    disconnect(reconnect?: boolean): void;
}

interface RateLimitRedisLogger {
    info(message: string, metadata?: Record<string, unknown>): unknown;
    warn(message: string, metadata?: Record<string, unknown>): unknown;
}

export interface RateLimitRedisClientManagerOptions {
    nodeEnv: string;
    redisUrl: string;
    sharedRedisUrl?: string;
    sharedRedisUrls?: string[];
    hostnameResolver?: (hostname: string) => Promise<string[]>;
    clientFactory?: (url: string, options: RedisOptions) => ManagedRateLimitRedisClient;
    probeClientFactory?: (url: string, options: RedisOptions) => ManagedRateLimitRedisClient;
    logger?: RateLimitRedisLogger;
}

export class RateLimitRedisInitializationError extends Error {
    readonly code = 'RATE_LIMIT_REDIS_INITIALIZATION_FAILED';

    constructor() {
        super('Dedicated rate-limit Redis is unavailable or misconfigured');
        this.name = 'RateLimitRedisInitializationError';
    }
}

function normalizedRedisUrl(value: string): string {
    const parsed = new URL(value);
    if (!['redis:', 'rediss:'].includes(parsed.protocol)) {
        throw new RateLimitRedisInitializationError();
    }
    // IORedis merges URL query parameters into connection options. In
    // particular, `?path=/run/redis.sock` switches the transport to a Unix
    // socket and bypasses every hostname/IP/port isolation check below.
    if (parsed.search || parsed.hash) {
        throw new RateLimitRedisInitializationError();
    }
    normalizeRedisHostname(parsed.hostname);
    return parsed.toString();
}

interface RedisEndpoint {
    hostname: string;
    port: string;
}

interface RedisProbeTarget {
    url: string;
    address: string;
}

interface RedisDeploymentIdentity {
    runId: string;
    replicationIds: Set<string>;
}

function normalizeRedisHostname(value: string): string {
    const unwrapped = value.startsWith('[') && value.endsWith(']') ? value.slice(1, -1) : value;
    const hostname = unwrapped.toLowerCase().replace(/\.+$/, '');
    if (!hostname) throw new RateLimitRedisInitializationError();
    if (isIP(hostname) > 0) return hostname;
    if (/^(?:0x[0-9a-f]+|\d+)(?:\.(?:0x[0-9a-f]+|\d+)){0,3}$/i.test(hostname)) {
        throw new RateLimitRedisInitializationError();
    }
    return hostname;
}

function redisEndpoint(value: string): RedisEndpoint {
    const parsed = new URL(normalizedRedisUrl(value));
    return {
        hostname: normalizeRedisHostname(parsed.hostname),
        port: parsed.port || '6379',
    };
}

function pinnedRedisUrl(value: string, address: string): string {
    const parsed = new URL(normalizedRedisUrl(value));
    parsed.hostname = isIP(address) === 6 ? `[${address}]` : address;
    return parsed.toString();
}

export function areSameRedisEndpoint(first: string, second: string): boolean {
    const firstEndpoint = redisEndpoint(first);
    const secondEndpoint = redisEndpoint(second);
    return firstEndpoint.hostname === secondEndpoint.hostname
        && firstEndpoint.port === secondEndpoint.port;
}

export function sharedRedisUrlsFromEnvironment(env: NodeJS.ProcessEnv = process.env): string[] {
    const urlsByEndpoint = new Map<string, string>();
    const addTarget = (url: string): void => {
        const endpoint = redisEndpoint(url);
        const key = `${endpoint.hostname}\0${endpoint.port}`;
        // The first target for a socket wins so the connection contract used by
        // the live shared client cannot be replaced by a stale alias.
        if (!urlsByEndpoint.has(key)) urlsByEndpoint.set(key, url);
    };

    const host = env.REDIS_HOST || 'localhost';
    const port = env.REDIS_PORT || '6379';
    const urlHost = host.includes(':') && !host.startsWith('[') ? `[${host}]` : host;
    const hostTarget = new URL(`redis://${urlHost}:${port}`);
    // When REDIS_HOST/PORT intentionally points somewhere other than REDIS_URL
    // (for example to defeat a decoy URL), preserve authentication for the live
    // identity probe. URL.password performs the required percent encoding.
    if (env.REDIS_PASSWORD) hostTarget.password = env.REDIS_PASSWORD;
    // BullMQ, cache invalidation and socket revocation all use the explicit
    // REDIS_HOST/PORT/PASSWORD tuple. When it is configured, that live client
    // contract must win endpoint deduplication over a stale/passwordless URL.
    if (env.REDIS_HOST) addTarget(hostTarget.toString());
    if (env.REDIS_URL) addTarget(env.REDIS_URL);
    if (!env.REDIS_HOST) addTarget(hostTarget.toString());
    return [...urlsByEndpoint.values()];
}

export function sharedRedisUrlFromEnvironment(env: NodeJS.ProcessEnv = process.env): string {
    return sharedRedisUrlsFromEnvironment(env)[0];
}

async function defaultHostnameResolver(hostname: string): Promise<string[]> {
    const addresses = await lookup(hostname, { all: true, verbatim: true });
    return addresses.map(({ address }) => address);
}

function normalizeResolvedAddress(value: string): string {
    const address = value.toLowerCase();
    if (address.startsWith('::ffff:') && isIP(address.slice('::ffff:'.length)) === 4) {
        return address.slice('::ffff:'.length);
    }
    const version = isIP(address);
    if (version === 4) return address;
    if (version !== 6) throw new RateLimitRedisInitializationError();

    const canonical = new URL(`http://[${address}]/`).hostname.slice(1, -1).toLowerCase();
    const mappedIpv4 = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(canonical);
    if (!mappedIpv4) return canonical;

    const high = Number.parseInt(mappedIpv4[1], 16);
    const low = Number.parseInt(mappedIpv4[2], 16);
    return [high >> 8, high & 0xff, low >> 8, low & 0xff].join('.');
}

function defaultClientFactory(url: string, options: RedisOptions): ManagedRateLimitRedisClient {
    return new Redis(url, options) as unknown as ManagedRateLimitRedisClient;
}

function redisConnectionOptions(url: string): RedisOptions {
    const endpoint = redisEndpoint(url);
    const options: RedisOptions = {
        lazyConnect: true,
        enableOfflineQueue: false,
        enableReadyCheck: true,
        maxRetriesPerRequest: 0,
        retryStrategy: () => null,
        reconnectOnError: () => false,
        autoResendUnfulfilledCommands: false,
        connectTimeout: RATE_LIMIT_REDIS_TIMEOUT_MS,
        commandTimeout: RATE_LIMIT_REDIS_TIMEOUT_MS,
    };
    if (new URL(normalizedRedisUrl(url)).protocol === 'rediss:') {
        options.tls = {
            rejectUnauthorized: true,
            ...(isIP(endpoint.hostname) === 0 ? { servername: endpoint.hostname } : {}),
        };
    }
    return options;
}

function parseInfoSection(value: string): Map<string, string> {
    const fields = new Map<string, string>();
    for (const rawLine of value.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line || line.startsWith('#')) continue;
        const separator = line.indexOf(':');
        if (separator <= 0) continue;
        fields.set(line.slice(0, separator).toLowerCase(), line.slice(separator + 1));
    }
    return fields;
}

function deploymentIdentity(
    serverInfo: string,
    clusterInfo: string,
    replicationInfo: string,
): RedisDeploymentIdentity {
    const server = parseInfoSection(serverInfo);
    const cluster = parseInfoSection(clusterInfo);
    const replication = parseInfoSection(replicationInfo);
    const runId = server.get('run_id') || '';
    const redisMode = server.get('redis_mode') || '';
    const clusterEnabled = cluster.get('cluster_enabled') || '';
    const role = replication.get('role') || '';
    if (
        !/^[a-f0-9]{40}$/i.test(runId)
        || redisMode !== 'standalone'
        || clusterEnabled !== '0'
        || role !== 'master'
    ) {
        throw new RateLimitRedisInitializationError();
    }

    const zeroReplicationId = '0'.repeat(40);
    const replicationIds = new Set(
        ['master_replid', 'master_replid2']
            .map((key) => replication.get(key) || '')
            .filter((value) => /^[a-f0-9]{40}$/i.test(value) && value !== zeroReplicationId)
            .map((value) => value.toLowerCase())
    );
    if (replicationIds.size === 0) throw new RateLimitRedisInitializationError();
    return { runId: runId.toLowerCase(), replicationIds };
}

function deploymentsOverlap(
    dedicated: RedisDeploymentIdentity,
    shared: RedisDeploymentIdentity,
): boolean {
    return dedicated.runId === shared.runId
        || [...dedicated.replicationIds].some((replicationId) => (
            shared.replicationIds.has(replicationId)
        ));
}

function maxmemoryPolicy(result: string[]): string {
    if (!Array.isArray(result)) return '';
    const policyIndex = result.findIndex((entry) => String(entry).toLowerCase() === 'maxmemory-policy');
    return policyIndex >= 0 ? String(result[policyIndex + 1] || '').toLowerCase() : '';
}

export class RateLimitRedisClientManager {
    private readonly nodeEnv: string;
    private readonly redisUrl: string;
    private readonly sharedRedisUrls: string[];
    private readonly hostnameResolver: (hostname: string) => Promise<string[]>;
    private readonly clientFactory: (url: string, options: RedisOptions) => ManagedRateLimitRedisClient;
    private readonly probeClientFactory: (url: string, options: RedisOptions) => ManagedRateLimitRedisClient;
    private readonly log: RateLimitRedisLogger;
    private client: ManagedRateLimitRedisClient | null = null;
    private ready = false;
    private closing = false;

    constructor(options: RateLimitRedisClientManagerOptions) {
        this.nodeEnv = options.nodeEnv;
        this.redisUrl = options.redisUrl;
        this.sharedRedisUrls = [
            ...(options.sharedRedisUrl ? [options.sharedRedisUrl] : []),
            ...(options.sharedRedisUrls || []),
        ];
        this.hostnameResolver = options.hostnameResolver || defaultHostnameResolver;
        this.clientFactory = options.clientFactory || defaultClientFactory;
        this.probeClientFactory = options.probeClientFactory || defaultClientFactory;
        this.log = options.logger || logger;
    }

    async initialize(): Promise<boolean> {
        this.closing = false;
        if (this.getClient()) return true;
        if (!this.redisUrl) return this.initializationFailure('missing-url');

        let dedicatedUrl: string;
        let matchesConfiguredSharedEndpoint: boolean;
        try {
            dedicatedUrl = normalizedRedisUrl(this.redisUrl);
            matchesConfiguredSharedEndpoint = this.sharedRedisUrls.some(
                (sharedUrl) => areSameRedisEndpoint(dedicatedUrl, sharedUrl)
            );
        } catch {
            return this.initializationFailure('invalid-url');
        }
        if (matchesConfiguredSharedEndpoint) return this.initializationFailure('shared-url');

        let resolvedDedicatedAddress: string;
        let sharedProbeTargets: RedisProbeTarget[];
        let overlapsResolvedSharedEndpoint: boolean;
        try {
            const resolvedEndpoints = await this.resolveAndCompareEndpoints(dedicatedUrl);
            resolvedDedicatedAddress = resolvedEndpoints.dedicatedAddress;
            sharedProbeTargets = resolvedEndpoints.sharedProbeTargets;
            overlapsResolvedSharedEndpoint = resolvedEndpoints.overlapsSharedDeployment;
        } catch {
            return this.initializationFailure('endpoint-resolution-failed');
        }
        if (overlapsResolvedSharedEndpoint) return this.initializationFailure('shared-address');

        // The TCP destination is pinned to the address that passed the
        // separation check. For TLS, preserve the original DNS name for SNI
        // while forcing platform certificate verification on every connection.
        const options = redisConnectionOptions(dedicatedUrl);

        const client = this.clientFactory(
            pinnedRedisUrl(dedicatedUrl, resolvedDedicatedAddress),
            options
        );
        this.client = client;
        client.on('error', () => {
            this.ready = false;
            if (!this.closing) this.log.warn('SECURITY_RATE_REDIS_CONNECTION_ERROR');
        });
        client.on('close', () => {
            this.ready = false;
            if (!this.closing) this.log.warn('SECURITY_RATE_REDIS_NOT_READY', { state: 'close' });
        });
        client.on('end', () => {
            this.ready = false;
            if (!this.closing) this.log.warn('SECURITY_RATE_REDIS_NOT_READY', { state: 'end' });
        });

        let failureReason = 'connection-failed';
        try {
            await this.withTimeout(client.connect());
            const pong = await this.withTimeout(client.ping());
            if (pong !== 'PONG' || client.status !== 'ready') {
                failureReason = 'not-ready';
                throw new RateLimitRedisInitializationError();
            }
            if (this.nodeEnv === 'production') {
                failureReason = 'deployment-proof-failed';
                if (sharedProbeTargets.length === 0) {
                    throw new RateLimitRedisInitializationError();
                }
                const dedicatedIdentity = await this.readDeploymentIdentity(client);
                const sharedIdentities = await Promise.all(
                    sharedProbeTargets.map((target) => this.probeDeployment(target))
                );
                if (sharedIdentities.some((identity) => deploymentsOverlap(dedicatedIdentity, identity))) {
                    throw new RateLimitRedisInitializationError();
                }
            }
            failureReason = 'configuration-proof-failed';
            const policy = maxmemoryPolicy(
                await this.withTimeout(client.config('GET', 'maxmemory-policy'))
            );
            if (policy !== 'noeviction') {
                if (this.nodeEnv === 'production') {
                    failureReason = 'evicting-policy';
                    throw new RateLimitRedisInitializationError();
                }
                this.log.warn('SECURITY_RATE_REDIS_EVICTION_POLICY_UNSAFE');
            }
            this.ready = true;
            this.log.info('Dedicated rate-limit Redis ready', { noEviction: policy === 'noeviction' });
            return true;
        } catch {
            return this.initializationFailure(failureReason);
        }
    }

    getClient(): ManagedRateLimitRedisClient | null {
        return this.ready && this.client?.status === 'ready' ? this.client : null;
    }

    async close(): Promise<void> {
        this.closing = true;
        this.ready = false;
        const client = this.client;
        this.client = null;
        if (!client) return;
        client.disconnect(false);
    }

    private async withTimeout<T>(operation: Promise<T>): Promise<T> {
        let timer: NodeJS.Timeout | undefined;
        const deadline = new Promise<never>((_resolve, reject) => {
            timer = setTimeout(
                () => reject(new RateLimitRedisInitializationError()),
                RATE_LIMIT_REDIS_TIMEOUT_MS
            );
            timer.unref();
        });
        try {
            return await Promise.race([operation, deadline]);
        } finally {
            if (timer) clearTimeout(timer);
        }
    }

    private async resolveAndCompareEndpoints(dedicatedUrl: string): Promise<{
        dedicatedAddress: string;
        overlapsSharedDeployment: boolean;
        sharedProbeTargets: RedisProbeTarget[];
    }> {
        const dedicated = redisEndpoint(dedicatedUrl);
        const sharedEndpoints = this.sharedRedisUrls.map(redisEndpoint);

        const resolutionCache = new Map<string, Promise<Set<string>>>();
        const resolve = (hostname: string): Promise<Set<string>> => {
            if (!resolutionCache.has(hostname)) {
                resolutionCache.set(hostname, this.withTimeout((async () => {
                    if (isIP(hostname) > 0) return new Set([normalizeResolvedAddress(hostname)]);
                    const addresses = await this.hostnameResolver(hostname);
                    if (addresses.length === 0) throw new RateLimitRedisInitializationError();
                    return new Set(addresses.map(normalizeResolvedAddress));
                })()));
            }
            return resolutionCache.get(hostname)!;
        };

        const [dedicatedAddresses, ...sharedAddresses] = await Promise.all([
            resolve(dedicated.hostname),
            ...sharedEndpoints.map((endpoint) => resolve(endpoint.hostname)),
        ]);
        const dedicatedAddress = dedicatedAddresses.values().next().value;
        if (!dedicatedAddress) throw new RateLimitRedisInitializationError();

        // An identical socket is already definitive overlap. A shared address
        // on another port can be either an independent Redis process or a proxy
        // to the same process, so it must proceed to the logical identity probe.
        const overlapsSharedDeployment = sharedEndpoints.some((shared, index) => (
            shared.port === dedicated.port
            && [...dedicatedAddresses].some((address) => sharedAddresses[index].has(address))
        ));
        const sharedProbeTargets = this.sharedRedisUrls.flatMap((url, index) => (
            [...sharedAddresses[index]].map((address) => ({ url, address }))
        ));
        return { dedicatedAddress, overlapsSharedDeployment, sharedProbeTargets };
    }

    private async readDeploymentIdentity(
        client: ManagedRateLimitRedisClient,
    ): Promise<RedisDeploymentIdentity> {
        const serverInfo = await this.withTimeout(client.info('server'));
        const clusterInfo = await this.withTimeout(client.info('cluster'));
        const replicationInfo = await this.withTimeout(client.info('replication'));
        return deploymentIdentity(serverInfo, clusterInfo, replicationInfo);
    }

    private async probeDeployment(target: RedisProbeTarget): Promise<RedisDeploymentIdentity> {
        const probe = this.probeClientFactory(
            pinnedRedisUrl(target.url, target.address),
            redisConnectionOptions(target.url)
        );
        // A transient probe must never create an EventEmitter error escape. The
        // startup gate reports only a fixed reason and never raw endpoint data.
        probe.on('error', () => undefined);
        try {
            await this.withTimeout(probe.connect());
            const pong = await this.withTimeout(probe.ping());
            if (pong !== 'PONG' || probe.status !== 'ready') {
                throw new RateLimitRedisInitializationError();
            }
            return await this.readDeploymentIdentity(probe);
        } finally {
            probe.disconnect(false);
        }
    }

    private initializationFailure(reason: string): false {
        this.ready = false;
        const client = this.client;
        this.client = null;
        if (client) client.disconnect(false);
        this.log.warn('SECURITY_RATE_REDIS_INITIALIZATION_FAILED', { reason });
        if (this.nodeEnv === 'production') throw new RateLimitRedisInitializationError();
        return false;
    }
}

let singletonManager: RateLimitRedisClientManager | null = null;

function getSingletonManager(): RateLimitRedisClientManager {
    if (!singletonManager) {
        // Resolve env lazily so config/index.ts has already loaded a local .env
        // before this security-critical connection captures its URL.
        singletonManager = new RateLimitRedisClientManager({
            nodeEnv: process.env.NODE_ENV || 'development',
            redisUrl: process.env.REDIS_RATE_LIMIT_URL || '',
            sharedRedisUrls: sharedRedisUrlsFromEnvironment(),
        });
    }
    return singletonManager;
}

export function initializeRateLimitRedisClient(): Promise<boolean> {
    return getSingletonManager().initialize();
}

export function getRateLimitRedisClient(): ManagedRateLimitRedisClient | null {
    return getSingletonManager().getClient();
}

export function isRateLimitRedisReady(): boolean {
    return getSingletonManager().getClient() !== null;
}

export function closeRateLimitRedisClient(): Promise<void> {
    if (!singletonManager) return Promise.resolve();
    return singletonManager.close();
}
