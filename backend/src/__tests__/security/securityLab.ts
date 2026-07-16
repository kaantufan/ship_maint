import { createHash, createPublicKey, randomBytes, randomUUID, verify as verifySignature } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { Server as NetServer } from 'node:net';
import { types as utilTypes } from 'node:util';

import { Prisma, type PrismaClient } from '@prisma/client';

export const SECURITY_LAB_ROLES = [
    'SUPER_ADMIN',
    'ADMIN',
    'MANAGER',
    'TECHNICIAN',
    'VIEWER',
    'REQUESTER',
] as const;

export const SECURITY_OBJECT_FAMILIES = [
    'work-orders',
    'assets-or-systems',
    'parts',
    'personnel',
    'documents',
    'comments',
    'measurements',
    'purchase-orders',
    'reports',
    'notifications',
    'embeddings',
] as const;

export type SecurityLabRole = (typeof SECURITY_LAB_ROLES)[number];
export type SecurityObjectFamily = (typeof SECURITY_OBJECT_FAMILIES)[number];
export type SecurityLabAdapterMode = 'disabled' | 'local';

const UUID_V4_PATTERN = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u;

export interface SecurityLabAdapter {
    readonly mode: SecurityLabAdapterMode;
}

export interface SecurityLabAdapters {
    readonly ai: SecurityLabAdapter;
    readonly mail: SecurityLabAdapter;
    readonly storage: SecurityLabAdapter;
}

export const DISABLED_SECURITY_LAB_ADAPTERS: SecurityLabAdapters = Object.freeze({
    ai: Object.freeze({ mode: 'disabled' }),
    mail: Object.freeze({ mode: 'disabled' }),
    storage: Object.freeze({ mode: 'disabled' }),
});

export interface SecurityLabOwnership {
    readonly companyIds: readonly [string, string];
    readonly ownershipNonce: string;
    readonly runId: string;
}

export interface SecurityLabRow {
    readonly companyId: string;
    readonly facilityId?: string;
    readonly id: string;
    readonly kind: 'company' | 'facility' | 'identity' | SecurityObjectFamily;
    readonly ownershipNonce: string;
    readonly payload: Readonly<Record<string, string>>;
    readonly runId: string;
}

export interface SecurityLabTransaction {
    countOwned(): Promise<number>;
    deleteOwned(): Promise<number>;
    insert(row: SecurityLabRow): Promise<void>;
}

export interface SecurityLabStore {
    assertDatabaseUrl?(databaseUrl: string): void;
    countOwned(ownership: SecurityLabOwnership): Promise<number>;
    transaction<T>(
        ownership: SecurityLabOwnership,
        operation: (transaction: SecurityLabTransaction) => Promise<T>,
    ): Promise<T>;
}

export interface SecurityLabStoreEvent {
    readonly operation: 'countOwned' | 'deleteOwned' | 'transaction';
    readonly ownership: SecurityLabOwnership;
    readonly transactionId: string;
}

export interface InMemorySecurityLabStoreOptions {
    readonly failAfterInserts?: number;
}

function cloneOwnership(ownership: SecurityLabOwnership): SecurityLabOwnership {
    return Object.freeze({
        companyIds: Object.freeze([...ownership.companyIds]) as unknown as readonly [string, string],
        ownershipNonce: ownership.ownershipNonce,
        runId: ownership.runId,
    });
}

function assertExactOwnership(ownership: SecurityLabOwnership): void {
    const keys = Object.keys(ownership).sort();
    if (keys.join(',') !== 'companyIds,ownershipNonce,runId') {
        throw new Error('Security lab ownership selector refused: exact ownership fields are required.');
    }
    if (!/^security-[a-f0-9]{24}$/.test(ownership.runId)) {
        throw new Error('Security lab ownership selector refused: invalid run marker.');
    }
    if (!/^[a-f0-9]{64}$/.test(ownership.ownershipNonce)) {
        throw new Error('Security lab ownership selector refused: invalid ownership nonce.');
    }
    if (
        !Array.isArray(ownership.companyIds) ||
        ownership.companyIds.length !== 2 ||
        ownership.companyIds[0] === ownership.companyIds[1] ||
        ownership.companyIds.some((companyId) => !UUID_V4_PATTERN.test(companyId))
    ) {
        throw new Error('Security lab ownership selector refused: exactly two distinct UUID company IDs are required.');
    }
}

function rowMatchesOwnership(row: SecurityLabRow, ownership: SecurityLabOwnership): boolean {
    return (
        row.runId === ownership.runId &&
        row.ownershipNonce === ownership.ownershipNonce &&
        ownership.companyIds.includes(row.companyId)
    );
}

/**
 * Transactional fake used by the lab's unit tests. Real database adapters must
 * implement the same exact-ownership transaction seam.
 */
export class InMemorySecurityLabStore implements SecurityLabStore {
    private readonly events: SecurityLabStoreEvent[] = [];
    private readonly failAfterInserts?: number;
    private rows = new Map<string, SecurityLabRow>();
    private transactionQueue: Promise<void> = Promise.resolve();

    constructor(options: InMemorySecurityLabStoreOptions = {}) {
        this.failAfterInserts = options.failAfterInserts;
    }

    async transaction<T>(
        ownership: SecurityLabOwnership,
        operation: (transaction: SecurityLabTransaction) => Promise<T>,
    ): Promise<T> {
        return this.runExclusive(async () => {
            assertExactOwnership(ownership);
            const exactOwnership = cloneOwnership(ownership);
            const transactionId = randomUUID();
            const workingRows = new Map(this.rows);
            const pendingEvents: SecurityLabStoreEvent[] = [
                Object.freeze({ operation: 'transaction', ownership: exactOwnership, transactionId }),
            ];
            let successfulInserts = 0;

            const transaction: SecurityLabTransaction = {
                countOwned: async () => {
                    pendingEvents.push(
                        Object.freeze({ operation: 'countOwned', ownership: exactOwnership, transactionId }),
                    );
                    return [...workingRows.values()].filter((row) => rowMatchesOwnership(row, exactOwnership)).length;
                },
                deleteOwned: async () => {
                    pendingEvents.push(
                        Object.freeze({ operation: 'deleteOwned', ownership: exactOwnership, transactionId }),
                    );
                    let deletedRows = 0;
                    for (const [id, row] of workingRows) {
                        if (rowMatchesOwnership(row, exactOwnership)) {
                            workingRows.delete(id);
                            deletedRows += 1;
                        }
                    }
                    return deletedRows;
                },
                insert: async (row) => {
                    if (!rowMatchesOwnership(row, exactOwnership)) {
                        throw new Error('Security lab row refused: ownership markers do not match the transaction.');
                    }
                    if (this.failAfterInserts !== undefined && successfulInserts >= this.failAfterInserts) {
                        throw new Error('Injected security lab store failure.');
                    }
                    if (workingRows.has(row.id)) {
                        throw new Error('Security lab row refused: duplicate fixture identifier.');
                    }
                    workingRows.set(row.id, Object.freeze({ ...row, payload: Object.freeze({ ...row.payload }) }));
                    successfulInserts += 1;
                },
            };

            const result = await operation(transaction);
            this.rows = workingRows;
            this.events.push(...pendingEvents);
            return result;
        });
    }

    async countOwned(ownership: SecurityLabOwnership): Promise<number> {
        return this.runExclusive(async () => {
            assertExactOwnership(ownership);
            const exactOwnership = cloneOwnership(ownership);
            this.events.push(
                Object.freeze({ operation: 'countOwned', ownership: exactOwnership, transactionId: randomUUID() }),
            );
            return [...this.rows.values()].filter((row) => rowMatchesOwnership(row, exactOwnership)).length;
        });
    }

    countAll(): number {
        return this.rows.size;
    }

    snapshot(): readonly SecurityLabRow[] {
        return Object.freeze([...this.rows.values()]);
    }

    auditTrail(): readonly SecurityLabStoreEvent[] {
        return Object.freeze(
            this.events.map((event) =>
                Object.freeze({
                    operation: event.operation,
                    ownership: cloneOwnership(event.ownership),
                    transactionId: event.transactionId,
                }),
            ),
        );
    }

    private async runExclusive<T>(operation: () => Promise<T>): Promise<T> {
        const previous = this.transactionQueue;
        let release!: () => void;
        this.transactionQueue = new Promise<void>((resolve) => {
            release = resolve;
        });
        await previous;
        try {
            return await operation();
        } finally {
            release();
        }
    }
}

function refuseDatabase(): never {
    throw new Error('Security database refused: use an explicit disposable test or security database.');
}

function normalizeHostname(hostname: string): string {
    return hostname.toLowerCase().replace(/^\[|\]$/g, '');
}

function hasDelimitedToken(value: string, tokens: readonly string[]): boolean {
    return value
        .toLowerCase()
        .split(/[._-]+/u)
        .some((part) => tokens.includes(part));
}

export function assertSafeSecurityDatabase(rawDatabaseUrl: string): URL {
    let databaseUrl: URL;
    try {
        databaseUrl = new URL(rawDatabaseUrl);
    } catch {
        return refuseDatabase();
    }

    if (!['postgres:', 'postgresql:'].includes(databaseUrl.protocol)) {
        return refuseDatabase();
    }

    const hostname = normalizeHostname(databaseUrl.hostname);
    let databaseName: string;
    try {
        databaseName = decodeURIComponent(databaseUrl.pathname.replace(/^\//u, ''));
    } catch {
        return refuseDatabase();
    }

    const disposableDatabase = hasDelimitedToken(databaseName, ['security', 'test', 'testing']);
    const productionLookingDatabase = hasDelimitedToken(databaseName, ['customer', 'live', 'prod', 'production']);
    const productionLookingHost = hasDelimitedToken(hostname, ['customer', 'live', 'prod', 'production']);
    const allowedQueryParameters = new Set(['connection_limit', 'pool_timeout', 'schema', 'sslmode']);
    const hasUnsafeConnectionOverride =
        Boolean(databaseUrl.hash) || [...databaseUrl.searchParams.keys()].some((key) => !allowedQueryParameters.has(key));
    const allowedHost =
        ['127.0.0.1', '::1', 'db', 'localhost', 'postgres'].includes(hostname) ||
        (!hostname.includes('.') && hasDelimitedToken(hostname, ['security', 'staging', 'test', 'testing']));

    if (
        !databaseName ||
        databaseName.includes('/') ||
        !disposableDatabase ||
        productionLookingDatabase ||
        productionLookingHost ||
        hasUnsafeConnectionOverride ||
        !allowedHost
    ) {
        return refuseDatabase();
    }

    return databaseUrl;
}

function securityDatabaseFingerprint(rawDatabaseUrl: string): string {
    const databaseUrl = assertSafeSecurityDatabase(rawDatabaseUrl);
    databaseUrl.protocol = 'postgresql:';
    if (!databaseUrl.port) databaseUrl.port = '5432';
    databaseUrl.searchParams.sort();
    return createHash('sha256').update(databaseUrl.toString()).digest('hex');
}

interface SecurityDatabaseConnectionExpectation {
    readonly databaseName: string;
    readonly hostname: string;
    readonly port: number;
    readonly schemaName: string;
}

interface SecurityDatabaseConnectionIdentity {
    readonly databaseName: string;
    readonly schemaName: string | null;
    readonly serverAddress: string | null;
    readonly serverPort: number | bigint | null;
}

function securityDatabaseConnectionExpectation(rawDatabaseUrl: string): SecurityDatabaseConnectionExpectation {
    const databaseUrl = assertSafeSecurityDatabase(rawDatabaseUrl);
    const databaseName = decodeURIComponent(databaseUrl.pathname.replace(/^\//u, ''));
    const port = Number(databaseUrl.port || '5432');
    if (!Number.isSafeInteger(port) || port < 1 || port > 65_535) return refuseDatabase();
    return Object.freeze({
        databaseName,
        hostname: normalizeHostname(databaseUrl.hostname),
        port,
        schemaName: databaseUrl.searchParams.get('schema') || 'public',
    });
}

function normalizeServerAddress(address: string): string {
    const normalized = address.toLowerCase().split('/', 1)[0];
    return normalized.startsWith('::ffff:') ? normalized.slice('::ffff:'.length) : normalized;
}

async function resolveExpectedServerAddresses(hostname: string): Promise<ReadonlySet<string>> {
    if (hostname === 'localhost') return new Set(['127.0.0.1', '::1']);
    if (hostname === '127.0.0.1' || hostname === '::1') return new Set([hostname]);
    const addresses = await lookup(hostname, { all: true, verbatim: true });
    if (addresses.length === 0) throw new Error('Security lab database host resolution refused.');
    return new Set(addresses.map(({ address }) => normalizeServerAddress(address)));
}

function refuseTarget(): never {
    throw new Error('Security target refused: use an assigned loopback listener or verified security staging.');
}

export function assertSafeSecurityTarget(rawTarget: string): URL {
    let target: URL;
    try {
        target = new URL(rawTarget);
    } catch {
        return refuseTarget();
    }

    const hostname = normalizeHostname(target.hostname);
    const hasCredentials = Boolean(target.username || target.password);
    const hasUnexpectedPath = target.pathname !== '/' || Boolean(target.search || target.hash);
    if (!['http:', 'https:'].includes(target.protocol) || hasCredentials || hasUnexpectedPath) {
        return refuseTarget();
    }

    if (hostname === 'security-staging.neryth.com') {
        if (target.protocol !== 'https:' || (target.port && target.port !== '443')) {
            return refuseTarget();
        }
        return target;
    }

    const loopback = ['127.0.0.1', '::1', 'localhost'].includes(hostname);
    if (!loopback || target.protocol !== 'http:' || !target.port) {
        return refuseTarget();
    }

    return target;
}

export interface SecurityExecutionChallenge {
    readonly ownershipNonce: string;
    readonly runId: string;
    readonly target: string;
}

export interface SecurityLocalListenerPreflight extends SecurityExecutionChallenge {
    readonly host: string;
    readonly kind: 'local-listener';
    readonly listenerProof: object;
    readonly owned: true;
    readonly port: number;
    readonly processId: number;
}

export const SECURITY_STAGING_EVIDENCE_KINDS = [
    'dns-tls-deployment',
    'build-owner',
    'integration-isolation',
    'synthetic-data',
    'allowlist-telemetry-kill-switch-cleanup',
] as const;

export interface SecurityStagingEvidenceRecord {
    readonly kind: (typeof SECURITY_STAGING_EVIDENCE_KINDS)[number];
    readonly recordId: string;
}

export type SecurityStagingEvidence = readonly [
    SecurityStagingEvidenceRecord,
    SecurityStagingEvidenceRecord,
    SecurityStagingEvidenceRecord,
    SecurityStagingEvidenceRecord,
    SecurityStagingEvidenceRecord,
];

export interface SecurityStagingPreflight extends SecurityExecutionChallenge {
    readonly attestationId: string;
    readonly evidence: SecurityStagingEvidence;
    readonly expiresAt: number;
    readonly issuedAt: number;
    readonly issuerId: string;
    readonly kind: 'security-staging';
    readonly signature: string;
}

export type SecurityStagingUnsignedAttestation = Omit<SecurityStagingPreflight, 'signature'>;

export type SecurityExecutionPreflight = SecurityLocalListenerPreflight | SecurityStagingPreflight;
export type SecurityPreflightProvider = (challenge: SecurityExecutionChallenge) => SecurityExecutionPreflight;

export interface SecurityFixtureExecutionGuard {
    assertReadyForWrite(): void;
}

interface SecurityLocalListenerProofRecord extends SecurityExecutionChallenge {
    readonly host: string;
    readonly port: number;
    readonly processId: number;
    readonly server: NetServer;
    state: 'ISSUED' | 'VERIFIED';
}

const localListenerProofRegistry = new WeakMap<object, SecurityLocalListenerProofRecord>();
const SECURITY_STAGING_ATTESTATION_VERSION = 'neryth-security-staging-v1';
const SECURITY_STAGING_ATTESTATION_MAX_LIFETIME_MS = 5 * 60 * 1_000;
const SECURITY_STAGING_ATTESTATION_CLOCK_SKEW_MS = 5_000;
type SecurityStagingAttestationConsumer = 'fixture' | 'k6' | 'playwright';

interface SecurityStagingAttestationConsumption {
    readonly consumers: Set<SecurityStagingAttestationConsumer>;
    readonly expiresAt: number;
}

const stagingAttestationConsumption = new Map<string, SecurityStagingAttestationConsumption>();

export interface SecurityFixtureExecutionInput {
    readonly databaseUrl: string;
    readonly ownership: Pick<SecurityLabOwnership, 'ownershipNonce' | 'runId'>;
    readonly preflight: SecurityExecutionPreflight;
    readonly target: string;
}

function isExactFrozenDataRecord(value: unknown, expectedKeys: readonly string[]): value is Record<string, unknown> {
    try {
        if (
            !value ||
            typeof value !== 'object' ||
            Array.isArray(value) ||
            utilTypes.isProxy(value) ||
            Object.getPrototypeOf(value) !== Object.prototype ||
            !Object.isFrozen(value)
        ) return false;
        const ownKeys = Reflect.ownKeys(value);
        if (ownKeys.some((key) => typeof key !== 'string')) return false;
        if ([...ownKeys].sort().join(',') !== [...expectedKeys].sort().join(',')) return false;
        const descriptors = Object.getOwnPropertyDescriptors(value);
        return expectedKeys.every((key) => {
            const descriptor = descriptors[key];
            return Boolean(descriptor && 'value' in descriptor && !descriptor.get && !descriptor.set);
        });
    } catch {
        return false;
    }
}

function isExactStagingEvidence(value: unknown): value is SecurityStagingEvidence {
    try {
        if (!Array.isArray(value) || utilTypes.isProxy(value) || !Object.isFrozen(value) || value.length !== 5) {
            return false;
        }
        if (Reflect.ownKeys(value).join(',') !== '0,1,2,3,4,length') return false;
        const recordIds = new Set<string>();
        const exactRecords = SECURITY_STAGING_EVIDENCE_KINDS.every((kind, index) => {
            const record = value[index];
            const exact = isExactFrozenDataRecord(record, ['kind', 'recordId']) &&
                record.kind === kind &&
                typeof record.recordId === 'string' &&
                /^security-evidence-[a-f0-9]{32}$/u.test(record.recordId);
            if (exact) recordIds.add(record.recordId as string);
            return exact;
        });
        return exactRecords && recordIds.size === SECURITY_STAGING_EVIDENCE_KINDS.length;
    } catch {
        return false;
    }
}

export function securityStagingAttestationSigningPayload(
    attestation: SecurityStagingUnsignedAttestation,
): string {
    return JSON.stringify([
        SECURITY_STAGING_ATTESTATION_VERSION,
        attestation.attestationId,
        attestation.issuerId,
        attestation.issuedAt,
        attestation.expiresAt,
        attestation.kind,
        attestation.runId,
        attestation.ownershipNonce,
        attestation.target,
        attestation.evidence.map((record) => [record.kind, record.recordId]),
    ]);
}

function refuseStagingPreflight(): never {
    throw new Error('Security staging preflight refused: independent signed verification is required.');
}

function consumeVerifiedStagingAttestation(
    expectedTarget: URL,
    expectedOwnership: Pick<SecurityLabOwnership, 'ownershipNonce' | 'runId'>,
    preflight: SecurityStagingPreflight,
    consumer: SecurityStagingAttestationConsumer,
): void {
    try {
        const exactKeys = [
            'attestationId',
            'evidence',
            'expiresAt',
            'issuedAt',
            'issuerId',
            'kind',
            'ownershipNonce',
            'runId',
            'signature',
            'target',
        ];
        const now = Date.now();
        if (
            !isExactFrozenDataRecord(preflight, exactKeys) ||
            preflight.kind !== 'security-staging' ||
            preflight.runId !== expectedOwnership.runId ||
            preflight.ownershipNonce !== expectedOwnership.ownershipNonce ||
            preflight.target !== expectedTarget.origin ||
            !/^security-attestation-[a-f0-9]{32}$/u.test(preflight.attestationId) ||
            !/^security-issuer-[a-z0-9](?:[a-z0-9-]{1,62}[a-z0-9])?$/u.test(preflight.issuerId) ||
            !/^security-[a-f0-9]{24}$/u.test(preflight.runId) ||
            !/^[a-f0-9]{64}$/u.test(preflight.ownershipNonce) ||
            !/^[A-Za-z0-9_-]{86}$/u.test(preflight.signature) ||
            !Number.isSafeInteger(preflight.issuedAt) ||
            !Number.isSafeInteger(preflight.expiresAt) ||
            preflight.issuedAt > now + SECURITY_STAGING_ATTESTATION_CLOCK_SKEW_MS ||
            preflight.issuedAt < now - SECURITY_STAGING_ATTESTATION_MAX_LIFETIME_MS ||
            preflight.expiresAt <= now ||
            preflight.expiresAt <= preflight.issuedAt ||
            preflight.expiresAt - preflight.issuedAt > SECURITY_STAGING_ATTESTATION_MAX_LIFETIME_MS ||
            !isExactStagingEvidence(preflight.evidence)
        ) {
            return refuseStagingPreflight();
        }

        const trustedIssuerId = process.env.SECURITY_STAGING_ATTESTATION_ISSUER?.trim();
        const trustedPublicKey = process.env.SECURITY_STAGING_ATTESTATION_PUBLIC_KEY?.trim();
        if (
            !trustedIssuerId ||
            trustedIssuerId !== preflight.issuerId ||
            !trustedPublicKey ||
            !/^[A-Za-z0-9_-]{40,256}$/u.test(trustedPublicKey)
        ) {
            return refuseStagingPreflight();
        }

        const publicKey = createPublicKey({
            format: 'der',
            key: Buffer.from(trustedPublicKey, 'base64url'),
            type: 'spki',
        });
        if (publicKey.asymmetricKeyType !== 'ed25519') return refuseStagingPreflight();
        const signingPayload = securityStagingAttestationSigningPayload(preflight);
        if (!verifySignature(
            null,
            Buffer.from(signingPayload, 'utf8'),
            publicKey,
            Buffer.from(preflight.signature, 'base64url'),
        )) {
            return refuseStagingPreflight();
        }

        for (const [key, record] of stagingAttestationConsumption) {
            if (record.expiresAt <= now) stagingAttestationConsumption.delete(key);
        }
        const replayKey = createHash('sha256')
            .update(preflight.issuerId)
            .update('\0')
            .update(preflight.attestationId)
            .digest('hex');
        const consumption = stagingAttestationConsumption.get(replayKey) ?? {
            consumers: new Set<SecurityStagingAttestationConsumer>(),
            expiresAt: preflight.expiresAt,
        };
        if (consumption.consumers.has(consumer)) return refuseStagingPreflight();
        consumption.consumers.add(consumer);
        stagingAttestationConsumption.set(replayKey, consumption);
    } catch {
        return refuseStagingPreflight();
    }
}

export function authorizeSecurityStagingPlaywrightTarget(
    rawTarget: string,
    preflight: SecurityStagingPreflight,
): string {
    const target = assertSafeSecurityTarget(rawTarget);
    if (normalizeHostname(target.hostname) !== 'security-staging.neryth.com') return refuseStagingPreflight();
    let ownership: Pick<SecurityLabOwnership, 'ownershipNonce' | 'runId'>;
    try {
        ownership = { ownershipNonce: preflight.ownershipNonce, runId: preflight.runId };
    } catch {
        return refuseStagingPreflight();
    }
    consumeVerifiedStagingAttestation(target, ownership, preflight, 'playwright');
    return target.origin;
}

export function authorizeSecurityStagingK6Target(
    rawTarget: string,
    preflight: SecurityStagingPreflight,
): string {
    const target = assertSafeSecurityTarget(rawTarget);
    if (normalizeHostname(target.hostname) !== 'security-staging.neryth.com') return refuseStagingPreflight();
    let ownership: Pick<SecurityLabOwnership, 'ownershipNonce' | 'runId'>;
    try {
        ownership = { ownershipNonce: preflight.ownershipNonce, runId: preflight.runId };
    } catch {
        return refuseStagingPreflight();
    }
    consumeVerifiedStagingAttestation(target, ownership, preflight, 'k6');
    return target.origin;
}

interface LiveSecurityLocalListener {
    readonly host: string;
    readonly port: number;
}

function liveSecurityLocalListener(server: NetServer): LiveSecurityLocalListener | null {
    try {
        if (utilTypes.isProxy(server) || !(server instanceof NetServer) || !server.listening) return null;
        const address = NetServer.prototype.address.call(server);
        if (!address || typeof address === 'string') return null;
        const host = normalizeHostname(address.address);
        if (!['127.0.0.1', '::1'].includes(host) || !Number.isSafeInteger(address.port) || address.port < 1) {
            return null;
        }
        return Object.freeze({ host, port: address.port });
    } catch {
        return null;
    }
}

function localTargetMatchesListener(target: URL, listener: LiveSecurityLocalListener): boolean {
    const targetHost = normalizeHostname(target.hostname);
    const hostMatches = targetHost === 'localhost'
        ? ['127.0.0.1', '::1'].includes(listener.host)
        : targetHost === listener.host;
    return hostMatches && Number(target.port) === listener.port;
}

function refuseLocalListenerProof(): never {
    throw new Error('Security local listener preflight refused: live run-owned proof is required.');
}

export function createSecurityLocalListenerPreflight(server: NetServer): SecurityPreflightProvider {
    if (!liveSecurityLocalListener(server)) return refuseLocalListenerProof();
    let issued = false;
    return (challenge): SecurityLocalListenerPreflight => {
        if (issued) return refuseLocalListenerProof();
        issued = true;
        const target = assertSafeSecurityTarget(challenge.target);
        const listener = liveSecurityLocalListener(server);
        if (
            !listener ||
            normalizeHostname(target.hostname) === 'security-staging.neryth.com' ||
            !localTargetMatchesListener(target, listener)
        ) {
            return refuseLocalListenerProof();
        }
        const listenerProof = Object.freeze({});
        localListenerProofRegistry.set(listenerProof, {
            host: listener.host,
            ownershipNonce: challenge.ownershipNonce,
            port: listener.port,
            processId: process.pid,
            runId: challenge.runId,
            server,
            state: 'ISSUED',
            target: target.origin,
        });
        return Object.freeze({
            host: listener.host,
            kind: 'local-listener',
            listenerProof,
            owned: true,
            ownershipNonce: challenge.ownershipNonce,
            port: listener.port,
            processId: process.pid,
            runId: challenge.runId,
            target: target.origin,
        });
    };
}

export function assertSafeSecurityFixtureExecution(input: SecurityFixtureExecutionInput): SecurityFixtureExecutionGuard {
    assertSafeSecurityDatabase(input.databaseUrl);
    const target = assertSafeSecurityTarget(input.target);
    const expectedBaseKeys = ['kind', 'ownershipNonce', 'runId', 'target'];

    if (normalizeHostname(target.hostname) === 'security-staging.neryth.com') {
        const preflight = input.preflight;
        consumeVerifiedStagingAttestation(
            target,
            input.ownership,
            preflight as SecurityStagingPreflight,
            'fixture',
        );
        return Object.freeze({ assertReadyForWrite: () => undefined });
    }

    const preflight = input.preflight;
    if (
        !isExactFrozenDataRecord(preflight, [
            ...expectedBaseKeys,
            'host',
            'listenerProof',
            'owned',
            'port',
            'processId',
        ]) ||
        preflight.kind !== 'local-listener' ||
        preflight.runId !== input.ownership.runId ||
        preflight.ownershipNonce !== input.ownership.ownershipNonce ||
        preflight.target !== target.origin ||
        preflight.port !== Number(target.port) ||
        preflight.processId !== process.pid ||
        preflight.owned !== true ||
        !preflight.listenerProof ||
        typeof preflight.listenerProof !== 'object' ||
        utilTypes.isProxy(preflight.listenerProof) ||
        !Object.isFrozen(preflight.listenerProof) ||
        !localTargetMatchesListener(target, { host: preflight.host, port: preflight.port })
    ) {
        return refuseLocalListenerProof();
    }

    const proof = preflight.listenerProof;
    const proofRecord = localListenerProofRegistry.get(proof);
    const listener = proofRecord ? liveSecurityLocalListener(proofRecord.server) : null;
    if (
        !proofRecord ||
        proofRecord.state !== 'ISSUED' ||
        proofRecord.runId !== input.ownership.runId ||
        proofRecord.ownershipNonce !== input.ownership.ownershipNonce ||
        proofRecord.target !== target.origin ||
        proofRecord.host !== preflight.host ||
        proofRecord.port !== preflight.port ||
        proofRecord.processId !== process.pid ||
        !listener ||
        !localTargetMatchesListener(target, listener)
    ) {
        return refuseLocalListenerProof();
    }
    proofRecord.state = 'VERIFIED';

    return Object.freeze({
        assertReadyForWrite: (): void => {
            const activeRecord = localListenerProofRegistry.get(proof);
            const activeListener = activeRecord ? liveSecurityLocalListener(activeRecord.server) : null;
            if (
                activeRecord !== proofRecord ||
                proofRecord.state !== 'VERIFIED' ||
                !activeListener ||
                !localTargetMatchesListener(target, activeListener)
            ) {
                localListenerProofRegistry.delete(proof);
                return refuseLocalListenerProof();
            }
            localListenerProofRegistry.delete(proof);
        },
    });
}

function snapshotSafeAdapters(adapters: SecurityLabAdapters): Readonly<Record<'ai' | 'mail' | 'storage', SecurityLabAdapterMode>> {
    if (!isExactFrozenDataRecord(adapters, ['ai', 'mail', 'storage'])) {
        throw new Error('Security lab adapter configuration refused: exact plain adapters are required.');
    }
    const snapshot = {} as Record<'ai' | 'mail' | 'storage', SecurityLabAdapterMode>;
    for (const name of ['ai', 'mail', 'storage'] as const) {
        const adapter = adapters[name];
        if (
            !isExactFrozenDataRecord(adapter, ['mode']) ||
            !['disabled', 'local'].includes(adapter.mode)
        ) {
            throw new Error('Security lab adapter configuration refused: exact plain mode adapters are required.');
        }
        snapshot[name] = adapter.mode;
    }
    return Object.freeze(snapshot);
}

export interface SecurityCompany {
    readonly id: string;
    readonly marker: string;
    readonly name: string;
}

export interface SecurityFacility {
    readonly companyId: string;
    readonly id: string;
    readonly marker: string;
    readonly name: string;
}

export interface SecurityIdentity {
    readonly companyId: string;
    readonly email: string;
    readonly facilityIds: readonly string[];
    readonly id: string;
    readonly role: SecurityLabRole;
}

export interface SecurityFixtureObject {
    readonly companyId: string;
    readonly facilityId: string;
    readonly family: SecurityObjectFamily;
    readonly id: string;
    readonly marker: string;
}

export type SecurityRoleMap = Readonly<Record<SecurityLabRole, SecurityIdentity>>;
export type SecurityObjectMap = Readonly<Record<SecurityObjectFamily, SecurityFixtureObject>>;
export type SecurityForeignIdMap = Readonly<Record<SecurityObjectFamily, string>>;

export interface SecurityTokenMaterial {
    readonly accessToken: string;
    readonly csrfToken: string;
    readonly refreshToken: string;
}

export interface SecurityPreparedIdentity {
    readonly password: string;
    readonly passwordHash: string;
}

export interface SecurityLabAuthAdapter {
    assertDatabaseUrl?(databaseUrl: string): void;
    issue(identity: SecurityIdentity, prepared: SecurityPreparedIdentity): Promise<SecurityTokenMaterial>;
    prepareIdentity(identity: SecurityIdentity): Promise<SecurityPreparedIdentity>;
    revoke?(identity: SecurityIdentity, tokens: SecurityTokenMaterial): Promise<void>;
}

export interface SecurityRequestContext {
    readonly identityId: string;
    readonly role: SecurityLabRole;
    toJSON(): Readonly<Record<string, string>>;
    withCredentials<T>(operation: (credentials: Readonly<{ email: string; password: string }>) => T): T;
    withHeaders<T>(
        operation: (headers: Readonly<Record<'authorization' | 'cookie' | 'x-csrf-token', string>>) => T,
    ): T;
}

export interface SecurityLabTeardownResult {
    readonly deletedRows: number;
    readonly remainingRows: number;
}

export interface SecurityLabSanitizedReport {
    readonly adapters: Readonly<Record<'ai' | 'mail' | 'storage', SecurityLabAdapterMode>>;
    readonly companies: 2;
    readonly facilities: 4;
    readonly objectFamilies: number;
    readonly roles: 12;
    readonly runId: string;
}

export interface SecurityLabFixture {
    readonly companies: Readonly<{
        companyA: SecurityCompany;
        companyB: SecurityCompany;
    }>;
    readonly facilities: Readonly<{
        facilityA1: SecurityFacility;
        facilityA2: SecurityFacility;
        facilityB1: SecurityFacility;
        facilityB2: SecurityFacility;
    }>;
    readonly foreignIds: Readonly<{
        companyA: SecurityForeignIdMap;
        companyB: SecurityForeignIdMap;
        facilityA1: SecurityForeignIdMap;
        facilityA2: SecurityForeignIdMap;
        facilityB1: SecurityForeignIdMap;
        facilityB2: SecurityForeignIdMap;
    }>;
    readonly objects: Readonly<{
        companyA: Readonly<{ facilityA1: SecurityObjectMap; facilityA2: SecurityObjectMap }>;
        companyB: Readonly<{ facilityB1: SecurityObjectMap; facilityB2: SecurityObjectMap }>;
    }>;
    readonly ownershipNonce: string;
    readonly roles: Readonly<{ companyA: SecurityRoleMap; companyB: SecurityRoleMap }>;
    readonly runId: string;
    requestContext(identityId: string): SecurityRequestContext;
    teardown(): Promise<SecurityLabTeardownResult>;
    toJSON(): SecurityLabSanitizedReport;
    toSanitizedReport(): SecurityLabSanitizedReport;
}

export interface CreateSecurityLabOptions {
    readonly adapters: SecurityLabAdapters;
    readonly authAdapter?: SecurityLabAuthAdapter;
    readonly databaseUrl: string;
    readonly preflight?: SecurityPreflightProvider;
    readonly stagingPreflight?: SecurityStagingPreflight;
    readonly store: SecurityLabStore;
    readonly tokenFactory?: (identity: SecurityIdentity) => SecurityTokenMaterial;
    readonly target: string;
}

const inspectSymbol = Symbol.for('nodejs.util.inspect.custom');

function randomHex(bytes: number): string {
    return randomBytes(bytes).toString('hex');
}

function makeRunId(): string {
    return `security-${randomHex(12)}`;
}

class InMemorySecurityAuthAdapter implements SecurityLabAuthAdapter {
    constructor(private readonly tokenFactory: (identity: SecurityIdentity) => SecurityTokenMaterial) {}

    async prepareIdentity(): Promise<SecurityPreparedIdentity> {
        const password = `Security!${randomHex(24)}`;
        return Object.freeze({ password, passwordHash: `in-memory-only:${randomHex(32)}` });
    }

    async issue(identity: SecurityIdentity, _prepared: SecurityPreparedIdentity): Promise<SecurityTokenMaterial> {
        return this.tokenFactory(identity);
    }
}

export class NerythApplicationSecurityAuthAdapter implements SecurityLabAuthAdapter {
    private readonly databaseFingerprint: string;

    constructor(databaseUrl: string) {
        this.databaseFingerprint = securityDatabaseFingerprint(databaseUrl);
    }

    assertDatabaseUrl(databaseUrl: string): void {
        if (securityDatabaseFingerprint(databaseUrl) !== this.databaseFingerprint) {
            throw new Error('Security lab application auth database refused.');
        }
    }

    async prepareIdentity(): Promise<SecurityPreparedIdentity> {
        const password = `Security!${randomHex(24)}`;
        try {
            const bcrypt = (await import('bcryptjs')).default;
            return Object.freeze({ password, passwordHash: await bcrypt.hash(password, 10) });
        } catch {
            throw new Error('Security lab credential preparation failed.');
        }
    }

    async issue(identity: SecurityIdentity, _prepared: SecurityPreparedIdentity): Promise<SecurityTokenMaterial> {
        try {
            const configuredDatabaseUrl = process.env.DATABASE_URL;
            if (
                !configuredDatabaseUrl ||
                securityDatabaseFingerprint(configuredDatabaseUrl) !== this.databaseFingerprint
            ) {
                throw new Error('database mismatch');
            }
            const { authService } = await import('../../services/authService');
            const { config } = await import('../../config');
            if (
                securityDatabaseFingerprint(config.databaseUrl) !== this.databaseFingerprint ||
                securityDatabaseFingerprint(process.env.DATABASE_URL ?? '') !== this.databaseFingerprint
            ) {
                throw new Error('database changed during auth initialization');
            }
            const tokens = await authService.generateTokenPair(
                identity.id,
                identity.email,
                identity.role,
                identity.companyId,
                { ip: '127.0.0.1', headers: { 'user-agent': 'neryth-security-lab' } },
            );
            return Object.freeze({
                accessToken: tokens.accessToken,
                csrfToken: randomHex(32),
                refreshToken: tokens.refreshToken,
            });
        } catch {
            throw new Error('Security lab application credential issuance failed.');
        }
    }

    async revoke(identity: SecurityIdentity, tokens: SecurityTokenMaterial): Promise<void> {
        try {
            const [{ authService }, { invalidateUserCache }] = await Promise.all([
                import('../../services/authService'),
                import('../../middleware/auth'),
            ]);
            authService.revokeAccessToken(tokens.accessToken);
            invalidateUserCache(identity.id);
        } catch {
            throw new Error('Security lab application credential revocation failed.');
        }
    }
}

function makeCompany(runId: string, key: 'a' | 'b'): SecurityCompany {
    return Object.freeze({
        id: randomUUID(),
        marker: `${runId}:company-${key}`,
        name: `Security Lab Company ${key.toUpperCase()} ${runId}`,
    });
}

function makeFacility(
    runId: string,
    company: SecurityCompany,
    tenantKey: 'a' | 'b',
    facilityNumber: 1 | 2,
): SecurityFacility {
    return Object.freeze({
        companyId: company.id,
        id: randomUUID(),
        marker: `${runId}:facility-${tenantKey}${facilityNumber}`,
        name: `Security Lab Facility ${tenantKey.toUpperCase()}${facilityNumber} ${runId}`,
    });
}

function makeRoleMap(
    runId: string,
    company: SecurityCompany,
    facilities: readonly [SecurityFacility, SecurityFacility],
    tenantKey: 'a' | 'b',
): SecurityRoleMap {
    const identities = {} as Record<SecurityLabRole, SecurityIdentity>;
    for (const role of SECURITY_LAB_ROLES) {
        const roleSlug = role.toLowerCase().replace(/_/gu, '-');
        const companyWide = ['SUPER_ADMIN', 'ADMIN', 'MANAGER'].includes(role);
        identities[role] = Object.freeze({
            companyId: company.id,
            email: `${tenantKey}.${roleSlug}.${runId}@example.invalid`,
            facilityIds: Object.freeze(companyWide ? [facilities[0].id, facilities[1].id] : [facilities[0].id]),
            id: randomUUID(),
            role,
        });
    }
    return Object.freeze(identities);
}

function makeObjectMap(
    runId: string,
    company: SecurityCompany,
    facility: SecurityFacility,
): SecurityObjectMap {
    const objects = {} as Record<SecurityObjectFamily, SecurityFixtureObject>;
    for (const family of SECURITY_OBJECT_FAMILIES) {
        objects[family] = Object.freeze({
            companyId: company.id,
            facilityId: facility.id,
            family,
            id: randomUUID(),
            marker: `${runId}:${facility.id}:${family}`,
        });
    }
    return Object.freeze(objects);
}

function idsFromObjects(objects: SecurityObjectMap): SecurityForeignIdMap {
    const ids = {} as Record<SecurityObjectFamily, string>;
    for (const family of SECURITY_OBJECT_FAMILIES) {
        ids[family] = objects[family].id;
    }
    return Object.freeze(ids);
}

function companyRow(
    company: SecurityCompany,
    ownership: SecurityLabOwnership,
): SecurityLabRow {
    return {
        companyId: company.id,
        id: company.id,
        kind: 'company',
        ownershipNonce: ownership.ownershipNonce,
        payload: {
            marker: company.marker,
            name: company.name,
            subdomain: `${ownership.runId.slice('security-'.length)}-${company.id.slice(0, 8)}`,
        },
        runId: ownership.runId,
    };
}

function facilityRow(facility: SecurityFacility, ownership: SecurityLabOwnership): SecurityLabRow {
    return {
        companyId: facility.companyId,
        facilityId: facility.id,
        id: facility.id,
        kind: 'facility',
        ownershipNonce: ownership.ownershipNonce,
        payload: { identifier: facility.marker.replace(/:/gu, '-'), marker: facility.marker, name: facility.name },
        runId: ownership.runId,
    };
}

function identityRow(
    identity: SecurityIdentity,
    ownership: SecurityLabOwnership,
    prepared: SecurityPreparedIdentity,
): SecurityLabRow {
    return {
        companyId: identity.companyId,
        facilityId: identity.facilityIds[0],
        id: identity.id,
        kind: 'identity',
        ownershipNonce: ownership.ownershipNonce,
        payload: {
            email: identity.email,
            facilityIds: JSON.stringify(identity.facilityIds),
            name: `Security Lab ${identity.role}`,
            passwordHash: prepared.passwordHash,
            role: identity.role,
            username: `sec_${identity.id.replace(/-/gu, '').slice(0, 20)}`,
        },
        runId: ownership.runId,
    };
}

function objectRow(
    object: SecurityFixtureObject,
    ownership: SecurityLabOwnership,
    objects: SecurityObjectMap,
    actor: SecurityIdentity,
): SecurityLabRow {
    return {
        companyId: object.companyId,
        facilityId: object.facilityId,
        id: object.id,
        kind: object.family,
        ownershipNonce: ownership.ownershipNonce,
        payload: {
            actorId: actor.id,
            documentId: objects.documents.id,
            marker: object.marker,
            partId: objects.parts.id,
            systemId: objects['assets-or-systems'].id,
            workOrderId: objects['work-orders'].id,
        },
        runId: ownership.runId,
    };
}

function defaultTokenFactory(): SecurityTokenMaterial {
    return Object.freeze({
        accessToken: randomHex(32),
        csrfToken: randomHex(32),
        refreshToken: randomHex(32),
    });
}

function assertTokenMaterial(material: SecurityTokenMaterial): void {
    if (
        !material ||
        typeof material !== 'object' ||
        typeof material.accessToken !== 'string' ||
        !material.accessToken ||
        typeof material.refreshToken !== 'string' ||
        !material.refreshToken ||
        typeof material.csrfToken !== 'string' ||
        !material.csrfToken
    ) {
        throw new Error('Security lab token material refused: complete in-memory values are required.');
    }
}

interface SecurityVaultEntry {
    readonly prepared: SecurityPreparedIdentity;
    readonly tokens: SecurityTokenMaterial;
}

function makeRequestContext(identity: SecurityIdentity, resolve: () => SecurityVaultEntry): SecurityRequestContext {
    const safeView = Object.freeze({ identityId: identity.id, role: identity.role });
    const context = {
        identityId: identity.id,
        role: identity.role,
        toJSON: () => safeView,
        withCredentials: <T>(operation: (credentials: Readonly<{ email: string; password: string }>) => T): T => {
            const entry = resolve();
            return operation(Object.freeze({ email: identity.email, password: entry.prepared.password }));
        },
        withHeaders: <T>(
            operation: (headers: Readonly<Record<'authorization' | 'cookie' | 'x-csrf-token', string>>) => T,
        ): T => {
            const { tokens } = resolve();
            const headers = Object.freeze({
                authorization: `Bearer ${tokens.accessToken}`,
                cookie: [
                    `access_token=${encodeURIComponent(tokens.accessToken)}`,
                    `refresh_token=${encodeURIComponent(tokens.refreshToken)}`,
                    `csrf-token=${encodeURIComponent(tokens.csrfToken)}`,
                ].join('; '),
                'x-csrf-token': tokens.csrfToken,
            });
            return operation(headers);
        },
    } as SecurityRequestContext & { [inspectSymbol]?: () => unknown };
    Object.defineProperty(context, inspectSymbol, { enumerable: false, value: () => safeView });
    return Object.freeze(context);
}

function rowsOfKind(rows: readonly SecurityLabRow[], kind: SecurityLabRow['kind']): SecurityLabRow[] {
    return rows.filter((row) => row.kind === kind);
}

function assertRealFixtureShape(rows: readonly SecurityLabRow[]): void {
    if (
        rowsOfKind(rows, 'company').length !== 2 ||
        rowsOfKind(rows, 'facility').length !== 4 ||
        rowsOfKind(rows, 'identity').length !== 12 ||
        SECURITY_OBJECT_FAMILIES.some((family) => rowsOfKind(rows, family).length !== 4)
    ) {
        throw new Error('Security lab Prisma fixture refused: incomplete deterministic shape.');
    }
}

export class PrismaSecurityLabStore implements SecurityLabStore {
    private readonly databaseFingerprint: string;
    private readonly expectedConnection: SecurityDatabaseConnectionExpectation;

    constructor(private readonly prisma: PrismaClient, databaseUrl: string) {
        this.databaseFingerprint = securityDatabaseFingerprint(databaseUrl);
        this.expectedConnection = securityDatabaseConnectionExpectation(databaseUrl);
    }

    assertDatabaseUrl(databaseUrl: string): void {
        if (securityDatabaseFingerprint(databaseUrl) !== this.databaseFingerprint) {
            throw new Error('Security lab Prisma database refused.');
        }
    }

    async transaction<T>(
        ownership: SecurityLabOwnership,
        operation: (transaction: SecurityLabTransaction) => Promise<T>,
    ): Promise<T> {
        assertExactOwnership(ownership);
        try {
            return await this.prisma.$transaction(async (database) => {
                await this.assertActualDatabaseConnection(database);
                const pendingRows: SecurityLabRow[] = [];
                const transaction: SecurityLabTransaction = {
                    countOwned: () => this.countOwnedRows(database, ownership),
                    deleteOwned: () => this.deleteOwnedRows(database, ownership),
                    insert: async (row) => {
                        if (!rowMatchesOwnership(row, ownership)) {
                            throw new Error('Security lab Prisma row ownership refused.');
                        }
                        pendingRows.push(Object.freeze({ ...row, payload: Object.freeze({ ...row.payload }) }));
                    },
                };
                const result = await operation(transaction);
                if (pendingRows.length > 0) await this.flushRows(database, ownership, pendingRows);
                return result;
            });
        } catch {
            throw new Error('Security lab Prisma transaction failed.');
        }
    }

    async countOwned(ownership: SecurityLabOwnership): Promise<number> {
        assertExactOwnership(ownership);
        try {
            return await this.prisma.$transaction(async (database) => {
                await this.assertActualDatabaseConnection(database);
                return this.countOwnedRows(database, ownership);
            });
        } catch {
            throw new Error('Security lab Prisma ownership count failed.');
        }
    }

    private async assertActualDatabaseConnection(database: Prisma.TransactionClient): Promise<void> {
        const rows = await database.$queryRaw<SecurityDatabaseConnectionIdentity[]>(Prisma.sql`
            SELECT
                current_database()::text AS "databaseName",
                current_schema()::text AS "schemaName",
                inet_server_addr()::text AS "serverAddress",
                inet_server_port() AS "serverPort"
        `);
        const identity = rows[0];
        const expectedAddresses = await resolveExpectedServerAddresses(this.expectedConnection.hostname);
        const serverAddress = typeof identity?.serverAddress === 'string'
            ? normalizeServerAddress(identity.serverAddress)
            : '';
        const serverPort = identity?.serverPort === null || identity?.serverPort === undefined
            ? Number.NaN
            : Number(identity.serverPort);
        if (
            rows.length !== 1 ||
            !identity ||
            identity.databaseName !== this.expectedConnection.databaseName ||
            identity.schemaName !== this.expectedConnection.schemaName ||
            !Number.isSafeInteger(serverPort) ||
            serverPort !== this.expectedConnection.port ||
            !expectedAddresses.has(serverAddress)
        ) {
            throw new Error('Security lab Prisma connection identity refused.');
        }
    }

    private async flushRows(
        database: Prisma.TransactionClient,
        ownership: SecurityLabOwnership,
        rows: readonly SecurityLabRow[],
    ): Promise<void> {
        assertRealFixtureShape(rows);
        for (const row of rowsOfKind(rows, 'company')) {
            await database.company.create({
                data: {
                    features: {
                        disposableSecurityFixture: true,
                        ownershipNonce: ownership.ownershipNonce,
                        runId: ownership.runId,
                    },
                    id: row.id,
                    isActive: true,
                    name: row.payload.name,
                    plan: 'enterprise',
                    status: 'active',
                    subdomain: row.payload.subdomain,
                },
            });
        }
        for (const row of rowsOfKind(rows, 'facility')) {
            await database.facility.create({
                data: {
                    companyId: row.companyId,
                    id: row.id,
                    identifier: row.payload.identifier,
                    name: row.payload.name,
                    sector: 'DEFAULT',
                },
            });
        }
        for (const row of rowsOfKind(rows, 'identity')) {
            await database.user.create({
                data: {
                    companyId: row.companyId,
                    email: row.payload.email,
                    emailVerified: true,
                    id: row.id,
                    isActive: true,
                    name: row.payload.name,
                    onboardingCompleted: true,
                    passwordHash: row.payload.passwordHash,
                    role: row.payload.role as Prisma.UserCreateInput['role'],
                    status: 'APPROVED',
                    username: row.payload.username,
                },
            });
            const facilityIds = JSON.parse(row.payload.facilityIds) as string[];
            await database.facilityAssignment.createMany({
                data: facilityIds.map((facilityId) => ({ companyId: row.companyId, facilityId, userId: row.id })),
            });
        }

        const identityRows = rowsOfKind(rows, 'identity');
        const objectRows = (family: SecurityObjectFamily) => rowsOfKind(rows, family);
        for (const row of objectRows('assets-or-systems')) {
            await database.system.create({
                data: { companyId: row.companyId, facilityId: row.facilityId!, id: row.id, name: row.payload.marker },
            });
        }
        for (const row of objectRows('parts')) {
            await database.part.create({
                data: { companyId: row.companyId, id: row.id, name: row.payload.marker, systemId: row.payload.systemId },
            });
        }
        for (const row of objectRows('personnel')) {
            const sourceIdentity = identityRows.find((identity) => identity.companyId === row.companyId)!;
            await database.user.create({
                data: {
                    companyId: row.companyId,
                    email: `personnel.${row.id}@example.invalid`,
                    emailVerified: true,
                    id: row.id,
                    isActive: true,
                    name: row.payload.marker,
                    onboardingCompleted: true,
                    passwordHash: sourceIdentity.payload.passwordHash,
                    role: 'TECHNICIAN',
                    status: 'APPROVED',
                },
            });
            await database.facilityAssignment.create({
                data: { companyId: row.companyId, facilityId: row.facilityId!, userId: row.id },
            });
        }
        for (const row of objectRows('work-orders')) {
            await database.workOrder.create({
                data: {
                    companyId: row.companyId,
                    createdById: row.payload.actorId,
                    facilityId: row.facilityId,
                    id: row.id,
                    partId: row.payload.partId,
                    systemId: row.payload.systemId,
                    title: row.payload.marker,
                    workOrderNumber: `SEC-${row.id}`,
                },
            });
        }
        for (const row of objectRows('documents')) {
            await database.document.create({
                data: {
                    companyId: row.companyId,
                    facilityId: row.facilityId,
                    fileName: `${row.id}.txt`,
                    filePath: `security-lab/${ownership.runId}/${row.id}.txt`,
                    fileSize: 0,
                    fileType: 'text/plain',
                    id: row.id,
                    partId: row.payload.partId,
                    systemId: row.payload.systemId,
                    title: row.payload.marker,
                    uploadedById: row.payload.actorId,
                    workOrderId: row.payload.workOrderId,
                },
            });
        }
        for (const row of objectRows('comments')) {
            await database.workOrderComment.create({
                data: {
                    companyId: row.companyId,
                    content: row.payload.marker,
                    id: row.id,
                    userId: row.payload.actorId,
                    workOrderId: row.payload.workOrderId,
                },
            });
        }
        for (const row of objectRows('measurements')) {
            await database.sensorReading.create({
                data: {
                    companyId: row.companyId,
                    facilityId: row.facilityId,
                    id: row.id,
                    metadata: { ownershipNonce: ownership.ownershipNonce, runId: ownership.runId },
                    partId: row.payload.partId,
                    recordedById: row.payload.actorId,
                    sensorType: 'TEMPERATURE',
                    source: 'MANUAL',
                    unit: 'C',
                    value: 21,
                },
            });
        }
        for (const row of objectRows('purchase-orders')) {
            await database.purchaseOrder.create({
                data: {
                    companyId: row.companyId,
                    createdById: row.payload.actorId,
                    createdByNameSnapshot: 'Security Lab',
                    facilityId: row.facilityId!,
                    id: row.id,
                    poNumber: `SEC-${row.id}`,
                    vendorEmail: `vendor.${row.id}@example.invalid`,
                    vendorName: row.payload.marker,
                },
            });
        }
        for (const row of objectRows('reports')) {
            await database.report.create({
                data: {
                    companyId: row.companyId,
                    filters: { facilityId: row.facilityId, ownershipNonce: ownership.ownershipNonce, runId: ownership.runId },
                    generatedById: row.payload.actorId,
                    id: row.id,
                    reportType: 'WO_SUMMARY',
                    title: row.payload.marker,
                },
            });
        }
        for (const row of objectRows('notifications')) {
            await database.notification.create({
                data: {
                    companyId: row.companyId,
                    id: row.id,
                    message: row.payload.marker,
                    metadata: { facilityId: row.facilityId, ownershipNonce: ownership.ownershipNonce, runId: ownership.runId },
                    title: row.payload.marker,
                    type: 'SYSTEM_ALERT',
                    userId: row.payload.actorId,
                },
            });
        }
        for (const row of objectRows('embeddings')) {
            await database.documentEmbedding.create({
                data: {
                    chunkIndex: 0,
                    companyId: row.companyId,
                    content: row.payload.marker,
                    documentId: row.payload.documentId,
                    facilityId: row.facilityId!,
                    id: row.id,
                    metadata: { ownershipNonce: ownership.ownershipNonce, runId: ownership.runId },
                    sourceKey: `doc:${row.payload.documentId}`,
                },
            });
        }
    }
    private async assertOwnedCompanies(
        database: Prisma.TransactionClient,
        ownership: SecurityLabOwnership,
    ): Promise<boolean> {
        const companies = await database.company.findMany({
            where: { id: { in: [...ownership.companyIds] } },
            select: { features: true, id: true },
        });
        if (companies.length === 0) return false;
        if (companies.length !== 2 || companies.some((company) => {
            const features = company.features as Record<string, unknown>;
            return features.disposableSecurityFixture !== true ||
                features.runId !== ownership.runId ||
                features.ownershipNonce !== ownership.ownershipNonce;
        })) {
            throw new Error('Security lab Prisma cleanup ownership refused.');
        }
        return true;
    }

    private async countOwnedRows(
        database: Prisma.TransactionClient,
        ownership: SecurityLabOwnership,
    ): Promise<number> {
        const where = { companyId: { in: [...ownership.companyIds] } };
        const counts = await Promise.all([
            database.company.count({ where: { id: { in: [...ownership.companyIds] } } }),
            database.facility.count({ where }),
            database.user.count({ where }),
            database.system.count({ where }),
            database.part.count({ where }),
            database.workOrder.count({ where }),
            database.document.count({ where }),
            database.workOrderComment.count({ where }),
            database.sensorReading.count({ where }),
            database.purchaseOrder.count({ where }),
            database.report.count({ where }),
            database.notification.count({ where }),
            database.documentEmbedding.count({ where }),
            database.refreshToken.count({ where }),
            database.facilityAssignment.count({ where }),
        ]);
        return counts.reduce((sum, count) => sum + count, 0);
    }

    private async deleteOwnedRows(
        database: Prisma.TransactionClient,
        ownership: SecurityLabOwnership,
    ): Promise<number> {
        if (!(await this.assertOwnedCompanies(database, ownership))) return 0;
        const deletedRows = await this.countOwnedRows(database, ownership);
        const where = { companyId: { in: [...ownership.companyIds] } };
        await database.documentEmbedding.deleteMany({ where });
        await database.purchaseOrder.deleteMany({ where });
        await database.company.deleteMany({ where: { id: { in: [...ownership.companyIds] } } });
        return deletedRows;
    }
}

export async function createSecurityLab(options: CreateSecurityLabOptions): Promise<SecurityLabFixture> {
    const adapterSnapshot = snapshotSafeAdapters(options.adapters);
    assertSafeSecurityDatabase(options.databaseUrl);
    try {
        options.store.assertDatabaseUrl?.(options.databaseUrl);
        options.authAdapter?.assertDatabaseUrl?.(options.databaseUrl);
    } catch {
        throw new Error('Security lab database binding refused.');
    }
    const target = assertSafeSecurityTarget(options.target);
    const isSecurityStaging = normalizeHostname(target.hostname) === 'security-staging.neryth.com';
    let runId: string;
    let ownershipNonce: string;
    let preflight: SecurityExecutionPreflight;
    try {
        if (isSecurityStaging) {
            if (!options.stagingPreflight) throw new Error('missing staging attestation');
            preflight = options.stagingPreflight;
            runId = preflight.runId;
            ownershipNonce = preflight.ownershipNonce;
        } else {
            if (options.stagingPreflight || typeof options.preflight !== 'function') {
                throw new Error('invalid local preflight');
            }
            runId = makeRunId();
            ownershipNonce = randomHex(32);
            const challenge = Object.freeze({ ownershipNonce, runId, target: target.origin });
            preflight = options.preflight(challenge);
        }
    } catch {
        throw new Error('Security lab preflight refused: exact execution proof is required.');
    }
    const executionGuard = assertSafeSecurityFixtureExecution({
        databaseUrl: options.databaseUrl,
        ownership: { ownershipNonce, runId },
        preflight,
        target: target.origin,
    });

    const companyA = makeCompany(runId, 'a');
    const companyB = makeCompany(runId, 'b');
    const facilityA1 = makeFacility(runId, companyA, 'a', 1);
    const facilityA2 = makeFacility(runId, companyA, 'a', 2);
    const facilityB1 = makeFacility(runId, companyB, 'b', 1);
    const facilityB2 = makeFacility(runId, companyB, 'b', 2);
    const rolesA = makeRoleMap(runId, companyA, [facilityA1, facilityA2], 'a');
    const rolesB = makeRoleMap(runId, companyB, [facilityB1, facilityB2], 'b');
    const objectsA1 = makeObjectMap(runId, companyA, facilityA1);
    const objectsA2 = makeObjectMap(runId, companyA, facilityA2);
    const objectsB1 = makeObjectMap(runId, companyB, facilityB1);
    const objectsB2 = makeObjectMap(runId, companyB, facilityB2);
    const ownership: SecurityLabOwnership = Object.freeze({
        companyIds: Object.freeze([companyA.id, companyB.id]) as unknown as readonly [string, string],
        ownershipNonce,
        runId,
    });

    const identities = [...Object.values(rolesA), ...Object.values(rolesB)];
    const authAdapter: SecurityLabAuthAdapter =
        options.authAdapter ?? new InMemorySecurityAuthAdapter(options.tokenFactory ?? defaultTokenFactory);
    const preparedVault = new Map<string, SecurityPreparedIdentity>();
    try {
        for (const identity of identities) {
            const prepared = await authAdapter.prepareIdentity(identity);
            if (!prepared?.password || !prepared.passwordHash) throw new Error('invalid prepared identity');
            preparedVault.set(identity.id, Object.freeze({ ...prepared }));
        }
    } catch {
        preparedVault.clear();
        throw new Error('Security lab credential preparation failed.');
    }

    const rowsForObjects = (objects: SecurityObjectMap, actor: SecurityIdentity): SecurityLabRow[] =>
        Object.values(objects).map((object) => objectRow(object, ownership, objects, actor));
    const rows: SecurityLabRow[] = [
        companyRow(companyA, ownership),
        companyRow(companyB, ownership),
        facilityRow(facilityA1, ownership),
        facilityRow(facilityA2, ownership),
        facilityRow(facilityB1, ownership),
        facilityRow(facilityB2, ownership),
        ...Object.values(rolesA).map((identity) => identityRow(identity, ownership, preparedVault.get(identity.id)!)),
        ...Object.values(rolesB).map((identity) => identityRow(identity, ownership, preparedVault.get(identity.id)!)),
        ...rowsForObjects(objectsA1, rolesA.TECHNICIAN),
        ...rowsForObjects(objectsA2, rolesA.ADMIN),
        ...rowsForObjects(objectsB1, rolesB.TECHNICIAN),
        ...rowsForObjects(objectsB2, rolesB.ADMIN),
    ];

    try {
        await options.store.transaction(ownership, async (transaction) => {
            executionGuard.assertReadyForWrite();
            for (const row of rows) await transaction.insert(row);
        });
    } catch {
        preparedVault.clear();
        throw new Error('Security lab fixture creation failed.');
    }

    const credentialVault = new Map<string, SecurityVaultEntry>();
    try {
        for (const identity of identities) {
            const prepared = preparedVault.get(identity.id)!;
            const tokens = await authAdapter.issue(identity, prepared);
            assertTokenMaterial(tokens);
            credentialVault.set(identity.id, Object.freeze({ prepared, tokens: Object.freeze({ ...tokens }) }));
        }
    } catch {
        preparedVault.clear();
        credentialVault.clear();
        try {
            await options.store.transaction(ownership, async (transaction) => {
                await transaction.deleteOwned();
                if (await transaction.countOwned()) throw new Error('owned rows remain');
            });
        } catch {
            throw new Error('Security lab credential issuance failed; exact fixture cleanup could not be verified.');
        }
        throw new Error('Security lab credential issuance failed; exact fixture cleanup completed.');
    }
    preparedVault.clear();

    type Lifecycle = 'ACTIVE' | 'CLEANUP_FAILED' | 'TEARING_DOWN' | 'TORN_DOWN';
    let lifecycle: Lifecycle = 'ACTIVE';
    let inFlightTeardown: Promise<SecurityLabTeardownResult> | null = null;
    let credentialsRevoked = false;
    const sanitizedReport = (): SecurityLabSanitizedReport =>
        Object.freeze({
            adapters: adapterSnapshot,
            companies: 2,
            facilities: 4,
            objectFamilies: SECURITY_OBJECT_FAMILIES.length,
            roles: 12,
            runId,
        });

    const fixture = {
        companies: Object.freeze({ companyA, companyB }),
        facilities: Object.freeze({ facilityA1, facilityA2, facilityB1, facilityB2 }),
        foreignIds: Object.freeze({
            companyA: idsFromObjects(objectsB1),
            companyB: idsFromObjects(objectsA1),
            facilityA1: idsFromObjects(objectsA2),
            facilityA2: idsFromObjects(objectsA1),
            facilityB1: idsFromObjects(objectsB2),
            facilityB2: idsFromObjects(objectsB1),
        }),
        objects: Object.freeze({
            companyA: Object.freeze({ facilityA1: objectsA1, facilityA2: objectsA2 }),
            companyB: Object.freeze({ facilityB1: objectsB1, facilityB2: objectsB2 }),
        }),
        ownershipNonce,
        roles: Object.freeze({ companyA: rolesA, companyB: rolesB }),
        runId,
    } as SecurityLabFixture & { [inspectSymbol]?: () => unknown };

    Object.defineProperties(fixture, {
        [inspectSymbol]: { enumerable: false, value: sanitizedReport },
        requestContext: {
            enumerable: false,
            value: (identityId: string): SecurityRequestContext => {
                if (lifecycle !== 'ACTIVE') {
                    throw new Error('Security lab request context refused: fixture is not active.');
                }
                const identity = identities.find((candidate) => candidate.id === identityId);
                if (!identity || !credentialVault.has(identityId)) {
                    throw new Error('Security lab request context refused: unknown synthetic identity.');
                }
                return makeRequestContext(identity, () => {
                    if (lifecycle !== 'ACTIVE') {
                        throw new Error('Security lab credential materialization refused: fixture is not active.');
                    }
                    const entry = credentialVault.get(identityId);
                    if (!entry) {
                        throw new Error('Security lab credential materialization refused: credentials are unavailable.');
                    }
                    return entry;
                });
            },
        },
        teardown: {
            enumerable: false,
            value: async (): Promise<SecurityLabTeardownResult> => {
                if (inFlightTeardown) return inFlightTeardown;
                lifecycle = 'TEARING_DOWN';
                const currentTeardown = (async () => {
                    try {
                        if (!credentialsRevoked) {
                            if (authAdapter.revoke) {
                                for (const identity of identities) {
                                    const entry = credentialVault.get(identity.id);
                                    if (!entry) throw new Error('credential material unavailable');
                                    await authAdapter.revoke(identity, entry.tokens);
                                }
                            }
                            credentialsRevoked = true;
                            credentialVault.clear();
                        }
                        return await options.store.transaction(ownership, async (transaction) => {
                            const deletedRows = await transaction.deleteOwned();
                            const remainingRows = await transaction.countOwned();
                            if (remainingRows !== 0) throw new Error('owned rows remain');
                            lifecycle = 'TORN_DOWN';
                            return Object.freeze({ deletedRows, remainingRows });
                        });
                    } catch {
                        lifecycle = 'CLEANUP_FAILED';
                        throw new Error('Security lab cleanup failed; exact retry is required.');
                    } finally {
                        inFlightTeardown = null;
                    }
                })();
                inFlightTeardown = currentTeardown;
                return currentTeardown;
            },
        },
        toJSON: { enumerable: false, value: sanitizedReport },
        toSanitizedReport: { enumerable: false, value: sanitizedReport },
    });

    return Object.freeze(fixture);
}
