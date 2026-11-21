import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const fixturePath = path.resolve(__dirname, '../../prisma/user-testing-fixture.ts');
const source = fs.readFileSync(fixturePath, 'utf8');

describe('nonce-bound release fixture source contract', () => {
    it('keeps production rehearsal access behind the disposable sentinel, fingerprint, SHA, company prefix, and nonce', () => {
        expect(source).toContain("process.env.ALLOW_RELEASE_REHEARSAL_FIXTURE === 'NERYTH_DISPOSABLE_RELEASE'");
        expect(source).toContain("/^[0-9a-f]{40}$/.test(process.env.NERYTH_RELEASE_EXPECTED_SHA || '')");
        expect(source).toContain('expectedFingerprint !== actualFingerprint');
        expect(source).toContain("COMPANY_ID.startsWith('codex-audit-')");
        expect(source).toContain('features.runNonce !== RUN_NONCE');
    });

    it('integrates CP4 into the owned company without the legacy fixed database or port', () => {
        expect(source).toContain('createCp4Fixture(users, facilityType.id)');
        expect(source).toContain('CP4 Disabled SLA Site');
        expect(source).toContain('CP4 Enabled SLA Site');
        expect(source).not.toContain('localhost:55440');
        expect(source).not.toContain('neryth_cp4');
        expect(source).not.toContain('codex-cp4-hostile');
    });

    it('explicitly removes CP4 RESTRICT relations and exposes a global-zero receipt', () => {
        for (const model of [
            'mobileSyncOperation',
            'mobileSyncBatch',
            'mobileAttachmentUpload',
            'mobileDeletionRequest',
            'documentEmbedding',
            'workOrderMaterialLine',
            'inventoryBalanceCheckpoint',
            'billOfMaterial',
            'purchaseReceiptLine',
            'purchaseReceipt',
            'stockMovement',
            'inventoryCommand',
            'procurementCommand',
            'procurementAudit',
            'purchaseOrderItem',
            'purchaseOrder',
            'materialRequestItem',
            'materialRequest',
            'sLAConfig',
            'emailDeliveryEvent',
            'notificationOutbox',
            'workOrderChecklist',
            'workOrder',
        ]) {
            expect(source).toContain(`tx.${model}.deleteMany`);
        }
        expect(source).not.toContain('tx.mobileChangeEvent.deleteMany');
        expect(source).toContain("if (mode === 'cleanup-children') return cleanupChildren()");
        expect(source).toContain("if (mode === 'cleanup-companies') return cleanupCompanies()");
        const childCleanup = source.slice(
            source.indexOf('async function cleanupChildren()'),
            source.indexOf('async function cleanupCompanies()'),
        );
        expect(childCleanup).not.toContain('company.deleteMany');
        expect(source).toMatch(/cleanupChildren\(\)[\s\S]*remainingImmutableEvents[\s\S]*cleanupCompanies\(\)/);
        expect(source).toContain("if (mode === 'verify-zero') return verifyZero()");
        expect(source).toContain(
            '[...Object.values(counts), ...Object.values(complianceCounts)].some((count) => count !== 0)',
        );
        expect(source).toContain('surveyFindings: await prisma.surveyFinding.count()');
        expect(source).toContain('certificates: await prisma.certificate.count()');
        expect(source).toContain('documents: await prisma.document.count()');
        expect(source).toContain('mobileChangeEvents: await prisma.mobileChangeEvent.count()');
        expect(source).toContain('mobileSyncOperations: await prisma.mobileSyncOperation.count()');
        expect(source).toContain('mobileSyncBatches: await prisma.mobileSyncBatch.count()');
        expect(source).toContain('mobileAttachmentUploads: await prisma.mobileAttachmentUpload.count()');
        expect(source).toContain('mobileDeletionRequests: await prisma.mobileDeletionRequest.count()');
    });

    it('owns a disposable platform-admin passkey fixture and removes every admin artifact', () => {
        expect(source).toContain('platformAdminEmail');
        expect(source).toContain('prisma.adminUser.create');
        expect(source).toContain('Disposable Platform Admin');
        expect(source).toContain('tx.adminAuditLog.deleteMany');
        expect(source).toContain('tx.adminUser.delete');
        expect(source).toContain('adminUsers: await prisma.adminUser.count()');
        expect(source).toContain('adminSessions: await prisma.adminSession.count()');
        expect(source).toContain('adminPasskeys: await prisma.adminWebAuthnCredential.count()');
    });

    it('seeds action-time notification evidence for the exact browser admin principal', () => {
        const notificationSeed = source.slice(
            source.indexOf('await prisma.notification.create({'),
            source.indexOf('const purchaseOrder = await prisma.purchaseOrder.create({'),
        );
        expect(notificationSeed).toContain('userId: manager.id');
        expect(notificationSeed).toContain('userId: admin.id');
        expect(notificationSeed).toContain('materialRequestId: materialRequest.id');
        expect(notificationSeed).toContain('facilityId: disabledFacility.id');
        expect(notificationSeed).toContain('actionUrl: `/material-requests/${materialRequest.id}`');
        expect(notificationSeed).toContain('const adminNotification = await prisma.notification.create({');
        const fixtureResult = source.slice(
            source.indexOf('return {', source.indexOf('async function createCp4Fixture')),
            source.indexOf('async function createComplianceEvidenceFixture'),
        );
        expect(fixtureResult).toContain('adminNotificationId: adminNotification.id');
    });

    it('creates exactly 100 active VIEWER load identities across the 11 sector facilities only in release-100vu mode', () => {
        expect(source).toContain("RELEASE_LOAD_PROFILE === 'release-100vu'");
        expect(source).toContain('RELEASE_LOAD_IDENTITY_COUNT = 100');
        expect(source).toContain('index % facilities.length');
        expect(source).toContain('role: UserRole.VIEWER');
        expect(source).toContain('status: UserStatus.APPROVED');
        expect(source).toContain('isActive: true');
        expect(source).toContain('expiresIn: \'30m\'');
        expect(source.match(/securityVersion: user\.securityVersion/g)).toHaveLength(2);
        expect(source).toContain('releaseLoadFacilityId: facilities[index % facilities.length].id');
        const releaseManifest = source.slice(
            source.indexOf('writeOwnedIdentityManifest({'),
            source.indexOf('async function cleanupChildren()'),
        );
        expect(releaseManifest).toContain('schemaVersion: 1');
        expect(source).not.toContain('refreshToken.create');
    });

    it('seeds and reports the locked non-empty release-load dataset without printing credentials', () => {
        expect(source).toContain('WORK_ORDERS_PER_LOAD_FACILITY = 20');
        expect(source).toContain('NOTIFICATIONS_PER_LOAD_IDENTITY = 5');
        expect(source).toContain('`WO-2099-${String((facilityIndex * WORK_ORDERS_PER_LOAD_FACILITY) + workOrderIndex + 1).padStart(4, \'0\')}`');
        expect(source).toContain('workOrders: facilities.length * WORK_ORDERS_PER_LOAD_FACILITY');
        expect(source).toContain('notifications: RELEASE_LOAD_IDENTITY_COUNT * NOTIFICATIONS_PER_LOAD_IDENTITY');
        expect(source).toContain('writeOwnedIdentityManifest');
        expect(source).not.toMatch(/console\.log\([^)]*(?:accessToken|sentinel)/s);
    });
});
