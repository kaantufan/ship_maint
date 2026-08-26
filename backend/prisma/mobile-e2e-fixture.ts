import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import bcrypt from 'bcryptjs';
import { Prisma, PrismaClient, Sector, UserRole, UserStatus } from '@prisma/client';
import {
    assertNativeChangeEventOperationIds,
    readNativeChangeEventsForRun,
    resolveNativeAttachmentObjectPath,
    validateNativeAttachmentHash,
} from '../src/services/mobileE2eVerification';

const prisma = new PrismaClient();
const MODE_SENTINEL = 'NERYTH_DISPOSABLE_MOBILE_E2E';
const AUDIT_SENTINEL = 'NERYTH_DISPOSABLE_AUDIT';
const DATABASE_PREFIX = 'neryth_mobile_push_race_';

type FixtureEnvironment = {
    runNonce: string;
    companyId: string;
    decoyCompanyId: string;
    companyIds: string[];
    password: string;
    databaseUrl: string;
    expectedFingerprint: string;
    manifestPath: string;
    uploadHostname: string;
    uploadOrigin: string;
    storageRoot: string;
};

function deterministicUuid(runNonce: string, label: string): string {
    const bytes = crypto.createHash('sha256').update(`${runNonce}\u0000${label}`).digest().subarray(0, 16);
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = bytes.toString('hex');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

type MobileE2eTenantRole = 'PRIMARY' | 'DECOY';

const PAID_ACCESS_START = '2026-01-01T00:00:00.000Z';
const PAID_ACCESS_END = '2099-01-01T00:00:00.000Z';

/**
 * Canonical paid account graph for disposable mobile tests. Keeping this pure
 * lets the contract suite prove that fixture data remains accepted by the
 * production account-access classifier without touching PostgreSQL.
 */
export function buildMobileE2ePaidAccountFixture(
    runNonce: string,
    companyId: string,
    tenantRole: MobileE2eTenantRole,
) {
    const startedAt = new Date(PAID_ACCESS_START);
    const currentPeriodEnd = new Date(PAID_ACCESS_END);
    const subscription = {
        id: deterministicUuid(runNonce, tenantRole === 'PRIMARY' ? 'subscription' : 'decoy-subscription'),
        companyId,
        planCode: 'enterprise',
        status: 'ACTIVE' as const,
        source: 'ADMIN' as const,
        provider: 'MANUAL' as const,
        startedAt,
        trialStartedAt: null,
        trialEndsAt: null,
        readOnlyEndsAt: null,
        currentPeriodStart: startedAt,
        currentPeriodEnd,
        cancelAtPeriodEnd: false,
        canceledAt: null,
        endedAt: null,
        version: 1,
    };
    return {
        companyMirror: {
            isActive: true,
            status: 'active',
            subscriptionStartDate: startedAt,
            subscriptionEndDate: currentPeriodEnd,
            trialEndsAt: null,
            suspendedAt: null,
        },
        subscription,
        receipt: {
            subscriptionId: subscription.id,
            status: subscription.status,
            source: subscription.source,
        },
    };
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
    const companyId = environment.AUDIT_COMPANY_ID || '';
    const password = environment.AUDIT_USER_PASSWORD || '';
    const databaseUrl = environment.DATABASE_URL || '';
    const expectedFingerprint = environment.AUDIT_DB_FINGERPRINT || '';
    const manifestPath = environment.NERYTH_MOBILE_E2E_MANIFEST || '';
    const uploadHostname = (environment.NERYTH_MOBILE_E2E_UPLOAD_HOSTNAME || '').toLowerCase().replace(/\.$/, '');
    const uploadOrigin = environment.NERYTH_MOBILE_E2E_UPLOAD_ORIGIN || '';
    const storageRoot = environment.NERYTH_MOBILE_E2E_STORAGE_ROOT || '';
    if (!/^[0-9a-f]{32,64}$/.test(runNonce)) throw new Error('Mobile E2E fixture run nonce is invalid');
    if (companyId !== deterministicUuid(runNonce, 'company')) throw new Error('Mobile E2E company ID is not run-owned');
    if (['create', 'cleanup', 'prove-foreign-cleanup-rejection'].includes(mode) && password.length < 20) {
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
    const decoyCompanyId = deterministicUuid(runNonce, 'decoy-company');
    return {
        runNonce, companyId, decoyCompanyId, companyIds: [companyId, decoyCompanyId].sort(),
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

function expectedTenantRole(config: FixtureEnvironment, companyId: string): 'PRIMARY' | 'DECOY' | null {
    if (companyId === config.companyId) return 'PRIMARY';
    if (companyId === config.decoyCompanyId) return 'DECOY';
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
        await tx.workOrderChecklist.deleteMany({ where: { companyId: { in: config.companyIds } } });
        await tx.workOrder.deleteMany({ where: { companyId: { in: config.companyIds } } });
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
    const foreignCompanyId = deterministicUuid(config.runNonce, 'foreign-company');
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
    if (!rejected || ownedAfter !== 2 || foreignAfter !== 1 || changeEventsAfter !== changeEventsBefore) {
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
        devices: await prisma.mobileDevice.count(),
        pushTokens: await prisma.mobilePushToken.count(),
        syncBatches: await prisma.mobileSyncBatch.count(),
        syncOperations: await prisma.mobileSyncOperation.count(),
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
        'unauthorizedFacility', 'unauthorizedSystem', 'unauthorizedPart', 'unauthorizedWorkOrder',
        'privateWorkOrder', 'technician', 'requester', 'manager', 'otherTechnician', 'otherDevice',
        'decoyFacilityType', 'decoyFacility', 'decoySystem', 'decoyPart', 'decoyWorkOrder',
        'decoyTechnician', 'decoyDevice', 'checklist1', 'checklist2', 'checklist3',
    ].map((label) => [label, deterministicUuid(config.runNonce, label)])) as Record<string, string>;
    const passwordHash = await bcrypt.hash(config.password, 12);
    const emailSuffix = config.runNonce.slice(0, 12);
    const primaryAccount = buildMobileE2ePaidAccountFixture(config.runNonce, config.companyId, 'PRIMARY');
    const decoyAccount = buildMobileE2ePaidAccountFixture(config.runNonce, config.decoyCompanyId, 'DECOY');
    await prisma.$transaction(async (tx) => {
        await tx.company.create({
            data: {
                id: config.companyId,
                name: 'Neryth Mobile Disposable E2E',
                subdomain: config.companyId,
                plan: 'enterprise',
                maxUsers: 6,
                maxFacilities: 2,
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
        await tx.subscription.create({ data: primaryAccount.subscription });
        await tx.subscription.create({ data: decoyAccount.subscription });
    });
    const facilityType = await prisma.facilityType.create({
        data: { id: ids.facilityType, companyId: config.companyId, name: 'Disposable vessel' },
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
            email: `${spec.key}.${emailSuffix}@neryth.test`,
            username: `mobile_e2e_${spec.key}_${emailSuffix}`,
            passwordHash,
            name: spec.name,
            role: spec.role,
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
    const userById = new Map(users.map((user) => [user.id, user]));
    const technician = userById.get(ids.technician)!;
    const requester = userById.get(ids.requester)!;
    const manager = userById.get(ids.manager)!;
    const otherTechnician = userById.get(ids.otherTechnician)!;
    await prisma.facilityAssignment.createMany({
        data: [technician, requester, manager].map((user) => ({ companyId: config.companyId, facilityId: facility.id, userId: user.id })),
    });
    await prisma.facilityAssignment.createMany({ data: [
        { companyId: config.companyId, facilityId: unauthorizedFacility.id, userId: otherTechnician.id },
        { companyId: config.decoyCompanyId, facilityId: decoyFacility.id, userId: decoyTechnician.id },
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
            version: 1,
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
            id: ids.otherDevice, companyId: config.companyId, userId: otherTechnician.id,
            installationId: `other-${emailSuffix}`, deviceName: 'Other principal iPhone', platform: 'IOS',
            sessionId: deterministicUuid(config.runNonce, 'other-device-session'), authzFingerprint: 'fixture-not-authenticatable',
            refreshExpiresAt: new Date('2099-01-01T00:00:00.000Z'), isActive: true,
        },
        {
            id: ids.decoyDevice, companyId: config.decoyCompanyId, userId: decoyTechnician.id,
            installationId: `decoy-${emailSuffix}`, deviceName: 'Decoy tenant Android', platform: 'ANDROID',
            sessionId: deterministicUuid(config.runNonce, 'decoy-device-session'), authzFingerprint: 'fixture-not-authenticatable',
            refreshExpiresAt: new Date('2099-01-01T00:00:00.000Z'), isActive: true,
        },
    ] });
    const emails = {
        technician: technician.email,
        requester: requester.email,
        manager: manager.email,
        otherTechnician: otherTechnician.email,
        decoyTechnician: decoyTechnician.email,
    };
    const manifest = {
        schemaVersion: 1,
        runNonce: config.runNonce,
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
            scope: {
                decoyCompanyId: config.decoyCompanyId,
                unauthorizedFacilityId: unauthorizedFacility.id,
                otherPrincipalWorkOrderId: crossScopeOrders[0].id,
                unauthorizedFacilityWorkOrderId: crossScopeOrders[1].id,
                decoyWorkOrderId: crossScopeOrders[2].id,
                otherPrincipalId: otherTechnician.id,
                otherDeviceId: ids.otherDevice,
                decoyDeviceId: ids.decoyDevice,
            },
        },
    };
    writeManifest(config, manifest);
    return manifest;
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

async function verifyNativeConvergence(config: FixtureEnvironment) {
    const startedAt = new Date(process.env.NERYTH_MOBILE_E2E_NATIVE_STARTED_AT || '');
    const expectedReading = Number(process.env.NERYTH_MOBILE_E2E_EXPECTED_READING || '');
    const expectedAttachmentHash = process.env.NERYTH_MOBILE_E2E_EXPECTED_ATTACHMENT_SHA256 || '';
    if (!Number.isFinite(startedAt.getTime()) || expectedReading !== 101
        || !/^[0-9a-f]{64}$/.test(expectedAttachmentHash)) {
        throw new Error('Native convergence verifier inputs are invalid');
    }
    const manifest = JSON.parse(fs.readFileSync(config.manifestPath, 'utf8')) as {
        fixture?: {
            facilityId?: string;
            assetId?: string;
            workOrderId?: string;
            checklistItemIds?: string[];
            principalIds?: { technician?: string; manager?: string };
        };
    };
    const fixture = manifest.fixture;
    if (!fixture?.facilityId || !fixture.assetId || !fixture.workOrderId
        || fixture.checklistItemIds?.length !== 3 || !fixture.principalIds?.technician || !fixture.principalIds.manager) {
        throw new Error('Native convergence fixture manifest is incomplete');
    }
    const operations = await prisma.mobileSyncOperation.findMany({
        where: {
            companyId: config.companyId,
            facilityId: fixture.facilityId,
            userId: fixture.principalIds.technician,
            createdAt: { gte: startedAt },
        },
        orderBy: [{ createdAt: 'asc' }, { batchOrder: 'asc' }],
    });
    const expectedTypes = [
        'WORK_ORDER_START',
        'CHECKLIST_ITEM_CAS', 'CHECKLIST_ITEM_CAS', 'CHECKLIST_ITEM_CAS',
        'MEASUREMENT_APPEND', 'EVIDENCE_DESCRIPTOR_APPEND', 'WORK_ORDER_COMPLETION_SUBMIT',
    ].sort();
    if (operations.length !== 7
        || operations.some((operation) => operation.status !== 'APPLIED' || operation.attemptCount < 1
            || operation.errorCode !== null || operation.processedAt === null)
        || JSON.stringify(operations.map(({ operationType }) => operationType).sort()) !== JSON.stringify(expectedTypes)
        || new Set(operations.map(({ opId }) => opId)).size !== operations.length
        || new Set(operations.map(({ idempotencyKey }) => idempotencyKey)).size !== operations.length) {
        throw new Error('Native sync operation convergence is not exact');
    }
    const batches = await prisma.mobileSyncBatch.findMany({
        where: { id: { in: [...new Set(operations.map(({ batchId }) => batchId))] } },
        include: { operations: { select: { id: true } } },
    });
    if (batches.length !== 3 || batches.some((batch) => batch.status !== 'COMPLETED' || batch.operations.length < 1)) {
        throw new Error('Native staged batch convergence is not exact');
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
        nativePlatform: process.env.NERYTH_MOBILE_E2E_NATIVE_PLATFORM || '',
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
    else if (mode === 'verify-zero') process.stdout.write(`${JSON.stringify(await verifyZero(config))}\n`);
    else if (mode === 'scope-state') process.stdout.write(`${JSON.stringify(await scopeState(config))}\n`);
    else if (mode === 'verify-native') process.stdout.write(`${JSON.stringify(await verifyNativeConvergence(config))}\n`);
    else if (mode === 'prove-foreign-cleanup-rejection') {
        process.stdout.write(`${JSON.stringify(await proveForeignCompanyCleanupRejection(config))}\n`);
    } else throw new Error('Usage: ts-node prisma/mobile-e2e-fixture.ts <fingerprint|account-contract|create|cleanup|verify-zero|scope-state|verify-native|prove-foreign-cleanup-rejection>');
}

if (require.main === module) {
    main().catch((error) => {
        process.stderr.write(`mobile E2E fixture failed: ${error instanceof Error ? error.message : 'unknown error'}\n`);
        process.exitCode = 1;
    }).finally(async () => prisma.$disconnect());
}
