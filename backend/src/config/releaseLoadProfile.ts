import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Prisma, UserRole, UserStatus } from '@prisma/client';

export const RELEASE_LOAD_PROFILE_NAME = 'release-100vu';
export const RELEASE_LOAD_IDENTITY_COUNT = 100;
const RELEASE_LOAD_FACILITY_COUNT = 11;
const RELEASE_LOAD_WORK_ORDER_COUNT = 220;
const RELEASE_LOAD_NOTIFICATION_COUNT = 500;
const LOAD_EMAIL_PREFIX = 'release.load.';
const LOAD_USERNAME_PREFIX = 'release_load_';
const SENTINEL_HEADER = 'x-neryth-release-load-sentinel';
const PROFILE_SYMBOL = Symbol.for('neryth.releaseRehearsalProfile');

export interface ReleaseLoadDataset {
    identities: number;
    assignments: number;
    facilities: number;
    workOrders: number;
    notifications: number;
    refreshTokens: number;
}

interface ReleaseLoadAttestation {
    schemaVersion?: unknown;
    backendHost?: unknown;
    backendPort?: unknown;
    expectedSha?: unknown;
    loadProfile?: unknown;
    companyId?: unknown;
    runNonce?: unknown;
    databaseFingerprint?: unknown;
    sentinelHash?: unknown;
    loadIdentityCount?: unknown;
}

interface RequestShape {
    method?: string;
    path?: string;
    headers?: Record<string, string | string[] | undefined>;
}

interface ReleaseLoadDatabase {
    $queryRaw<T>(query: Prisma.Sql): Promise<T>;
    company: { findFirst(args: unknown): Promise<{ features: unknown } | null> };
    user: { count(args: unknown): Promise<number> };
    facilityAssignment: {
        count(args: unknown): Promise<number>;
        groupBy(args: unknown): Promise<Array<{ facilityId: string; _count: { _all: number } }>>;
    };
    workOrder: {
        count(args: unknown): Promise<number>;
        groupBy(args: unknown): Promise<Array<{ facilityId: string | null; _count: { _all: number } }>>;
    };
    notification: {
        count(args: unknown): Promise<number>;
        groupBy(args: unknown): Promise<Array<{ userId: string; _count: { _all: number } }>>;
    };
    refreshToken: { count(args: unknown): Promise<number> };
}

export interface ReleaseLoadProfile {
    readonly configured: boolean;
    readonly enabled: boolean;
    readonly companyId?: string;
    readonly dataset?: ReleaseLoadDataset;
    attestDatabase(database: unknown): Promise<void>;
    shouldBypassGlobalLimiter(request: RequestShape): boolean;
}

const fail = (reason: string): never => {
    throw new Error(`Guarded release load profile rejected: ${reason}`);
};

function exactString(value: unknown, expression: RegExp, name: string): string {
    if (typeof value !== 'string' || !expression.test(value)) fail(`${name} is invalid`);
    return value as string;
}

function timingSafeStringEqual(left: string, right: string): boolean {
    const leftHash = crypto.createHash('sha256').update(left).digest();
    const rightHash = crypto.createHash('sha256').update(right).digest();
    return crypto.timingSafeEqual(leftHash, rightHash);
}

function readOwnedSentinel(filePath: string): string {
    if (!path.isAbsolute(filePath)) fail('sentinel file path is not absolute');
    const parent = path.dirname(filePath);
    let descriptor: number | undefined;
    try {
        const repositoryRoot = fs.realpathSync(path.resolve(__dirname, '../../..'));
        const parentRealPath = fs.realpathSync(parent);
        const relativeToRepository = path.relative(repositoryRoot, parentRealPath);
        if (relativeToRepository === '' || (!relativeToRepository.startsWith(`..${path.sep}`) && relativeToRepository !== '..' && !path.isAbsolute(relativeToRepository))) {
            fail('sentinel file must be outside the repository');
        }
        const parentStat = fs.lstatSync(parent);
        const initialStat = fs.lstatSync(filePath);
        if (
            !parentStat.isDirectory()
            || parentStat.isSymbolicLink()
            || (parentStat.mode & 0o777) !== 0o700
            || !initialStat.isFile()
            || initialStat.isSymbolicLink()
            || (initialStat.mode & 0o777) !== 0o600
            || (typeof process.getuid === 'function' && (parentStat.uid !== process.getuid() || initialStat.uid !== process.getuid()))
        ) fail('sentinel file ownership or mode is invalid');
        descriptor = fs.openSync(filePath, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
        const openedStat = fs.fstatSync(descriptor);
        if (openedStat.dev !== initialStat.dev || openedStat.ino !== initialStat.ino) fail('sentinel file identity changed');
        const sentinel = fs.readFileSync(descriptor, 'utf8').trim();
        const finalStat = fs.lstatSync(filePath);
        if (finalStat.dev !== openedStat.dev || finalStat.ino !== openedStat.ino) fail('sentinel file identity changed');
        return exactString(sentinel, /^[0-9a-f]{64}$/, 'sentinel');
    } catch (error) {
        if (error instanceof Error && error.message.startsWith('Guarded release load profile rejected:')) throw error;
        return fail('sentinel file cannot be read safely');
    } finally {
        if (descriptor !== undefined) fs.closeSync(descriptor);
    }
}

function databaseFingerprint(identity: unknown): string {
    return crypto.createHash('sha256').update(JSON.stringify(identity)).digest('hex');
}

function isLockedLoadPath(requestPath: string): boolean {
    return requestPath === '/api/v1/facilities'
        || requestPath === '/api/v1/dashboard/stats'
        || requestPath === '/api/v1/work-orders'
        || requestPath === '/api/v1/notifications';
}

export function createReleaseLoadProfile(
    environment: NodeJS.ProcessEnv | Record<string, string | undefined> = process.env,
    suppliedAttestation: ReleaseLoadAttestation | undefined = Reflect.get(globalThis, PROFILE_SYMBOL) as ReleaseLoadAttestation | undefined,
): ReleaseLoadProfile {
    const requested = environment.NERYTH_RELEASE_LOAD_PROFILE;
    const attestedName = suppliedAttestation?.loadProfile;
    if (requested === undefined && attestedName === undefined) {
        return {
            configured: false,
            enabled: false,
            async attestDatabase() { return undefined; },
            shouldBypassGlobalLimiter() { return false; },
        };
    }
    if (requested !== RELEASE_LOAD_PROFILE_NAME || attestedName !== RELEASE_LOAD_PROFILE_NAME) fail('profile name is incomplete');
    if (environment.NODE_ENV !== 'production') fail('NODE_ENV must be production');
    if (environment.ALLOW_RELEASE_REHEARSAL_FIXTURE !== 'NERYTH_DISPOSABLE_RELEASE') fail('fixture gate is absent');

    const expectedSha = exactString(environment.NERYTH_RELEASE_EXPECTED_SHA, /^[0-9a-f]{40}$/, 'expected SHA');
    const companyId = exactString(environment.AUDIT_COMPANY_ID, /^codex-audit-[a-z0-9-]{8,}$/, 'company');
    const emailSuffix = exactString(environment.AUDIT_EMAIL_SUFFIX, /^[a-z0-9-]+$/, 'email suffix');
    const runNonce = exactString(environment.AUDIT_RUN_NONCE, /^[0-9a-f]{48,128}$/, 'run nonce');
    const expectedFingerprint = exactString(environment.AUDIT_DB_FINGERPRINT, /^[0-9a-f]{64}$/, 'database fingerprint');
    const backendPort = Number(environment.PORT);
    const sentinelPath = environment.NERYTH_RELEASE_LOAD_SENTINEL_FILE;
    if (!Number.isInteger(backendPort) || backendPort < 1024 || backendPort > 65535 || !sentinelPath) fail('loopback port or sentinel file is invalid');
    if (
        suppliedAttestation?.schemaVersion !== 2
        || suppliedAttestation.backendHost !== '127.0.0.1'
        || suppliedAttestation.backendPort !== backendPort
        || suppliedAttestation.expectedSha !== expectedSha
        || suppliedAttestation.companyId !== companyId
        || suppliedAttestation.runNonce !== runNonce
        || suppliedAttestation.databaseFingerprint !== expectedFingerprint
        || suppliedAttestation.loadIdentityCount !== RELEASE_LOAD_IDENTITY_COUNT
    ) fail('preload attestation does not match the guarded runtime');

    const attestation = suppliedAttestation as ReleaseLoadAttestation;
    const expectedSentinelHash = exactString(attestation.sentinelHash, /^[0-9a-f]{64}$/, 'sentinel hash');
    const sentinel = readOwnedSentinel(sentinelPath as string);
    const actualSentinelHash = crypto.createHash('sha256').update(sentinel).digest('hex');
    if (!timingSafeStringEqual(expectedSentinelHash, actualSentinelHash)) fail('sentinel hash mismatch');

    let active = false;
    let dataset: ReleaseLoadDataset | undefined;
    return {
        configured: true,
        get enabled() { return active; },
        companyId,
        get dataset() { return dataset; },
        async attestDatabase(database) {
            const db = database as ReleaseLoadDatabase;
            const identities = await db.$queryRaw<Array<{
                database: string;
                username: string;
                serverAddress: string | null;
                serverPort: number | null;
            }>>(Prisma.sql`SELECT
                current_database() AS database,
                current_user AS username,
                inet_server_addr()::text AS "serverAddress",
                inet_server_port() AS "serverPort"`);
            if (identities.length !== 1 || !timingSafeStringEqual(databaseFingerprint(identities[0]), expectedFingerprint)) {
                fail('database fingerprint mismatch');
            }
            const company = await db.company.findFirst({ where: { id: companyId }, select: { features: true } });
            const features = company?.features;
            if (
                !features
                || typeof features !== 'object'
                || Array.isArray(features)
                || Reflect.get(features, 'disposableAuditFixture') !== true
                || !timingSafeStringEqual(String(Reflect.get(features, 'runNonce') ?? ''), runNonce)
                || Reflect.get(features, 'releaseLoadProfile') !== RELEASE_LOAD_PROFILE_NAME
                || Reflect.get(features, 'loadIdentityCount') !== RELEASE_LOAD_IDENTITY_COUNT
                || !timingSafeStringEqual(String(Reflect.get(features, 'sentinelHash') ?? ''), expectedSentinelHash)
            ) fail('company ownership nonce mismatch');

            const loadUserWhere = {
                email: { startsWith: LOAD_EMAIL_PREFIX, endsWith: `.${emailSuffix}@neryth.test` },
                username: { startsWith: LOAD_USERNAME_PREFIX },
                role: UserRole.VIEWER,
                status: UserStatus.APPROVED,
                isActive: true,
                deletedAt: null,
            };
            const [identitiesCount, assignments, assignmentGroups, workOrders, workOrderGroups, notifications, notificationGroups, refreshTokens] = await Promise.all([
                db.user.count({ where: loadUserWhere }),
                db.facilityAssignment.count({ where: { user: loadUserWhere } }),
                db.facilityAssignment.groupBy({ by: ['facilityId'], where: { user: loadUserWhere }, _count: { _all: true } }),
                db.workOrder.count({ where: { title: { startsWith: 'Release load work order ' }, deletedAt: null } }),
                db.workOrder.groupBy({ by: ['facilityId'], where: { title: { startsWith: 'Release load work order ' }, deletedAt: null }, _count: { _all: true } }),
                db.notification.count({ where: { user: loadUserWhere, title: { startsWith: 'Release load notification ' } } }),
                db.notification.groupBy({ by: ['userId'], where: { user: loadUserWhere, title: { startsWith: 'Release load notification ' } }, _count: { _all: true } }),
                db.refreshToken.count({ where: { user: loadUserWhere } }),
            ]);
            const exactFacilityDistribution = assignmentGroups.length === RELEASE_LOAD_FACILITY_COUNT
                && assignmentGroups.every((group) => group._count._all >= 9 && group._count._all <= 10);
            const exactWorkOrderDistribution = workOrderGroups.length === RELEASE_LOAD_FACILITY_COUNT
                && workOrderGroups.every((group) => group.facilityId !== null && group._count._all === 20);
            const exactNotificationDistribution = notificationGroups.length === RELEASE_LOAD_IDENTITY_COUNT
                && notificationGroups.every((group) => group._count._all === 5);
            if (
                identitiesCount !== RELEASE_LOAD_IDENTITY_COUNT
                || assignments !== RELEASE_LOAD_IDENTITY_COUNT
                || !exactFacilityDistribution
                || workOrders !== RELEASE_LOAD_WORK_ORDER_COUNT
                || !exactWorkOrderDistribution
                || notifications !== RELEASE_LOAD_NOTIFICATION_COUNT
                || !exactNotificationDistribution
                || refreshTokens !== 0
            ) fail('dataset cardinality mismatch');
            dataset = {
                identities: identitiesCount,
                assignments,
                facilities: assignmentGroups.length,
                workOrders,
                notifications,
                refreshTokens,
            };
            active = true;
        },
        shouldBypassGlobalLimiter(request) {
            if (!active || request.method !== 'GET') return false;
            const requestPath = String(request.path ?? '').split('?')[0];
            if (!isLockedLoadPath(requestPath)) return false;
            const authorization = request.headers?.authorization;
            const candidate = request.headers?.[SENTINEL_HEADER];
            if (typeof authorization !== 'string' || !authorization.startsWith('Bearer ') || typeof candidate !== 'string') return false;
            if (!/^[0-9a-f]{64}$/.test(candidate)) return false;
            return crypto.timingSafeEqual(Buffer.from(candidate, 'hex'), Buffer.from(sentinel, 'hex'));
        },
    };
}

export const releaseLoadProfile = createReleaseLoadProfile();
