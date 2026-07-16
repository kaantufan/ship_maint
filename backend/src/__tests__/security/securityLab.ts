import { randomBytes, randomUUID } from 'node:crypto';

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
    deleteOwned(): Promise<number>;
    insert(row: SecurityLabRow): Promise<void>;
}

export interface SecurityLabStore {
    countOwned(ownership: SecurityLabOwnership): Promise<number>;
    transaction<T>(
        ownership: SecurityLabOwnership,
        operation: (transaction: SecurityLabTransaction) => Promise<T>,
    ): Promise<T>;
}

export interface SecurityLabStoreEvent {
    readonly operation: 'countOwned' | 'deleteOwned' | 'transaction';
    readonly ownership: SecurityLabOwnership;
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

    constructor(options: InMemorySecurityLabStoreOptions = {}) {
        this.failAfterInserts = options.failAfterInserts;
    }

    async transaction<T>(
        ownership: SecurityLabOwnership,
        operation: (transaction: SecurityLabTransaction) => Promise<T>,
    ): Promise<T> {
        assertExactOwnership(ownership);
        const exactOwnership = cloneOwnership(ownership);
        const workingRows = new Map(this.rows);
        const pendingEvents: SecurityLabStoreEvent[] = [
            Object.freeze({ operation: 'transaction', ownership: exactOwnership }),
        ];
        let successfulInserts = 0;

        const transaction: SecurityLabTransaction = {
            deleteOwned: async () => {
                pendingEvents.push(Object.freeze({ operation: 'deleteOwned', ownership: exactOwnership }));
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
    }

    async countOwned(ownership: SecurityLabOwnership): Promise<number> {
        assertExactOwnership(ownership);
        const exactOwnership = cloneOwnership(ownership);
        this.events.push(Object.freeze({ operation: 'countOwned', ownership: exactOwnership }));
        return [...this.rows.values()].filter((row) => rowMatchesOwnership(row, exactOwnership)).length;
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
                Object.freeze({ operation: event.operation, ownership: cloneOwnership(event.ownership) }),
            ),
        );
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
    if (!loopback || !target.port) {
        return refuseTarget();
    }

    return target;
}

export interface SecurityStagingGate {
    readonly provisioned: boolean;
    readonly verified: boolean;
}

export interface SecurityFixtureExecutionInput {
    readonly databaseUrl: string;
    readonly staging?: SecurityStagingGate;
    readonly target: string;
}

export function assertSafeSecurityFixtureExecution(input: SecurityFixtureExecutionInput): void {
    assertSafeSecurityDatabase(input.databaseUrl);
    const target = assertSafeSecurityTarget(input.target);
    if (
        normalizeHostname(target.hostname) === 'security-staging.neryth.com' &&
        (!input.staging?.provisioned || !input.staging.verified)
    ) {
        throw new Error('Security staging fixture execution refused: provisioned and verified gates are required.');
    }
}

function assertSafeAdapters(adapters: SecurityLabAdapters): void {
    if (!adapters || typeof adapters !== 'object' || Array.isArray(adapters)) {
        throw new Error('Security lab adapter configuration refused: exact adapters are required.');
    }
    const adapterNames = Object.keys(adapters).sort();
    if (adapterNames.join(',') !== 'ai,mail,storage') {
        throw new Error('Security lab adapter configuration refused: exact ai, mail and storage adapters are required.');
    }
    for (const name of ['ai', 'mail', 'storage'] as const) {
        const adapter = adapters[name];
        if (!adapter || typeof adapter !== 'object' || !['disabled', 'local'].includes(adapter.mode)) {
            throw new Error(`Security lab ${name} adapter refused: only disabled or local adapters are permitted.`);
        }
    }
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
    readonly cookie: string;
    readonly refreshToken: string;
}

export interface SecurityRequestContext {
    readonly identityId: string;
    readonly role: SecurityLabRole;
    toJSON(): Readonly<Record<string, string>>;
    withHeaders<T>(operation: (headers: Readonly<Record<'authorization' | 'cookie', string>>) => T): T;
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

export interface CreateSecurityLabOptions extends SecurityFixtureExecutionInput {
    readonly adapters: SecurityLabAdapters;
    readonly store: SecurityLabStore;
    readonly tokenFactory?: (identity: SecurityIdentity) => SecurityTokenMaterial;
}

const inspectSymbol = Symbol.for('nodejs.util.inspect.custom');

function randomHex(bytes: number): string {
    return randomBytes(bytes).toString('hex');
}

function makeRunId(): string {
    return `security-${randomHex(12)}`;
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
        payload: { marker: company.marker, name: company.name },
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
        payload: { marker: facility.marker, name: facility.name },
        runId: ownership.runId,
    };
}

function identityRow(identity: SecurityIdentity, ownership: SecurityLabOwnership): SecurityLabRow {
    return {
        companyId: identity.companyId,
        facilityId: identity.facilityIds[0],
        id: identity.id,
        kind: 'identity',
        ownershipNonce: ownership.ownershipNonce,
        payload: { email: identity.email, facilityIds: JSON.stringify(identity.facilityIds), role: identity.role },
        runId: ownership.runId,
    };
}

function objectRow(object: SecurityFixtureObject, ownership: SecurityLabOwnership): SecurityLabRow {
    return {
        companyId: object.companyId,
        facilityId: object.facilityId,
        id: object.id,
        kind: object.family,
        ownershipNonce: ownership.ownershipNonce,
        payload: { marker: object.marker },
        runId: ownership.runId,
    };
}

function defaultTokenFactory(): SecurityTokenMaterial {
    return Object.freeze({
        accessToken: randomHex(32),
        cookie: randomHex(32),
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
        typeof material.cookie !== 'string' ||
        !material.cookie
    ) {
        throw new Error('Security lab token material refused: complete in-memory values are required.');
    }
}

function makeRequestContext(
    identity: SecurityIdentity,
    tokenMaterial: SecurityTokenMaterial,
): SecurityRequestContext {
    const safeView = Object.freeze({ identityId: identity.id, role: identity.role });
    const context = {
        identityId: identity.id,
        role: identity.role,
        toJSON: () => safeView,
        withHeaders: <T>(operation: (headers: Readonly<Record<'authorization' | 'cookie', string>>) => T): T => {
            const headers = Object.freeze({
                authorization: `Bearer ${tokenMaterial.accessToken}`,
                cookie: [
                    `access_token=${encodeURIComponent(tokenMaterial.accessToken)}`,
                    `refresh_token=${encodeURIComponent(tokenMaterial.refreshToken)}`,
                    `security_session=${encodeURIComponent(tokenMaterial.cookie)}`,
                ].join('; '),
            });
            return operation(headers);
        },
    } as SecurityRequestContext & { [inspectSymbol]?: () => unknown };
    Object.defineProperty(context, inspectSymbol, { enumerable: false, value: () => safeView });
    return Object.freeze(context);
}

export async function createSecurityLab(options: CreateSecurityLabOptions): Promise<SecurityLabFixture> {
    assertSafeSecurityFixtureExecution(options);
    assertSafeAdapters(options.adapters);

    const runId = makeRunId();
    const ownershipNonce = randomHex(32);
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

    const rows: SecurityLabRow[] = [
        companyRow(companyA, ownership),
        companyRow(companyB, ownership),
        facilityRow(facilityA1, ownership),
        facilityRow(facilityA2, ownership),
        facilityRow(facilityB1, ownership),
        facilityRow(facilityB2, ownership),
        ...Object.values(rolesA).map((identity) => identityRow(identity, ownership)),
        ...Object.values(rolesB).map((identity) => identityRow(identity, ownership)),
        ...Object.values(objectsA1).map((object) => objectRow(object, ownership)),
        ...Object.values(objectsA2).map((object) => objectRow(object, ownership)),
        ...Object.values(objectsB1).map((object) => objectRow(object, ownership)),
        ...Object.values(objectsB2).map((object) => objectRow(object, ownership)),
    ];

    const tokenFactory = options.tokenFactory ?? defaultTokenFactory;
    const tokenVault = new Map<string, SecurityTokenMaterial>();
    for (const identity of [...Object.values(rolesA), ...Object.values(rolesB)]) {
        const tokenMaterial = tokenFactory(identity);
        assertTokenMaterial(tokenMaterial);
        tokenVault.set(identity.id, Object.freeze({ ...tokenMaterial }));
    }

    await options.store.transaction(ownership, async (transaction) => {
        for (const row of rows) {
            await transaction.insert(row);
        }
    });

    let tornDown = false;
    let teardownQueue: Promise<void> = Promise.resolve();
    const sanitizedReport = (): SecurityLabSanitizedReport =>
        Object.freeze({
            adapters: Object.freeze({
                ai: options.adapters.ai.mode,
                mail: options.adapters.mail.mode,
                storage: options.adapters.storage.mode,
            }),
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
                if (tornDown) {
                    throw new Error('Security lab request context refused: fixture has been torn down.');
                }
                const identity = [...Object.values(rolesA), ...Object.values(rolesB)].find(
                    (candidate) => candidate.id === identityId,
                );
                const tokenMaterial = tokenVault.get(identityId);
                if (!identity || !tokenMaterial) {
                    throw new Error('Security lab request context refused: unknown synthetic identity.');
                }
                return makeRequestContext(identity, tokenMaterial);
            },
        },
        teardown: {
            enumerable: false,
            value: async (): Promise<SecurityLabTeardownResult> => {
                let result: SecurityLabTeardownResult = { deletedRows: 0, remainingRows: 0 };
                const currentTeardown = teardownQueue.then(async () => {
                    const deletedRows = await options.store.transaction(ownership, (transaction) =>
                        transaction.deleteOwned(),
                    );
                    const remainingRows = await options.store.countOwned(ownership);
                    if (remainingRows !== 0) {
                        throw new Error('Security lab cleanup refused: exact owned rows remain.');
                    }
                    tokenVault.clear();
                    tornDown = true;
                    result = Object.freeze({ deletedRows, remainingRows });
                });
                teardownQueue = currentTeardown.then(
                    () => undefined,
                    () => undefined,
                );
                await currentTeardown;
                return result;
            },
        },
        toJSON: { enumerable: false, value: sanitizedReport },
        toSanitizedReport: { enumerable: false, value: sanitizedReport },
    });

    return Object.freeze(fixture);
}
