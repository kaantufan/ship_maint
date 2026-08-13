import {
    CertificateStatus,
    ClassSociety,
    Department,
    DocumentCategory,
    DocumentMalwareScanStatus,
    DocumentRagStatus,
    InventoryDisposition,
    MaterialRequestStatus,
    NotificationType,
    Prisma,
    PrismaClient,
    PurchaseOrderStatus,
    Sector,
    SurveyFindingSeverity,
    SurveyFindingStatus,
    SurveyStatus,
    SurveyType,
    UserRole,
    UserStatus,
    WorkOrderPriority,
    WorkOrderStatus,
    WorkOrderType,
} from '@prisma/client';
import bcrypt from 'bcryptjs';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import jwt from 'jsonwebtoken';
import { buildUserAuthorizationVersion } from '../src/utils/userAuthorizationVersion';
import {
    buildInvitationToken,
    queueInvitationIntent,
} from '../src/services/tenantAccessInvitationDelivery';
import {
    buildSecurityActionToken,
    prepareSecurityAction,
    queuePasswordResetSecurityEvent,
} from '../src/services/securityEventOutboxService';
import { createApiKeyMaterial } from '../src/services/apiKeyScope';

const prisma = new PrismaClient();
const COMPANY_ID = process.env.AUDIT_COMPANY_ID || '';
const PASSWORD = process.env.AUDIT_USER_PASSWORD || '';
const RUN_NONCE = process.env.AUDIT_RUN_NONCE || '';
const EMAIL_SUFFIX = process.env.AUDIT_EMAIL_SUFFIX || '';
const PLATFORM_ADMIN_EMAIL = `audit.platform.${EMAIL_SUFFIX}@neryth.test`;
const WORKSPACE_COMPANY_ID = `${COMPANY_ID}-workspace`;
const RELEASE_LOAD_PROFILE = process.env.NERYTH_RELEASE_LOAD_PROFILE || 'none';
const RELEASE_LOAD_IDENTITY_COUNT = 100;
const WORK_ORDERS_PER_LOAD_FACILITY = 20;
const NOTIFICATIONS_PER_LOAD_IDENTITY = 5;
const RELEASE_LOAD_IDENTITY_FILE = process.env.NERYTH_RELEASE_LOAD_IDENTITIES_FILE || '';
const RELEASE_LOAD_SENTINEL_HASH = process.env.NERYTH_RELEASE_LOAD_SENTINEL_HASH || '';
const RELEASE_LOAD_BACKEND_PORT = process.env.NERYTH_RELEASE_LOAD_BACKEND_PORT || '';
const RELEASE_LOAD_DIST_DIGEST = process.env.NERYTH_RELEASE_LOAD_DIST_DIGEST || '';
const RELEASE_LOAD_HOST_OS = process.env.NERYTH_RELEASE_LOAD_HOST_OS || '';
const RELEASE_LOAD_HOST_ARCH = process.env.NERYTH_RELEASE_LOAD_HOST_ARCH || '';
const RELEASE_LOAD_HOST_CPUS = process.env.NERYTH_RELEASE_LOAD_HOST_CPUS || '';
const RELEASE_LOAD_HOST_MEMORY_BYTES = process.env.NERYTH_RELEASE_LOAD_HOST_MEMORY_BYTES || '';

function assertOwnedOutputFile(filePath: string): fs.Stats {
    if (!path.isAbsolute(filePath)) throw new Error('Release-load identity file must be repository-external and absolute.');
    const parent = path.dirname(filePath);
    const repositoryRoot = fs.realpathSync(path.resolve(__dirname, '../..'));
    const parentRealPath = fs.realpathSync(parent);
    const relativeToRepository = path.relative(repositoryRoot, parentRealPath);
    if (relativeToRepository === '' || (!relativeToRepository.startsWith(`..${path.sep}`) && relativeToRepository !== '..' && !path.isAbsolute(relativeToRepository))) {
        throw new Error('Release-load identity file must be outside the repository.');
    }
    const parentStat = fs.lstatSync(parent);
    const fileStat = fs.lstatSync(filePath);
    if (
        !parentStat.isDirectory()
        || parentStat.isSymbolicLink()
        || (parentStat.mode & 0o777) !== 0o700
        || !fileStat.isFile()
        || fileStat.isSymbolicLink()
        || (fileStat.mode & 0o777) !== 0o600
        || (typeof process.getuid === 'function' && (parentStat.uid !== process.getuid() || fileStat.uid !== process.getuid()))
    ) throw new Error('Release-load identity file ownership or mode is invalid.');
    return fileStat;
}

function writeOwnedIdentityManifest(value: unknown): void {
    const initialStat = assertOwnedOutputFile(RELEASE_LOAD_IDENTITY_FILE);
    const descriptor = fs.openSync(
        RELEASE_LOAD_IDENTITY_FILE,
        fs.constants.O_WRONLY | fs.constants.O_TRUNC | fs.constants.O_NOFOLLOW,
    );
    try {
        const openedStat = fs.fstatSync(descriptor);
        if (openedStat.dev !== initialStat.dev || openedStat.ino !== initialStat.ino) {
            throw new Error('Release-load identity file changed before write.');
        }
        fs.writeFileSync(descriptor, `${JSON.stringify(value)}\n`, 'utf8');
        fs.fsyncSync(descriptor);
        const finalStat = fs.lstatSync(RELEASE_LOAD_IDENTITY_FILE);
        if (finalStat.dev !== openedStat.dev || finalStat.ino !== openedStat.ino) {
            throw new Error('Release-load identity file changed during write.');
        }
    } finally {
        fs.closeSync(descriptor);
    }
}

async function databaseFingerprint(): Promise<string> {
    const [identity] = await prisma.$queryRaw<Array<{
        database: string;
        username: string;
        serverAddress: string | null;
        serverPort: number | null;
    }>>`SELECT
        current_database() AS database,
        current_user AS username,
        inet_server_addr()::text AS "serverAddress",
        inet_server_port() AS "serverPort"`;
    return crypto
        .createHash('sha256')
        .update(JSON.stringify(identity))
        .digest('hex');
}

async function assertSafeEnvironment(mode: string | undefined) {
    const developmentMode = process.env.NODE_ENV === 'development'
        && process.env.ALLOW_AUDIT_FIXTURE === 'NERYTH_DISPOSABLE_AUDIT';
    const releaseMode = process.env.NODE_ENV === 'production'
        && process.env.ALLOW_RELEASE_REHEARSAL_FIXTURE === 'NERYTH_DISPOSABLE_RELEASE'
        && /^[0-9a-f]{40}$/.test(process.env.NERYTH_RELEASE_EXPECTED_SHA || '');
    if (!developmentMode && !releaseMode) {
        throw new Error('User-testing fixtures require an explicit disposable development or release-rehearsal sentinel.');
    }
    const expectedFingerprint = process.env.AUDIT_DB_FINGERPRINT;
    const actualFingerprint = await databaseFingerprint();
    if (!expectedFingerprint || expectedFingerprint !== actualFingerprint) {
        throw new Error('AUDIT_DB_FINGERPRINT does not match the connected database. Run the read-only fingerprint command first.');
    }
    if (!COMPANY_ID.startsWith('codex-audit-') || COMPANY_ID.length < 20) {
        throw new Error('AUDIT_COMPANY_ID must start with codex-audit-.');
    }
    if (!/^[a-z0-9-]+$/.test(EMAIL_SUFFIX)) {
        throw new Error('AUDIT_EMAIL_SUFFIX must contain lowercase letters, numbers, or hyphens.');
    }
    if (RUN_NONCE.length < 24) {
        throw new Error('AUDIT_RUN_NONCE must contain at least 24 characters.');
    }
    if (mode === 'create' && PASSWORD.length < 16) {
        throw new Error('AUDIT_USER_PASSWORD must contain at least 16 characters.');
    }
    if (RELEASE_LOAD_PROFILE !== 'none' && RELEASE_LOAD_PROFILE !== 'release-100vu') {
        throw new Error('Unknown release-load fixture profile.');
    }
    if (mode === 'create' && RELEASE_LOAD_PROFILE === 'release-100vu') {
        if (!releaseMode) throw new Error('Release-load identities require the guarded production rehearsal.');
        assertOwnedOutputFile(RELEASE_LOAD_IDENTITY_FILE);
        if (!/^[0-9a-f]{64}$/.test(RELEASE_LOAD_SENTINEL_HASH)) throw new Error('Release-load sentinel hash is invalid.');
        if (!/^[0-9a-f]{64}$/.test(process.env.JWT_SECRET || '')) throw new Error('Release-load JWT secret is invalid.');
        if (!/^\d+$/.test(RELEASE_LOAD_BACKEND_PORT)) throw new Error('Release-load backend port is invalid.');
        if (!/^[0-9a-f]{64}$/.test(RELEASE_LOAD_DIST_DIGEST)) throw new Error('Release-load dist digest is invalid.');
        if (!/^[a-z0-9._-]+$/.test(RELEASE_LOAD_HOST_OS) || !/^[a-z0-9._-]+$/.test(RELEASE_LOAD_HOST_ARCH)) {
            throw new Error('Release-load host OS metadata is invalid.');
        }
        if (!/^\d+$/.test(RELEASE_LOAD_HOST_CPUS) || !/^\d+$/.test(RELEASE_LOAD_HOST_MEMORY_BYTES)) {
            throw new Error('Release-load host capacity metadata is invalid.');
        }
    }
}

async function createReleaseLoadFixture(
    facilities: Array<{ id: string }>,
    passwordHash: string,
) {
    if (RELEASE_LOAD_PROFILE !== 'release-100vu') return null;
    if (facilities.length !== 11) throw new Error('Release-load fixture requires exactly 11 sector facilities.');

    const loadUsers = await Promise.all(Array.from({ length: RELEASE_LOAD_IDENTITY_COUNT }, async (_, index) => {
        const suffix = String(index).padStart(3, '0');
        return prisma.user.create({
            data: {
                email: `release.load.${suffix}.${EMAIL_SUFFIX}@neryth.test`,
                username: `release_load_${suffix}`,
                passwordHash,
                name: `Release Load Viewer ${suffix}`,
                role: UserRole.VIEWER,
                status: UserStatus.APPROVED,
                isActive: true,
                emailVerified: true,
                onboardingCompleted: true,
                companyId: COMPANY_ID,
            },
        });
    }));
    const assignments = loadUsers.map((user, index) => ({
        userId: user.id,
        facilityId: facilities[index % facilities.length].id,
        companyId: COMPANY_ID,
    }));
    await prisma.facilityAssignment.createMany({ data: assignments });

    await prisma.workOrder.createMany({
        data: facilities.flatMap((facility, facilityIndex) => Array.from(
            { length: WORK_ORDERS_PER_LOAD_FACILITY },
            (_, workOrderIndex) => ({
                workOrderNumber: `WO-2099-${String((facilityIndex * WORK_ORDERS_PER_LOAD_FACILITY) + workOrderIndex + 1).padStart(4, '0')}`,
                type: 'PLANNED' as const,
                priority: 'MEDIUM' as const,
                status: 'OPEN' as const,
                title: `Release load work order ${facilityIndex}-${workOrderIndex}`,
                description: 'Deterministic local regression-envelope fixture',
                facilityId: facility.id,
                companyId: COMPANY_ID,
            }),
        )),
    });
    await prisma.notification.createMany({
        data: loadUsers.flatMap((user, userIndex) => Array.from(
            { length: NOTIFICATIONS_PER_LOAD_IDENTITY },
            (_, notificationIndex) => ({
                userId: user.id,
                companyId: COMPANY_ID,
                type: NotificationType.SYSTEM_ALERT,
                title: `Release load notification ${userIndex}-${notificationIndex}`,
                message: 'Deterministic local regression-envelope notification',
                metadata: { releaseLoadFixture: true, index: notificationIndex },
            }),
        )),
    });

    const jwtSecret = process.env.JWT_SECRET!;
    const identities = loadUsers.map((user, index) => {
        const authzVersion = buildUserAuthorizationVersion({ ...user, rank: null });
        return {
            index,
            userId: user.id,
            facilityId: facilities[index % facilities.length].id,
            accessToken: jwt.sign({
                userId: user.id,
                email: user.email,
                role: user.role,
                companyId: user.companyId,
                type: 'user',
                authzVersion,
                releaseLoadFacilityId: facilities[index % facilities.length].id,
            }, jwtSecret, { algorithm: 'HS256', expiresIn: '30m' }),
        };
    });
    const dataset = {
        identities: RELEASE_LOAD_IDENTITY_COUNT,
        assignments: RELEASE_LOAD_IDENTITY_COUNT,
        facilities: facilities.length,
        workOrders: facilities.length * WORK_ORDERS_PER_LOAD_FACILITY,
        notifications: RELEASE_LOAD_IDENTITY_COUNT * NOTIFICATIONS_PER_LOAD_IDENTITY,
        refreshTokens: 0,
    };
    writeOwnedIdentityManifest({
        schemaVersion: 1,
        profile: RELEASE_LOAD_PROFILE,
        expectedSha: process.env.NERYTH_RELEASE_EXPECTED_SHA,
        companyId: COMPANY_ID,
        runNonce: RUN_NONCE,
        databaseFingerprint: process.env.AUDIT_DB_FINGERPRINT,
        sentinelHash: RELEASE_LOAD_SENTINEL_HASH,
        backendBaseUrl: `http://127.0.0.1:${RELEASE_LOAD_BACKEND_PORT}`,
        dataset,
        runtime: {
            distDigest: RELEASE_LOAD_DIST_DIGEST,
            host: {
                os: RELEASE_LOAD_HOST_OS,
                arch: RELEASE_LOAD_HOST_ARCH,
                cpus: Number(RELEASE_LOAD_HOST_CPUS),
                memoryBytes: Number(RELEASE_LOAD_HOST_MEMORY_BYTES),
            },
        },
        identities,
    });
    return dataset;
}

async function ownedCleanupTargets() {
    const companies = await prisma.company.findMany({
        where: { id: { in: [COMPANY_ID, WORKSPACE_COMPANY_ID] } },
        select: { id: true, features: true },
    });
    for (const company of companies) {
        const features = company.features as Record<string, unknown>;
        if (
            features.disposableAuditFixture !== true
            || features.runNonce !== RUN_NONCE
            || (company.id === WORKSPACE_COMPANY_ID && features.parentCompanyId !== COMPANY_ID)
        ) {
            throw new Error('Refusing cleanup: fixture ownership nonce does not match.');
        }
    }
    const platformAdmin = await prisma.adminUser.findUnique({
        where: { email: PLATFORM_ADMIN_EMAIL },
        select: { id: true, name: true },
    });
    if (platformAdmin && platformAdmin.name !== `Codex Disposable Platform Admin ${RUN_NONCE}`) {
        throw new Error('Refusing cleanup: platform-admin fixture ownership marker does not match.');
    }
    return { companies, platformAdmin };
}

async function cleanupChildren() {
    const { companies, platformAdmin } = await ownedCleanupTargets();
    if (companies.length === 0 && !platformAdmin) return;
    // Delivery evidence intentionally uses RESTRICT relations in production.
    // A disposable fixture owns its synthetic delivery rows, so remove those
    // explicitly before relying on Company cascade relations for business data.
    await prisma.$transaction(async (tx) => {
        if (platformAdmin) {
            await tx.adminAuditLog.deleteMany({ where: { adminUserId: platformAdmin.id } });
            await tx.godAuditLog.deleteMany({ where: { adminUserId: platformAdmin.id } });
            await tx.adminUser.delete({ where: { id: platformAdmin.id } });
        }
        if (companies.length === 0) return;
        const companyIds = companies.map((company) => company.id);
        // Mobile sync and attachment evidence deliberately uses RESTRICT
        // relations so production data cannot disappear through a broad
        // Company cascade. The disposable fixture must therefore unwind the
        // child graph explicitly, from event/operation leaves to batches.
        await tx.mobileSyncOperation.deleteMany({ where: { companyId: { in: companyIds } } });
        await tx.mobileSyncBatch.deleteMany({ where: { companyId: { in: companyIds } } });
        await tx.mobileAttachmentUpload.deleteMany({ where: { companyId: { in: companyIds } } });
        await tx.mobileDeletionRequest.deleteMany({ where: { companyId: { in: companyIds } } });
        await tx.documentEmbedding.deleteMany({ where: { companyId: { in: companyIds } } });
        await tx.workOrderMaterialLine.deleteMany({ where: { companyId: { in: companyIds } } });
        await tx.inventoryBalanceCheckpoint.deleteMany({ where: { companyId: { in: companyIds } } });
        await tx.billOfMaterial.deleteMany({ where: { companyId: { in: companyIds } } });
        await tx.notification.deleteMany({ where: { companyId: { in: companyIds } } });
        await tx.purchaseReceiptLine.deleteMany({ where: { companyId: { in: companyIds } } });
        await tx.purchaseReceipt.deleteMany({ where: { companyId: { in: companyIds } } });
        await tx.stockMovement.deleteMany({ where: { companyId: { in: companyIds } } });
        await tx.inventoryCommand.deleteMany({ where: { companyId: { in: companyIds } } });
        await tx.procurementCommand.deleteMany({ where: { companyId: { in: companyIds } } });
        await tx.procurementAudit.deleteMany({ where: { companyId: { in: companyIds } } });
        await tx.purchaseOrderItem.deleteMany({ where: { companyId: { in: companyIds } } });
        await tx.purchaseOrder.deleteMany({ where: { companyId: { in: companyIds } } });
        await tx.materialRequestItem.deleteMany({ where: { companyId: { in: companyIds } } });
        await tx.materialRequest.deleteMany({ where: { companyId: { in: companyIds } } });
        await tx.sLAConfig.deleteMany({ where: { companyId: { in: companyIds } } });
        await tx.emailDeliveryEvent.deleteMany({ where: { companyId: { in: companyIds } } });
        await tx.notificationOutbox.deleteMany({ where: { companyId: { in: companyIds } } });
        await tx.surveyFinding.deleteMany({ where: { companyId: { in: companyIds } } });
        await tx.survey.deleteMany({ where: { companyId: { in: companyIds } } });
        await tx.certificate.deleteMany({
            where: { companyId: { in: companyIds }, previousCertificateId: { not: null } },
        });
        await tx.certificate.deleteMany({ where: { companyId: { in: companyIds } } });
        await tx.document.deleteMany({
            where: { companyId: { in: companyIds }, supersedesDocumentId: { not: null } },
        });
        await tx.document.deleteMany({ where: { companyId: { in: companyIds } } });
        // Company cascade would fire the mobile change-feed triggers inside
        // the same DELETE statement and recreate immutable events before the
        // parent FK can disappear. Delete feed-producing rows while the owned
        // company still exists; the guarded runner purges those tombstones in
        // its second owner-only phase before deleting the companies.
        await tx.workOrderChecklist.deleteMany({ where: { companyId: { in: companyIds } } });
        await tx.workOrder.deleteMany({ where: { companyId: { in: companyIds } } });
    });
}

async function cleanupCompanies() {
    const { companies, platformAdmin } = await ownedCleanupTargets();
    if (platformAdmin) {
        throw new Error('Refusing company cleanup: the child cleanup phase is incomplete.');
    }
    if (companies.length === 0) return;
    await prisma.company.deleteMany({ where: { id: { in: companies.map((company) => company.id) } } });
}

async function cleanup() {
    await cleanupChildren();
    const remainingImmutableEvents = await prisma.mobileChangeEvent.count({
        where: { companyId: { in: [COMPANY_ID, WORKSPACE_COMPANY_ID] } },
    });
    if (remainingImmutableEvents !== 0) {
        throw new Error('Immutable fixture evidence requires the guarded owner purge between cleanup phases.');
    }
    await cleanupCompanies();
}

async function createAuthMailFixture(
    users: Array<{ id: string; email: string; role: UserRole }>,
    passwordHash: string,
) {
    const admin = users.find((user) => user.role === UserRole.ADMIN);
    if (!admin) throw new Error('Auth/mail release fixture requires an ADMIN user.');
    const workspaceEmail = `audit.lifecycle.workspace.${EMAIL_SUFFIX}@neryth.test`;
    const primaryWorkspaceUser = await prisma.user.create({
        data: {
            email: workspaceEmail,
            username: 'audit_primary_workspace_admin',
            passwordHash,
            name: 'Audit Primary Workspace Admin',
            role: UserRole.ADMIN,
            status: UserStatus.APPROVED,
            isActive: true,
            emailVerified: true,
            onboardingCompleted: true,
            companyId: COMPANY_ID,
        },
    });

    await prisma.company.create({
        data: {
            id: WORKSPACE_COMPANY_ID,
            name: 'Codex Workspace Selection Target',
            subdomain: WORKSPACE_COMPANY_ID,
            status: 'trial',
            plan: 'enterprise',
            maxUsers: 5,
            maxFacilities: 1,
            features: {
                disposableAuditFixture: true,
                runNonce: RUN_NONCE,
                parentCompanyId: COMPANY_ID,
            },
        },
    });
    const workspaceUser = await prisma.user.create({
        data: {
            email: workspaceEmail,
            username: 'audit_workspace_admin',
            passwordHash,
            name: 'Audit Workspace Admin',
            role: UserRole.ADMIN,
            status: UserStatus.APPROVED,
            isActive: true,
            emailVerified: true,
            onboardingCompleted: true,
            companyId: WORKSPACE_COMPANY_ID,
        },
    });

    const invited = await prisma.user.create({
        data: {
            email: `audit.lifecycle.invited.${EMAIL_SUFFIX}@neryth.test`,
            username: 'audit_lifecycle_invited',
            passwordHash,
            name: 'Audit Lifecycle Invitee',
            role: UserRole.TECHNICIAN,
            status: UserStatus.PENDING,
            isActive: true,
            emailVerified: false,
            onboardingCompleted: false,
            invitedById: admin.id,
            companyId: COMPANY_ID,
        },
    });
    const invitation = await prisma.$transaction(async (tx) => {
        const current = await tx.user.findUniqueOrThrow({ where: { id: invited.id } });
        return queueInvitationIntent(tx, {
            companyId: COMPANY_ID,
            user: current,
            mutation: {},
            enforceCooldown: false,
            reason: 'CREATE',
        });
    });
    const invitationToken = buildInvitationToken({
        companyId: COMPANY_ID,
        userId: invited.id,
        invitationId: invitation.invitationId,
        expiresAt: invitation.expiresAt,
    });

    const recovery = await prisma.user.create({
        data: {
            email: `audit.lifecycle.recovery.${EMAIL_SUFFIX}@neryth.test`,
            username: 'audit_lifecycle_recovery',
            passwordHash,
            name: 'Audit Lifecycle Recovery',
            role: UserRole.VIEWER,
            status: UserStatus.APPROVED,
            isActive: true,
            emailVerified: true,
            onboardingCompleted: true,
            companyId: COMPANY_ID,
        },
    });
    const reset = prepareSecurityAction({
        purpose: 'password-reset',
        companyId: COMPANY_ID,
        userId: recovery.id,
        subjectId: recovery.id,
    });
    await prisma.$transaction(async (tx) => {
        await tx.user.update({
            where: { id: recovery.id },
            data: {
                passwordResetToken: reset.tokenDigest,
                passwordResetExpires: reset.expiresAt,
            },
        });
        await queuePasswordResetSecurityEvent(tx, {
            companyId: COMPANY_ID,
            recipientId: recovery.id,
            intentId: reset.intentId,
            expiresAt: reset.expiresAt,
        });
    });
    const resetToken = buildSecurityActionToken({
        purpose: 'password-reset',
        companyId: COMPANY_ID,
        userId: recovery.id,
        subjectId: recovery.id,
        intentId: reset.intentId,
        expiresAt: reset.expiresAt,
    });

    return {
        expectedSha: process.env.NERYTH_RELEASE_EXPECTED_SHA,
        runNonce: RUN_NONCE,
        companyId: COMPANY_ID,
        invited: { userId: invited.id, email: invited.email, token: invitationToken },
        recovery: { userId: recovery.id, email: recovery.email, token: resetToken },
        workspace: {
            email: workspaceEmail,
            primaryCompanyId: COMPANY_ID,
            primaryUserId: primaryWorkspaceUser.id,
            alternateCompanyId: WORKSPACE_COMPANY_ID,
            alternateUserId: workspaceUser.id,
        },
    };
}

async function createCp4Fixture(
    users: Array<{ id: string; role: UserRole; email: string }>,
    facilityTypeId: string,
) {
    const byRole = new Map(users.map((user) => [user.role, user]));
    const admin = byRole.get(UserRole.ADMIN);
    const manager = byRole.get(UserRole.MANAGER);
    const technician = byRole.get(UserRole.TECHNICIAN);
    const requester = byRole.get(UserRole.REQUESTER);
    if (!admin || !manager || !technician || !requester) {
        throw new Error('CP4 release fixture requires ADMIN, MANAGER, TECHNICIAN, and REQUESTER users.');
    }

    const disabledFacility = await prisma.facility.create({
        data: {
            name: 'CP4 Disabled SLA Site',
            identifier: 'CP4-DISABLED',
            sector: Sector.DEFAULT,
            slaEnabled: false,
            companyId: COMPANY_ID,
            facilityTypeId,
        },
    });
    const enabledFacility = await prisma.facility.create({
        data: {
            name: 'CP4 Enabled SLA Site',
            identifier: 'CP4-ENABLED',
            sector: Sector.DEFAULT,
            slaEnabled: true,
            companyId: COMPANY_ID,
            facilityTypeId,
        },
    });
    await prisma.facilityAssignment.createMany({
        data: [
            { userId: admin.id, facilityId: disabledFacility.id, companyId: COMPANY_ID },
            { userId: admin.id, facilityId: enabledFacility.id, companyId: COMPANY_ID },
            { userId: manager.id, facilityId: disabledFacility.id, companyId: COMPANY_ID },
            { userId: manager.id, facilityId: enabledFacility.id, companyId: COMPANY_ID },
            { userId: technician.id, facilityId: disabledFacility.id, companyId: COMPANY_ID },
            { userId: requester.id, facilityId: disabledFacility.id, companyId: COMPANY_ID },
            { userId: requester.id, facilityId: enabledFacility.id, companyId: COMPANY_ID },
        ],
    });

    const disabledInventory = await prisma.inventoryItem.create({
        data: {
            name: 'CP4 Disposable Spark Plug',
            partNumber: 'CP4-SPARK-01',
            unit: 'pcs',
            currentStock: new Prisma.Decimal('12.000'),
            minimumStock: new Prisma.Decimal('2.000'),
            facilityId: disabledFacility.id,
            companyId: COMPANY_ID,
        },
    });
    await prisma.inventoryItem.create({
        data: {
            name: 'CP4 Enabled Air Filter',
            partNumber: 'CP4-FILTER-01',
            unit: 'pcs',
            currentStock: new Prisma.Decimal('8.000'),
            minimumStock: new Prisma.Decimal('1.000'),
            facilityId: enabledFacility.id,
            companyId: COMPANY_ID,
        },
    });

    const now = new Date();
    const materialRequest = await prisma.materialRequest.create({
        data: {
            companyId: COMPANY_ID,
            facilityId: disabledFacility.id,
            requestedById: requester.id,
            status: MaterialRequestStatus.PENDING_APPROVAL,
            reason: 'CP4 hostile-browser pending approval fixture',
            submittedAt: now,
            version: 2,
            items: {
                create: {
                    inventoryItemId: disabledInventory.id,
                    quantity: new Prisma.Decimal('2.000'),
                    unitSnapshot: disabledInventory.unit,
                    itemNameSnapshot: disabledInventory.name,
                    partNumberSnapshot: disabledInventory.partNumber,
                },
            },
        },
    });
    await prisma.notification.create({
        data: {
            userId: manager.id,
            companyId: COMPANY_ID,
            type: NotificationType.MATERIAL_REQUEST_SUBMITTED,
            title: 'Material request needs approval',
            message: 'Audit Requester submitted a material request',
            metadata: {
                materialRequestId: materialRequest.id,
                facilityId: disabledFacility.id,
                actionUrl: `/material-requests/${materialRequest.id}`,
            },
        },
    });
    const adminNotification = await prisma.notification.create({
        data: {
            userId: admin.id,
            companyId: COMPANY_ID,
            type: NotificationType.MATERIAL_REQUEST_SUBMITTED,
            title: 'Material request needs approval',
            message: 'Audit Requester submitted a material request',
            metadata: {
                materialRequestId: materialRequest.id,
                facilityId: disabledFacility.id,
                actionUrl: `/material-requests/${materialRequest.id}`,
            },
        },
    });

    const purchaseOrder = await prisma.purchaseOrder.create({
        data: {
            companyId: COMPANY_ID,
            facilityId: disabledFacility.id,
            poNumber: 'CP4-PO-001',
            vendorName: 'CP4 Disposable Supplier',
            vendorEmail: 'supplier@codex.test',
            status: PurchaseOrderStatus.SENT,
            totalAmount: 15,
            currency: 'USD',
            notes: 'Fractional quantity receipt rehearsal',
            createdById: technician.id,
            createdByNameSnapshot: 'Audit Technician',
            submittedById: technician.id,
            submittedByNameSnapshot: 'Audit Technician',
            approvedById: manager.id,
            approvedByNameSnapshot: 'Audit Manager',
            approvedAt: now,
        },
    });
    await prisma.purchaseOrderItem.create({
        data: {
            purchaseOrderId: purchaseOrder.id,
            description: disabledInventory.name,
            quantity: null,
            unitPrice: 10,
            totalPrice: 15,
            receivedQty: null,
            companyId: COMPANY_ID,
            facilityId: disabledFacility.id,
            quantityDecimal: new Prisma.Decimal('1.500'),
            unitPriceDecimal: new Prisma.Decimal('10.0000'),
            totalPriceDecimal: new Prisma.Decimal('15.0000'),
            receivedQuantityDecimal: new Prisma.Decimal('0.000'),
            inventoryItemId: disabledInventory.id,
            inventoryDisposition: InventoryDisposition.STOCK,
        },
    });
    await prisma.sLAConfig.create({
        data: {
            name: 'CP4 Enabled Facility SLA',
            responseTimeMin: 120,
            resolutionTimeMin: 1440,
            escalation1Pct: 75,
            escalation2Pct: 100,
            escalation3Pct: 150,
            facilityId: enabledFacility.id,
            companyId: COMPANY_ID,
        },
    });

    return {
        managerEmail: manager.email,
        technicianEmail: technician.email,
        requesterEmail: requester.email,
        adminNotificationId: adminNotification.id,
        materialRequestId: materialRequest.id,
        purchaseOrderId: purchaseOrder.id,
        secondFacilityId: enabledFacility.id,
        slaDisabledFacilityId: disabledFacility.id,
        slaEnabledFacilityId: enabledFacility.id,
    };
}

async function createComplianceEvidenceFixture(
    users: Array<{ id: string; role: UserRole }>,
    facility: { id: string; name: string; sector: Sector },
) {
    const admin = users.find((user) => user.role === UserRole.ADMIN);
    const manager = users.find((user) => user.role === UserRole.MANAGER);
    if (!admin || !manager || facility.sector !== Sector.MARITIME) {
        throw new Error('Compliance evidence fixture requires ADMIN, MANAGER, and a MARITIME facility.');
    }

    const now = new Date();
    const day = 24 * 60 * 60 * 1000;
    return prisma.$transaction(async (tx) => {
        const previousManual = await tx.document.create({
            data: {
                title: 'Guarded Steering Gear Manual',
                description: 'Run-owned baseline revision for compliance evidence rehearsal.',
                fileName: 'guarded-steering-gear-manual-r1.pdf',
                filePath: `${COMPANY_ID}/manuals/guarded-steering-gear-manual-r1.pdf`,
                fileType: 'application/pdf',
                fileSize: 2048,
                category: DocumentCategory.TECHNICAL_MANUAL,
                ragStatus: DocumentRagStatus.READY,
                ragChunkCount: 2,
                ragPageCount: 1,
                ragIndexedAt: new Date(now.getTime() - (2 * day)),
                ragLastAttemptAt: new Date(now.getTime() - (2 * day)),
                ragAttemptCount: 1,
                malwareScanStatus: DocumentMalwareScanStatus.CLEAN,
                malwareScannedAt: new Date(now.getTime() - (2 * day)),
                revision: 1,
                createdAt: new Date(now.getTime() - (2 * day)),
                facilityId: facility.id,
                uploadedById: admin.id,
                companyId: COMPANY_ID,
            },
        });
        const manual = await tx.document.create({
            data: {
                title: 'Guarded Steering Gear Manual',
                description: 'Run-owned current revision with clean scan and ready RAG evidence.',
                fileName: 'guarded-steering-gear-manual-r2.pdf',
                filePath: `${COMPANY_ID}/manuals/guarded-steering-gear-manual-r2.pdf`,
                fileType: 'application/pdf',
                fileSize: 3072,
                category: DocumentCategory.TECHNICAL_MANUAL,
                ragStatus: DocumentRagStatus.READY,
                ragChunkCount: 3,
                ragPageCount: 2,
                ragIndexedAt: new Date(now.getTime() - day),
                ragLastAttemptAt: new Date(now.getTime() - day),
                ragAttemptCount: 1,
                malwareScanStatus: DocumentMalwareScanStatus.CLEAN,
                malwareScannedAt: new Date(now.getTime() - day),
                revision: 2,
                supersedesDocumentId: previousManual.id,
                createdAt: new Date(now.getTime() - day),
                facilityId: facility.id,
                uploadedById: admin.id,
                companyId: COMPANY_ID,
            },
        });

        const correctiveWorkOrder = await tx.workOrder.create({
            data: {
                workOrderNumber: 'WO-COMP-001',
                type: WorkOrderType.CORRECTIVE,
                priority: WorkOrderPriority.HIGH,
                status: WorkOrderStatus.COMPLETED,
                title: 'Guarded steering gear corrective work',
                description: 'Run-owned corrective work linked to the guarded survey finding.',
                dueDate: new Date(now.getTime() - (3 * day)),
                completedDate: new Date(now.getTime() - day),
                facilityId: facility.id,
                facilityNameSnapshot: facility.name,
                assignedToId: manager.id,
                assignedToNameSnapshot: 'Audit Manager',
                createdById: admin.id,
                createdByNameSnapshot: 'Audit Admin',
                completedById: manager.id,
                completedByNameSnapshot: 'Audit Manager',
                companyId: COMPANY_ID,
            },
        });

        const previousCertificate = await tx.certificate.create({
            data: {
                name: 'Guarded Safety Construction Certificate',
                certificateNo: 'NRY-COMP-2026-R1',
                category: 'class',
                issuedBy: 'Guarded Local Class Workflow',
                classSociety: ClassSociety.DNV,
                issuedDate: new Date(now.getTime() - (730 * day)),
                expiryDate: new Date(now.getTime() - day),
                status: CertificateStatus.RENEWED,
                notes: 'Historical run-owned certificate; tracking data is not formal class approval.',
                metadata: { disposableComplianceEvidence: true, runNonce: RUN_NONCE, revision: 1 },
                facilityId: facility.id,
                companyId: COMPANY_ID,
            },
        });
        const certificate = await tx.certificate.create({
            data: {
                name: 'Guarded Safety Construction Certificate',
                certificateNo: 'NRY-COMP-2026-R2',
                category: 'class',
                issuedBy: 'Guarded Local Class Workflow',
                classSociety: ClassSociety.DNV,
                issuedDate: now,
                expiryDate: new Date(now.getTime() + (365 * day)),
                status: CertificateStatus.ACTIVE,
                notes: 'Current run-owned certificate; tracking data is not formal class approval.',
                metadata: { disposableComplianceEvidence: true, runNonce: RUN_NONCE, revision: 2 },
                previousCertificateId: previousCertificate.id,
                facilityId: facility.id,
                companyId: COMPANY_ID,
            },
        });

        const survey = await tx.survey.create({
            data: {
                surveyType: SurveyType.SAFETY_CONSTRUCTION,
                description: 'Guarded annual safety construction evidence review.',
                classSociety: ClassSociety.DNV,
                surveyorName: 'Guarded Local Surveyor',
                surveyorEmail: 'guarded.surveyor@neryth.test',
                dueDate: new Date(now.getTime() - (5 * day)),
                windowStart: new Date(now.getTime() - (10 * day)),
                windowEnd: now,
                completedDate: new Date(now.getTime() - day),
                status: SurveyStatus.COMPLETED,
                conditions: 'Corrective work and clean closure evidence recorded in the local workflow.',
                notes: 'Run-owned lifecycle evidence; no formal class approval claim.',
                metadata: { disposableComplianceEvidence: true, runNonce: RUN_NONCE },
                facilityId: facility.id,
                companyId: COMPANY_ID,
            },
        });
        const finding = await tx.surveyFinding.create({
            data: {
                description: 'Guarded steering gear finding',
                severity: SurveyFindingSeverity.MAJOR,
                status: SurveyFindingStatus.CLOSED,
                dueDate: new Date(now.getTime() - (3 * day)),
                closedAt: new Date(now.getTime() - day),
                surveyId: survey.id,
                ownerId: manager.id,
                closedById: admin.id,
                correctiveWorkOrderId: correctiveWorkOrder.id,
                closureEvidenceDocumentId: manual.id,
                facilityId: facility.id,
                companyId: COMPANY_ID,
            },
        });

        return {
            facilityId: facility.id,
            surveyId: survey.id,
            certificateId: certificate.id,
            previousCertificateId: previousCertificate.id,
            findingId: finding.id,
            correctiveWorkOrderId: correctiveWorkOrder.id,
            manualId: manual.id,
            previousManualId: previousManual.id,
        };
    });
}

async function verifyZero() {
    const counts = {
        adminUsers: await prisma.adminUser.count(),
        adminSessions: await prisma.adminSession.count(),
        adminPasskeys: await prisma.adminWebAuthnCredential.count(),
        adminAuditLogs: await prisma.adminAuditLog.count(),
        companies: await prisma.company.count(),
        users: await prisma.user.count(),
        outbox: await prisma.notificationOutbox.count(),
        deliveryEvents: await prisma.emailDeliveryEvent.count(),
        apiKeys: await prisma.apiKey.count(),
        webhookSubscriptions: await prisma.webhookSubscription.count(),
        materialRequests: await prisma.materialRequest.count(),
        purchaseOrders: await prisma.purchaseOrder.count(),
        purchaseReceipts: await prisma.purchaseReceipt.count(),
        procurementAudits: await prisma.procurementAudit.count(),
        inventoryItems: await prisma.inventoryItem.count(),
        mobileChangeEvents: await prisma.mobileChangeEvent.count(),
        mobileSyncOperations: await prisma.mobileSyncOperation.count(),
        mobileSyncBatches: await prisma.mobileSyncBatch.count(),
        mobileAttachmentUploads: await prisma.mobileAttachmentUpload.count(),
        mobileDeletionRequests: await prisma.mobileDeletionRequest.count(),
    };
    const complianceCounts = {
        surveyFindings: await prisma.surveyFinding.count(),
        surveys: await prisma.survey.count(),
        certificates: await prisma.certificate.count(),
        documents: await prisma.document.count(),
        workOrders: await prisma.workOrder.count(),
    };
    if ([...Object.values(counts), ...Object.values(complianceCounts)].some((count) => count !== 0)) {
        throw new Error(`Disposable release database is not globally empty: ${JSON.stringify({
            ...counts,
            ...complianceCounts,
        })}`);
    }
    console.log(JSON.stringify(counts));
}

async function create() {
    await cleanup();
    const passwordHash = await bcrypt.hash(PASSWORD, 12);
    await prisma.adminUser.create({
        data: {
            email: PLATFORM_ADMIN_EMAIL,
            passwordHash,
            name: `Codex Disposable Platform Admin ${RUN_NONCE}`,
            role: 'PLATFORM_ADMIN',
            isActive: true,
        },
    });
    await prisma.company.create({
        data: {
            id: COMPANY_ID,
            name: 'Codex User Testing',
            subdomain: COMPANY_ID,
            status: 'trial',
            plan: 'enterprise',
            maxUsers: RELEASE_LOAD_PROFILE === 'release-100vu' ? 120 : 30,
            maxFacilities: 20,
            features: {
                disposableAuditFixture: true,
                runNonce: RUN_NONCE,
                ...(RELEASE_LOAD_PROFILE === 'release-100vu' ? {
                    releaseLoadProfile: RELEASE_LOAD_PROFILE,
                    loadIdentityCount: RELEASE_LOAD_IDENTITY_COUNT,
                    sentinelHash: RELEASE_LOAD_SENTINEL_HASH,
                } : {}),
            },
        },
    });

    const facilityType = await prisma.facilityType.create({
        data: {
            name: 'Audit Facility',
            description: 'Disposable user-testing fixture',
            companyId: COMPANY_ID,
        },
    });
    const managerRank = await prisma.rank.create({
        data: {
            name: 'Audit Manager',
            level: 1,
            canApprove: true,
            canManagePersonnel: true,
            maxManageableLevel: 5,
            canAssignPermissions: true,
            department: Department.MANAGEMENT,
            permissions: [
                'MAINTENANCE_VIEW', 'MAINTENANCE_CREATE', 'MAINTENANCE_APPROVE',
                'WORK_ORDER_VIEW', 'WORK_ORDER_CREATE', 'WORK_ORDER_MANAGE',
                'INVENTORY_VIEW', 'INVENTORY_MANAGE', 'DOCUMENT_MANAGE',
                'PERSONNEL_VIEW', 'PERSONNEL_CREATE', 'PERSONNEL_UPDATE', 'RANK_VIEW',
            ],
            companyId: COMPANY_ID,
        },
    });
    const technicianRank = await prisma.rank.create({
        data: {
            name: 'Audit Technician',
            level: 2,
            department: Department.TECHNICAL,
            permissions: [
                'MAINTENANCE_VIEW', 'MAINTENANCE_CREATE',
                'WORK_ORDER_VIEW', 'WORK_ORDER_CREATE', 'INVENTORY_VIEW',
            ],
            companyId: COMPANY_ID,
        },
    });
    await prisma.maintenanceType.createMany({
        data: [
            { name: 'Planned Audit Maintenance', color: '#2563EB', companyId: COMPANY_ID },
            { name: 'Corrective Audit Maintenance', color: '#DC2626', companyId: COMPANY_ID },
        ],
    });

    const userSpecs: Array<{ slug: string; role: UserRole; rankId?: string }> = [
        { slug: 'superadmin', role: UserRole.SUPER_ADMIN },
        { slug: 'admin', role: UserRole.ADMIN },
        { slug: 'manager', role: UserRole.MANAGER, rankId: managerRank.id },
        { slug: 'technician', role: UserRole.TECHNICIAN, rankId: technicianRank.id },
        ...(RELEASE_LOAD_PROFILE === 'release-100vu'
            ? []
            : [{ slug: 'viewer', role: UserRole.VIEWER }]),
        { slug: 'requester', role: UserRole.REQUESTER },
    ];
    const users = await Promise.all(userSpecs.map(({ slug, role, rankId }) => prisma.user.create({
        data: {
            email: `audit.${slug}.${EMAIL_SUFFIX}@neryth.test`,
            username: `audit_${slug}`,
            passwordHash,
            name: `Audit ${slug[0].toUpperCase()}${slug.slice(1)}`,
            role,
            rankId,
            status: UserStatus.APPROVED,
            emailVerified: true,
            onboardingCompleted: true,
            companyId: COMPANY_ID,
        },
    })));

    const facilities = await Promise.all(Object.values(Sector).map((sector, index) => prisma.facility.create({
        data: {
            name: `Audit ${sector.replace(/_/g, ' ')}`,
            identifier: `AUD-${String(index + 1).padStart(2, '0')}`,
            sector,
            slaEnabled: sector === Sector.DEFAULT,
            companyId: COMPANY_ID,
            facilityTypeId: facilityType.id,
        },
    })));

    const assignments = users.flatMap((user) => {
        const count = user.role === UserRole.SUPER_ADMIN || user.role === UserRole.ADMIN
            ? facilities.length
            : user.role === UserRole.MANAGER
                ? 3
                : 1;
        const offset = user.role === UserRole.VIEWER ? 1 : 0;
        return facilities.slice(offset, offset + count).map((facility) => ({
            userId: user.id,
            facilityId: facility.id,
            companyId: COMPANY_ID,
        }));
    });
    await prisma.facilityAssignment.createMany({ data: assignments });

    for (const facility of facilities) {
        const system = await prisma.system.create({
            data: { name: `${facility.name} Core System`, facilityId: facility.id, companyId: COMPANY_ID },
        });
        await prisma.part.create({
            data: {
                name: `${facility.name} Audit Asset`,
                partNumber: `${facility.identifier}-ASSET`,
                systemId: system.id,
                companyId: COMPANY_ID,
                maintenanceIntervalDays: 30,
            },
        });
    }

    const maritimeFacility = facilities.find((facility) => facility.sector === Sector.MARITIME);
    if (!maritimeFacility) throw new Error('Disposable fixture is missing its MARITIME facility.');
    const compliance = await createComplianceEvidenceFixture(users, maritimeFacility);

    // One run-owned API key crosses into the Playwright process exactly once
    // through the private fixture manifest. Its stored record contains only a
    // bcrypt hash and a least-privilege, single-facility scope.
    const apiKeyMaterial = createApiKeyMaterial(COMPANY_ID);
    const apiKeyPermissions = ['read:facilities', 'read:work-orders', 'write:work-orders'];
    const apiKey = await prisma.apiKey.create({
        data: {
            name: `Guarded API/Webhook ${RUN_NONCE.slice(0, 12)}`,
            keyHash: await bcrypt.hash(apiKeyMaterial.rawKey, 12),
            prefix: apiKeyMaterial.prefix,
            permissions: {
                version: 1,
                permissions: apiKeyPermissions,
                facilityIds: [facilities[0].id],
            },
            expiresAt: new Date(Date.now() + (2 * 60 * 60 * 1000)),
            rateLimit: 100,
            companyId: COMPANY_ID,
        },
    });

    const cp4 = await createCp4Fixture(users, facilityType.id);
    const authMail = await createAuthMailFixture(users, passwordHash);
    const releaseLoad = await createReleaseLoadFixture(facilities, passwordHash);

    console.log(JSON.stringify({
        companyId: COMPANY_ID,
        platformAdminEmail: PLATFORM_ADMIN_EMAIL,
        users: users.map((user) => user.email),
        facilityCount: facilities.length + 2,
        apiWebhook: {
            apiKeyId: apiKey.id,
            apiKey: apiKeyMaterial.rawKey,
            facilityId: facilities[0].id,
            deniedFacilityId: facilities[1].id,
            permissions: apiKeyPermissions,
        },
        compliance,
        cp4,
        authMail,
        ...(releaseLoad ? { releaseLoad } : {}),
    }));
}

async function main() {
    const mode = process.argv[2];
    if (mode === 'fingerprint') {
        console.log(await databaseFingerprint());
        return;
    }
    await assertSafeEnvironment(mode);
    if (mode === 'create') return create();
    if (mode === 'cleanup') return cleanup();
    if (mode === 'cleanup-children') return cleanupChildren();
    if (mode === 'cleanup-companies') return cleanupCompanies();
    if (mode === 'verify-zero') return verifyZero();
    throw new Error('Usage: ts-node prisma/user-testing-fixture.ts <fingerprint|create|cleanup|cleanup-children|cleanup-companies|verify-zero>');
}

main()
    .finally(async () => prisma.$disconnect());
