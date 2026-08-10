import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import bcrypt from 'bcryptjs';
import { Prisma, PrismaClient, Sector, UserRole, UserStatus } from '@prisma/client';

const prisma = new PrismaClient();
const MODE_SENTINEL = 'NERYTH_DISPOSABLE_MOBILE_E2E';
const AUDIT_SENTINEL = 'NERYTH_DISPOSABLE_AUDIT';
const DATABASE_PREFIX = 'neryth_mobile_push_race_';

type FixtureEnvironment = {
    runNonce: string;
    companyId: string;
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
    return { runNonce, companyId, password, databaseUrl, expectedFingerprint, manifestPath, uploadHostname, uploadOrigin, storageRoot };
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

async function ownedCompany(config: FixtureEnvironment) {
    const company = await prisma.company.findUnique({ where: { id: config.companyId }, select: { features: true } });
    if (!company) return null;
    const features = company.features as Record<string, unknown>;
    if (features.disposableMobileE2e !== true || features.runNonce !== config.runNonce) {
        throw new Error('Refusing to mutate a company not owned by this mobile E2E run');
    }
    return company;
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
        const [company] = companies;
        const features = company.features as Record<string, unknown>;
        if (companies.length !== 1 || company.id !== config.companyId
            || features.disposableMobileE2e !== true || features.runNonce !== config.runNonce) {
            throw new Error('Refusing cleanup because the disposable database is not exclusively run-owned');
        }
        const foreignChangeEvents = await tx.mobileChangeEvent.count({
            where: { companyId: { not: config.companyId } },
        });
        if (foreignChangeEvents !== 0) {
            throw new Error('Refusing cleanup because foreign mobile change events exist');
        }
        // Delete feed-producing domain rows while their tenant/facility parents
        // still exist. Their production triggers intentionally append tombstones.
        await tx.workOrderChecklist.deleteMany({ where: { companyId: config.companyId } });
        await tx.workOrder.deleteMany({ where: { companyId: config.companyId } });
        await tx.mobileSyncSnapshotItem.deleteMany({ where: { companyId: config.companyId } });
        await tx.mobileSyncSnapshot.deleteMany({ where: { companyId: config.companyId } });
        // The production trigger correctly forbids DELETE on this append-only
        // ledger. TRUNCATE does not weaken or drop that trigger and is permitted
        // only after the atomic fingerprint/exclusivity proof above for this
        // fresh loopback-only `neryth_mobile_push_race_*` database, and after all
        // feed-producing domain rows have emitted their final tombstones.
        await tx.$executeRaw(Prisma.sql`TRUNCATE TABLE "mobile_change_events"`);
        // Mobile durability relations intentionally use RESTRICT in production.
        // This disposable run owns every selected row, so remove them in the
        // dependency order before relying on ordinary tenant cascades.
        await tx.mobileSyncOperation.deleteMany({ where: { companyId: config.companyId } });
        await tx.mobileSyncBatch.deleteMany({ where: { companyId: config.companyId } });
        await tx.mobileAttachmentUpload.deleteMany({ where: { companyId: config.companyId } });
        await tx.mobileDeletionRequest.deleteMany({ where: { companyId: config.companyId } });
        await tx.mobilePushToken.deleteMany({ where: { companyId: config.companyId } });
        await tx.mobileDevice.deleteMany({ where: { companyId: config.companyId } });
        await tx.company.delete({ where: { id: config.companyId } });
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable, timeout: 30_000 });
}

async function proveForeignCompanyCleanupRejection(config: FixtureEnvironment): Promise<Record<string, number | boolean>> {
    if (!await ownedCompany(config)) throw new Error('Mobile E2E owned company is missing before hostile cleanup proof');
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
        rejected = error instanceof Error && error.message.includes('not exclusively run-owned');
    }
    const [ownedAfter, foreignAfter, changeEventsAfter] = await Promise.all([
        prisma.company.count({ where: { id: config.companyId } }),
        prisma.company.count({ where: { id: foreignCompanyId } }),
        prisma.mobileChangeEvent.count(),
    ]);
    if (!rejected || ownedAfter !== 1 || foreignAfter !== 1 || changeEventsAfter !== changeEventsBefore) {
        throw new Error('Hostile foreign-company cleanup proof did not preserve all preexisting rows');
    }
    await prisma.company.delete({ where: { id: foreignCompanyId } });
    return { rejected, ownedAfter, foreignAfter, changeEventsBefore, changeEventsAfter };
}

async function verifyZero(config: FixtureEnvironment): Promise<Record<string, number>> {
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
        'technician', 'requester', 'manager', 'checklist1', 'checklist2', 'checklist3',
    ].map((label) => [label, deterministicUuid(config.runNonce, label)])) as Record<string, string>;
    const passwordHash = await bcrypt.hash(config.password, 12);
    const emailSuffix = config.runNonce.slice(0, 12);
    await prisma.company.create({
        data: {
            id: config.companyId,
            name: 'Neryth Mobile Disposable E2E',
            subdomain: config.companyId,
            status: 'trial',
            plan: 'enterprise',
            maxUsers: 6,
            maxFacilities: 2,
            features: { disposableMobileE2e: true, runNonce: config.runNonce },
        },
    });
    const facilityType = await prisma.facilityType.create({
        data: { id: ids.facilityType, companyId: config.companyId, name: 'Disposable vessel' },
    });
    const users = await Promise.all([
        { key: 'technician', role: UserRole.TECHNICIAN, name: 'Mobile E2E Technician' },
        { key: 'requester', role: UserRole.REQUESTER, name: 'Mobile E2E Requester' },
        { key: 'manager', role: UserRole.MANAGER, name: 'Mobile E2E Manager' },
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
    await prisma.facilityAssignment.createMany({
        data: users.map((user) => ({ companyId: config.companyId, facilityId: facility.id, userId: user.id })),
    });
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
    const technician = users.find((user) => user.role === UserRole.TECHNICIAN)!;
    const manager = users.find((user) => user.role === UserRole.MANAGER)!;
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
    await prisma.workOrderChecklist.createMany({
        data: [
            { id: ids.checklist1, companyId: config.companyId, workOrderId: workOrder.id, description: 'Verify lubrication', sortOrder: 1 },
            { id: ids.checklist2, companyId: config.companyId, workOrderId: workOrder.id, description: 'Inspect cooling circuit', sortOrder: 2 },
            { id: ids.checklist3, companyId: config.companyId, workOrderId: workOrder.id, description: 'Confirm safety guard', sortOrder: 3 },
        ],
    });
    const emails = Object.fromEntries(users.map((user) => [user.role.toLowerCase(), user.email]));
    const manifest = {
        schemaVersion: 1,
        runNonce: config.runNonce,
        companyId: config.companyId,
        databaseFingerprint: config.expectedFingerprint,
        uploadHostname: config.uploadHostname,
        uploadOrigin: new URL(config.uploadOrigin).toString(),
        storageRoot: fs.realpathSync(config.storageRoot),
        fixture: {
            facilityId: facility.id,
            systemId: system.id,
            assetId: part.id,
            workOrderId: workOrder.id,
            checklistItemIds: [ids.checklist1, ids.checklist2, ids.checklist3],
            principalIds: { technician: ids.technician, requester: ids.requester, manager: ids.manager },
            emails,
            meter: { baseReading: 100, expectedVersion: 1 },
        },
    };
    writeManifest(config, manifest);
    return manifest;
}

async function main(): Promise<void> {
    const mode = process.argv[2];
    if (mode === 'fingerprint') {
        assertLoopbackDisposableDatabase(process.env.DATABASE_URL || '');
        process.stdout.write(`${await databaseFingerprint()}\n`);
        return;
    }
    const config = validateMobileE2eFixtureEnvironment(process.env, mode || '');
    await assertFingerprint(config.expectedFingerprint);
    if (mode === 'create') process.stdout.write(`${JSON.stringify(await create(config))}\n`);
    else if (mode === 'cleanup') await cleanup(config);
    else if (mode === 'verify-zero') process.stdout.write(`${JSON.stringify(await verifyZero(config))}\n`);
    else if (mode === 'prove-foreign-cleanup-rejection') {
        process.stdout.write(`${JSON.stringify(await proveForeignCompanyCleanupRejection(config))}\n`);
    } else throw new Error('Usage: ts-node prisma/mobile-e2e-fixture.ts <fingerprint|create|cleanup|verify-zero|prove-foreign-cleanup-rejection>');
}

if (require.main === module) {
    main().catch((error) => {
        process.stderr.write(`mobile E2E fixture failed: ${error instanceof Error ? error.message : 'unknown error'}\n`);
        process.exitCode = 1;
    }).finally(async () => prisma.$disconnect());
}
