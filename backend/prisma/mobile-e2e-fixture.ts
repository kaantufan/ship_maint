import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import bcrypt from 'bcryptjs';
import { Prisma, PrismaClient, Sector, UserRole, UserStatus } from '@prisma/client';
import {
    assertNativeChangeEventOperationIds,
    assertNativePostScenarioLogout,
    classifyNativeDeviceIdentity,
    readNativeChangeEventsForRun,
    readNativeLogoutProofForRun,
    resolveNativeAttachmentObjectPath,
    validateNativeAttachmentHash,
} from '../src/services/mobileE2eVerification';
import {
    buildMobileE2ePaidAccountFixture,
    buildMobileE2ePrivacyAccountFixture,
    buildMobileE2eReadOnlyAccountFixture,
    deterministicMobileE2eUuid,
} from '../src/testing/mobileE2eAccountContract';

const prisma = new PrismaClient();
const MODE_SENTINEL = 'NERYTH_DISPOSABLE_MOBILE_E2E';
const AUDIT_SENTINEL = 'NERYTH_DISPOSABLE_AUDIT';
const DATABASE_PREFIX = 'neryth_mobile_push_race_';
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SHA256_PATTERN = /^[0-9a-f]{64}$/;
const NATIVE_PLATFORMS = ['NONE', 'IOS_SIMULATOR', 'ANDROID_EMULATOR'] as const;
type MobileE2eNativePlatform = typeof NATIVE_PLATFORMS[number];

type CanonicalJsonValue = null | boolean | number | string | CanonicalJsonValue[]
    | { [key: string]: CanonicalJsonValue };

function canonicalMobileJson(value: CanonicalJsonValue): string {
    if (value === null || typeof value !== 'object') {
        const encoded = JSON.stringify(value);
        if (encoded === undefined) throw new TypeError('Unsupported canonical JSON scalar');
        return encoded;
    }
    if (Array.isArray(value)) return `[${value.map(canonicalMobileJson).join(',')}]`;
    const entries = Object.keys(value).sort()
        .map((key) => `${JSON.stringify(key)}:${canonicalMobileJson(value[key]!)}`);
    return `{${entries.join(',')}}`;
}

function computeFixtureCanonicalPayloadHash(value: CanonicalJsonValue): string {
    return crypto.createHash('sha256').update(canonicalMobileJson(value), 'utf8').digest('hex');
}

type FixtureEnvironment = {
    runNonce: string;
    nativePlatform: MobileE2eNativePlatform;
    companyId: string;
    decoyCompanyId: string;
    readOnlyCompanyId: string;
    privacyCompanyId: string;
    companyIds: string[];
    password: string;
    databaseUrl: string;
    expectedFingerprint: string;
    manifestPath: string;
    uploadHostname: string;
    uploadOrigin: string;
    storageRoot: string;
};

type NativeOperationExpectation = {
    entityId: string;
    operationType: string;
    status: string;
    errorCode: string | null;
};

type NativeRecoveryReceiptExpectation = {
    originalOperationId: string;
    successorOperationId: string | null;
    action: string;
    outcome: string;
};

type NativeReviewReceiptExpectation = {
    workOrderId: string;
    maintenanceRecordId: string;
    command: string;
    reviewStatus: string;
    expectedVersion: number;
};

type NativeScenarioExpectation = {
    companyId: string;
    principalId: string;
    facilityId: string;
    workOrderId: string;
    assetId: string;
    checklistItemIds: string[];
    completedBatchCount: number;
    operationSet: NativeOperationExpectation[];
    receiptSet: {
        recovery: NativeRecoveryReceiptExpectation[];
        review: NativeReviewReceiptExpectation[];
    };
};

type OwnedFixtureManifestV2 = {
    schemaVersion: 2;
    runNonce: string;
    nativePlatform: MobileE2eNativePlatform;
    companyId: string;
    databaseFingerprint: string;
    fixture?: {
        facilityId?: string;
        assetId?: string;
        workOrderId?: string;
        checklistItemIds?: string[];
        principalIds?: { technician?: string; manager?: string };
        scenarios?: {
            multipartConflict?: {
                companyId?: string;
                principalId?: string;
                facilityId?: string;
                workOrderId?: string;
                expectedVersion?: number;
                injectedVersion?: number;
            };
            approval?: {
                companyId?: string;
                principalId?: string;
                facilityId?: string;
                workOrderId?: string;
                maintenanceRecordId?: string;
                expectedVersion?: number;
                expectedInitialReviewStatus?: string;
                command?: string;
                expectedReviewStatus?: string;
            };
            nativeVerification?: Record<string, NativeScenarioExpectation>;
        };
    };
};

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function assertLoopbackDisposableDatabase(databaseUrl: string): void {
    const parsed = new URL(databaseUrl);
    const databaseName = decodeURIComponent(parsed.pathname.replace(/^\//, ''));
    if (!['postgres:', 'postgresql:'].includes(parsed.protocol)
        || !['127.0.0.1', 'localhost', '[::1]'].includes(parsed.hostname)
        || !databaseName.startsWith(DATABASE_PREFIX)) {
        throw new Error(`Mobile E2E fixture requires a loopback PostgreSQL database named ${DATABASE_PREFIX}*`);
    }
}

export function validateMobileE2eFixtureEnvironment(
    environment: NodeJS.ProcessEnv,
    mode: string,
): FixtureEnvironment {
    if (environment.NODE_ENV !== 'development'
        || environment.ALLOW_AUDIT_FIXTURE !== AUDIT_SENTINEL
        || environment.NERYTH_MOBILE_E2E_MODE !== MODE_SENTINEL) {
        throw new Error('Mobile E2E fixture requires exact disposable development sentinels');
    }
    const runNonce = environment.NERYTH_MOBILE_E2E_RUN_NONCE || '';
    const nativePlatform = environment.NERYTH_MOBILE_E2E_NATIVE_PLATFORM || '';
    const companyId = environment.AUDIT_COMPANY_ID || '';
    const password = environment.AUDIT_USER_PASSWORD || '';
    const databaseUrl = environment.DATABASE_URL || '';
    const expectedFingerprint = environment.AUDIT_DB_FINGERPRINT || '';
    const manifestPath = environment.NERYTH_MOBILE_E2E_MANIFEST || '';
    const uploadHostname = (environment.NERYTH_MOBILE_E2E_UPLOAD_HOSTNAME || '').toLowerCase().replace(/\.$/, '');
    const uploadOrigin = environment.NERYTH_MOBILE_E2E_UPLOAD_ORIGIN || '';
    const storageRoot = environment.NERYTH_MOBILE_E2E_STORAGE_ROOT || '';
    if (!/^[0-9a-f]{32,64}$/.test(runNonce)) throw new Error('Mobile E2E fixture run nonce is invalid');
    if (!(NATIVE_PLATFORMS as readonly string[]).includes(nativePlatform)) {
        throw new Error('Mobile E2E native platform is invalid');
    }
    if (companyId !== deterministicMobileE2eUuid(runNonce, 'company')) throw new Error('Mobile E2E company ID is not run-owned');
    if (['create', 'cleanup', 'inject-version-conflict', 'prove-foreign-cleanup-rejection', 'verify-exact-persistence'].includes(mode) && password.length < 20) {
        throw new Error('Mobile E2E fixture password is too short');
    }
    if (!/^[0-9a-f]{64}$/.test(expectedFingerprint)) throw new Error('Mobile E2E database fingerprint is invalid');
    assertLoopbackDisposableDatabase(databaseUrl);
    if (!path.isAbsolute(manifestPath) || !path.isAbsolute(storageRoot) || !uploadHostname.endsWith('.local')) {
        throw new Error('Mobile E2E fixture paths or hostname are invalid');
    }
    const parsedOrigin = new URL(uploadOrigin);
    if (parsedOrigin.protocol !== 'https:' || parsedOrigin.hostname.toLowerCase() !== uploadHostname
        || parsedOrigin.pathname !== '/' || parsedOrigin.username || parsedOrigin.password || parsedOrigin.search || parsedOrigin.hash) {
        throw new Error('Mobile E2E fixture upload origin is invalid');
    }
    const decoyCompanyId = deterministicMobileE2eUuid(runNonce, 'decoy-company');
    const readOnlyCompanyId = deterministicMobileE2eUuid(runNonce, 'read-only-company');
    const privacyCompanyId = deterministicMobileE2eUuid(runNonce, 'privacy-company');
    return {
        runNonce, nativePlatform: nativePlatform as MobileE2eNativePlatform,
        companyId, decoyCompanyId, readOnlyCompanyId, privacyCompanyId,
        companyIds: [companyId, decoyCompanyId, readOnlyCompanyId, privacyCompanyId].sort(),
        password, databaseUrl, expectedFingerprint, manifestPath, uploadHostname, uploadOrigin, storageRoot,
    };
}

async function databaseFingerprint(): Promise<string> {
    const [identity] = await prisma.$queryRaw<Array<{
        database: string;
        username: string;
        serverAddress: string | null;
        serverPort: number | null;
    }>>`SELECT current_database() AS database, current_user AS username,
        inet_server_addr()::text AS "serverAddress", inet_server_port() AS "serverPort"`;
    return crypto.createHash('sha256').update(JSON.stringify(identity)).digest('hex');
}

async function assertFingerprint(expected: string): Promise<void> {
    const actual = await databaseFingerprint();
    if (!expected || !crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(actual))) {
        throw new Error('Mobile E2E database fingerprint does not match the disposable database');
    }
}

function fingerprintIdentity(identity: {
    database: string;
    username: string;
    serverAddress: string | null;
    serverPort: number | null;
}): string {
    return crypto.createHash('sha256').update(JSON.stringify(identity)).digest('hex');
}

function writeManifest(config: FixtureEnvironment, value: unknown): void {
    const parentStat = fs.lstatSync(path.dirname(config.manifestPath));
    const initialStat = fs.lstatSync(config.manifestPath);
    if (!parentStat.isDirectory() || parentStat.isSymbolicLink() || (parentStat.mode & 0o777) !== 0o700
        || !initialStat.isFile() || initialStat.isSymbolicLink() || (initialStat.mode & 0o777) !== 0o600) {
        throw new Error('Mobile E2E manifest must be a precreated 0600 file under a 0700 directory');
    }
    const descriptor = fs.openSync(config.manifestPath, fs.constants.O_WRONLY | fs.constants.O_TRUNC | fs.constants.O_NOFOLLOW);
    try {
        const opened = fs.fstatSync(descriptor);
        if (opened.dev !== initialStat.dev || opened.ino !== initialStat.ino) throw new Error('Mobile E2E manifest changed before write');
        fs.writeFileSync(descriptor, `${JSON.stringify(value)}\n`, 'utf8');
        fs.fsyncSync(descriptor);
    } finally {
        fs.closeSync(descriptor);
    }
}

function expectedTenantRole(config: FixtureEnvironment, companyId: string): 'PRIMARY' | 'DECOY' | 'READ_ONLY' | 'PRIVACY' | null {
    if (companyId === config.companyId) return 'PRIMARY';
    if (companyId === config.decoyCompanyId) return 'DECOY';
    if (companyId === config.readOnlyCompanyId) return 'READ_ONLY';
    if (companyId === config.privacyCompanyId) return 'PRIVACY';
    return null;
}

function assertExactOwnedCompanies(config: FixtureEnvironment, companies: Array<{ id: string; features: unknown }>): void {
    const observedIds = companies.map(({ id }) => id).sort();
    if (observedIds.length !== config.companyIds.length
        || observedIds.some((id, index) => id !== config.companyIds[index])) {
        throw new Error('Refusing cleanup because the disposable database does not contain the exact run-owned company set');
    }
    for (const company of companies) {
        const features = company.features as Record<string, unknown>;
        if (features.disposableMobileE2e !== true || features.runNonce !== config.runNonce
            || features.mobileE2eTenantRole !== expectedTenantRole(config, company.id)) {
            throw new Error('Refusing cleanup because a disposable company ownership marker is invalid');
        }
    }
}

async function cleanup(config: FixtureEnvironment): Promise<void> {
    await prisma.$transaction(async (tx) => {
        // Serialize the final ownership check with any attempted tenant/event
        // creation. Nothing is truncated until the dedicated database is
        // proven exclusive inside this same transaction.
        await tx.$executeRaw(Prisma.sql`LOCK TABLE "companies" IN ACCESS EXCLUSIVE MODE`);
        await tx.$executeRaw(Prisma.sql`LOCK TABLE "mobile_change_events" IN ACCESS EXCLUSIVE MODE`);
        const [identity] = await tx.$queryRaw<Array<{
            database: string;
            username: string;
            serverAddress: string | null;
            serverPort: number | null;
        }>>(Prisma.sql`SELECT current_database() AS database, current_user AS username,
            inet_server_addr()::text AS "serverAddress", inet_server_port() AS "serverPort"`);
        const actualFingerprint = fingerprintIdentity(identity);
        if (!crypto.timingSafeEqual(Buffer.from(config.expectedFingerprint), Buffer.from(actualFingerprint))) {
            throw new Error('Mobile E2E database fingerprint changed before cleanup');
        }
        const companies = await tx.company.findMany({ select: { id: true, features: true } });
        if (companies.length === 0) return;
        assertExactOwnedCompanies(config, companies);
        const foreignChangeEvents = await tx.mobileChangeEvent.count({
            where: { companyId: { notIn: config.companyIds } },
        });
        if (foreignChangeEvents !== 0) {
            throw new Error('Refusing cleanup because foreign mobile change events exist');
        }
        // Delete feed-producing domain rows while their tenant/facility parents
        // still exist. Their production triggers intentionally append tombstones.
        // Review and recovery receipts are append-only under production
        // triggers. This database is already proven loopback, fingerprinted,
        // exclusive, and exactly run-owned in the same transaction, so truncate
        // the child ledgers without weakening or dropping their triggers.
        await tx.$executeRaw(Prisma.sql`TRUNCATE TABLE "mobile_work_order_review_receipts"`);
        await tx.$executeRaw(Prisma.sql`TRUNCATE TABLE "mobile_sync_recovery_receipts"`);
        await tx.workOrderChecklist.deleteMany({ where: { companyId: { in: config.companyIds } } });
        await tx.workOrder.deleteMany({ where: { companyId: { in: config.companyIds } } });
        await tx.maintenanceRecord.deleteMany({ where: { companyId: { in: config.companyIds } } });
        await tx.mobileSyncSnapshotItem.deleteMany({ where: { companyId: { in: config.companyIds } } });
        await tx.mobileSyncSnapshot.deleteMany({ where: { companyId: { in: config.companyIds } } });
        // The production trigger correctly forbids DELETE on this append-only
        // ledger. TRUNCATE does not weaken or drop that trigger and is permitted
        // only after the atomic fingerprint/exclusivity proof above for this
        // fresh loopback-only `neryth_mobile_push_race_*` database, and after all
        // feed-producing domain rows have emitted their final tombstones.
        await tx.$executeRaw(Prisma.sql`TRUNCATE TABLE "mobile_change_events"`);
        // Mobile durability relations intentionally use RESTRICT in production.
        // This disposable run owns every selected row, so remove them in the
        // dependency order before relying on ordinary tenant cascades.
        await tx.mobileSyncOperation.deleteMany({ where: { companyId: { in: config.companyIds } } });
        await tx.mobileSyncBatch.deleteMany({ where: { companyId: { in: config.companyIds } } });
        await tx.mobileAttachmentUpload.deleteMany({ where: { companyId: { in: config.companyIds } } });
        await tx.mobileDeletionRequest.deleteMany({ where: { companyId: { in: config.companyIds } } });
        await tx.mobilePushToken.deleteMany({ where: { companyId: { in: config.companyIds } } });
        await tx.mobileDevice.deleteMany({ where: { companyId: { in: config.companyIds } } });
        await tx.selfServiceEnrollment.deleteMany({ where: { companyId: { in: config.companyIds } } });
        await tx.subscription.deleteMany({ where: { companyId: { in: config.companyIds } } });
        await tx.company.deleteMany({ where: { id: { in: config.companyIds } } });
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable, timeout: 30_000 });
}

async function proveForeignCompanyCleanupRejection(config: FixtureEnvironment): Promise<Record<string, number | boolean>> {
    assertExactOwnedCompanies(config, await prisma.company.findMany({ select: { id: true, features: true } }));
    const foreignCompanyId = deterministicMobileE2eUuid(config.runNonce, 'foreign-company');
    await prisma.company.create({
        data: {
            id: foreignCompanyId,
            name: 'Foreign cleanup rejection sentinel',
            subdomain: foreignCompanyId,
            status: 'trial',
            plan: 'basic',
            maxUsers: 1,
            maxFacilities: 1,
            features: { disposableMobileE2eForeignSentinel: true },
        },
    });
    const changeEventsBefore = await prisma.mobileChangeEvent.count();
    let rejected = false;
    try {
        await cleanup(config);
    } catch (error) {
        rejected = error instanceof Error && error.message.includes('exact run-owned company set');
    }
    const [ownedAfter, foreignAfter, changeEventsAfter] = await Promise.all([
        prisma.company.count({ where: { id: { in: config.companyIds } } }),
        prisma.company.count({ where: { id: foreignCompanyId } }),
        prisma.mobileChangeEvent.count(),
    ]);
    if (!rejected || ownedAfter !== config.companyIds.length || foreignAfter !== 1 || changeEventsAfter !== changeEventsBefore) {
        throw new Error('Hostile foreign-company cleanup proof did not preserve all preexisting rows');
    }
    await prisma.company.delete({ where: { id: foreignCompanyId } });
    return { rejected, ownedAfter, foreignAfter, changeEventsBefore, changeEventsAfter };
}

async function verifyZero(_config: FixtureEnvironment): Promise<Record<string, number>> {
    const counts = {
        companies: await prisma.company.count(),
        users: await prisma.user.count(),
        facilityTypes: await prisma.facilityType.count(),
        facilities: await prisma.facility.count(),
        assignments: await prisma.facilityAssignment.count(),
        systems: await prisma.system.count(),
        parts: await prisma.part.count(),
        workOrders: await prisma.workOrder.count(),
        checklistItems: await prisma.workOrderChecklist.count(),
        maintenanceRecords: await prisma.maintenanceRecord.count(),
        runningHoursLogs: await prisma.runningHoursLog.count(),
        activityLogs: await prisma.activityLog.count(),
        devices: await prisma.mobileDevice.count(),
        pushTokens: await prisma.mobilePushToken.count(),
        syncBatches: await prisma.mobileSyncBatch.count(),
        syncOperations: await prisma.mobileSyncOperation.count(),
        syncRecoveryReceipts: await prisma.mobileSyncRecoveryReceipt.count(),
        workOrderReviewReceipts: await prisma.mobileWorkOrderReviewReceipt.count(),
        changeEvents: await prisma.mobileChangeEvent.count(),
        snapshots: await prisma.mobileSyncSnapshot.count(),
        attachments: await prisma.mobileAttachmentUpload.count(),
        deletionRequests: await prisma.mobileDeletionRequest.count(),
        subscriptions: await prisma.subscription.count(),
        selfServiceEnrollments: await prisma.selfServiceEnrollment.count(),
        subscriptionEvents: await prisma.subscriptionEvent.count(),
        subscriptionUsageSnapshots: await prisma.subscriptionUsageSnapshot.count(),
    };
    if (Object.values(counts).some((count) => count !== 0)) {
        throw new Error(`Mobile E2E fixture cleanup left run-owned rows: ${JSON.stringify(counts)}`);
    }
    return counts;
}

async function create(config: FixtureEnvironment) {
    await cleanup(config);
    const preexistingCompanies = await prisma.company.count();
    if (preexistingCompanies !== 0) {
        throw new Error('Mobile E2E database is not exclusive to this disposable run');
    }
    const ids = Object.fromEntries([
        'company', 'facilityType', 'facility', 'system', 'part', 'workOrder',
        'secondaryFacility', 'secondarySystem', 'secondaryPart',
        'multiWork1', 'multiWork2', 'multipartConflictWorkOrder', 'multipartConflictChecklist',
        'approvalWorkOrder', 'approvalMaintenanceRecord', 'secondaryDevice',
        'unauthorizedFacility', 'unauthorizedSystem', 'unauthorizedPart', 'unauthorizedWorkOrder',
        'privateWorkOrder', 'technician', 'requester', 'manager', 'otherTechnician', 'otherDevice',
        'decoyFacilityType', 'decoyFacility', 'decoySystem', 'decoyPart', 'decoyWorkOrder',
        'decoyTechnician', 'decoyDevice', 'checklist1', 'checklist2', 'checklist3',
        'readOnlyFacilityType', 'readOnlyFacility', 'readOnlyTechnician',
        'privacyFacilityType', 'privacyFacility', 'privacyTechnician', 'privacyDevice', 'privacyDeletionRequest',
        'managerRank',
    ].map((label) => [label, deterministicMobileE2eUuid(config.runNonce, label)])) as Record<string, string>;
    const passwordHash = await bcrypt.hash(config.password, 12);
    const emailSuffix = config.runNonce.slice(0, 12);
    const primaryAccount = buildMobileE2ePaidAccountFixture(config.runNonce, config.companyId, 'PRIMARY');
    const decoyAccount = buildMobileE2ePaidAccountFixture(config.runNonce, config.decoyCompanyId, 'DECOY');
    const readOnlyAccount = buildMobileE2eReadOnlyAccountFixture(config.runNonce, config.readOnlyCompanyId);
    const privacyAccount = buildMobileE2ePrivacyAccountFixture(config.runNonce, config.privacyCompanyId);
    await prisma.$transaction(async (tx) => {
        await tx.company.create({
            data: {
                id: config.companyId,
                name: 'Neryth Mobile Disposable E2E',
                subdomain: config.companyId,
                plan: 'enterprise',
                maxUsers: 6,
                maxFacilities: 3,
                features: { disposableMobileE2e: true, runNonce: config.runNonce, mobileE2eTenantRole: 'PRIMARY' },
                ...primaryAccount.companyMirror,
            },
        });
        await tx.company.create({
            data: {
                id: config.decoyCompanyId,
                name: 'Neryth Mobile Disposable Decoy',
                subdomain: config.decoyCompanyId,
                plan: 'enterprise',
                maxUsers: 2,
                maxFacilities: 1,
                features: { disposableMobileE2e: true, runNonce: config.runNonce, mobileE2eTenantRole: 'DECOY' },
                ...decoyAccount.companyMirror,
            },
        });
        await tx.company.create({
            data: {
                id: config.readOnlyCompanyId,
                name: 'Neryth Mobile Disposable Read Only',
                subdomain: config.readOnlyCompanyId,
                plan: 'enterprise',
                maxUsers: 2,
                maxFacilities: 1,
                features: { disposableMobileE2e: true, runNonce: config.runNonce, mobileE2eTenantRole: 'READ_ONLY' },
                ...readOnlyAccount.companyMirror,
            },
        });
        await tx.company.create({
            data: {
                id: config.privacyCompanyId,
                name: 'Neryth Mobile Disposable Privacy',
                subdomain: config.privacyCompanyId,
                plan: 'enterprise',
                maxUsers: 2,
                maxFacilities: 1,
                features: { disposableMobileE2e: true, runNonce: config.runNonce, mobileE2eTenantRole: 'PRIVACY' },
                ...privacyAccount.companyMirror,
            },
        });
        await tx.subscription.create({ data: primaryAccount.subscription });
        await tx.subscription.create({ data: decoyAccount.subscription });
        await tx.subscription.create({ data: readOnlyAccount.subscription });
        await tx.subscription.create({ data: privacyAccount.subscription });
    });
    const facilityType = await prisma.facilityType.create({
        data: { id: ids.facilityType, companyId: config.companyId, name: 'Disposable vessel' },
    });
    const readOnlyFacilityType = await prisma.facilityType.create({
        data: { id: ids.readOnlyFacilityType, companyId: config.readOnlyCompanyId, name: 'Disposable read-only vessel' },
    });
    const privacyFacilityType = await prisma.facilityType.create({
        data: { id: ids.privacyFacilityType, companyId: config.privacyCompanyId, name: 'Disposable privacy vessel' },
    });
    // Mobile review requires a rank with canApprove (same rule as web), so the supervisor needs one.
    const managerRank = await prisma.rank.create({
        data: { id: ids.managerRank, companyId: config.companyId, name: 'Disposable approver', level: 50, canApprove: true },
    });
    const users = await Promise.all([
        { key: 'technician', role: UserRole.TECHNICIAN, name: 'Mobile E2E Technician' },
        { key: 'requester', role: UserRole.REQUESTER, name: 'Mobile E2E Requester' },
        { key: 'manager', role: UserRole.MANAGER, name: 'Mobile E2E Manager' },
        { key: 'otherTechnician', role: UserRole.TECHNICIAN, name: 'Mobile E2E Other Technician' },
    ].map((spec) => prisma.user.create({
        data: {
            id: ids[spec.key],
            companyId: config.companyId,
            email: `${spec.key.toLowerCase()}.${emailSuffix}@neryth.test`,
            username: `mobile_e2e_${spec.key}_${emailSuffix}`,
            passwordHash,
            name: spec.name,
            role: spec.role,
            ...(spec.key === 'manager' ? { rankId: managerRank.id } : {}),
            status: UserStatus.APPROVED,
            isActive: true,
            emailVerified: true,
            onboardingCompleted: true,
        },
    })));
    const decoyTechnician = await prisma.user.create({
        data: {
            id: ids.decoyTechnician,
            companyId: config.decoyCompanyId,
            email: `decoy.${emailSuffix}@neryth.test`,
            username: `mobile_e2e_decoy_${emailSuffix}`,
            passwordHash,
            name: 'Mobile E2E Decoy Technician',
            role: UserRole.TECHNICIAN,
            status: UserStatus.APPROVED,
            isActive: true,
            emailVerified: true,
            onboardingCompleted: true,
        },
    });
    const readOnlyTechnician = await prisma.user.create({
        data: {
            id: ids.readOnlyTechnician,
            companyId: config.readOnlyCompanyId,
            email: `read-only.${emailSuffix}@neryth.test`,
            username: `mobile_e2e_read_only_${emailSuffix}`,
            passwordHash,
            name: 'Mobile E2E Read Only Technician',
            role: UserRole.TECHNICIAN,
            status: UserStatus.APPROVED,
            isActive: true,
            emailVerified: true,
            onboardingCompleted: true,
        },
    });
    const privacyTechnician = await prisma.user.create({
        data: {
            id: ids.privacyTechnician,
            companyId: config.privacyCompanyId,
            email: `privacy.${emailSuffix}@neryth.test`,
            username: `mobile_e2e_privacy_${emailSuffix}`,
            passwordHash,
            name: 'Mobile E2E Privacy Technician',
            role: UserRole.TECHNICIAN,
            status: UserStatus.APPROVED,
            isActive: true,
            emailVerified: true,
            onboardingCompleted: true,
            mobileDeletionRequestedAt: privacyAccount.deletionRequestedAt,
        },
    });
    const facility = await prisma.facility.create({
        data: {
            id: ids.facility,
            companyId: config.companyId,
            facilityTypeId: facilityType.id,
            name: 'MV Disposable Evidence',
            identifier: `IMO-E2E-${emailSuffix}`,
            sector: Sector.MARITIME,
            isActive: true,
        },
    });
    const secondaryFacility = await prisma.facility.create({
        data: {
            id: ids.secondaryFacility,
            companyId: config.companyId,
            facilityTypeId: facilityType.id,
            name: 'MV Disposable Secondary Evidence',
            identifier: `IMO-E2E-SECONDARY-${emailSuffix}`,
            sector: Sector.MARITIME,
            isActive: true,
        },
    });
    const unauthorizedFacility = await prisma.facility.create({
        data: {
            id: ids.unauthorizedFacility,
            companyId: config.companyId,
            facilityTypeId: facilityType.id,
            name: 'MV Unauthorized Scope',
            identifier: `IMO-UNAUTH-${emailSuffix}`,
            sector: Sector.MARITIME,
            isActive: true,
        },
    });
    const decoyFacilityType = await prisma.facilityType.create({
        data: { id: ids.decoyFacilityType, companyId: config.decoyCompanyId, name: 'Disposable decoy vessel' },
    });
    const decoyFacility = await prisma.facility.create({
        data: {
            id: ids.decoyFacility,
            companyId: config.decoyCompanyId,
            facilityTypeId: decoyFacilityType.id,
            name: 'MV Tenant Decoy',
            identifier: `IMO-DECOY-${emailSuffix}`,
            sector: Sector.MARITIME,
            isActive: true,
        },
    });
    const readOnlyFacility = await prisma.facility.create({
        data: {
            id: ids.readOnlyFacility,
            companyId: config.readOnlyCompanyId,
            facilityTypeId: readOnlyFacilityType.id,
            name: 'MV Read Only Evidence',
            identifier: `IMO-READ-ONLY-${emailSuffix}`,
            sector: Sector.MARITIME,
            isActive: true,
        },
    });
    const privacyFacility = await prisma.facility.create({
        data: {
            id: ids.privacyFacility,
            companyId: config.privacyCompanyId,
            facilityTypeId: privacyFacilityType.id,
            name: 'MV Privacy Evidence',
            identifier: `IMO-PRIVACY-${emailSuffix}`,
            sector: Sector.MARITIME,
            isActive: true,
        },
    });
    const userById = new Map(users.map((user) => [user.id, user]));
    const technician = userById.get(ids.technician)!;
    const requester = userById.get(ids.requester)!;
    const manager = userById.get(ids.manager)!;
    const otherTechnician = userById.get(ids.otherTechnician)!;
    await prisma.facilityAssignment.createMany({
        data: [facility, secondaryFacility].flatMap((assignedFacility) => [technician, requester, manager].map((user) => ({
            companyId: config.companyId, facilityId: assignedFacility.id, userId: user.id,
        }))),
    });
    await prisma.facilityAssignment.createMany({ data: [
        { companyId: config.companyId, facilityId: secondaryFacility.id, userId: otherTechnician.id },
        { companyId: config.companyId, facilityId: unauthorizedFacility.id, userId: otherTechnician.id },
        { companyId: config.decoyCompanyId, facilityId: decoyFacility.id, userId: decoyTechnician.id },
        { companyId: config.readOnlyCompanyId, facilityId: readOnlyFacility.id, userId: readOnlyTechnician.id },
        { companyId: config.privacyCompanyId, facilityId: privacyFacility.id, userId: privacyTechnician.id },
    ] });
    const system = await prisma.system.create({
        data: { id: ids.system, companyId: config.companyId, facilityId: facility.id, name: 'Main Engine' },
    });
    const part = await prisma.part.create({
        data: {
            id: ids.part,
            companyId: config.companyId,
            systemId: system.id,
            name: 'Main Engine Running Hours',
            partNumber: 'E2E-ME-001',
            runningHoursEnabled: true,
            currentRunningHours: 100,
            version: 1,
        },
    });
    const secondarySystem = await prisma.system.create({
        data: {
            id: ids.secondarySystem,
            companyId: config.companyId,
            facilityId: secondaryFacility.id,
            name: 'Auxiliary Engine',
        },
    });
    const secondaryPart = await prisma.part.create({
        data: {
            id: ids.secondaryPart,
            companyId: config.companyId,
            systemId: secondarySystem.id,
            name: 'Auxiliary Engine Running Hours',
            partNumber: 'E2E-AUX-001',
            runningHoursEnabled: true,
            currentRunningHours: 250,
            version: 1,
        },
    });
    const unauthorizedSystem = await prisma.system.create({
        data: { id: ids.unauthorizedSystem, companyId: config.companyId, facilityId: unauthorizedFacility.id, name: 'Unauthorized Main Engine' },
    });
    const unauthorizedPart = await prisma.part.create({
        data: {
            id: ids.unauthorizedPart, companyId: config.companyId, systemId: unauthorizedSystem.id,
            name: 'Unauthorized Meter', partNumber: 'E2E-UNAUTH-001', runningHoursEnabled: true,
            currentRunningHours: 200, version: 1,
        },
    });
    const decoySystem = await prisma.system.create({
        data: { id: ids.decoySystem, companyId: config.decoyCompanyId, facilityId: decoyFacility.id, name: 'Decoy Main Engine' },
    });
    const decoyPart = await prisma.part.create({
        data: {
            id: ids.decoyPart, companyId: config.decoyCompanyId, systemId: decoySystem.id,
            name: 'Decoy Meter', partNumber: 'E2E-DECOY-001', runningHoursEnabled: true,
            currentRunningHours: 300, version: 1,
        },
    });
    const workOrder = await prisma.workOrder.create({
        data: {
            id: ids.workOrder,
            companyId: config.companyId,
            facilityId: facility.id,
            facilityNameSnapshot: facility.name,
            systemId: system.id,
            partId: part.id,
            partNameSnapshot: part.name,
            assignedToId: technician.id,
            assignedToNameSnapshot: technician.name,
            createdById: manager.id,
            createdByNameSnapshot: manager.name,
            workOrderNumber: `WO-E2E-${emailSuffix}`,
            type: 'PLANNED',
            priority: 'MEDIUM',
            status: 'OPEN',
            title: 'Disposable three-step meter inspection',
            description: 'Production-path mobile E2E fixture',
            // Feeds the offline due chip on the assigned-work card.
            dueDate: new Date('2026-12-31T00:00:00.000Z'),
            version: 1,
        },
    });
    const secondaryWorkOrders = await Promise.all([
        { id: ids.multiWork1, number: 'MULTI-1', title: 'Secondary facility lubrication round', priority: 'LOW' as const, assignee: technician },
        { id: ids.multiWork2, number: 'MULTI-2', title: 'Secondary facility cooling round', priority: 'HIGH' as const, assignee: technician },
        { id: ids.multipartConflictWorkOrder, number: 'CONFLICT', title: 'Multipart relaunch conflict target', priority: 'MEDIUM' as const, assignee: otherTechnician },
    ].map((spec) => prisma.workOrder.create({
        data: {
            id: spec.id,
            companyId: config.companyId,
            facilityId: secondaryFacility.id,
            facilityNameSnapshot: secondaryFacility.name,
            systemId: secondarySystem.id,
            partId: secondaryPart.id,
            partNameSnapshot: secondaryPart.name,
            assignedToId: spec.assignee.id,
            assignedToNameSnapshot: spec.assignee.name,
            createdById: manager.id,
            createdByNameSnapshot: manager.name,
            workOrderNumber: `WO-E2E-${spec.number}-${emailSuffix}`,
            type: 'PLANNED',
            priority: spec.priority,
            status: 'OPEN',
            title: spec.title,
            description: 'Disposable Mobile V2 scenario graph',
            version: 1,
        },
    })));
    const approvalMaintenanceRecord = await prisma.maintenanceRecord.create({
        data: {
            id: ids.approvalMaintenanceRecord,
            companyId: config.companyId,
            partId: secondaryPart.id,
            performedDate: new Date('2026-08-26T00:00:00.000Z'),
            workDescription: 'Disposable completed work awaiting supervisor review',
            status: 'PENDING',
            performedById: technician.id,
            performedByNameSnapshot: technician.name,
        },
    });
    const approvalWorkOrder = await prisma.workOrder.create({
        data: {
            id: ids.approvalWorkOrder,
            companyId: config.companyId,
            facilityId: secondaryFacility.id,
            facilityNameSnapshot: secondaryFacility.name,
            systemId: secondarySystem.id,
            partId: secondaryPart.id,
            partNameSnapshot: secondaryPart.name,
            assignedToId: technician.id,
            assignedToNameSnapshot: technician.name,
            createdById: manager.id,
            createdByNameSnapshot: manager.name,
            completedById: technician.id,
            completedByNameSnapshot: technician.name,
            completedDate: new Date('2026-08-26T00:00:00.000Z'),
            workOrderNumber: `WO-E2E-APPROVAL-${emailSuffix}`,
            type: 'PLANNED', priority: 'MEDIUM', status: 'COMPLETED',
            title: 'Completed auxiliary service awaiting review',
            description: 'Disposable Mobile V2 approval graph',
            version: 7,
            maintenanceRecordId: approvalMaintenanceRecord.id,
        },
    });
    const crossScopeOrders = await Promise.all([
        prisma.workOrder.create({ data: {
            id: ids.privateWorkOrder, companyId: config.companyId, facilityId: facility.id,
            facilityNameSnapshot: facility.name, systemId: system.id, partId: part.id, partNameSnapshot: part.name,
            assignedToId: otherTechnician.id, assignedToNameSnapshot: otherTechnician.name,
            createdById: manager.id, createdByNameSnapshot: manager.name,
            workOrderNumber: `WO-PRIVATE-${emailSuffix}`, type: 'PLANNED', priority: 'LOW', status: 'OPEN',
            title: 'Other principal private work', description: 'Must not be visible to primary technician', version: 1,
        } }),
        prisma.workOrder.create({ data: {
            id: ids.unauthorizedWorkOrder, companyId: config.companyId, facilityId: unauthorizedFacility.id,
            facilityNameSnapshot: unauthorizedFacility.name, systemId: unauthorizedSystem.id,
            partId: unauthorizedPart.id, partNameSnapshot: unauthorizedPart.name,
            assignedToId: otherTechnician.id, assignedToNameSnapshot: otherTechnician.name,
            createdById: manager.id, createdByNameSnapshot: manager.name,
            workOrderNumber: `WO-UNAUTH-${emailSuffix}`, type: 'PLANNED', priority: 'HIGH', status: 'OPEN',
            title: 'Unauthorized facility private work', description: 'Must not cross facility scope', version: 1,
        } }),
        prisma.workOrder.create({ data: {
            id: ids.decoyWorkOrder, companyId: config.decoyCompanyId, facilityId: decoyFacility.id,
            facilityNameSnapshot: decoyFacility.name, systemId: decoySystem.id,
            partId: decoyPart.id, partNameSnapshot: decoyPart.name,
            assignedToId: decoyTechnician.id, assignedToNameSnapshot: decoyTechnician.name,
            createdById: decoyTechnician.id, createdByNameSnapshot: decoyTechnician.name,
            workOrderNumber: `WO-DECOY-${emailSuffix}`, type: 'PLANNED', priority: 'CRITICAL', status: 'OPEN',
            title: 'Decoy tenant private work', description: 'Must not cross tenant scope', version: 1,
        } }),
    ]);
    await prisma.workOrderChecklist.createMany({
        data: [
            { id: ids.checklist1, companyId: config.companyId, workOrderId: workOrder.id, description: 'Verify lubrication', sortOrder: 1 },
            { id: ids.checklist2, companyId: config.companyId, workOrderId: workOrder.id, description: 'Inspect cooling circuit', sortOrder: 2 },
            { id: ids.checklist3, companyId: config.companyId, workOrderId: workOrder.id, description: 'Confirm safety guard', sortOrder: 3 },
            {
                id: ids.multipartConflictChecklist,
                companyId: config.companyId,
                workOrderId: ids.multipartConflictWorkOrder,
                description: 'Capture evidence before conflict replay',
                sortOrder: 1,
            },
        ],
    });
    const executableWorkOrder = await prisma.workOrder.findUnique({
        where: { id: workOrder.id },
        select: {
            companyId: true,
            facilityId: true,
            assignedToId: true,
            status: true,
            part: { select: { id: true, runningHoursEnabled: true, version: true } },
            checklist: { select: { id: true }, orderBy: { sortOrder: 'asc' } },
        },
    });
    if (!executableWorkOrder
        || executableWorkOrder.companyId !== config.companyId
        || executableWorkOrder.facilityId !== facility.id
        || executableWorkOrder.assignedToId !== technician.id
        || executableWorkOrder.status !== 'OPEN'
        || executableWorkOrder.part?.id !== part.id
        || executableWorkOrder.part.runningHoursEnabled !== true
        || executableWorkOrder.part.version !== 1
        || JSON.stringify(executableWorkOrder.checklist.map((item) => item.id))
            !== JSON.stringify([ids.checklist1, ids.checklist2, ids.checklist3])) {
        throw new Error('Disposable assigned work fixture is not executable');
    }
    await prisma.mobileDevice.createMany({ data: [
        {
            id: ids.secondaryDevice, companyId: config.companyId, userId: technician.id,
            installationId: `secondary-${emailSuffix}`, deviceName: 'Technician secondary Android', platform: 'ANDROID',
            sessionId: deterministicMobileE2eUuid(config.runNonce, 'secondary-device-session'), authzFingerprint: 'fixture-revoke-target',
            refreshExpiresAt: new Date('2099-01-01T00:00:00.000Z'), isActive: true,
        },
        {
            id: ids.otherDevice, companyId: config.companyId, userId: otherTechnician.id,
            installationId: `other-${emailSuffix}`, deviceName: 'Other principal iPhone', platform: 'IOS',
            sessionId: deterministicMobileE2eUuid(config.runNonce, 'other-device-session'), authzFingerprint: 'fixture-not-authenticatable',
            refreshExpiresAt: new Date('2099-01-01T00:00:00.000Z'), isActive: true,
        },
        {
            id: ids.decoyDevice, companyId: config.decoyCompanyId, userId: decoyTechnician.id,
            installationId: `decoy-${emailSuffix}`, deviceName: 'Decoy tenant Android', platform: 'ANDROID',
            sessionId: deterministicMobileE2eUuid(config.runNonce, 'decoy-device-session'), authzFingerprint: 'fixture-not-authenticatable',
            refreshExpiresAt: new Date('2099-01-01T00:00:00.000Z'), isActive: true,
        },
        {
            id: ids.privacyDevice, companyId: config.privacyCompanyId, userId: privacyTechnician.id,
            installationId: `privacy-${emailSuffix}`, deviceName: 'Privacy status device', platform: 'IOS',
            sessionId: deterministicMobileE2eUuid(config.runNonce, 'privacy-device-session'), authzFingerprint: 'fixture-privacy-only',
            refreshExpiresAt: new Date('2099-01-01T00:00:00.000Z'), isActive: false,
            revokedAt: privacyAccount.deletionRequestedAt, revokeReason: 'ACCOUNT_DELETION_REQUESTED',
        },
    ] });
    const privacyDeletionRequest = await prisma.mobileDeletionRequest.create({
        data: {
            id: ids.privacyDeletionRequest,
            companyId: config.privacyCompanyId,
            userId: privacyTechnician.id,
            deviceId: ids.privacyDevice,
            status: 'PSEUDONYMIZATION_PENDING',
            reason: 'Disposable Mobile V2 privacy status scenario',
            requestedAt: privacyAccount.deletionRequestedAt,
        },
    });
    const emails = {
        technician: technician.email,
        requester: requester.email,
        manager: manager.email,
        otherTechnician: otherTechnician.email,
        decoyTechnician: decoyTechnician.email,
        readOnlyTechnician: readOnlyTechnician.email,
        privacyTechnician: privacyTechnician.email,
    };
    const manifest = {
        schemaVersion: 2,
        runNonce: config.runNonce,
        nativePlatform: config.nativePlatform,
        companyId: config.companyId,
        databaseFingerprint: config.expectedFingerprint,
        uploadHostname: config.uploadHostname,
        uploadOrigin: new URL(config.uploadOrigin).toString(),
        storageRoot: fs.realpathSync(config.storageRoot),
        accountAccess: primaryAccount.receipt,
        fixture: {
            facilityId: facility.id,
            systemId: system.id,
            assetId: part.id,
            workOrderId: workOrder.id,
            checklistItemIds: [ids.checklist1, ids.checklist2, ids.checklist3],
            principalIds: {
                technician: ids.technician, requester: ids.requester, manager: ids.manager,
                otherTechnician: ids.otherTechnician, decoyTechnician: ids.decoyTechnician,
            },
            emails,
            meter: { baseReading: 100, expectedVersion: 1 },
            accounts: {
                readOnly: {
                    companyId: config.readOnlyCompanyId,
                    facilityId: readOnlyFacility.id,
                    principalId: readOnlyTechnician.id,
                    email: readOnlyTechnician.email,
                    accountAccess: readOnlyAccount.receipt,
                },
                privacy: {
                    companyId: config.privacyCompanyId,
                    facilityId: privacyFacility.id,
                    principalId: privacyTechnician.id,
                    email: privacyTechnician.email,
                    deviceId: ids.privacyDevice,
                    deletionRequestId: privacyDeletionRequest.id,
                    accountAccess: privacyAccount.receipt,
                },
            },
            scenarios: {
                baseline: {
                    companyId: config.companyId,
                    principalId: technician.id,
                    facilityId: facility.id,
                    workOrderIds: [workOrder.id],
                },
                multiWork: {
                    companyId: config.companyId,
                    principalId: technician.id,
                    facilityId: secondaryFacility.id,
                    workOrderIds: [secondaryWorkOrders[0].id, secondaryWorkOrders[1].id],
                    workGraphs: secondaryWorkOrders.slice(0, 2).map((candidate) => ({
                        workOrderId: candidate.id,
                        checklistItemIds: [],
                        assetId: secondaryPart.id,
                        workOrderVersion: 1,
                        expectedVersion: 1,
                    })),
                },
                multipartConflict: {
                    companyId: config.companyId,
                    principalId: otherTechnician.id,
                    facilityId: secondaryFacility.id,
                    workOrderId: secondaryWorkOrders[2].id,
                    checklistItemIds: [ids.multipartConflictChecklist],
                    assetId: secondaryPart.id,
                    expectedVersion: 1,
                    injectedVersion: 2,
                },
                approval: {
                    companyId: config.companyId,
                    principalId: manager.id,
                    facilityId: secondaryFacility.id,
                    workOrderId: approvalWorkOrder.id,
                    maintenanceRecordId: approvalMaintenanceRecord.id,
                    expectedVersion: 7,
                    expectedInitialReviewStatus: 'PENDING',
                    command: 'APPROVE',
                    expectedReviewStatus: 'APPROVED',
                },
                deviceRevocation: {
                    companyId: config.companyId,
                    principalId: technician.id,
                    targetDeviceId: ids.secondaryDevice,
                },
                nativeVerification: {
                    baseline: {
                        companyId: config.companyId,
                        principalId: technician.id,
                        facilityId: facility.id,
                        workOrderId: workOrder.id,
                        assetId: part.id,
                        checklistItemIds: [ids.checklist1, ids.checklist2, ids.checklist3],
                        completedBatchCount: 3,
                        operationSet: [
                            { entityId: workOrder.id, operationType: 'WORK_ORDER_START', status: 'APPLIED', errorCode: null },
                            { entityId: ids.checklist1, operationType: 'CHECKLIST_ITEM_CAS', status: 'APPLIED', errorCode: null },
                            { entityId: ids.checklist2, operationType: 'CHECKLIST_ITEM_CAS', status: 'APPLIED', errorCode: null },
                            { entityId: ids.checklist3, operationType: 'CHECKLIST_ITEM_CAS', status: 'APPLIED', errorCode: null },
                            { entityId: part.id, operationType: 'MEASUREMENT_APPEND', status: 'APPLIED', errorCode: null },
                            { entityId: workOrder.id, operationType: 'EVIDENCE_DESCRIPTOR_APPEND', status: 'APPLIED', errorCode: null },
                            { entityId: workOrder.id, operationType: 'WORK_ORDER_COMPLETION_SUBMIT', status: 'APPLIED', errorCode: null },
                        ],
                        receiptSet: { recovery: [], review: [] },
                    },
                    multipartConflict: {
                        companyId: config.companyId,
                        principalId: otherTechnician.id,
                        facilityId: secondaryFacility.id,
                        workOrderId: secondaryWorkOrders[2].id,
                        assetId: secondaryPart.id,
                        checklistItemIds: [ids.multipartConflictChecklist],
                        completedBatchCount: 1,
                        operationSet: [{
                            entityId: secondaryWorkOrders[2].id,
                            operationType: 'WORK_ORDER_START',
                            status: 'CONFLICT',
                            errorCode: 'WORK_ORDER_STATE_CONFLICT',
                        }],
                        receiptSet: { recovery: [], review: [] },
                    },
                    approval: {
                        companyId: config.companyId,
                        principalId: manager.id,
                        facilityId: secondaryFacility.id,
                        workOrderId: approvalWorkOrder.id,
                        assetId: secondaryPart.id,
                        checklistItemIds: [],
                        completedBatchCount: 0,
                        operationSet: [],
                        receiptSet: {
                            recovery: [],
                            review: [{
                                workOrderId: approvalWorkOrder.id,
                                maintenanceRecordId: approvalMaintenanceRecord.id,
                                command: 'APPROVE',
                                reviewStatus: 'APPROVED',
                                expectedVersion: 7,
                            }],
                        },
                    },
                },
            },
            scope: {
                decoyCompanyId: config.decoyCompanyId,
                unauthorizedFacilityId: unauthorizedFacility.id,
                otherPrincipalWorkOrderId: crossScopeOrders[0].id,
                unauthorizedFacilityWorkOrderId: crossScopeOrders[1].id,
                decoyWorkOrderId: crossScopeOrders[2].id,
                otherPrincipalId: otherTechnician.id,
                otherDeviceId: ids.otherDevice,
                decoyDeviceId: ids.decoyDevice,
                readOnlyCompanyId: config.readOnlyCompanyId,
                readOnlyPrincipalId: readOnlyTechnician.id,
                privacyCompanyId: config.privacyCompanyId,
                privacyPrincipalId: privacyTechnician.id,
                privacyDeletionRequestId: privacyDeletionRequest.id,
            },
        },
    };
    writeManifest(config, manifest);
    return manifest;
}

function readOwnedManifestV2(config: FixtureEnvironment): OwnedFixtureManifestV2 {
    const stat = fs.lstatSync(config.manifestPath);
    if (!stat.isFile() || stat.isSymbolicLink() || (stat.mode & 0o777) !== 0o600) {
        throw new Error('Mobile E2E fixture manifest identity is unsafe');
    }
    const decoded = JSON.parse(fs.readFileSync(config.manifestPath, 'utf8')) as unknown;
    if (!isRecord(decoded)
        || decoded.schemaVersion !== 2
        || decoded.runNonce !== config.runNonce
        || decoded.nativePlatform !== config.nativePlatform
        || decoded.companyId !== config.companyId
        || decoded.databaseFingerprint !== config.expectedFingerprint) {
        throw new Error('Mobile E2E fixture manifest is not owned by this disposable run');
    }
    return decoded as OwnedFixtureManifestV2;
}

export async function readMobileE2eSyncState(
    config: FixtureEnvironment,
    startedAtValue: string,
    db: PrismaClient = prisma,
) {
    const manifest = readOwnedManifestV2(config);
    const startedAt = new Date(startedAtValue);
    const facilityId = deterministicMobileE2eUuid(config.runNonce, 'facility');
    const userId = deterministicMobileE2eUuid(config.runNonce, 'technician');
    const baseline = manifest.fixture?.scenarios?.nativeVerification?.baseline;
    if (config.nativePlatform === 'NONE' || !Number.isFinite(startedAt.getTime())
        || startedAt.toISOString() !== startedAtValue || startedAt.getTime() > Date.now()
        || baseline?.companyId !== config.companyId || baseline.facilityId !== facilityId
        || baseline.principalId !== userId) {
        throw new Error('Mobile E2E sync diagnostic scope is invalid');
    }
    const counters = (states: readonly string[], rows: Array<{ status: string; _count: { _all: number } }>) => {
        const result = Object.fromEntries(states.map((state) => [state, 0]));
        const seen = new Set<string>();
        for (const row of rows) {
            if (!states.includes(row.status) || seen.has(row.status)
                || !Number.isSafeInteger(row._count?._all) || row._count._all < 0) {
                throw new Error('Mobile E2E sync diagnostic counters are invalid');
            }
            seen.add(row.status);
            result[row.status] = row._count._all;
        }
        return result;
    };
    return db.$transaction(async (tx) => {
        const [identity] = await tx.$queryRaw<Array<{
            database: string; username: string; serverAddress: string | null; serverPort: number | null;
        }>>(Prisma.sql`SELECT current_database() AS database, current_user AS username,
            inet_server_addr()::text AS "serverAddress", inet_server_port() AS "serverPort"`);
        if (fingerprintIdentity(identity) !== config.expectedFingerprint) {
            throw new Error('Mobile E2E sync diagnostic database fingerprint changed');
        }
        assertExactOwnedCompanies(config, await tx.company.findMany({ select: { id: true, features: true } }));
        const where = {
            companyId: config.companyId, facilityId, userId,
            device: { platform: config.nativePlatform === 'IOS_SIMULATOR' ? 'IOS' : 'ANDROID' },
        };
        const batches = await tx.mobileSyncBatch.groupBy({
            by: ['status'], where: { ...where, acceptedAt: { gte: startedAt } }, _count: { _all: true },
        });
        const operations = await tx.mobileSyncOperation.groupBy({
            by: ['status'], where: { ...where, createdAt: { gte: startedAt } }, _count: { _all: true },
        });
        const groupedOutcomes = await tx.mobileSyncOperation.groupBy({
            by: ['operationType', 'status', 'errorCode'],
            where: { ...where, createdAt: { gte: startedAt } },
            _count: { _all: true },
            orderBy: [{ operationType: 'asc' }, { status: 'asc' }, { errorCode: 'asc' }],
            take: 65,
        });
        if (groupedOutcomes.length > 64) throw new Error('Mobile E2E sync diagnostic outcome limit exceeded');
        const operationStates = ['ACCEPTED', 'PROCESSING', 'APPLIED', 'RETRYABLE', 'CONFLICT', 'REJECTED', 'QUARANTINED'];
        const operationTypes = [
            'WORK_ORDER_START', 'WORK_ORDER_PAUSE', 'WORK_ORDER_COMPLETION_SUBMIT', 'CHECKLIST_ITEM_CAS',
            'MEASUREMENT_APPEND', 'TIME_ENTRY_APPEND', 'COMMENT_APPEND', 'EVIDENCE_DESCRIPTOR_APPEND',
            'INVENTORY_CONSUMPTION_APPEND',
        ];
        const errorCodes = [
            'MEASUREMENT_VERSION_CONFLICT', 'WORK_ORDER_STATE_CONFLICT', 'CHECKLIST_CAS_CONFLICT',
            'MOBILE_DEPENDENCY_FAILED', 'MOBILE_DEPENDENCY_INVALID', 'MOBILE_OPERATION_PAYLOAD_INVALID',
            'MOBILE_ENTITY_NOT_FOUND', 'MOBILE_ATTACHMENT_NOT_FOUND', 'MOBILE_ATTACHMENT_NOT_CLEARED',
            'MOBILE_ATTACHMENT_KIND_MISMATCH', 'MOBILE_AUTHORIZATION_STALE', 'TIME_ENTRY_OVERLAP',
            'INVENTORY_ITEM_NOT_FOUND', 'MATERIAL_LINE_CONFLICT', 'INVENTORY_COMMAND_CONFLICT',
            'MOBILE_OPERATION_ENTITY_TYPE_MISMATCH', 'MOBILE_OPERATION_ONLINE_ONLY',
        ];
        const totals = counters(operationStates, operations);
        const detailedTotals = Object.fromEntries(operationStates.map((state) => [state, 0]));
        const outcomes = new Map<string, { operationType: string; status: string; errorCode: string; count: number }>();
        for (const row of groupedOutcomes) {
            if (!operationStates.includes(row.status) || !Number.isSafeInteger(row._count?._all) || row._count._all < 1) {
                throw new Error('Mobile E2E sync diagnostic outcome counters are invalid');
            }
            // Only static enums leave this boundary. Unknown strings coalesce
            // without exposing arbitrary error text or operation names.
            const operationType = operationTypes.includes(row.operationType) ? row.operationType : 'OTHER';
            const errorCode = row.errorCode === null ? 'NONE'
                : errorCodes.includes(row.errorCode) ? row.errorCode : 'OTHER';
            const key = `${operationType}:${row.status}:${errorCode}`;
            const count = (outcomes.get(key)?.count ?? 0) + row._count._all;
            detailedTotals[row.status]! += row._count._all;
            if (!Number.isSafeInteger(count) || !Number.isSafeInteger(detailedTotals[row.status])) {
                throw new Error('Mobile E2E sync diagnostic outcome counters are invalid');
            }
            outcomes.set(key, { operationType, status: row.status, errorCode, count });
        }
        if (operationStates.some((state) => detailedTotals[state] !== totals[state])) {
            throw new Error('Mobile E2E sync diagnostic outcome totals disagree');
        }
        return {
            schemaVersion: 1, status: 'CAPTURED', scope: 'BASELINE', capturedAt: new Date().toISOString(),
            batches: counters(['ACCEPTED', 'PROCESSING', 'COMPLETED'], batches),
            operations: totals,
            operationOutcomes: [...outcomes.values()],
        };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, timeout: 10000 });
}

async function injectVersionConflict(config: FixtureEnvironment) {
    const manifest = readOwnedManifestV2(config);
    const scenario = manifest.fixture?.scenarios?.multipartConflict;
    if (!scenario
        || scenario.companyId !== config.companyId
        || scenario.principalId !== deterministicMobileE2eUuid(config.runNonce, 'otherTechnician')
        || scenario.facilityId !== deterministicMobileE2eUuid(config.runNonce, 'secondaryFacility')
        || scenario.workOrderId !== deterministicMobileE2eUuid(config.runNonce, 'multipartConflictWorkOrder')
        || scenario.expectedVersion !== 1
        || scenario.injectedVersion !== 2) {
        throw new Error('Mobile E2E conflict scenario manifest is incomplete');
    }
    return prisma.$transaction(async (tx) => {
        await tx.$executeRaw(Prisma.sql`LOCK TABLE "companies" IN SHARE MODE`);
        const [identity] = await tx.$queryRaw<Array<{
            database: string;
            username: string;
            serverAddress: string | null;
            serverPort: number | null;
        }>>(Prisma.sql`SELECT current_database() AS database, current_user AS username,
            inet_server_addr()::text AS "serverAddress", inet_server_port() AS "serverPort"`);
        const actualFingerprint = fingerprintIdentity(identity);
        if (!crypto.timingSafeEqual(Buffer.from(config.expectedFingerprint), Buffer.from(actualFingerprint))) {
            throw new Error('Mobile E2E database fingerprint changed before conflict injection');
        }
        assertExactOwnedCompanies(config, await tx.company.findMany({ select: { id: true, features: true } }));
        const target = await tx.workOrder.findFirst({
            where: {
                id: scenario.workOrderId,
                companyId: config.companyId,
                facilityId: scenario.facilityId,
                assignedToId: scenario.principalId,
                deletedAt: null,
            },
            select: { id: true, version: true, status: true },
        });
        if (!target || target.status !== 'OPEN' || target.version !== scenario.expectedVersion) {
            throw new Error('Mobile E2E conflict target is not at the exact expected version');
        }
        const updated = await tx.workOrder.updateMany({
            where: {
                id: target.id,
                companyId: config.companyId,
                facilityId: scenario.facilityId,
                version: scenario.expectedVersion,
                status: 'OPEN',
                deletedAt: null,
            },
            data: { version: { increment: 1 } },
        });
        if (updated.count !== 1) throw new Error('Mobile E2E conflict injection lost its exact CAS target');
        return {
            schemaVersion: 1,
            status: 'INJECTED',
            scenario: 'multipartConflict',
            workOrderId: target.id,
            fromVersion: scenario.expectedVersion,
            toVersion: scenario.injectedVersion,
        };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable, timeout: 30_000 });
}

async function verifyExactPersistence(config: FixtureEnvironment): Promise<Record<string, unknown>> {
    let stage = 'manifest';
    try {
    const manifest = readOwnedManifestV2(config);
    const facilityId = deterministicMobileE2eUuid(config.runNonce, 'facility');
    const userId = deterministicMobileE2eUuid(config.runNonce, 'technician');
    const workOrderId = deterministicMobileE2eUuid(config.runNonce, 'workOrder');
    const deviceId = deterministicMobileE2eUuid(config.runNonce, 'exact-persistence-device');
    const batchId = deterministicMobileE2eUuid(config.runNonce, 'exact-persistence-batch');
    if (manifest.fixture?.facilityId !== facilityId || manifest.fixture?.workOrderId !== workOrderId
        || manifest.fixture?.principalIds?.technician !== userId) {
        throw new Error('Exact persistence probe manifest scope is incomplete');
    }
    stage = 'load-helper';
    const { insertMobileSyncOperation } = await import('../src/services/mobileSyncPersistence');
    const types = [
        'WORK_ORDER_START', 'WORK_ORDER_PAUSE', 'WORK_ORDER_COMPLETION_SUBMIT', 'CHECKLIST_ITEM_CAS',
        'MEASUREMENT_APPEND', 'COMMENT_APPEND', 'TIME_ENTRY_APPEND', 'EVIDENCE_DESCRIPTOR_APPEND',
        'INVENTORY_CONSUMPTION_APPEND',
    ];
    const payload = { actualHours: 48 / 3600, nested: [1.2345678901234567], notes: 'exact-json-probe' };
    const { computeCanonicalPayloadHash } = await import('../src/services/mobileSyncProtocol');
    const payloadHash = computeCanonicalPayloadHash(payload);
    const deviceSessionId = deterministicMobileE2eUuid(config.runNonce, 'exact-persistence-session');
    const timestamp = new Date().toISOString();
    const rollback = new Error('EXACT_PERSISTENCE_PROBE_ROLLBACK');
    for (const scenario of ['roundtrip', 'unique', 'foreign-key', 'immutable'] as const) {
    const operationIds: string[] = [];
    try {
        await prisma.$transaction(async (tx) => {
            stage = `${scenario}:ownership`;
            await tx.$executeRaw(Prisma.sql`LOCK TABLE "companies" IN SHARE MODE`);
            const [identity] = await tx.$queryRaw<Array<{
                database: string; username: string; serverAddress: string | null; serverPort: number | null;
            }>>(Prisma.sql`SELECT current_database() AS database, current_user AS username,
                inet_server_addr()::text AS "serverAddress", inet_server_port() AS "serverPort"`);
            if (!crypto.timingSafeEqual(Buffer.from(config.expectedFingerprint), Buffer.from(fingerprintIdentity(identity)))) {
                throw new Error('Exact persistence probe database fingerprint changed');
            }
            assertExactOwnedCompanies(config, await tx.company.findMany({ select: { id: true, features: true } }));
            const owner = await tx.user.findFirst({ where: { id: userId, companyId: config.companyId }, select: { id: true } });
            const facility = await tx.facility.findFirst({ where: { id: facilityId, companyId: config.companyId }, select: { id: true } });
            if (!owner || !facility) throw new Error('Exact persistence probe owner scope is unavailable');
            stage = `${scenario}:fixture`;
            await tx.mobileDevice.create({ data: {
                id: deviceId, companyId: config.companyId, userId, installationId: `exact-${config.runNonce.slice(0, 12)}`,
                deviceName: 'Disposable exact JSON probe', platform: 'ANDROID', sessionId: deviceSessionId,
                authzFingerprint: 'rollback-only-probe', refreshExpiresAt: new Date('2099-01-01T00:00:00.000Z'), isActive: true,
            } });
            const order = types.map((_, index) => deterministicMobileE2eUuid(config.runNonce, `exact-persistence-op-${index}`));
            await tx.mobileSyncBatch.create({ data: {
                id: batchId, companyId: config.companyId, userId, deviceId, deviceSessionId, facilityId,
                protocolVersion: 2, schemaVersion: 1, authzFingerprint: 'rollback-only-probe',
                leaseId: deterministicMobileE2eUuid(config.runNonce, 'exact-persistence-lease'),
                payloadHash, operationOrder: order, clientTimestamp: new Date(timestamp),
            } });
            const scope = { companyId: config.companyId, facilityId, userId, deviceId, batchId };
            for (const [index, operationType] of types.entries()) {
                stage = `${scenario}:insert`;
                const operation = await insertMobileSyncOperation(tx, scope, {
                    opId: deterministicMobileE2eUuid(config.runNonce, `exact-persistence-op-${index}`),
                    batchId, companyId: config.companyId, facilityId, principalId: userId, deviceId,
                    idempotencyKey: deterministicMobileE2eUuid(config.runNonce, `exact-persistence-key-${index}`),
                    payloadHash, operationType, entityType: 'WorkOrder', entityId: workOrderId,
                    correctionForOperationId: null, baseVersion: null, dependencyIds: [], payload,
                    clientTimestamp: timestamp,
                } as never, index);
                operationIds.push(operation.id);
                stage = `${scenario}:readback`;
                const raw = await tx.$queryRaw<Array<{ payload: string; payloadHash: string; status: string; attemptCount: number }>>
                    (Prisma.sql`SELECT "payload"::text AS "payload", "payloadHash", "status"::text AS "status", "attemptCount"
                        FROM "mobile_sync_operations" WHERE "id" = ${operation.id} AND "companyId" = ${config.companyId}
                            AND "facilityId" = ${facilityId} AND "batchId" = ${batchId}`);
                const returnedPayload = operation.payload as Record<string, unknown> | null;
                if (raw.length !== 1 || canonicalMobileJson(JSON.parse(raw[0]!.payload) as CanonicalJsonValue) !== canonicalMobileJson(payload)
                    || raw[0]!.payloadHash !== payloadHash || raw[0]!.status !== 'ACCEPTED' || raw[0]!.attemptCount !== 0
                    || returnedPayload?.actualHours !== 48 / 3600) {
                    throw new Error('Exact persistence probe readback was not exact');
                }
            }
            if (scenario !== 'roundtrip') {
                stage = `${scenario}:negative-control`;
                let rejected = false;
                try {
                    if (scenario === 'immutable') {
                        // Only this transaction's new row is targeted; the transaction always rolls back.
                        await tx.$executeRaw(Prisma.sql`UPDATE "mobile_sync_operations" SET "payload" = '{}'::jsonb
                            WHERE "id" = ${operationIds[0]} AND "companyId" = ${config.companyId}
                                AND "facilityId" = ${facilityId} AND "batchId" = ${batchId}`);
                    } else {
                        const targetBatchId = scenario === 'unique' ? batchId
                            : deterministicMobileE2eUuid(config.runNonce, 'exact-persistence-absent-batch');
                        await insertMobileSyncOperation(tx, { ...scope, batchId: targetBatchId }, {
                            opId: scenario === 'unique' ? order[0]
                                : deterministicMobileE2eUuid(config.runNonce, 'exact-persistence-foreign-op'),
                            batchId: targetBatchId, companyId: config.companyId, facilityId, principalId: userId, deviceId,
                            idempotencyKey: `probe-${scenario}`, payloadHash, operationType: types[0],
                            entityType: 'WorkOrder', entityId: workOrderId, correctionForOperationId: null,
                            baseVersion: null, dependencyIds: [], payload, clientTimestamp: timestamp,
                        } as never, types.length);
                    }
                } catch (error) {
                    const failure = error as { statusCode?: unknown; code?: unknown; meta?: { code?: unknown } };
                    rejected = scenario === 'unique'
                        ? failure.statusCode === 409 && failure.code === 'IDEMPOTENCY_MISMATCH'
                        : failure.code === 'P2010' && failure.meta?.code === (scenario === 'foreign-key' ? '23503' : '23514');
                    if (!rejected) throw new Error('Exact persistence probe received an unexpected guard failure');
                }
                if (!rejected) throw new Error('Exact persistence probe guard did not reject its negative control');
            }
            stage = `${scenario}:rollback`;
            throw rollback;
        }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable, timeout: 15_000 });
    } catch (error) {
        if (error !== rollback) throw error;
    }
    const [deviceCount, batchCount, operationCount] = await Promise.all([
        prisma.mobileDevice.count({ where: { id: deviceId, companyId: config.companyId } }),
        prisma.mobileSyncBatch.count({ where: { id: batchId, companyId: config.companyId } }),
        prisma.mobileSyncOperation.count({ where: { id: { in: operationIds }, companyId: config.companyId } }),
    ]);
    if (deviceCount !== 0 || batchCount !== 0 || operationCount !== 0 || operationIds.length !== types.length) {
        throw new Error('Exact persistence probe rollback verification failed');
    }
    }
    return { schemaVersion: 1, status: 'PASS', payloadTypes: types.length, negativeControls: 3, rolledBackTransactions: 4 };
    } catch (error) {
        const failure = error as { code?: unknown };
        const allowed = ['P2010', 'P2002', 'P2003', 'P2028', 'MODULE_NOT_FOUND', 'ERR_REQUIRE_ESM',
            'MOBILE_PERSISTENCE_INVALID', 'IDEMPOTENCY_MISMATCH'];
        const code = typeof failure?.code === 'string' && allowed.includes(failure.code) ? failure.code : 'OTHER';
        // Only locally selected stages and allowlisted codes may leave this boundary.
        throw new Error(`mobile persistence probe unavailable (${stage}:${code})`);
    }
}

async function scopeState(config: FixtureEnvironment) {
    const manifest = JSON.parse(fs.readFileSync(config.manifestPath, 'utf8')) as {
        fixture?: { scope?: Record<string, string> };
    };
    const scope = manifest.fixture?.scope;
    if (!scope) throw new Error('Mobile E2E scope manifest is unavailable');
    const [decoyWorkOrder, unauthorizedWorkOrder, otherPrincipalWorkOrder, otherDevice, decoyDevice, decoyEvents, unauthorizedEvents] = await Promise.all([
        prisma.workOrder.findUnique({ where: { id: scope.decoyWorkOrderId }, select: { id: true, companyId: true, facilityId: true, assignedToId: true, status: true, version: true, title: true } }),
        prisma.workOrder.findUnique({ where: { id: scope.unauthorizedFacilityWorkOrderId }, select: { id: true, companyId: true, facilityId: true, assignedToId: true, status: true, version: true, title: true } }),
        prisma.workOrder.findUnique({ where: { id: scope.otherPrincipalWorkOrderId }, select: { id: true, companyId: true, facilityId: true, assignedToId: true, status: true, version: true, title: true } }),
        prisma.mobileDevice.findUnique({ where: { id: scope.otherDeviceId }, select: { id: true, companyId: true, userId: true, sessionId: true, isActive: true, revokedAt: true } }),
        prisma.mobileDevice.findUnique({ where: { id: scope.decoyDeviceId }, select: { id: true, companyId: true, userId: true, sessionId: true, isActive: true, revokedAt: true } }),
        prisma.mobileChangeEvent.aggregate({ where: { companyId: config.decoyCompanyId }, _count: true, _max: { sequence: true } }),
        prisma.mobileChangeEvent.aggregate({ where: { facilityId: scope.unauthorizedFacilityId }, _count: true, _max: { sequence: true } }),
    ]);
    if (!decoyWorkOrder || !unauthorizedWorkOrder || !otherPrincipalWorkOrder || !otherDevice || !decoyDevice) {
        throw new Error('Mobile E2E cross-scope sentinel rows are missing');
    }
    return {
        schemaVersion: 1,
        decoyWorkOrder,
        unauthorizedWorkOrder,
        otherPrincipalWorkOrder,
        otherDevice,
        decoyDevice,
        decoyChangeFeed: { count: decoyEvents._count, maxSequence: decoyEvents._max.sequence?.toString() ?? '0' },
        unauthorizedChangeFeed: { count: unauthorizedEvents._count, maxSequence: unauthorizedEvents._max.sequence?.toString() ?? '0' },
    };
}

function jpegHasExif(bytes: Buffer): boolean {
    return bytes.includes(Buffer.from('Exif\0\0', 'binary'))
        || bytes.includes(Buffer.from('GPSInfo', 'ascii'))
        || bytes.includes(Buffer.from('GPSLatitude', 'ascii'))
        || bytes.includes(Buffer.from('GPSLongitude', 'ascii'));
}

function canonicalNativeSet<T>(values: T[], select: (value: T) => Record<string, unknown>): string {
    return JSON.stringify(values.map(select)
        .sort((left, right) => JSON.stringify(left).localeCompare(JSON.stringify(right))));
}

type NativeBatchOperationEvidence = {
    id: string;
    opId: string;
    batchId: string;
    companyId: string;
    facilityId: string;
    userId: string;
    deviceId: string;
    idempotencyKey: string;
    payload: unknown;
    payloadHash: string;
    batchOrder: number;
    entityId: string;
    operationType: string;
    status: string;
    errorCode: string | null;
};

type NativeBatchEvidence = {
    id: string;
    companyId: string;
    facilityId: string;
    userId: string;
    deviceId: string;
    protocolVersion: number;
    schemaVersion: number;
    payloadHash: string;
    operationOrder: unknown;
    status: string;
    completedAt: Date | null;
};

type NativeRunScenarioExpectation = NativeScenarioExpectation & { deviceId: string };

export function assertExactNativeBatchEvidence(
    operations: NativeBatchOperationEvidence[],
    batches: NativeBatchEvidence[],
    expectation: NativeRunScenarioExpectation,
): void {
    const expectedOperations = canonicalNativeSet(expectation.operationSet, (value) => ({
        entityId: value.entityId,
        operationType: value.operationType,
        status: value.status,
        errorCode: value.errorCode,
    }));
    const observedOperations = canonicalNativeSet(operations, (value) => ({
        entityId: value.entityId,
        operationType: value.operationType,
        status: value.status,
        errorCode: value.errorCode,
    }));
    // Fixed categories localize a failed gate without logging row values or exceptions.
    const fail = (reason: 'BATCH_COUNT' | 'OPERATION_COUNT' | 'OPERATION_SET'
        | 'OPERATION_IDENTITY' | 'OPERATION_SCOPE' | 'OPERATION_BATCH'
        | 'OPERATION_PAYLOAD_HASH_FORMAT' | 'OPERATION_PAYLOAD_HASH_CANONICALIZATION' | 'OPERATION_PAYLOAD_HASH_MISMATCH'
        | 'BATCH_IDENTITY' | 'BATCH_SCOPE' | 'BATCH_PROTOCOL' | 'BATCH_PAYLOAD_HASH'
        | 'BATCH_COMPLETION' | 'BATCH_EXECUTION_ORDER' | 'BATCH_WIRE_ORDER'): never => {
        throw new Error(`Native batch evidence is not exact: ${reason}`);
    };
    const batchIds = new Set(batches.map(({ id }) => id));
    if (batches.length !== expectation.completedBatchCount || batchIds.size !== batches.length) fail('BATCH_COUNT');
    if (operations.length !== expectation.operationSet.length) fail('OPERATION_COUNT');
    if (observedOperations !== expectedOperations) fail('OPERATION_SET');
    for (const operation of operations) {
        if (!UUID_PATTERN.test(operation.id) || !UUID_PATTERN.test(operation.opId)
            || !UUID_PATTERN.test(operation.idempotencyKey)) fail('OPERATION_IDENTITY');
        if (operation.companyId !== expectation.companyId || operation.facilityId !== expectation.facilityId
            || operation.userId !== expectation.principalId || operation.deviceId !== expectation.deviceId) fail('OPERATION_SCOPE');
        if (!batchIds.has(operation.batchId)) fail('OPERATION_BATCH');
        if (!SHA256_PATTERN.test(operation.payloadHash) || operation.payloadHash === '0'.repeat(64)) fail('OPERATION_PAYLOAD_HASH_FORMAT');
        let payloadHash = '';
        try { payloadHash = computeFixtureCanonicalPayloadHash(operation.payload as CanonicalJsonValue); }
        catch { fail('OPERATION_PAYLOAD_HASH_CANONICALIZATION'); }
        if (payloadHash !== operation.payloadHash) {
            // Only a static operation category leaves this test-only boundary.
            // Never emit identifiers, payload keys/values, hashes or raw exceptions.
            throw new Error(`Native batch evidence is not exact: OPERATION_PAYLOAD_HASH_MISMATCH:${nativeHashOperationCategory(operation.operationType)}`);
        }
    }
    for (const batch of batches) {
        const batchOperations = operations.filter((operation) => operation.batchId === batch.id)
            .sort((left, right) => left.batchOrder - right.batchOrder);
        const orderedOpIds = batchOperations.map(({ opId }) => opId);
        if (!UUID_PATTERN.test(batch.id)) fail('BATCH_IDENTITY');
        if (batch.companyId !== expectation.companyId || batch.facilityId !== expectation.facilityId
            || batch.userId !== expectation.principalId || batch.deviceId !== expectation.deviceId) fail('BATCH_SCOPE');
        if (batch.protocolVersion !== 2 || batch.schemaVersion !== 1) fail('BATCH_PROTOCOL');
        // This persisted value attests the full accepted wire batch. Lease tokens
        // and signatures are not stored; only operation payload hashes are recomputed.
        if (!SHA256_PATTERN.test(batch.payloadHash) || batch.payloadHash === '0'.repeat(64)) fail('BATCH_PAYLOAD_HASH');
        if (batch.status !== 'COMPLETED' || !(batch.completedAt instanceof Date)
            || !Number.isFinite(batch.completedAt.getTime())) fail('BATCH_COMPLETION');
        if (batchOperations.length < 1 || batchOperations.some((operation, index) =>
            operation.deviceId !== batch.deviceId || operation.batchOrder !== index)) fail('BATCH_EXECUTION_ORDER');
        if (!Array.isArray(batch.operationOrder)
            || JSON.stringify(batch.operationOrder) !== JSON.stringify(orderedOpIds)) fail('BATCH_WIRE_ORDER');
    }
}

export function nativeHashOperationCategory(operationType: string): string {
    const categories = [
        'WORK_ORDER_START', 'WORK_ORDER_PAUSE', 'WORK_ORDER_COMPLETION_SUBMIT', 'CHECKLIST_ITEM_CAS',
        'MEASUREMENT_APPEND', 'TIME_ENTRY_APPEND', 'COMMENT_APPEND', 'EVIDENCE_DESCRIPTOR_APPEND',
        'INVENTORY_CONSUMPTION_APPEND',
    ];
    return categories.includes(operationType) ? operationType : 'OTHER';
}

export function classifyNativePayloadReadback(
    storedHash: string,
    projectedPayload: unknown,
    rawPayload: unknown,
): 'EXACT' | 'READ_PROJECTION_CHANGED' | 'STORED_PAYLOAD_MISMATCH' | 'READBACK_UNAVAILABLE' {
    if (typeof rawPayload !== 'string' || rawPayload.length > 1_048_576) return 'READBACK_UNAVAILABLE';
    try {
        const rawHash = computeFixtureCanonicalPayloadHash(JSON.parse(rawPayload) as CanonicalJsonValue);
        if (rawHash !== storedHash) return 'STORED_PAYLOAD_MISMATCH';
        return computeFixtureCanonicalPayloadHash(projectedPayload as CanonicalJsonValue) === storedHash
            ? 'EXACT' : 'READ_PROJECTION_CHANGED';
    } catch {
        return 'READBACK_UNAVAILABLE';
    }
}

type NativeApprovalScenario = {
    companyId?: string;
    principalId?: string;
    deviceId?: string;
    facilityId?: string;
    workOrderId?: string;
    maintenanceRecordId?: string;
    expectedVersion?: number;
    command?: string;
    expectedReviewStatus?: string;
};

type NativeReviewReceiptEvidence = {
    id: string;
    companyId: string;
    facilityId: string;
    workOrderId: string;
    maintenanceRecordId: string;
    userId: string;
    deviceId: string;
    idempotencyKey: string;
    requestHash: string;
    command: string;
    reviewStatus: string;
    expectedVersion: number;
    response: unknown;
    responseHash: string;
    reviewedAt: Date;
};

export function assertExactNativeReviewReceiptEvidence(
    receipts: NativeReviewReceiptEvidence[],
    scenario: NativeApprovalScenario,
): void {
    const receipt = receipts[0];
    const response = receipt && isRecord(receipt.response)
        && Object.keys(receipt.response).sort().join(',') === 'replayed,review'
        && receipt.response.replayed === false
        && isRecord(receipt.response.review)
        && Object.keys(receipt.response.review).sort().join(',')
            === 'command,expectedVersion,recordId,reviewedAt,status,workOrderId'
        ? receipt.response as {
            replayed: false;
            review: {
                workOrderId: unknown; recordId: unknown; command: unknown; status: unknown;
                expectedVersion: unknown; reviewedAt: unknown;
            };
        }
        : null;
    const reviewedAt = receipt?.reviewedAt instanceof Date && Number.isFinite(receipt.reviewedAt.getTime())
        ? receipt.reviewedAt.toISOString()
        : null;
    const request = receipt ? {
        workOrderId: scenario.workOrderId,
        protocolVersion: 2,
        schemaVersion: 1,
        facilityId: scenario.facilityId,
        command: scenario.command,
        expectedVersion: scenario.expectedVersion,
        idempotencyKey: receipt.idempotencyKey,
    } : null;
    if (receipts.length !== 1 || !receipt || !response || !request
        || !UUID_PATTERN.test(receipt.id)
        || receipt.deviceId !== scenario.deviceId
        || !UUID_PATTERN.test(receipt.idempotencyKey)
        || receipt.companyId !== scenario.companyId
        || receipt.facilityId !== scenario.facilityId
        || receipt.workOrderId !== scenario.workOrderId
        || receipt.maintenanceRecordId !== scenario.maintenanceRecordId
        || receipt.userId !== scenario.principalId
        || receipt.command !== scenario.command
        || receipt.reviewStatus !== scenario.expectedReviewStatus
        || receipt.expectedVersion !== scenario.expectedVersion
        || receipt.requestHash !== computeFixtureCanonicalPayloadHash(request as CanonicalJsonValue)
        || receipt.responseHash !== computeFixtureCanonicalPayloadHash(response as CanonicalJsonValue)
        || reviewedAt === null
        || response.replayed !== false
        || response.review.workOrderId !== scenario.workOrderId
        || response.review.recordId !== scenario.maintenanceRecordId
        || response.review.command !== scenario.command
        || response.review.status !== scenario.expectedReviewStatus
        || response.review.expectedVersion !== scenario.expectedVersion
        || response.review.reviewedAt !== reviewedAt) {
        throw new Error('Native review receipt evidence is not exact');
    }
}

function assertNativeScenarioEvidence(
    operations: Array<{ entityId: string; operationType: string; status: string; errorCode: string | null }>,
    recoveryReceipts: Array<{
        originalOperationId: string; successorOperationId: string | null; action: string; outcome: string;
    }>,
    reviewReceipts: NativeReviewReceiptExpectation[],
    completedBatchCount: number,
    expectation: NativeScenarioExpectation,
): void {
    const operationShape = (value: NativeOperationExpectation) => ({
        entityId: value.entityId, operationType: value.operationType, status: value.status, errorCode: value.errorCode,
    });
    const recoveryShape = (value: NativeRecoveryReceiptExpectation) => ({
        originalOperationId: value.originalOperationId, successorOperationId: value.successorOperationId,
        action: value.action, outcome: value.outcome,
    });
    const reviewShape = (value: NativeReviewReceiptExpectation) => ({
        workOrderId: value.workOrderId, maintenanceRecordId: value.maintenanceRecordId,
        command: value.command, reviewStatus: value.reviewStatus, expectedVersion: value.expectedVersion,
    });
    if (canonicalNativeSet(operations, operationShape) !== canonicalNativeSet(expectation.operationSet, operationShape)) {
        throw new Error('Native scenario operation set is not exact');
    }
    if (canonicalNativeSet(recoveryReceipts, recoveryShape)
            !== canonicalNativeSet(expectation.receiptSet.recovery, recoveryShape)
        || canonicalNativeSet(reviewReceipts, reviewShape)
            !== canonicalNativeSet(expectation.receiptSet.review, reviewShape)) {
        throw new Error('Native scenario receipt set is not exact');
    }
    if (completedBatchCount !== expectation.completedBatchCount) {
        throw new Error('Native scenario batch set is not exact');
    }
}

async function verifyNativeConvergence(config: FixtureEnvironment) {
    const startedAt = new Date(process.env.NERYTH_MOBILE_E2E_NATIVE_STARTED_AT || '');
    const scenarioName = process.env.NERYTH_MOBILE_E2E_NATIVE_SCENARIO || 'baseline';
    const expectedReading = Number(process.env.NERYTH_MOBILE_E2E_EXPECTED_READING || '');
    const expectedAttachmentHash = process.env.NERYTH_MOBILE_E2E_EXPECTED_ATTACHMENT_SHA256 || '';
    if (!Number.isFinite(startedAt.getTime())
        || (scenarioName === 'baseline'
            && (expectedReading !== 101 || !/^[0-9a-f]{64}$/.test(expectedAttachmentHash)))) {
        throw new Error('Native convergence verifier inputs are invalid');
    }
    const manifest = readOwnedManifestV2(config);
    const fixture = manifest.fixture;
    const expectation = fixture?.scenarios?.nativeVerification?.[scenarioName];
    const expectationEntityIds = expectation
        ? new Set([expectation.workOrderId, expectation.assetId, ...(expectation.checklistItemIds ?? [])])
        : new Set<string>();
    if (!fixture?.facilityId || !fixture.assetId || !fixture.workOrderId
        || fixture.checklistItemIds?.length !== 3 || !fixture.principalIds?.technician || !fixture.principalIds.manager
        || !expectation || expectation.companyId !== config.companyId
        || typeof expectation.principalId !== 'string' || typeof expectation.facilityId !== 'string'
        || typeof expectation.workOrderId !== 'string' || typeof expectation.assetId !== 'string'
        || !Array.isArray(expectation.checklistItemIds)
        || expectation.checklistItemIds.some((id) => typeof id !== 'string')
        || !Array.isArray(expectation.operationSet)
        || expectation.operationSet.some((entry) => !expectationEntityIds.has(entry?.entityId)
            || typeof entry.operationType !== 'string' || entry.operationType.length === 0
            || typeof entry.status !== 'string' || entry.status.length === 0
            || !(entry.errorCode === null || (typeof entry.errorCode === 'string' && entry.errorCode.length > 0)))
        || !Array.isArray(expectation.receiptSet?.recovery)
        || !Array.isArray(expectation.receiptSet?.review)
        || expectation.receiptSet.recovery.some((entry) => typeof entry?.originalOperationId !== 'string'
            || entry.originalOperationId.length === 0
            || !(entry.successorOperationId === null
                || (typeof entry.successorOperationId === 'string' && entry.successorOperationId.length > 0))
            || typeof entry.action !== 'string' || entry.action.length === 0
            || typeof entry.outcome !== 'string' || entry.outcome.length === 0)
        || expectation.receiptSet.review.some((entry) => entry?.workOrderId !== expectation.workOrderId
            || typeof entry.maintenanceRecordId !== 'string' || entry.maintenanceRecordId.length === 0
            || typeof entry.command !== 'string' || entry.command.length === 0
            || typeof entry.reviewStatus !== 'string' || entry.reviewStatus.length === 0
            || !Number.isSafeInteger(entry.expectedVersion) || entry.expectedVersion < 1)
        || !Number.isSafeInteger(expectation.completedBatchCount) || expectation.completedBatchCount < 0) {
        throw new Error('Native convergence fixture manifest is incomplete');
    }
    const operations = await prisma.mobileSyncOperation.findMany({
        where: {
            companyId: config.companyId,
            facilityId: expectation.facilityId,
            userId: expectation.principalId,
            createdAt: { gte: startedAt },
        },
        orderBy: [{ createdAt: 'asc' }, { batchOrder: 'asc' }],
    });
    if (operations.some((operation) => operation.attemptCount < 1 || operation.processedAt === null)
        || new Set(operations.map(({ opId }) => opId)).size !== operations.length
        || new Set(operations.map(({ idempotencyKey }) => idempotencyKey)).size !== operations.length) {
        throw new Error('Native sync operation convergence is not exact');
    }
    const batches = await prisma.mobileSyncBatch.findMany({
        where: {
            companyId: config.companyId,
            facilityId: expectation.facilityId,
            userId: expectation.principalId,
            acceptedAt: { gte: startedAt },
        },
    });
    const [recoveryReceipts, reviewReceipts] = await Promise.all([
        prisma.mobileSyncRecoveryReceipt.findMany({
            where: {
                companyId: config.companyId,
                facilityId: expectation.facilityId,
                userId: expectation.principalId,
                createdAt: { gte: startedAt },
            },
            select: {
                originalOperationId: true, successorOperationId: true, action: true, outcome: true,
                createdAt: true,
            },
        }),
        prisma.mobileWorkOrderReviewReceipt.findMany({
            where: {
                companyId: config.companyId,
                facilityId: expectation.facilityId,
                userId: expectation.principalId,
                createdAt: { gte: startedAt },
            },
        }),
    ]);
    const observedDeviceIds = new Set([
        ...operations.map(({ deviceId }) => deviceId),
        ...batches.map(({ deviceId }) => deviceId),
        ...reviewReceipts.map(({ deviceId }) => deviceId),
    ]);
    const expectedPlatform = config.nativePlatform === 'IOS_SIMULATOR'
        ? 'IOS'
        : config.nativePlatform === 'ANDROID_EMULATOR'
            ? 'ANDROID'
            : null;
    const observedDeviceId = observedDeviceIds.size === 1 ? [...observedDeviceIds][0] : null;
    const runDevice = observedDeviceId ? await prisma.mobileDevice.findFirst({
        where: {
            id: observedDeviceId,
            companyId: config.companyId,
            userId: expectation.principalId,
            createdAt: { gte: startedAt },
        },
        select: { id: true, platform: true, isActive: true, revokedAt: true, revokeReason: true,
            createdAt: true },
    }) : null;
    const expectsPostLogout = config.nativePlatform === 'IOS_SIMULATOR'
        && ['multipartConflict', 'approval'].includes(scenarioName);
    if (!expectedPlatform || !runDevice || runDevice.platform !== expectedPlatform
        || (!expectsPostLogout && (runDevice.isActive !== true || runDevice.revokedAt !== null))) {
        const classification = classifyNativeDeviceIdentity({
            observedDeviceCount: observedDeviceIds.size,
            expectedPlatform,
            runDevice,
        }) ?? 'DEVICE_STATE_INCONSISTENT';
        const scenario = ['baseline', 'multipartConflict', 'approval'].includes(scenarioName) ? scenarioName : 'UNKNOWN';
        throw new Error(`Native run device identity is not exact scenario=${scenario} verifier=${classification}`);
    }
    const runExpectation: NativeRunScenarioExpectation = {
        ...expectation,
        deviceId: runDevice.id,
    };
    try {
        assertExactNativeBatchEvidence(operations, batches, runExpectation);
    } catch (error) {
        if (error instanceof Error && error.message.startsWith('Native batch evidence is not exact: OPERATION_PAYLOAD_HASH_MISMATCH:')) {
            let classification: ReturnType<typeof classifyNativePayloadReadback> = 'READBACK_UNAVAILABLE';
            try {
                const affected = operations.find((operation) =>
                    computeFixtureCanonicalPayloadHash(operation.payload as CanonicalJsonValue) !== operation.payloadHash);
                if (affected) {
                    const rows = await prisma.$queryRaw<Array<{ payloadText: string }>>(Prisma.sql`
                        SELECT "payload"::text AS "payloadText"
                        FROM "mobile_sync_operations"
                        WHERE "companyId" = ${config.companyId}
                          AND "facilityId" = ${expectation.facilityId}
                          AND "userId" = ${expectation.principalId}
                          AND "deviceId" = ${runExpectation.deviceId}
                          AND "id" = ${affected.id}
                    `);
                    if (rows.length === 1) classification = classifyNativePayloadReadback(
                        affected.payloadHash, affected.payload, rows[0]!.payloadText,
                    );
                }
            } catch {
                // This diagnostic must never expose SQL errors or turn a failed gate green.
            }
            throw new Error(`${error.message}:${classification}`);
        }
        throw error;
    }
    assertNativeScenarioEvidence(
        operations.map(({ entityId, operationType, status, errorCode }) => ({ entityId, operationType, status, errorCode })),
        recoveryReceipts.map(({ originalOperationId, successorOperationId, action, outcome }) => ({ originalOperationId, successorOperationId, action, outcome })),
        reviewReceipts.map((receipt) => ({
            workOrderId: receipt.workOrderId,
            maintenanceRecordId: receipt.maintenanceRecordId,
            command: receipt.command,
            reviewStatus: receipt.reviewStatus,
            expectedVersion: receipt.expectedVersion,
        })),
        batches.length,
        expectation,
    );
    if (expectsPostLogout && runDevice) {
        const { residualRefreshStateCount, activePushTokenCount, auditRows } = await readNativeLogoutProofForRun(prisma, {
            companyId: config.companyId, principalId: expectation.principalId, deviceId: runDevice.id, startedAt,
        });
        const evidenceTimes = [
            ...operations.flatMap(({ createdAt, processedAt, updatedAt }) => [createdAt, processedAt, updatedAt]),
            ...batches.flatMap(({ acceptedAt, completedAt, updatedAt }) => [acceptedAt, completedAt, updatedAt]),
            ...recoveryReceipts.map(({ createdAt }) => createdAt),
            ...reviewReceipts.map(({ createdAt }) => createdAt),
        ];
        assertNativePostScenarioLogout({ nativePlatform: config.nativePlatform, scenarioName, startedAt,
            now: new Date(), device: runDevice, evidenceTimes, activePushTokenCount, residualRefreshStateCount, auditRows });
    }
    if (scenarioName !== 'baseline') {
        if (scenarioName === 'multipartConflict') {
            const conflict = fixture.scenarios?.multipartConflict;
            const target = conflict?.workOrderId
                ? await prisma.workOrder.findUnique({ where: { id: conflict.workOrderId }, select: { version: true, status: true } })
                : null;
            if (!target || target.status !== 'OPEN' || target.version !== conflict?.injectedVersion) {
                throw new Error('Native conflict target did not preserve the injected server version');
            }
        }
        if (scenarioName === 'approval') {
            const approval = fixture.scenarios?.approval;
            assertExactNativeReviewReceiptEvidence(reviewReceipts, {
                ...(approval ?? {}),
                deviceId: runExpectation.deviceId,
            });
            const reviewed = approval?.workOrderId && approval.maintenanceRecordId
                ? await prisma.workOrder.findFirst({
                    where: {
                        id: approval.workOrderId,
                        companyId: config.companyId,
                        facilityId: approval.facilityId,
                        maintenanceRecordId: approval.maintenanceRecordId,
                    },
                    select: {
                        status: true,
                        version: true,
                        maintenanceRecord: { select: { status: true, approvedById: true, approvedAt: true } },
                    },
                })
                : null;
            if (!reviewed || reviewed.status !== 'COMPLETED' || reviewed.version !== approval?.expectedVersion
                || reviewed.maintenanceRecord?.status !== 'APPROVED'
                || reviewed.maintenanceRecord.approvedById !== approval?.principalId
                || !reviewed.maintenanceRecord.approvedAt) {
                throw new Error('Native approval scenario did not converge to an exact reviewed record');
            }
        }
        return {
            schemaVersion: 1,
            status: 'PASS',
            scenario: scenarioName,
            batches: { completed: batches.length },
            operations: { observed: operations.length },
            receipts: { recovery: recoveryReceipts.length, review: reviewReceipts.length },
        };
    }
    const [workOrder, checklist, part, readings, activityCount] = await Promise.all([
        prisma.workOrder.findUnique({ where: { id: fixture.workOrderId }, select: {
            status: true, version: true, assignedToId: true, completedById: true, completedDate: true,
        } }),
        prisma.workOrderChecklist.findMany({ where: { id: { in: fixture.checklistItemIds } }, orderBy: { sortOrder: 'asc' } }),
        prisma.part.findUnique({ where: { id: fixture.assetId }, select: { currentRunningHours: true, version: true } }),
        prisma.runningHoursLog.findMany({ where: {
            companyId: config.companyId, partId: fixture.assetId, recordedById: fixture.principalIds.technician,
            createdAt: { gte: startedAt },
        } }),
        prisma.activityLog.count({ where: {
            companyId: config.companyId, facilityId: fixture.facilityId,
            userId: fixture.principalIds.technician, category: 'MOBILE_SYNC', outcome: 'APPLIED',
            createdAt: { gte: startedAt },
        } }),
    ]);
    if (!workOrder || workOrder.status !== 'COMPLETED' || workOrder.version !== 3
        || workOrder.assignedToId !== fixture.principalIds.technician
        || workOrder.completedById !== fixture.principalIds.technician || !workOrder.completedDate
        || checklist.length !== 3 || checklist.some((item) => !item.isCompleted
            || item.completedById !== fixture.principalIds!.technician || !item.completedAt)
        || !part || part.currentRunningHours !== expectedReading || part.version !== 2
        || readings.length !== 1 || readings[0]!.reading !== expectedReading
        || activityCount !== operations.length) {
        throw new Error('Native work, checklist, meter or audit mutation is not exact');
    }
    const evidenceOperation = operations.find(({ operationType }) => operationType === 'EVIDENCE_DESCRIPTOR_APPEND');
    const attachmentId = evidenceOperation && typeof (evidenceOperation.payload as Record<string, unknown>).attachmentId === 'string'
        ? String((evidenceOperation.payload as Record<string, unknown>).attachmentId)
        : null;
    if (!attachmentId) throw new Error('Native evidence operation lacks an attachment ID');
    const attachment = await prisma.mobileAttachmentUpload.findFirst({
        where: { id: attachmentId, companyId: config.companyId, facilityId: fixture.facilityId,
            userId: fixture.principalIds.technician },
    });
    if (!attachment || attachment.state !== 'AVAILABLE' || attachment.scannerStatus !== 'CLEAN'
        || attachment.detectedMimeType !== 'image/jpeg' || attachment.declaredMimeType !== 'image/jpeg'
        || attachment.declaredSha256 !== attachment.observedSha256 || !attachment.observedSha256
        || attachment.providerLifecycle !== 'OBJECT' || !attachment.finalizedObjectAt) {
        throw new Error('Native attachment state, scanner or hash is not exact');
    }
    const objectPath = resolveNativeAttachmentObjectPath(fs.realpathSync(config.storageRoot), attachment.objectKey);
    const stat = fs.lstatSync(objectPath);
    if (!stat.isFile() || stat.isSymbolicLink() || (stat.mode & 0o777) !== 0o600) {
        throw new Error('Native attachment object is unsafe');
    }
    const objectBytes = fs.readFileSync(objectPath);
    const observedHash = crypto.createHash('sha256').update(objectBytes).digest('hex');
    if (observedHash !== attachment.observedSha256
        || objectBytes[0] !== 0xff || objectBytes[1] !== 0xd8
        || objectBytes[2] !== 0xff || jpegHasExif(objectBytes)) {
        throw new Error('Native attachment bytes, hash or EXIF boundary is invalid');
    }
    const hashStatus = validateNativeAttachmentHash({
        expectedSha256: expectedAttachmentHash,
        observedSha256: observedHash,
        nativePlatform: config.nativePlatform,
        discoverySentinel: process.env.NERYTH_MOBILE_E2E_CAMERA_HASH_DISCOVERY,
    });
    const operationChangeEvents = await readNativeChangeEventsForRun(prisma, {
        companyId: config.companyId,
        facilityId: fixture.facilityId,
        startedAt,
        workOrderId: fixture.workOrderId,
        checklistItemIds: fixture.checklistItemIds,
        assetId: fixture.assetId,
    });
    const changeCoverage = assertNativeChangeEventOperationIds(
        operations.map(({ id, operationType }) => ({ id, operationType })),
        operationChangeEvents,
        { assigneeUserId: fixture.principalIds.technician, requesterUserId: fixture.principalIds.manager },
    );
    return {
        schemaVersion: 1,
        status: hashStatus,
        batches: { completed: batches.length },
        operations: { applied: operations.length, uniqueMutations: operations.length },
        workOrder: { status: workOrder.status, version: workOrder.version },
        checklist: { completed: checklist.length, revisions: checklist.length },
        meter: { reading: part.currentRunningHours, version: part.version, appendCount: readings.length },
        attachment: {
            id: attachment.id, state: attachment.state, scannerStatus: attachment.scannerStatus,
            sha256: observedHash, exifPresent: false, plaintextBytes: objectBytes.byteLength,
        },
        audit: {
            applied: activityCount,
            changeEvents: changeCoverage.totalEvents,
            distinctChangeOperationIds: changeCoverage.observedOperationIds.length,
            expectedOperationIds: changeCoverage.expectedOperationIds,
            observedOperationIds: changeCoverage.observedOperationIds,
            multiplicities: changeCoverage.multiplicities,
        },
    };
}

async function main(): Promise<void> {
    const mode = process.argv[2];
    if (mode === 'fingerprint') {
        assertLoopbackDisposableDatabase(process.env.DATABASE_URL || '');
        process.stdout.write(`${await databaseFingerprint()}\n`);
        return;
    }
    const config = validateMobileE2eFixtureEnvironment(process.env, mode || '');
    if (mode === 'account-contract') {
        process.stdout.write(`${JSON.stringify(buildMobileE2ePaidAccountFixture(
            config.runNonce,
            config.companyId,
            'PRIMARY',
        ))}\n`);
        return;
    }
    await assertFingerprint(config.expectedFingerprint);
    if (mode === 'create') process.stdout.write(`${JSON.stringify(await create(config))}\n`);
    else if (mode === 'cleanup') await cleanup(config);
    else if (mode === 'inject-version-conflict') {
        process.stdout.write(`${JSON.stringify(await injectVersionConflict(config))}\n`);
    }
    else if (mode === 'verify-zero') process.stdout.write(`${JSON.stringify(await verifyZero(config))}\n`);
    else if (mode === 'scope-state') process.stdout.write(`${JSON.stringify(await scopeState(config))}\n`);
    else if (mode === 'sync-state') process.stdout.write(`${JSON.stringify(await readMobileE2eSyncState(
        config, process.env.NERYTH_MOBILE_E2E_NATIVE_STARTED_AT || '',
    ))}\n`);
    else if (mode === 'verify-native') process.stdout.write(`${JSON.stringify(await verifyNativeConvergence(config))}\n`);
    else if (mode === 'verify-exact-persistence') process.stdout.write(`${JSON.stringify(await verifyExactPersistence(config))}\n`);
    else if (mode === 'prove-foreign-cleanup-rejection') {
        process.stdout.write(`${JSON.stringify(await proveForeignCompanyCleanupRejection(config))}\n`);
    } else throw new Error('Usage: ts-node prisma/mobile-e2e-fixture.ts <fingerprint|account-contract|create|cleanup|inject-version-conflict|verify-zero|scope-state|sync-state|verify-native|verify-exact-persistence|prove-foreign-cleanup-rejection>');
}

if (require.main === module) {
    main().catch((error) => {
        const mode = process.argv[2];
        const bounded = mode === 'sync-state' ? 'sync diagnostic unavailable'
            : mode === 'verify-exact-persistence' ? (error instanceof Error
                && /^mobile persistence probe unavailable \([a-z:-]+:[A-Z0-9_]+\)$/.test(error.message)
                ? error.message : 'mobile persistence probe unavailable')
                : error instanceof Error ? error.message : 'unknown error';
        process.stderr.write(`mobile E2E fixture failed: ${bounded}\n`);
        process.exitCode = 1;
    }).finally(async () => prisma.$disconnect());
}
