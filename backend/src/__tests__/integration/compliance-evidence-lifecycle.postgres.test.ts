import crypto from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DocumentCategory, PrismaClient, SurveyStatus, WorkOrderStatus } from '@prisma/client';
import { getTenantPrisma, type TenantPrismaClient } from '../../config/tenantPrisma';
import {
    BusinessRuleError,
    deleteCertificate,
    renewCertificate,
    updateCertificate,
} from '../../services/certificateService';
import {
    SurveyFindingRuleError,
    closeSurveyFinding,
    createSurveyFinding,
} from '../../services/surveyService';
import {
    ComplianceEvidenceError,
    calculateCompliancePercentage,
    updateCheckStatus,
} from '../../services/complianceService';
import {
    DocumentEvidenceError,
    createDocumentRevision,
} from '../../services/documentEvidenceService';
import {
    processDocumentMalwareScanAttempt,
    sha256Document,
} from '../../services/documentMalwareScanService';

// Opt-in only. The caller must provide a disposable PostgreSQL 16 + pgvector
// URL with this worktree's migrations already applied. DATABASE_URL must name
// the same disposable database because the real tenant client reads it.
const runPostgresIntegration = process.env.RUN_POSTGRES_INTEGRATION;
const integrationUrl = process.env.NERYTH_COMPLIANCE_EVIDENCE_TEST_DATABASE_URL;
const integrationConfigured = runPostgresIntegration === '1' && Boolean(integrationUrl);
const integrationConfigurationAbsent = runPostgresIntegration === undefined && integrationUrl === undefined;

function assertDisposableUrl(value: string): void {
    const parsed = new URL(value);
    if (!['postgres:', 'postgresql:'].includes(parsed.protocol)) {
        throw new Error('Compliance evidence lifecycle requires PostgreSQL.');
    }
    if (!['127.0.0.1', 'localhost', '[::1]'].includes(parsed.hostname)) {
        throw new Error('Compliance evidence lifecycle database must be loopback-only.');
    }
    const database = decodeURIComponent(parsed.pathname.replace(/^\//, ''));
    if (!database.startsWith('neryth_mobile_attachment_trigger_')) {
        throw new Error('Compliance evidence lifecycle database is outside the owned disposable prefix.');
    }
}

if (!integrationConfigured) {
    describe('compliance evidence lifecycle PostgreSQL configuration', () => {
        it('passes once only when the opt-in environment is fully absent', () => {
            expect({ runPostgresIntegration, integrationUrl, integrationConfigurationAbsent }).toEqual({
                runPostgresIntegration: undefined,
                integrationUrl: undefined,
                integrationConfigurationAbsent: true,
            });
        });
    });
} else {
    assertDisposableUrl(integrationUrl!);
    describe('compliance evidence lifecycle on disposable PostgreSQL', () => {
    let db: PrismaClient;
    const suffix = crypto.randomUUID();
    const companyId = crypto.randomUUID();
    const foreignCompanyId = crypto.randomUUID();
    const facilityId = crypto.randomUUID();
    const foreignFacilityId = crypto.randomUUID();
    const actorId = crypto.randomUUID();
    const ownerId = crypto.randomUUID();
    const workOrderId = crypto.randomUUID();
    const surveyId = crypto.randomUUID();
    const frameworkId = crypto.randomUUID();
    const sectionId = crypto.randomUUID();
    const checkId = crypto.randomUUID();
    const evidenceDocumentId = crypto.randomUUID();
    let tenantDb: TenantPrismaClient;

    async function createUploadReservation(objectKey: string, byteSize: bigint) {
        const reservation = await tenantDb.storageDeletionOutbox.create({
            data: {
                companyId,
                objectKey,
                byteSize,
                nextAttemptAt: new Date(Date.now() + (5 * 60 * 1000)),
            },
            select: { id: true, generation: true, objectKey: true, byteSize: true },
        });
        if (reservation.byteSize === null) {
            throw new Error('Upload reservation byte size was not persisted.');
        }
        return { ...reservation, byteSize: reservation.byteSize };
    }

    async function createScannerTrustedDocument(input: {
        id?: string;
        title: string;
        fileName: string;
        filePath: string;
        category: DocumentCategory;
        bytes: Buffer;
    }) {
        const id = input.id ?? crypto.randomUUID();
        const attemptToken = crypto.randomUUID();
        const contentSha256 = sha256Document(input.bytes);
        await db.document.create({
            data: {
                id,
                companyId,
                facilityId,
                uploadedById: actorId,
                title: input.title,
                fileName: input.fileName,
                filePath: input.filePath,
                fileType: 'application/pdf',
                fileSize: input.bytes.length,
                category: input.category,
                contentSha256,
                scanFacilityId: facilityId,
                malwareScanStatus: 'PENDING',
                malwareScanAttemptToken: attemptToken,
                malwareScanAttemptCount: 1,
                malwareScanQueuedAt: new Date(),
                ragStatus: 'NOT_INDEXED',
            },
        });
        const result = await processDocumentMalwareScanAttempt({
            db: tenantDb,
            companyId,
            documentId: id,
            attemptToken,
            finalAttempt: true,
            storage: {
                read: async (key) => {
                    if (key !== input.filePath) throw new Error('Unexpected fixture storage key');
                    return input.bytes;
                },
            },
            scanner: async () => ({
                status: 'CLEAN',
                engine: 'ClamAV',
                engineVersion: '1.4.5',
                signatureVersion: '28081',
                signatureDate: new Date(),
                findingName: null,
            }),
        });
        expect(result).toEqual({ kind: 'completed', status: 'CLEAN' });
        return db.document.findUniqueOrThrow({ where: { id } });
    }

    beforeAll(async () => {
        if (process.env.DATABASE_URL !== integrationUrl) {
            throw new Error(
                'NERYTH_COMPLIANCE_EVIDENCE_TEST_DATABASE_URL must exactly match DATABASE_URL',
            );
        }
        db = new PrismaClient({ datasources: { db: { url: integrationUrl! } } });
        tenantDb = getTenantPrisma(companyId);
        await db.company.create({
            data: {
                id: companyId,
                name: 'Compliance lifecycle tenant',
                subdomain: `compliance-${suffix}`,
            },
        });
        await db.company.create({
            data: {
                id: foreignCompanyId,
                name: 'Foreign compliance tenant',
                subdomain: `foreign-compliance-${suffix}`,
            },
        });
        await db.facility.create({
            data: { id: facilityId, companyId, name: 'Evidence facility' },
        });
        await db.facility.create({
            data: { id: foreignFacilityId, companyId: foreignCompanyId, name: 'Foreign facility' },
        });
        await db.user.createMany({
            data: [
                {
                    id: actorId,
                    companyId,
                    email: `actor-${suffix}@example.test`,
                    passwordHash: 'not-used',
                    name: 'Compliance actor',
                    role: 'MANAGER',
                    status: 'APPROVED',
                },
                {
                    id: ownerId,
                    companyId,
                    email: `owner-${suffix}@example.test`,
                    passwordHash: 'not-used',
                    name: 'Finding owner',
                    role: 'TECHNICIAN',
                    status: 'APPROVED',
                },
            ],
        });
        await db.facilityAssignment.createMany({
            data: [
                { companyId, facilityId, userId: ownerId },
                { companyId, facilityId, userId: actorId },
            ],
        });
        await db.workOrder.create({
            data: {
                id: workOrderId,
                companyId,
                facilityId,
                workOrderNumber: `CORR-${suffix}`,
                title: 'Corrective action',
                status: WorkOrderStatus.OPEN,
            },
        });
        await db.survey.create({
            data: {
                id: surveyId,
                companyId,
                facilityId,
                surveyType: 'ANNUAL',
                classSociety: 'DNV',
                dueDate: new Date('2027-04-01T00:00:00.000Z'),
                status: SurveyStatus.IN_PROGRESS,
            },
        });
        await createScannerTrustedDocument({
            id: evidenceDocumentId,
            title: 'Corrective action evidence',
            fileName: 'evidence.pdf',
            filePath: `${companyId}/manuals/evidence.pdf`,
            category: DocumentCategory.GENERAL,
            bytes: Buffer.from('canonical corrective action evidence'),
        });
        await db.complianceFramework.create({
            data: {
                id: frameworkId,
                companyId,
                code: 'ISM-TEST',
                version: '1',
                description: 'Lifecycle test framework',
            },
        });
        await db.complianceSection.create({
            data: {
                id: sectionId,
                frameworkId,
                sectionNo: '1',
                title: 'Evidence requirement',
            },
        });
        await db.complianceCheck.create({
            data: {
                id: checkId,
                companyId,
                facilityId,
                sectionId,
                requirement: 'Evidence must be verifiable',
                status: 'not_assessed',
            },
        });
    });

    afterAll(async () => {
        if (!db) return;
        // Corrective work orders emit immutable mobile change-feed evidence.
        // The guarded owner cleanup resets the attested disposable database.
        await db.$disconnect();
    });

    it('creates an immutable certificate renewal lineage and rejects a second successor', async () => {
        const original = await db.certificate.create({
            data: {
                companyId,
                facilityId,
                name: 'Safety certificate',
                issuedBy: 'DNV',
                issuedDate: new Date('2025-01-01T00:00:00.000Z'),
                expiryDate: new Date('2026-01-01T00:00:00.000Z'),
            },
        });

        const renewed = await renewCertificate(tenantDb, original.id, companyId, {
            certificateNo: 'CERT-2027',
            issuedDate: new Date('2026-01-02T00:00:00.000Z'),
            expiryDate: new Date('2027-01-02T00:00:00.000Z'),
        });

        expect(renewed.previousCertificateId).toBe(original.id);
        await expect(db.certificate.findUniqueOrThrow({ where: { id: original.id } }))
            .resolves.toMatchObject({ status: 'RENEWED' });
        await expect(updateCertificate(tenantDb, original.id, companyId, {
            notes: 'rewrite historical evidence',
        })).rejects.toBeInstanceOf(BusinessRuleError);
        await expect(renewCertificate(tenantDb, original.id, companyId, {
            issuedDate: new Date('2026-02-01T00:00:00.000Z'),
            expiryDate: new Date('2027-02-01T00:00:00.000Z'),
        })).rejects.toBeInstanceOf(BusinessRuleError);
        await expect(deleteCertificate(tenantDb, renewed.id, companyId))
            .rejects.toBeInstanceOf(BusinessRuleError);
    });

    it('binds a survey finding to an assigned owner and same-facility corrective work order', async () => {
        const finding = await createSurveyFinding(tenantDb, companyId, surveyId, {
            description: 'Emergency lighting evidence missing',
            severity: 'MAJOR',
            dueDate: new Date('2027-03-01T00:00:00.000Z'),
            ownerId,
            correctiveWorkOrderId: workOrderId,
        });

        expect(finding).toMatchObject({
            companyId,
            facilityId,
            ownerId,
            correctiveWorkOrderId: workOrderId,
            status: 'OPEN',
        });

        const foreignWorkOrder = await db.workOrder.create({
            data: {
                companyId: foreignCompanyId,
                facilityId: foreignFacilityId,
                workOrderNumber: `FOREIGN-${suffix}`,
                title: 'Foreign corrective action',
                status: WorkOrderStatus.COMPLETED,
            },
        });
        await expect(createSurveyFinding(tenantDb, companyId, surveyId, {
            description: 'Must not cross tenant',
            severity: 'CRITICAL',
            dueDate: new Date('2027-03-01T00:00:00.000Z'),
            ownerId,
            correctiveWorkOrderId: foreignWorkOrder.id,
        })).rejects.toBeInstanceOf(SurveyFindingRuleError);
    });

    it('requires completed corrective work and clean same-facility closure evidence', async () => {
        const finding = await createSurveyFinding(tenantDb, companyId, surveyId, {
            description: 'Close only with verifiable evidence',
            severity: 'CRITICAL',
            dueDate: new Date('2027-03-02T00:00:00.000Z'),
            ownerId,
            correctiveWorkOrderId: workOrderId,
        });

        await expect(closeSurveyFinding(tenantDb, companyId, finding.id, {
            actorId,
            closureEvidenceDocumentId: evidenceDocumentId,
        })).rejects.toMatchObject({ code: 'CORRECTIVE_WORK_ORDER_INCOMPLETE' });

        await db.workOrder.update({
            where: { id: workOrderId },
            data: { status: WorkOrderStatus.COMPLETED, completedDate: new Date() },
        });
        const closed = await closeSurveyFinding(tenantDb, companyId, finding.id, {
            actorId,
            closureEvidenceDocumentId: evidenceDocumentId,
        });
        expect(closed).toMatchObject({
            status: 'CLOSED',
            closedById: actorId,
            closureEvidenceDocumentId: evidenceDocumentId,
        });
        expect(closed.closedAt).toBeInstanceOf(Date);
    });

    it('never counts missing compliance evidence as pass', async () => {
        await expect(updateCheckStatus(checkId, {
            status: 'compliant',
        }, actorId, companyId, tenantDb)).rejects.toBeInstanceOf(ComplianceEvidenceError);

        const unknown = await calculateCompliancePercentage(
            frameworkId,
            facilityId,
            companyId,
            tenantDb,
        );
        expect(unknown).toMatchObject({
            totalChecks: 1,
            compliantChecks: 0,
            notAssessedChecks: 1,
            unknownEvidenceChecks: 1,
            compliancePercentage: 0,
        });

        await updateCheckStatus(checkId, {
            status: 'compliant',
            evidence: 'Signed corrective action record',
            evidenceDocumentId,
        }, actorId, companyId, tenantDb);
        const verified = await calculateCompliancePercentage(
            frameworkId,
            facilityId,
            companyId,
            tenantDb,
        );
        expect(verified).toMatchObject({
            compliantChecks: 1,
            unknownEvidenceChecks: 0,
            compliancePercentage: 100,
        });
    });

    it('creates immutable document revisions with explicit malware and RAG truth', async () => {
        const original = await createScannerTrustedDocument({
            title: 'Engine manual',
            fileName: 'engine-v1.pdf',
            filePath: `${companyId}/manuals/engine-v1.pdf`,
            category: DocumentCategory.TECHNICAL_MANUAL,
            bytes: Buffer.from('canonical engine manual v1'),
        });
        await db.document.update({
            where: { id: original.id },
            data: { ragStatus: 'READY', ragChunkCount: 4, ragIndexedAt: new Date() },
        });

        const revisionPath = `${companyId}/manuals/engine-v2.pdf`;
        const revision = await createDocumentRevision(tenantDb, companyId, original.id, {
            actorId,
            fileName: 'engine-v2.pdf',
            filePath: revisionPath,
            fileType: 'application/pdf',
            fileSize: 300,
            contentSha256: 'b'.repeat(64),
            scanFacilityId: facilityId,
            uploadReservation: await createUploadReservation(revisionPath, 300n),
        });
        expect(revision).toMatchObject({
            revision: 2,
            supersedesDocumentId: original.id,
            malwareScanStatus: 'NOT_SCANNED',
            ragStatus: 'NOT_INDEXED',
            ragChunkCount: 0,
        });
        const staleRevisionPath = `${companyId}/manuals/engine-v3.pdf`;
        await expect(createDocumentRevision(tenantDb, companyId, original.id, {
            actorId,
            fileName: 'engine-v3.pdf',
            filePath: staleRevisionPath,
            fileType: 'application/pdf',
            fileSize: 320,
            contentSha256: 'c'.repeat(64),
            scanFacilityId: facilityId,
            uploadReservation: await createUploadReservation(staleRevisionPath, 320n),
        })).rejects.toBeInstanceOf(DocumentEvidenceError);
    });
    });
}
